/**
 * One read-only sample on the existing Python kernel. Only numeric counters cross the
 * channel. No shell, package installation, process names, file paths or device IDs.
 */
import { probeExpression, readProbe } from './variables.js'

export function resourceQuery() {
  return { budget: 2048, expression: probeExpression(RESOURCES, {}) }
}

export function readResources(text, budget) {
  const data = readProbe(text, budget)
  const valid = value => Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER
  const pair = a => Array.isArray(a) && a.length === 2 && a.every(valid) && a[0] <= a[1] && a[1] > 0
  if (!data || !Array.isArray(data.gpu) || data.gpu.length > 16 || !data.gpu.every(pair) ||
      (data.cpu !== undefined && (!valid(data.cpu) || data.cpu > 100)) ||
      (data.memory !== undefined && !pair(data.memory)) || (data.disk !== undefined && !pair(data.disk))) {
    throw new Error('Invalid resource counters.')
  }
  return { status: 'ok', cpu: data.cpu, memory: data.memory, disk: data.disk, gpu: data.gpu }
}

const RESOURCES = String.raw`
out = {"gpu": []}
try:
    import shutil
    d = shutil.disk_usage(".")
    out["disk"] = [d.used, d.total]
except Exception:
    pass
try:
    import psutil
    m = psutil.virtual_memory()
    out["memory"] = [m.total - m.available, m.total]
    out["cpu"] = psutil.cpu_percent(interval=0.1)
except Exception:
    pass
try:
    import pynvml as nv
    nv.nvmlInit()
    try:
        for i in range(min(nv.nvmlDeviceGetCount(), 16)):
            m = nv.nvmlDeviceGetMemoryInfo(nv.nvmlDeviceGetHandleByIndex(i))
            out["gpu"].append([m.used, m.total])
    finally:
        nv.nvmlShutdown()
except Exception:
    pass
result = json.dumps(out).encode("ascii").hex()
`
