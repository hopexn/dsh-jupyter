/**
 * Bounded, on-demand inspection of an existing IPython namespace. No ordinary cell is
 * executed. A private user_expression runs the fixed inspector in its own globals and
 * returns a hex-encoded JSON string in the shell reply, away from shared IOPub displays.
 * The name is always data. Neither the list nor the preview evaluates a supplied expression,
 * calls repr() on a user object or imports a data library that the user hasn't loaded.
 */

const MAX_CHARS = 12000
const MAX_COUNT = 100

export function requireVariableName(name) {
  if (typeof name !== 'string' || !/^[_\p{ID_Start}]\p{ID_Continue}{0,127}$/u.test(name)) {
    throw new Error('variables needs one Python variable name, not an expression')
  }
}

export function requireSearch(search) {
  if (typeof search !== 'string' || search.length > 128) throw new Error('Search text must be at most 128 characters.')
}

// The inspector and the panel-only table reader share one private namespace. Only
// hard-coded scripts reach exec; the query itself is always a JSON string.
export function probeExpression(script, params) {
  const env = '{"ns": __import__("builtins").locals(), "query": ' + JSON.stringify(JSON.stringify(params)) + '}'
  return '(lambda env: (__import__("builtins").exec(' + JSON.stringify(COMMON + script) + ', env), env["result"])[1])(' + env + ')'
}

// Manual experiment capture accepts identifiers only. Keep the values typed,
// never format a user object and never fall back to a sample or repr().
export function scalarQuery({ names }, maxOutputChars) {
  if (!Array.isArray(names) || !names.length || names.length > 40) throw new Error('Expected 1–40 variable names.')
  names.forEach(requireVariableName)
  const budget = Math.min(MAX_CHARS, Math.floor(maxOutputChars))
  return { budget, expression: probeExpression(SCALARS, { names, budget }) }
}

export function readScalars(text, budget) {
  const values = readProbe(text, budget)
  if (!values || typeof values !== 'object' || Array.isArray(values) || Object.keys(values).length > 40 ||
      !Object.values(values).every(x => typeof x === 'boolean' || Number.isFinite(x))) throw new Error('Invalid metrics.')
  return { status: 'ok', values }
}

const SCALARS = String.raw`
import math
out = {}
for k in q["names"]:
    x = ns.get(k)
    if any(type(x) is t for t in numeric):
        x = x.item()
    if type(x) is bool or (type(x) is int and x.bit_length() <= 53) or (type(x) is float and math.isfinite(x)):
        out[k] = x
raw = json.dumps(out, separators=(",", ":"))
result = (raw if len(raw) <= q["budget"] else "{}").encode("ascii").hex()
`

export function bindingQuery({ names }, maxOutputChars) {
  if (!Array.isArray(names) || names.length > 100) throw new Error('Expected at most 100 variable names.')
  names.forEach(requireVariableName)
  const budget = Math.min(MAX_CHARS, Math.floor(maxOutputChars))
  return { budget, expression: probeExpression(INSPECT, { names, count: 100, from: 1, search: '', preview: false, budget }) }
}

export function variableQuery({ name, from = 1, count = 40, preview = false, search = '' }, maxOutputChars = MAX_CHARS) {
  if (name !== undefined) requireVariableName(name)
  requireSearch(search)
  if (typeof preview !== 'boolean' || (preview && name === undefined)) throw new Error('preview needs a variable name')
  if (!Number.isSafeInteger(from) || from < 1 || !Number.isInteger(count) || count < 1 || count > MAX_COUNT) {
    throw new Error('variables needs a one-based integer from and a count between 1 and ' + MAX_COUNT)
  }
  const budget = Math.min(MAX_CHARS, Math.floor(maxOutputChars))
  const expression = probeExpression(INSPECT, { name, from, count, search, preview, budget })
  return { expression, budget }
}

// IPython formats strings as Python literals. Only accept the private inspector's encoding.
// Never echo an exception, traceback, unparsed shell reply or oversized result to the agent.
export function readProbe(text, budget) {
  if (typeof text === 'string' && text.length % 2 === 0 && text.length <= 2 * (budget + 128) + 2 && /^'[0-9a-f]+'$/.test(text)) {
    try {
      return JSON.parse(Buffer.from(text.slice(1, -1), 'hex').toString())
    } catch { /* Not an inspector result. */ }
  }
  throw new Error('No valid variable data returned. The kernel must support IPython user expressions.')
}

export function readVariables(text, budget) {
  const { variables, total, nextFrom, truncated } = readProbe(text, budget) ?? {}
  const fields = ['name', 'type', 'shape', 'dtype', 'columns', 'dtypes', 'preview']
  const strings = a => Array.isArray(a) && a.length <= 8 && a.every(item => typeof item === 'string')
  const valid = item => typeof item?.name === 'string' && typeof item.type === 'string' &&
    Object.keys(item).every(key => fields.includes(key)) &&
    (item.shape === undefined || (Array.isArray(item.shape) && item.shape.every(n => Number.isSafeInteger(n) && n >= 0))) &&
    (item.dtype === undefined || typeof item.dtype === 'string') &&
    ((item.columns === undefined && item.dtypes === undefined) ||
      (strings(item.columns) && strings(item.dtypes) && item.columns.length === item.dtypes.length)) &&
    (item.preview === undefined || (Array.isArray(item.preview) && item.preview.length <= 5 && item.preview.every(strings)))
  if (Array.isArray(variables) && variables.length <= MAX_COUNT && variables.every(valid) &&
      (truncated === undefined || typeof truncated === 'boolean') && Number.isSafeInteger(total) && total >= variables.length &&
      (nextFrom === undefined || (Number.isSafeInteger(nextFrom) && nextFrom > 1 && nextFrom <= total)) &&
      (variables.length === 0 || JSON.stringify(variables).length <= budget)) {
    return { status: 'ok', variables, total, ...(nextFrom ? { nextFrom } : {}), ...(truncated ? { truncated: true } : {}) }
  }
  throw new Error('No valid variable data returned. The kernel must support IPython user expressions.')
}

const COMMON = String.raw`
import json, sys, itertools
q = json.loads(query)
name = q.get("name")
np = sys.modules.get("numpy")
pd = sys.modules.get("pandas")
array = np.ndarray if np is not None else None
frame = pd.DataFrame if pd is not None else None
series = pd.Series if pd is not None else None
numeric = () if np is None else (
    np.bool_, np.int8, np.int16, np.int32, np.int64, np.uint8, np.uint16, np.uint32,
    np.uint64, np.float16, np.float32, np.float64, np.str_
)

def label(x):
    # Bypass even a custom metaclass's __getattribute__.
    return str.__getitem__(type.__dict__["__name__"].__get__(type(x)), slice(96))

def scalar(x):
    t = type(x)
    if any(t is kind for kind in numeric):
        x = x.item()
        t = type(x)
    if x is None or t is bool or (t is int and x.bit_length() <= 128) or t is float:
        return str(x)
    if t is str:
        return x[:96] + ("…" if len(x) > 96 else "")
    return "<" + label(x) + ">"

def dtype_name(dtype):
    return dtype.name[:96] if np is not None and issubclass(type(dtype), np.dtype) else label(dtype)
`

const INSPECT = String.raw`
def describe(k, x):
    t = type(x)
    item = {"name": k, "type": label(x)}
    show = q["preview"]
    if t is list or t is tuple or t is dict or t is set or t is frozenset:
        item["shape"] = [len(x)]
        if show and t is dict:
            item["preview"] = [[scalar(a), scalar(b)] for a, b in itertools.islice(x.items(), 5)]
        elif show:
            item["preview"] = [[scalar(a)] for a in itertools.islice(x, 5)]
    elif t is frame or t is series or t is array:
        item["shape"] = list(x.shape)
        if (name or "names" in q) and t is frame:
            # Avoid iloc deep-copying arbitrary objects from the user's attrs.
            x = frame(x, copy=False)
            indices = range(min(8, x.shape[1]))
            item["columns"] = [scalar(x.columns[j]) for j in indices]
            item["dtypes"] = [dtype_name(x.iloc[:, j].dtype) for j in indices]
        elif name:
            item["dtype"] = dtype_name(x.dtype)
        if show and x.ndim <= 2:
            data = x if t is array else x.iloc
            if x.ndim == 2:
                item["preview"] = [[scalar(data[i, j]) for j in range(min(8, x.shape[1]))]
                                   for i in range(min(5, x.shape[0]))]
            elif x.ndim == 1:
                item["preview"] = [[scalar(data[i])] for i in range(min(5, x.shape[0]))]
            else:
                item["preview"] = [[scalar(data[()])]]
    elif show and (t is bool or t is float or t is int or t is str or x is None or any(t is kind for kind in numeric)):
        item["preview"] = [[scalar(x)]]
    return item

def cost(item):
    return len(json.dumps(item, separators=(",", ":"))) + 1

out = {"variables": [], "total": 0}
skip = {"In", "Out", "get_ipython", "exit", "quit", "open"}
start = 1 if name else q["from"]
search = q["search"].casefold()
remaining = q["budget"] - 2
for k, x in ns.items():
    if type(k) is not str or len(k) > 128 or not k.isidentifier():
        continue
    if "names" in q:
        if k not in q["names"]:
            continue
    elif name:
        if k != name:
            continue
    elif k.startswith("_") or k in skip or type(x) is type(sys):
        continue
    elif search and search not in k.casefold() and search not in label(x).casefold():
        continue
    out["total"] += 1
    if out["total"] < start or len(out["variables"]) >= q["count"] or out.get("truncated"):
        continue
    item = describe(k, x)
    # Long text fields can exhaust the budget. Prefer fewer rows to losing the schema.
    while item.get("preview") and cost(item) > remaining:
        out["truncated"] = True
        item["preview"].pop()
        if not item["preview"]:
            del item["preview"]
    if cost(item) > remaining and "columns" in item:
        out["truncated"] = True
        del item["columns"], item["dtypes"]
    size = cost(item)
    if size > remaining:
        out["truncated"] = True
        continue
    remaining -= size
    out["variables"].append(item)
if out["variables"] and start + len(out["variables"]) <= out["total"]:
    out["nextFrom"] = start + len(out["variables"])
result = json.dumps(out, separators=(",", ":")).encode("ascii").hex()
`
