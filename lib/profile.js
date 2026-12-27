/**
 * A profile is a single snapshot of a column window, including its optional
 * comparison column. The fixed probe reads the same row positions in every
 * column and returns aggregates only. Object columns can contain arbitrary
 * Python instances, so never ask pandas to hash, compare or format their values.
 */
import { probeExpression, readProbe, requireVariableName } from './variables.js'

const MAX_ROWS = 10_000
const MAX_COLUMNS = 12
const MAX_TEXT_CHARS = 8 * 1024 * 1024
const MAX_PROFILE_CHARS = 64 * 1024

export function profileQuery({ name, columnFrom = 1, columnCount = 10, compareColumn }, maxOutputChars = MAX_PROFILE_CHARS) {
  requireVariableName(name)
  const positive = n => Number.isSafeInteger(n) && n >= 1
  if (!positive(columnFrom) || !positive(columnCount) || columnCount > MAX_COLUMNS ||
      (compareColumn !== undefined && !positive(compareColumn))) {
    throw new Error('Invalid profile column selection.')
  }
  const budget = Math.min(MAX_PROFILE_CHARS, Math.floor(maxOutputChars))
  const expression = probeExpression(PROFILE, {
    name, columnFrom, columnCount, compareColumn, budget, maxRows: MAX_ROWS, maxText: MAX_TEXT_CHARS,
  })
  return { expression, budget }
}

// Treat shell replies as untrusted. No sample values or exception text may ride
// along in extra properties. Position, not label, identifies a column everywhere.
const only = (item, keys) => item && typeof item === 'object' && !Array.isArray(item) &&
  Object.keys(item).every(key => keys.includes(key))
const count = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max
const label = value => typeof value === 'string' && value.length <= 194
const sum = numbers => numbers.reduce((a, b) => a + b, 0)

function validColumn(c, position, rows) {
  if (!only(c, ['position', 'name', 'dtype', 'missing', 'unique', 'unsupported', 'nonfinite', 'numeric', 'top']) ||
      c.position !== position || !label(c.name) || !label(c.dtype) || !count(c.missing, rows) ||
      !count(c.unsupported, rows - c.missing) || !count(c.nonfinite, rows - c.missing - c.unsupported)) return false
  if (c.unsupported) return c.unique === null && c.numeric === undefined && c.top === undefined
  const valid = rows - c.missing
  if (!count(c.unique, valid) || (valid && !c.unique)) return false
  const d = c.numeric
  if (d !== undefined) {
    if (!only(d, ['count', 'min', 'q1', 'median', 'q3', 'max', 'mean', 'outliers', 'bins']) ||
        c.top !== undefined || !d.count || d.count !== valid - c.nonfinite || !count(d.outliers, d.count)) return false
    const ordered = [d.min, d.q1, d.median, d.q3, d.max]
    return ordered.every((x, i) => Number.isFinite(x) && (!i || x >= ordered[i - 1])) &&
      Number.isFinite(d.mean) && Array.isArray(d.bins) && (d.bins.length === 10 || (d.bins.length === 1 && d.min === d.max)) &&
      d.bins.every(n => count(n, d.count)) && sum(d.bins) === d.count
  }
  const top = c.top
  return top === undefined || (Array.isArray(top) && top.length <= Math.min(5, c.unique) &&
    top.every((pair, i) => Array.isArray(pair) && pair.length === 2 && label(pair[0]) &&
      count(pair[1], valid) && pair[1] > 0 && (!i || top[i - 1][1] >= pair[1])) &&
    sum(top.map(pair => pair[1])) <= valid)
}

function validProfile(profile) {
  if (!only(profile, ['shape', 'rows', 'columnFrom', 'columns', 'comparison', 'correlations'])) return false
  const { shape, rows, columnFrom, columns, comparison, correlations } = profile
  if (!Array.isArray(shape) || shape.length !== 2 || !shape.every(n => count(n, Number.MAX_SAFE_INTEGER)) ||
      rows !== Math.min(shape[0], MAX_ROWS) || !count(columnFrom, shape[1] || 1) || !columnFrom ||
      !Array.isArray(columns) || columns.length > MAX_COLUMNS || (!columns.length && shape[1]) ||
      columnFrom - 1 + columns.length > shape[1] ||
      !columns.every((c, i) => validColumn(c, columnFrom + i, rows)) || !Array.isArray(correlations)) return false
  if (comparison !== undefined) {
    if (!only(comparison, ['position', 'name']) || !count(comparison.position, shape[1]) ||
        !comparison.position || !label(comparison.name)) return false
    const current = columns[comparison.position - columnFrom]
    if (current && (!current.numeric || comparison.name !== current.name)) return false
  }
  const sizes = new Map(columns.filter(c => c.numeric).map(c => [c.position, c.numeric.count]))
  const seen = new Set()
  for (const pair of correlations) {
    if (!only(pair, ['a', 'b', 'r', 'n'])) return false
    const { a, b, r, n } = pair
    if (!sizes.has(b) || (comparison ? a !== comparison.position || a === b : !sizes.has(a) || a >= b) ||
        !count(n, Math.min(sizes.get(a) ?? rows, sizes.get(b))) ||
        (r !== null && (!Number.isFinite(r) || Math.abs(r) > 1 || n < 2))) return false
    const key = a + ':' + b
    if (seen.has(key)) return false
    seen.add(key)
  }
  return seen.size === (comparison ? sizes.size - Number(sizes.has(comparison.position)) : sizes.size * (sizes.size - 1) / 2)
}

export function readProfile(text, budget) {
  const profile = readProbe(text, Math.min(MAX_PROFILE_CHARS, budget))
  if (only(profile, ['status']) && ['too_large', 'limit', 'changed', 'not_dataframe', 'not_found'].includes(profile.status)) {
    return { status: profile.status }
  }
  if (!validProfile(profile) || JSON.stringify(profile).length > budget) throw new Error('Invalid DataFrame profile response.')
  return { status: 'ok', profile }
}

const PROFILE = String.raw`
import math

# Third-party extension arrays can implement arbitrary indexing hooks. Only
# index arrays provided by pandas itself (the first two names vary by version).
known_arrays = tuple(vars(pd.arrays).get(k) for k in (
    "NumpyExtensionArray", "PandasArray", "IntegerArray", "FloatingArray",
    "BooleanArray", "Categorical", "StringArray", "ArrowStringArray",
    "ArrowExtensionArray", "DatetimeArray", "TimedeltaArray"
)) if pd is not None else ()

def heading(value):
    if type(value) is tuple:
        return " / ".join(scalar(v) for v in value[:8])[:96]
    return scalar(value)

def describe(numbers, integers):
    ordered = sorted(numbers if integers else map(float, numbers))
    count = len(ordered)
    lo, hi = ordered[0], ordered[-1]
    # Keep integer quartiles in quarter units until the outliers are counted.
    # Otherwise adjacent 64-bit integers may collapse to the same float.
    scale = 4 if integers else 1
    def quartile(k):
        i, rem = divmod((count - 1) * k, 4)
        if not rem:
            return scale * ordered[i]
        a, b = ordered[i], ordered[i + 1]
        if integers:
            return (4 - rem) * a + rem * b
        w = rem / 4
        return a + w * (b - a) if math.isfinite(b - a) else (1 - w) * a + w * b
    q1, median, q3 = map(quartile, (1, 2, 3))
    if integers:
        margin = 3 * (q3 - q1)
        outliers = sum(8 * x < 2 * q1 - margin or 8 * x > 2 * q3 + margin for x in ordered)
        q1, median, q3 = q1 / 4, median / 4, q3 / 4
    else:
        margin = 1.5 * (q3 - q1)
        outliers = sum(x < q1 - margin or x > q3 + margin for x in ordered)
    try:
        mean = math.fsum(ordered) / count
    except OverflowError:
        scale = max(abs(lo), abs(hi))
        mean = (math.fsum(x / scale for x in ordered) / count) * scale

    bins = [count]
    if hi != lo:
        # Equal-width intervals, left inclusive, with the maximum in the last bin.
        # Halve the extrema first when the span itself would overflow.
        bins = [0] * 10
        span = hi - lo
        for x in ordered:
            fraction = (x - lo) / span if math.isfinite(span) else (x / 2 - lo / 2) / (hi / 2 - lo / 2)
            bins[min(9, int(10 * fraction))] += 1
    return {"count": count, "min": lo, "q1": q1, "median": median, "q3": q3,
            "max": hi, "mean": mean, "outliers": outliers, "bins": bins}

def pearson(x, y):
    # Pairwise deletion. Center after rescaling to avoid overflow for finite
    # values close to the largest float, and handle constants without warnings.
    mask = np.isfinite(x) & np.isfinite(y)
    n = int(mask.sum())
    def unit(z):
        lo, hi = z.min(), z.max()
        if lo == hi:
            return None
        if lo < 0 < hi:
            z /= max(-lo, hi)
        else:
            z -= lo
            z /= hi - lo
        z -= z.mean()
        return z / np.sqrt((z * z).sum())
    if n >= 2:
        u, v = unit(x[mask]), unit(y[mask])
        if u is not None and v is not None:
            r = float((u * v).sum())
            if math.isfinite(r):
                return n, round(max(-1.0, min(1.0, r)), 15)
    return n, None

def read():
    if name not in ns:
        return {"status": "not_found"}
    if type(ns[name]) is not frame:
        return {"status": "not_dataframe"}
    # As in the table probe, discard arbitrary attrs before iloc can copy them.
    df = frame(ns[name], copy=False)
    n, width = df.shape
    first = q["columnFrom"]
    compare = q.get("compareColumn")
    if (first > 1 and first > width) or (compare and compare > width):
        return {"status": "changed"}
    rows = min(q["maxRows"], n)
    positions = range(n) if n == rows else [i * (n - 1) // (rows - 1) for i in range(rows)]
    visible = range(first, min(width + 1, first + q["columnCount"]))
    numbers = {}
    columns = []
    response = {"shape": [n, width], "columnFrom": first, "rows": rows, "columns": columns, "correlations": []}
    chars = q["maxText"]
    for j in list(visible) + ([compare] if compare and compare not in visible else []):
        series = df.iloc[:, j - 1]
        data = series.array
        col = {"position": j, "name": heading(df.columns[j - 1]), "dtype": dtype_name(series.dtype)}
        missing = unsupported = nonfinite = 0
        counts = {}
        vector = [None] * rows
        finite = []
        supported = any(type(data) is kind for kind in known_arrays)
        if not supported:
            unsupported = rows
        for i, index in enumerate(positions if supported else ()):
            x = data[index]
            t = type(x)
            if any(t is kind for kind in numeric):
                x = x.item()
                t = type(x)
            if x is None or x is pd.NA or x is pd.NaT or (t is float and math.isnan(x)):
                missing += 1
                continue
            if (t is int and x.bit_length() <= 128) or t is float:
                if math.isfinite(x):
                    finite.append(x)
                    vector[i] = x
                else:
                    nonfinite += 1
            elif t is str:
                chars -= len(x)
                if chars < 0:
                    return {"status": "too_large"}
            elif t is pd.Timestamp or t is pd.Timedelta:
                x = str(x.asm8) + ("Z" if t is pd.Timestamp and x.tzinfo is not None else "")
            elif t is np.datetime64 or t is np.timedelta64:
                if np.isnat(x):
                    missing += 1
                    continue
                x = str(x)
            elif t is not bool:
                unsupported += 1
                continue
            # Only known built-in scalars reach this dictionary. Count the full
            # value before clipping the display label of common categories.
            key = (float if t is int else t, x)
            counts[key] = counts.get(key, 0) + 1
        col.update(missing=missing, unique=None if unsupported else len(counts),
                   unsupported=unsupported, nonfinite=nonfinite)
        if finite and len(finite) + nonfinite + missing == rows and type(series.dtype) is not pd.CategoricalDtype:
            integers = all(type(x) is int for x in finite)
            col["numeric"] = describe(finite, integers)
            if integers:
                # Translate before float conversion for large, close integers.
                vector = [x - finite[0] if x is not None else None for x in vector]
            numbers[j] = np.asarray(vector, dtype=float)
        elif not unsupported and counts:
            top = sorted(counts.items(), key=lambda entry: -entry[1])[:5]
            col["top"] = [[scalar(key[1]), amount] for key, amount in top]
        if j in visible:
            columns.append(col)
        if j == compare:
            if j not in numbers:
                return {"status": "changed"}
            response["comparison"] = {"position": j, "name": col["name"]}
    pairs = ((compare, j) for j in numbers if j != compare) if compare else itertools.combinations(numbers, 2)
    with np.errstate(all="ignore"):
        for a, b in pairs:
            count, r = pearson(numbers[a], numbers[b])
            response["correlations"].append({"a": a, "b": b, "n": count, "r": r})
    return response

def pack(value):
    return json.dumps(value, separators=(",", ":"), allow_nan=False)

payload = pack(read())
if len(payload) > q["budget"]:
    payload = pack({"status": "limit"})
result = payload.encode("ascii").hex()
`
