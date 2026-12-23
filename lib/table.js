/**
 * The DataFrame viewer reads one rectangle at a time via the same private, silent
 * kernel probe as the variable inspector. Row positions are sorted and filtered in
 * that probe. No frame, index or intermediate data is stored between requests.
 * Never compare or format arbitrary Python objects in an object-dtype column.
 */

import { probeExpression, readProbe, requireSearch, requireVariableName } from './variables.js'

const MAX_ROWS = 50
const MAX_COLUMNS = 16
const MAX_SCAN = 100_000
const MAX_TABLE_CHARS = 64 * 1024

export function tableQuery({
  name, from = 1, count = 20, columnFrom = 1, columnCount = 8,
  sortColumn, direction = 'asc', filterColumn, search = '',
}, maxOutputChars = MAX_TABLE_CHARS) {
  requireVariableName(name)
  requireSearch(search)
  const positive = n => Number.isSafeInteger(n) && n >= 1
  if (!positive(from) || !positive(count) || count > MAX_ROWS ||
      !positive(columnFrom) || !positive(columnCount) || columnCount > MAX_COLUMNS ||
      (sortColumn !== undefined && !positive(sortColumn)) ||
      (filterColumn !== undefined && !positive(filterColumn)) ||
      !['asc', 'desc'].includes(direction)) {
    throw new Error('Invalid table page, sort or filter.')
  }
  const budget = Math.min(MAX_TABLE_CHARS, Math.floor(maxOutputChars))
  const expression = probeExpression(TABLE, {
    name, from, count, columnFrom, columnCount, sortColumn, direction, filterColumn, search,
    budget, maxScan: MAX_SCAN,
  })
  return { expression, budget }
}

export function readTable(text, budget) {
  const table = readProbe(text, budget)
  if (['too_large', 'limit', 'changed', 'not_dataframe', 'not_found'].includes(table?.status)) {
    return { status: table.status }
  }
  const { shape, total, from, columnFrom, columns, dtypes, index, rows, nextFrom } = table ?? {}
  const strings = a => Array.isArray(a) && a.every(s => typeof s === 'string')
  if (!Array.isArray(shape) || shape.length !== 2 || !shape.every(n => Number.isSafeInteger(n) && n >= 0) ||
      !Number.isSafeInteger(total) || total < 0 || total > shape[0] ||
      !Number.isSafeInteger(from) || from < 1 || !Number.isSafeInteger(columnFrom) || columnFrom < 1 ||
      !strings(columns) || columns.length > MAX_COLUMNS || columns.length > shape[1] ||
      !strings(dtypes) || dtypes.length !== columns.length || !strings(index) ||
      !Array.isArray(rows) || rows.length !== index.length || rows.length > MAX_ROWS || rows.length > total ||
      !rows.every(row => Array.isArray(row) && row.length === columns.length && row.every(x => x === null || typeof x === 'string')) ||
      (nextFrom !== undefined && (!rows.length || nextFrom !== from + rows.length || nextFrom > total)) ||
      (table.truncated !== undefined && typeof table.truncated !== 'boolean') ||
      JSON.stringify(table).length > budget) throw new Error('Invalid DataFrame response.')
  return { status: 'ok', table }
}

const TABLE = String.raw`
# Convert only exact scalar types. Nulls stay distinct from the literal strings
# "None", "NaN" etc. Unsupported objects display their type even when sorting.
def atom(value):
    t = type(value)
    if value is None or value is pd.NA or value is pd.NaT:
        return None
    if any(t is kind for kind in numeric):
        value = value.item()
        t = type(value)
    if t is float and value != value:
        return None
    if t is str or t is bool or t is float or (t is int and value.bit_length() <= 128):
        return value
    if t is pd.Timestamp or t is pd.Timedelta:
        return value.isoformat()
    return "<" + label(value) + ">"

def heading(value):
    if type(value) is tuple:
        return " / ".join(scalar(v) for v in value[:8])[:96]
    return scalar(atom(value))

def pack(value):
    return json.dumps(value, separators=(",", ":"))

def read():
    if name not in ns:
        return {"status": "not_found"}
    df = ns[name]
    if type(df) is not frame:
        return {"status": "not_dataframe"}
    n, width = df.shape
    left = q["columnFrom"] - 1
    visible = range(left, min(width, left + q["columnCount"]))
    if (left > 0 and left >= width) or q.get("sortColumn", 0) > width or q.get("filterColumn", 0) > width:
        return {"status": "changed"}
    search = q["search"].casefold()
    filters = [q["filterColumn"] - 1] if "filterColumn" in q else visible
    operations = (len(filters) if search else 0) + int("sortColumn" in q)
    if operations * n > q["maxScan"]:
        return {"status": "too_large"}

    # Share the data without attrs, which iloc can deepcopy for every column.
    df = frame(df, copy=False)
    # Column indexes are positional even with duplicate names and nonunique row indexes.
    data = {}
    def column(j):
        if j not in data:
            data[j] = df.iloc[:, j].array
        return data[j]

    positions = range(n)
    # Bound the cost of searching or comparing exceptionally large text cells.
    chars = 8 * 1024 * 1024
    if search:
        matches = []
        for i in positions:
            for j in filters:
                value = atom(column(j)[i])
                if value is None:
                    continue
                text = str(value)
                chars -= len(text)
                if chars < 0:
                    return {"status": "too_large"}
                if search in text.casefold():
                    matches.append(i)
                    break
        positions = matches
    if "sortColumn" in q:
        values = column(q["sortColumn"] - 1)
        keyed, missing = [], []
        # Mixed columns sort by kind first: number, duration, timestamp, text.
        nanos = {"s": 10**9, "ms": 10**6, "us": 1000, "ns": 1}
        for i in positions:
            raw = values[i]
            if type(raw) is pd.Timestamp or type(raw) is pd.Timedelta:
                # asm8 preserves UTC instants across DST. Scale in Python integers
                # so mixed resolutions and dates beyond datetime64[ns] still sort.
                native = raw.asm8
                ticks = int(native.view("i8")) * nanos[np.datetime_data(native.dtype)[0]]
                keyed.append(((2 if type(raw) is pd.Timestamp else 1, ticks), i))
                continue
            value = atom(raw)
            if value is None:
                missing.append(i)
                continue
            text = type(value) is str
            if text:
                chars -= len(value)
                if chars < 0:
                    return {"status": "too_large"}
            keyed.append(((3 if text else 0, value), i))
        keyed.sort(key=lambda pair: pair[0], reverse=q["direction"] == "desc")
        positions = [i for _, i in keyed] + missing

    total = len(positions)
    start = q["from"] - 1
    out = {"shape": [n, width], "total": total, "from": start + 1, "columnFrom": left + 1,
           "columns": [heading(df.columns[j]) for j in visible],
           "dtypes": [dtype_name(df.iloc[:, j].dtype) for j in visible],
           "index": [], "rows": []}
    # Reserve space for separators, nextFrom and truncation flags.
    remaining = q["budget"] - len(pack(out)) - 64
    if remaining < 0:
        return {"status": "limit"}
    for i in positions[start:start + q["count"]]:
        index = heading(df.index[i])
        row = []
        for j in visible:
            value = atom(column(j)[i])
            if type(value) is str and len(value) > 96:
                out["truncated"] = True
            row.append(None if value is None else scalar(value))
        size = len(pack(index)) + len(pack(row)) + 2
        if size > remaining:
            if not out["rows"]:
                return {"status": "limit"}
            out["truncated"] = True
            break
        out["index"].append(index)
        out["rows"].append(row)
        remaining -= size
    if start + len(out["rows"]) < total:
        out["nextFrom"] = start + len(out["rows"]) + 1
    return out

result = pack(read()).encode("ascii").hex()
`
