/**
 * Loaded only on demand, outside the host's lazy-CJS bundle. The Notebook pane owns
 * the DOM and stays mounted while hidden. Switching tabs detaches, never kills the PTY.
 */
import { Terminal } from './terminal?file=vendor/xterm.mjs'
import { FitAddon } from './terminal?file=vendor/addon-fit.mjs'

let styles
function loadStyles(route) {
  return styles ??= new Promise((resolve, reject) => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = route.href + '?file=vendor/xterm.css'
    link.onload = resolve
    link.onerror = () => { styles = null; link.remove(); reject(new Error('CSS')) }
    document.head.append(link)
  })
}

export async function openTerminal(host, route, server, title, signal, hide) {
  await loadStyles(route)
  if (signal.aborted) return
  const text = (en, zh) => title === '终端' ? zh : en
  function element(tag, parent, label = '', css = '') {
    const node = document.createElement(tag)
    node.textContent = label
    node.style.cssText = css
    parent.append(node)
    return node
  }
  const root = element('div', host, '', 'display:flex;flex-direction:column;height:100%;background:#ffffff;color:#24292f;font:12px system-ui;overflow:hidden')
  element('style', root, `
    .dshj-terminal button {
      flex:none; border:0; border-radius:5px; padding:4px 7px; white-space:nowrap;
      font:inherit; cursor:pointer; background:transparent; color:#495769;
    }
    .dshj-terminal button:hover:not(:disabled) { background:#e1e7ef; color:#17202b; }
    .dshj-terminal button:focus-visible { outline:1px solid #0969da; outline-offset:-2px; }
    .dshj-terminal button:disabled { opacity:.45; cursor:default; }
    .dshj-terminal .term-tabs { display:flex; flex:1; min-width:0; overflow-x:auto; scrollbar-width:none; gap:2px; }
    .dshj-terminal .term-tabs::-webkit-scrollbar { display:none; }
    .dshj-terminal .term-tab { display:flex; align-items:center; flex:none; border-radius:5px; padding-right:3px; }
    .dshj-terminal .term-tab.active { background:#ffffff; box-shadow:inset 0 0 0 1px #d6dee7; }
    .dshj-terminal .term-tab [aria-pressed] { max-width:150px; overflow:hidden; text-overflow:ellipsis; height:24px; font:400 12px/24px system-ui; padding:0 3px 0 8px; }
    .dshj-terminal .term-tab [aria-pressed]:hover { background:transparent; }
    .dshj-terminal .term-tab:not(.active):hover { background:#e4eaf1; }
    .dshj-terminal .term-tab.active [aria-pressed] { color:#17202b; }
    .dshj-terminal .term-tab .term-close { display:grid; place-items:center; width:20px; height:20px; padding:0; }
    .dshj-terminal .term-tab .term-close:hover { background:#dce3eb; color:#17202b; }
    .dshj-terminal .term-notice:empty { display:none; }
    .dshj-terminal .term-notice { padding:5px 9px; color:#953800; }
    .dshj-terminal .term-icon { position:relative; display:grid; place-items:center; width:24px; height:24px; padding:0; }
    .dshj-terminal .term-icon:is(:hover,:focus-visible)::after {
      content:attr(aria-label); position:absolute; top:calc(100% + 5px); right:0; z-index:10;
      padding:4px 8px; color:#24292f; background:#ffffff; border-radius:5px; pointer-events:none;
      box-shadow:0 2px 8px #0002;
    }
  `)
  const bar = 'display:flex;align-items:center;gap:2px;padding:2px 5px;background:#f2f5f8;flex:none'
  const header = element('div', root, '', bar + ';position:relative;z-index:2')
  const tabs = element('div', header)
  tabs.className = 'term-tabs'
  function button(parent, label, click) {
    const node = element('button', parent, label)
    node.type = 'button'
    node.onclick = click
    return node
  }
  function tool(label, path, click) {
    const node = button(header, '', click)
    node.className = 'term-icon'
    node.setAttribute('aria-label', label)
    node.append(icon(path))
    return node
  }
  function icon(path) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('width', '16')
    svg.setAttribute('height', '16')
    svg.setAttribute('aria-hidden', 'true')
    const stroke = document.createElementNS(svg.namespaceURI, 'path')
    stroke.setAttribute('d', path)
    stroke.setAttribute('fill', 'none')
    stroke.setAttribute('stroke', 'currentColor')
    stroke.setAttribute('stroke-width', '1.8')
    stroke.setAttribute('stroke-linecap', 'round')
    stroke.setAttribute('stroke-linejoin', 'round')
    svg.append(stroke)
    return svg
  }
  const create = tool(text('New', '新建'), 'M5 12h14M12 5v14', () => update('create'))
  const refresh = tool(text('Refresh', '刷新'), 'M20 10a8 8 0 1 0-.8 6M20 4v6h-6', () => update('list'))
  tool(text('Hide', '隐藏'), 'M5 8.5l7 7 7-7', hide)
  const status = element('div', root)
  status.className = 'term-notice'
  status.setAttribute('role', 'status')
  const screen = element('div', root, '', 'flex:1;min-height:0;margin:5px;overflow:hidden')
  let current
  let names = []
  let closing = false

  function render() {
    tabs.replaceChildren()
    if (!names.length) element('span', tabs, title, 'padding:0 6px;line-height:24px;color:#495769')
    for (const name of names) {
      const selected = current?.name === name
      const group = element('div', tabs)
      group.className = selected ? 'term-tab active' : 'term-tab'
      const tab = button(group, title + ' ' + name, () => { if (!closing) connect(name) })
      tab.setAttribute('aria-pressed', String(selected))
      const close = button(group, '', () => closeTab(name))
      close.append(icon('M7 7l10 10M17 7L7 17'))
      close.className = 'term-close'
      close.title = text('End remote terminal ', '结束远程终端 ') + name
      close.setAttribute('aria-label', close.title)
      close.disabled = closing || (selected && !current.id)
      if (selected) group.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }

  async function closeTab(name) {
    if (closing || create.disabled) return
    const active = current?.name === name ? current : null
    if (active && !active.id) return
    closing = create.disabled = refresh.disabled = true
    if (active) active.ending = true
    render()
    try {
      if (active) {
        await post({ action: 'terminate', id: active.id })
      } else {
        // Obtain a live handle without replacing the visible terminal or replaying its output.
        for await (const [kind, id] of frames(name, signal)) {
          if (kind !== 'ready') throw new Error('Terminal unavailable')
          await post({ action: 'terminate', id })
          break
        }
      }
      if (signal.aborted) return
      const index = names.indexOf(name)
      names = names.filter(item => item !== name)
      if (active && current === active) {
        disconnect()
        if (names.length) connect(names[Math.min(index, names.length - 1)])
      }
      current?.term.focus()
    } catch {
      if (active && current === active) disconnect()
      status.textContent = text('Termination unconfirmed. Refresh to check.', '无法确认是否已结束，请刷新检查。')
    } finally {
      closing = create.disabled = refresh.disabled = false
      if (!signal.aborted) render()
    }
  }

  async function post(command, signal) {
    const response = await fetch(route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ server, ...command }), signal,
    })
    if (!response.ok) throw new Error(String(response.status))
    return response
  }

  async function* frames(name, signal) {
    const response = await post({ action: 'attach', name }, signal)
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) throw new Error('Terminal disconnected')
        buffer += value
        const batch = buffer.split('\n\n')
        buffer = batch.pop()
        for (const frame of batch) {
          const event = JSON.parse(frame.slice(6))
          if (event[0] !== 'ping') yield event
        }
      }
    } finally { await reader.cancel().catch(() => {}) }
  }

  async function update(action) {
    if (create.disabled) return
    create.disabled = refresh.disabled = true
    try {
      if (action !== 'create') {
        const result = await (await post({ action: 'list' })).json()
        if (signal.aborted) return
        names = result.names
        status.textContent = ''
        render()
        // Only opening an empty pane creates a PTY. Refresh and termination never do.
        if (action !== 'open' || current || host.closest('[hidden]')) return
        if (names.length) {
          connect(names[0])
          return
        }
      }
      const { name } = await (await post({ action: 'create' })).json()
      if (signal.aborted) return
      names = [...new Set([...names, name])]
      connect(name)
    } catch {
      status.textContent = text('Check server permissions and terminal support. Refresh before retrying.', '请检查服务器权限和终端支持，刷新列表后再试。')
    } finally {
      create.disabled = refresh.disabled = false
    }
  }

  function disconnect(message = '') {
    const active = current
    current = null
    active?.controller.abort()
    active?.observer.disconnect()
    active?.term.dispose()
    screen.replaceChildren()
    status.textContent = message
    render()
  }

  async function connect(name) {
    if (current?.name === name) return current.term.focus()
    disconnect(text('Connecting…', '正在连接…'))
    const term = new Terminal({
      cursorBlink: true, fontSize: 12, fontWeight: 400, fontWeightBold: 400, scrollback: 5000, disableStdin: true,
      theme: {
        background: '#ffffff', foreground: '#24292f', cursor: '#24292f', cursorAccent: '#ffffff',
        selectionBackground: '#b6d7ff',
        black: '#24292f', red: '#b42331', green: '#176b36', yellow: '#795600',
        blue: '#185abc', magenta: '#7734a0', cyan: '#006771', white: '#59636e',
        brightBlack: '#687381', brightRed: '#cf222e', brightGreen: '#16803c', brightYellow: '#956600',
        brightBlue: '#0969da', brightMagenta: '#9336bc', brightCyan: '#007b86', brightWhite: '#495769',
      },
    })
    const fit = new FitAddon()
    const controller = new AbortController()
    const observer = new ResizeObserver(() => { if (current === active && screen.clientWidth && screen.clientHeight) fit.fit() })
    const active = current = { name, term, controller, observer }
    render()
    const lost = text('Disconnected. Select the tab to reconnect.', '已断开，点击终端标签重连。')
    try {
      term.loadAddon(fit)
      term.open(screen)
      term.attachCustomKeyEventHandler(event => {
        // Let the browser copy a selection. With no selection Ctrl+C still interrupts.
        return !(event.key.toLowerCase() === 'c' && (event.ctrlKey || event.metaKey) && term.hasSelection())
      })
      if (screen.clientWidth && screen.clientHeight) fit.fit()
      observer.observe(screen)
      let pending = ''
      let size
      let sending = false
      async function flush() {
        if (sending || !active.id || active.ending || current !== active) return
        sending = true
        try {
          while (current === active && !active.ending && (size || pending)) {
            const command = size || { action: 'input', data: pending }
            if (size) size = null
            else pending = ''
            await post({ ...command, id: active.id }, controller.signal)
          }
        } catch {
          if (current === active && !active.ending) disconnect(text('Input unconfirmed. Reconnect before typing.', '输入结果未知，请重新连接。'))
        } finally { sending = false }
      }
      function resize() {
        size = { action: 'resize', rows: term.rows, cols: term.cols }
        flush()
      }
      term.onResize(resize)
      term.onData(data => {
        if (pending.length + data.length > 65536) {
          status.textContent = text('Input too large. Paste smaller chunks.', '输入过长，请分段粘贴。')
          return
        }
        pending += data
        flush()
      })
      for await (const [kind, payload] of frames(name, controller.signal)) {
        if (current !== active) break
        if (kind === 'ready') {
          active.id = payload
          resize()
          term.options.disableStdin = false
          if (screen.clientHeight) term.focus()
          status.textContent = ''
          render()
        } else if (kind === 'output') {
          await new Promise(resolve => term.write(payload, resolve))
        } else if (kind === 'end') {
          if (payload === 'overflow') return disconnect(text('Output overflow. Reconnect.', '输出过快，请重连。'))
          break
        }
      }
    } catch { /* Abort, upgrade failure and network loss all require an explicit reconnect. */ }
    if (current === active && !active.ending) disconnect(active.id ? lost :
      text('Connection failed. Check WebSocket support and refresh.', '连接失败，请检查 WebSocket 支持并刷新。'))
  }

  root.onkeydown = event => event.stopPropagation()
  signal.addEventListener('abort', () => {
    disconnect()
    root.remove()
  }, { once: true })
  disconnect()
  return () => {
    if (host.closest('[hidden]') || closing) return
    if (current && names.length) connect(names[0])
    else update('open')
  }
}
