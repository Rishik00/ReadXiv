// Shared core for the v4 Home studies (iterations on 03 Stage): data, the composer
// (find + multi-link add), one-key commands, scenes, toast, help. Sample data only.
window.RX = (() => {
  const paper = (id, title, short, authors, year, status, page, pages, days) => ({ id, title, short, authors, year, status, page, pages, days })
  const current = paper('2608.08423', 'Attention Drift: What Autoregressive Speculative Decoding Models Learn', 'Attention Drift', 'Doğaç Eldenk, Payal Mohapatra, Yigitcan Comlek', 2026, 'reading', 13, 19, 0)
  const important = [
    paper('2507.11820', 'Toward Explainable Offline Reinforcement Learning', 'Explainable Offline RL', 'Mira Okafor, Daniel Reyes', 2025, 'reading', 4, 22, 7),
    paper('2301.13196', 'Looped Transformers as Programmable Computers', 'Looped Transformers', 'Angeliki Giannou, Shashank Rajput, et al.', 2023, 'queued', 0, 31, 10),
    paper('2502.04567', 'PrunePath: Towards High Efficiency Inference', 'PrunePath', 'Jun Park, Lena Weiss', 2025, 'queued', 0, 14, 13),
    paper('2505.09921', 'SlimQwen: Exploring the Limits of Structured Pruning', 'SlimQwen', 'Wei Chen, Aarav Mehta', 2025, 'reading', 9, 26, 19),
    paper('2005.01643', 'Offline Reinforcement Learning: Tutorial, Review, and Perspectives', 'Offline RL tutorial', 'Sergey Levine, Aviral Kumar, George Tucker, Justin Fu', 2020, 'queued', 0, 43, 23),
    paper('2312.00752', 'Mamba: Linear-Time Sequence Modeling with Selective State Spaces', 'Mamba', 'Albert Gu, Tri Dao', 2023, 'writing', 18, 36, 26),
    paper('2203.15556', 'Training Compute-Optimal Large Language Models', 'Chinchilla', 'Jordan Hoffmann, Sebastian Borgeaud, et al.', 2022, 'queued', 0, 36, 29),
  ]
  const library = [current, ...important,
    paper('1706.03762', 'Attention Is All You Need', 'Transformer', 'Ashish Vaswani, Noam Shazeer, et al.', 2017, 'done', 15, 15, 60),
    paper('2211.17192', 'Fast Inference from Transformers via Speculative Decoding', 'Speculative Decoding', 'Yaniv Leviathan, Matan Kalman, Yossi Matias', 2022, 'done', 12, 12, 21),
    paper('2205.14135', 'FlashAttention: Fast and Memory-Efficient Exact Attention', 'FlashAttention', 'Tri Dao, Daniel Y. Fu, et al.', 2022, 'done', 34, 34, 120),
    paper('2001.08361', 'Scaling Laws for Neural Language Models', 'Scaling Laws', 'Jared Kaplan, Sam McCandlish, et al.', 2020, 'done', 30, 30, 150),
  ]
  const desk = [current, ...important]
  const views = [0, 1, 1, 0, 2, 3, 1, 0, 0, 2, 4, 3, 1, 1, 0, 2, 5, 3, 2, 0, 1, 3, 2, 4, 6, 3, 2, 3, 4, 3]
  const stats = {
    hours: 28.4, week: 3.2, streak: 6, best: 12, active: 42, opened7: 14,
    reading: 7, writing: 2, done: 31, queued: 62,
    days: views.map((value, index) => {
      const date = new Date()
      date.setDate(date.getDate() - (views.length - 1 - index))
      return { value, date }
    }),
  }
  stats.total = stats.reading + stats.writing + stats.done + stats.queued

  const greetings = [
    'Another day, another paper to the <em>pile.</em>',
    'Your unread pile called. It’s <em>thriving.</em>',
    'One more PDF. As a <em>treat.</em>',
    'You’re not going to read this one either, but <em>sure.</em>',
    'Sure, add it. Future you can handle the <em>consequences.</em>',
    'Add it now, panic about the <em>related work</em> later.',
    'Today’s plan: skim boldly, understand <em>eventually.</em>',
  ]
  const studies = [
    ['../v3/01-seam.html', 'Seam', 'r1'], ['../v3/03-stage.html', 'Stage', 'r3'],
    ['01-wheel.html', 'Wheel', '01'], ['02-shelf.html', 'Shelf', '02'], ['03-timeline.html', 'Timeline', '03'],
    ['04-reel.html', 'Reel', '04'], ['05-lens.html', 'Lens', '05'], ['06-horizon.html', 'Horizon', '06'],
  ]
  // One key per destination, mirroring the slash commands in Home.jsx.
  const commands = [
    { key: 'L', label: 'Library', short: 'Library', run: () => toast('→ Library') },
    { key: 'A', label: 'Add papers', short: 'Add', run: () => active?.focus('add') },
    { key: 'U', label: 'Upload PDF', short: 'Upload', run: () => upload() },
    { key: 'C', label: 'Collections', short: 'Collections', run: () => toast('→ Collections') },
    { key: 'B', label: 'Back up library', short: 'Backup', run: () => toast(`Backed up · papyrus-${new Date().toISOString().slice(0, 10)}.db`) },
    { key: '?', label: 'Help & keys', short: 'Help', run: () => toggleHelp(true) },
  ]

  const esc = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
  const $ = (selector, root = document) => root.querySelector(selector)
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)]
  const ago = days => days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days}d ago`
  const pct = p => p.pages ? Math.round((p.page / p.pages) * 100) : 0
  const where = p => p.status === 'reading' || p.status === 'writing' ? `p. ${p.page} / ${p.pages}` : p.status === 'done' ? 'done' : `queued · ${p.pages} pp`
  const dateline = () => new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
  let greetingIndex = Math.floor(Math.random() * greetings.length)
  const greeting = () => greetings[greetingIndex]
  const nextGreeting = () => greetings[greetingIndex = (greetingIndex + 1) % greetings.length]

  let toastTimer
  function toast(message) {
    let node = $('.rx-toast')
    if (!node) {
      node = Object.assign(document.createElement('div'), { className: 'rx-toast' })
      node.setAttribute('role', 'status')
      document.body.append(node)
    }
    node.textContent = message
    requestAnimationFrame(() => node.classList.add('on'))
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => node.classList.remove('on'), 2400)
  }
  const open = p => toast(p.page && p.status !== 'done' ? `Opening ${p.short || p.title} at page ${p.page}` : `Opening ${p.short || p.title}`)

  function upload() {
    let input = $('#rx-file')
    if (!input) {
      input = Object.assign(document.createElement('input'), { type: 'file', id: 'rx-file', accept: '.pdf,application/pdf', hidden: true, multiple: true })
      input.addEventListener('change', () => {
        if (input.files?.length) toast(`${input.files.length} PDF${input.files.length > 1 ? 's' : ''} on the pile. Congratulations, probably.`)
        input.value = ''
      })
      document.body.append(input)
    }
    input.click()
  }

  /* ---------- parsing ---------- */
  function arxivId(token) {
    const match = token.match(/^(?:https?:\/\/)?(?:www\.)?arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5})(?:v\d+)?(?:\.pdf)?\/?$/i) || token.match(/^(?:arxiv:)?(\d{4}\.\d{4,5})(?:v\d+)?$/i)
    return match ? match[1] : null
  }
  function parseLinks(text) {
    const seen = new Set()
    return text.split(/[\s,]+/).filter(Boolean).map(token => {
      const id = arxivId(token)
      if (!id) return /^https?:\/\/\S+\.pdf$/i.test(token) ? { token, id: token.split('/').pop(), kind: 'new', label: 'PDF link' } : { token, kind: 'bad' }
      if (seen.has(id)) return { token, id, kind: 'repeat' }
      seen.add(id)
      const have = library.find(p => p.id === id)
      return have ? { token, id, kind: 'have', label: have.short || have.title } : { token, id, kind: 'new', label: 'arXiv' }
    })
  }
  function search(query) {
    const id = arxivId(query.trim())
    if (id) {
      const have = library.find(p => p.id === id)
      return have ? [{ kind: 'open', paper: have, note: 'Already in the pile. Of course it is.' }] : [{ kind: 'add', id }]
    }
    const q = query.toLowerCase().trim()
    const cmds = commands.filter(c => q.length > 1 && c.label.toLowerCase().startsWith(q)).map(c => ({ kind: 'cmd', cmd: c }))
    let status = null
    const words = []
    q.split(/\s+/).filter(Boolean).forEach(token => {
      const match = token.match(/^status:(\w*)/)
      if (match) status = match[1]
      else words.push(token)
    })
    const papers = library
      .filter(p => (!status || p.status.startsWith(status)) && words.every(w => `${p.title} ${p.authors} ${p.id}`.toLowerCase().includes(w)))
      .slice(0, 6).map(p => ({ kind: 'open', paper: p }))
    return [...cmds, ...papers]
  }

  /* ---------- composer: one field, two modes (find / add) ---------- */
  let active = null
  function composer(root, { onState = () => {}, findPlaceholder = 'Search the pile', addPlaceholder = 'Paste arXiv links or IDs. As many as you like.' } = {}) {
    root.classList.add('cmp')
    root.dataset.mode = 'find'
    root.innerHTML = `
      <div class="cmp-field">
        <span class="cmp-mode" data-mode-label>Find</span>
        <input class="cmp-input" autocomplete="off" spellcheck="false" placeholder="${findPlaceholder}" aria-label="Search your pile" role="combobox" aria-expanded="false">
        <textarea class="cmp-area" rows="1" spellcheck="false" placeholder="${addPlaceholder}" aria-label="Paste paper links to add"></textarea>
        <span class="cmp-hint" data-hint></span>
      </div>
      <div class="cmp-out" data-out hidden></div>`
    const input = $('.cmp-input', root)
    const area = $('.cmp-area', root)
    const out = $('[data-out]', root)
    const hint = $('[data-hint]', root)
    let mode = 'find'
    let items = []
    let queue = []
    let selected = 0
    let busy = false

    const state = () => ({ mode, focused: root.contains(document.activeElement), filled: mode === 'find' ? Boolean(input.value.trim()) : Boolean(area.value.trim()) })
    function emit() {
      const s = state()
      root.dataset.mode = mode
      root.dataset.active = String(s.focused || s.filled)
      root.dataset.filled = String(s.filled)
      $('[data-mode-label]', root).textContent = mode === 'find' ? 'Find' : 'Add'
      hint.innerHTML = mode === 'add'
        ? '<kbd>⏎</kbd> add all <kbd>Esc</kbd>'
        : s.focused ? '<kbd>Tab</kbd> add' : ''
      out.hidden = !s.filled
      input.setAttribute('aria-expanded', String(!out.hidden))
      onState(s)
    }

    function paintFind() {
      const q = input.value.trim()
      if (!items.length) { out.innerHTML = `<p class="cmp-empty">Nothing in the pile matches “${esc(q)}”. Press <kbd>A</kbd> and paste the link instead.</p>`; return }
      out.innerHTML = `<div class="cmp-rows" role="listbox">${items.map((item, i) => {
        const sel = `aria-selected="${i === selected}" data-i="${i}"`
        if (item.kind === 'cmd') return `<div class="cmp-row" role="option" ${sel}><span class="cmp-glyph"><kbd>${item.cmd.key}</kbd></span><span class="cmp-copy"><strong>${item.cmd.label}</strong><small>command</small></span><span class="cmp-act">⏎ go</span></div>`
        if (item.kind === 'add') return `<div class="cmp-row" role="option" ${sel}><span class="cmp-glyph">+</span><span class="cmp-copy"><strong>Add arXiv ${esc(item.id)}</strong><small>fetch metadata, then the PDF</small></span><span class="cmp-act">⏎ add</span></div>`
        return `<div class="cmp-row" role="option" ${sel}><span class="cmp-glyph">↗</span><span class="cmp-copy"><strong>${esc(item.paper.title)}</strong><small>${esc(item.note || `${item.paper.id} · ${where(item.paper)}`)}</small></span><span class="cmp-act">⏎ open</span></div>`
      }).join('')}</div>`
      $('[aria-selected="true"]', out)?.scrollIntoView({ block: 'nearest' })
    }
    function paintQueue() {
      const fresh = queue.filter(q => q.kind === 'new').length
      const have = queue.filter(q => q.kind === 'have').length
      const bad = queue.filter(q => q.kind === 'bad' || q.kind === 'repeat').length
      const summary = [`<b>${fresh}</b> new`, have && `${have} already in the pile`, bad && `${bad} skipped`].filter(Boolean).join(' · ')
      const label = { new: '', have: 'in the pile', repeat: 'duplicate', bad: 'not a paper link', fetching: 'fetching…', added: 'added' }
      out.innerHTML = `<div class="cmp-queue-head"><span>${summary}</span><span>${busy ? 'adding…' : '<kbd>⏎</kbd> add all'}</span></div>
        <ol class="cmp-queue">${queue.map(q => `<li data-kind="${q.kind}"><span class="q-id">${esc(q.id || q.token)}</span><span class="q-label">${esc(q.label || '')}</span><span class="q-state">${label[q.kind]}</span></li>`).join('')}</ol>`
    }

    function act(item) {
      if (item.kind === 'cmd') item.cmd.run()
      else if (item.kind === 'add') { library.push(paper(item.id, `arXiv ${item.id}`, item.id, 'fetching…', 2026, 'queued', 0, 0, 0)); toast(`Added ${item.id}. It joins ${stats.queued} others you’ll get to eventually.`) }
      else open(item.paper)
      reset()
    }
    function ingest() {
      const fresh = queue.filter(q => q.kind === 'new')
      if (!fresh.length || busy) return toast(queue.length ? 'Nothing new in there. The pile already has all of it.' : 'Paste at least one link.')
      busy = true
      fresh.forEach((q, i) => {
        setTimeout(() => { q.kind = 'fetching'; paintQueue() }, i * 140)
        setTimeout(() => {
          q.kind = 'added'
          library.push(paper(q.id, `arXiv ${q.id}`, q.id, 'fetching…', 2026, 'queued', 0, 0, 0))
          paintQueue()
          if (i === fresh.length - 1) {
            busy = false
            stats.queued += fresh.length
            toast(`Added ${fresh.length} paper${fresh.length > 1 ? 's' : ''}. The pile is now ${stats.queued} tall.`)
            setTimeout(reset, 700)
          }
        }, 420 + i * 140)
      })
    }
    function reset() {
      input.value = ''
      area.value = ''
      items = []
      queue = []
      setMode('find', false)
      document.activeElement?.blur()
      emit()
    }
    function setMode(next, focus = true) {
      mode = next
      root.dataset.mode = mode
      if (focus) (mode === 'find' ? input : area).focus()
      if (mode === 'add') { queue = parseLinks(area.value); if (area.value.trim()) paintQueue() }
      emit()
    }

    input.addEventListener('input', () => { items = input.value.trim() ? search(input.value) : []; selected = 0; if (items.length || input.value.trim()) paintFind(); emit() })
    input.addEventListener('keydown', event => {
      const down = event.key === 'ArrowDown' || (event.ctrlKey && event.key === 'j')
      const up = event.key === 'ArrowUp' || (event.ctrlKey && event.key === 'k')
      if ((down || up) && items.length) { event.preventDefault(); selected = (selected + (down ? 1 : -1) + items.length) % items.length; paintFind() }
      else if (event.key === 'Enter') { event.preventDefault(); if (items[selected]) act(items[selected]) }
      else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); input.value ? (input.value = '', items = [], emit()) : input.blur() }
      else if (event.key === 'Tab') { event.preventDefault(); area.value = input.value; input.value = ''; setMode('add') }
    })
    area.addEventListener('input', () => { queue = parseLinks(area.value); paintQueue(); emit() })
    area.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); ingest() }
      else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (area.value && !busy) { area.value = ''; queue = []; emit() } else if (!busy) { setMode('find', false); area.blur() } }
      else if (event.key === 'Tab') { event.preventDefault(); input.value = area.value.split(/\s+/)[0] || ''; area.value = ''; setMode('find'); input.dispatchEvent(new Event('input')) }
    })
    out.addEventListener('mousemove', event => { const row = event.target.closest('[data-i]'); if (row && +row.dataset.i !== selected) { selected = +row.dataset.i; paintFind() } })
    out.addEventListener('mousedown', event => { const row = event.target.closest('[data-i]'); if (row) { event.preventDefault(); act(items[+row.dataset.i]) } })
    root.addEventListener('focusout', () => setTimeout(() => { if (!state().filled && !busy && !root.contains(document.activeElement)) { if (mode === 'add') mode = 'find'; emit() } }, 0))
    root.addEventListener('focusin', emit)

    const api = { focus: m => setMode(m || 'find'), reset, get mode() { return mode } }
    active = api
    emit()
    return api
  }

  /* ---------- help, keys, chrome ---------- */
  let helpNode
  let pageRows = []
  function toggleHelp(force) {
    const show = force ?? !helpNode
    if (!show) { helpNode?.remove(); helpNode = null; return }
    if (helpNode) return
    const rows = [
      ['Go to', commands.map(c => [c.label, [c.key]])],
      ['On this page', [['Find in your pile', ['/']], ...pageRows, ['New insult', ['G']], ['Previous / next study', ['[', ']']]]],
      ['In the bar', [['Switch find ↔ add', ['Tab']], ['Add everything pasted', ['⏎']], ['Back out', ['Esc']]]],
    ]
    helpNode = document.createElement('div')
    helpNode.className = 'rx-help'
    helpNode.innerHTML = `<section class="rx-help-sheet" role="dialog" aria-modal="true" aria-label="Keys"><h2>Keys</h2><p>One key each. Nothing here needs a mouse, and keys pause while you type.</p>${rows.map(([title, list]) => `<h3>${title}</h3><dl>${list.map(([label, keys]) => `<div><dt>${label}</dt><dd>${keys.map(k => `<kbd>${k}</kbd>`).join('')}</dd></div>`).join('')}</dl>`).join('')}</section>`
    helpNode.addEventListener('mousedown', event => { if (event.target === helpNode) toggleHelp(false) })
    document.body.append(helpNode)
  }

  // Page keys merge over the shared one-key commands. Handlers return false to pass the key through.
  function keys(map = {}, rows = []) {
    pageRows = rows
    document.addEventListener('keydown', event => {
      if (helpNode) {
        if (event.key === 'Escape' || event.key === '?') { event.preventDefault(); toggleHelp(false) }
        return
      }
      const typing = ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); active?.focus('find'); return }
      if (typing || event.ctrlKey || event.metaKey || event.altKey) return
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
      const handler = map[event.key] || map[key]
      if (handler) { if (handler(event) !== false) event.preventDefault(); return }
      if (key === '/') { event.preventDefault(); active?.focus('find'); return }
      if (key === 'g') {
        event.preventDefault()
        $$('[data-greeting]').forEach(node => { node.classList.add('out'); setTimeout(() => { node.innerHTML = nextGreeting(); node.classList.remove('out') }, 170) })
        return
      }
      if (key === '[' || key === ']') {
        const here = studies.findIndex(([href]) => location.pathname.endsWith(href.replace('../v3/', '')))
        location.href = studies[(here + (key === ']' ? 1 : -1) + studies.length) % studies.length][0]
        return
      }
      const cmd = commands.find(c => c.key.toLowerCase() === key)
      if (cmd) { event.preventDefault(); cmd.run() }
    })
    // Review aid: ?keys=a,j replays keys and ?q=text types into the bar on load.
    const params = new URLSearchParams(location.search)
    setTimeout(() => {
      params.get('keys')?.split(',').forEach(k => document.dispatchEvent(new KeyboardEvent('keydown', { key: k })))
      const q = params.get('q')
      if (q && active) { active.focus('find'); const input = $('.cmp-input'); input.value = q; input.dispatchEvent(new Event('input')) }
    }, 200)
  }

  function chrome(active) {
    const top = document.createElement('div')
    top.className = 'rx-top'
    top.innerHTML = `<a class="rx-brand" href="../index.html">ReadXiv<span>.</span></a><nav class="rx-studies" aria-label="Studies">${studies.map(([href, name, n]) => `<a href="${href}" ${href === active ? 'aria-current="page"' : ''} title="${name}">${n}</a>`).join('')}<span class="rx-study-name">${studies.find(([href]) => href === active)?.[1] || ''}</span></nav>`
    document.body.prepend(top)
    const commandsNode = document.createElement('p')
    commandsNode.className = 'rx-commands'
    commandsNode.setAttribute('aria-label', 'Commands')
    commandsNode.innerHTML = commands.map(c => `<span data-cmd="${c.key}"><kbd>${c.key}</kbd>${c.short}</span>`).join('')
    document.body.append(commandsNode)
    document.addEventListener('keydown', event => {
      if (['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName) || event.ctrlKey || event.metaKey) return
      const node = $(`[data-cmd="${event.key.toUpperCase()}"]`, commandsNode) || (event.key === '?' && $('[data-cmd="?"]', commandsNode))
      if (!node) return
      node.classList.remove('hit')
      void node.offsetWidth
      node.classList.add('hit')
    })
  }

  /* ---------- scenes: full-viewport sections, ↓/↑ to move ---------- */
  function scenes({ onChange = () => {} } = {}) {
    const list = $$('[data-scene]')
    let index = 0
    // Review aid: ?scene=n renders only that scene (headless screenshots cannot scroll-snap).
    const only = new URLSearchParams(location.search).get('scene')
    if (only !== null) {
      list.forEach((node, i) => { node.hidden = i !== +only })
      document.body.classList.toggle('docked', +only > 0)
      document.documentElement.classList.remove('snap')
      requestAnimationFrame(() => { list.forEach((node, i) => node.classList.toggle('on', i === +only)); onChange(+only) })
      return { go: () => {}, get index() { return +only }, get count() { return list.length } }
    }
    const sync = () => {
      const next = Math.round(scrollY / innerHeight)
      if (next !== index) { index = next; onChange(index) }
      $$('[data-rail]').forEach(node => node.setAttribute('aria-current', String(+node.dataset.rail === index)))
    }
    addEventListener('scroll', sync, { passive: true })
    sync()
    onChange(0)
    return {
      go: i => list[Math.max(0, Math.min(i, list.length - 1))].scrollIntoView({ behavior: 'smooth' }),
      get index() { return index },
      get count() { return list.length },
    }
  }

  // The bar tracks a slot under the greeting, then glides into a top dock once you scroll past it.
  function dock(node, slot, threshold = 0.3) {
    let docked = null
    let glide
    const only = +new URLSearchParams(location.search).get('scene')
    const sync = () => {
      if (only) { document.body.classList.add('docked'); node.style.top = '12px'; return }
      const next = scrollY > innerHeight * threshold
      if (docked !== null && next !== docked) {
        document.body.classList.add('gliding')
        clearTimeout(glide)
        glide = setTimeout(() => document.body.classList.remove('gliding'), 560)
      }
      docked = next
      document.body.classList.toggle('docked', docked)
      node.style.top = docked ? '12px' : `${slot.getBoundingClientRect().top}px`
    }
    addEventListener('scroll', sync, { passive: true })
    addEventListener('resize', sync)
    requestAnimationFrame(sync)
    document.fonts?.ready.then(sync)
  }

  /* ---------- small charts ---------- */
  // Smoothed area chart (Catmull-Rom → Bézier) so the history reads as a calm contour, not spikes.
  function chart(svg, { height = 60, width = 300, pad = 4 } = {}) {
    const max = Math.max(...views)
    const step = width / (views.length - 1)
    const pts = views.map((v, i) => [i * step, height - pad - (v / max) * (height - pad * 2)])
    let line = `M${pts[0][0]} ${pts[0][1].toFixed(1)}`
    for (let i = 0; i < pts.length - 1; i++) {
      const [p0, p1, p2, p3] = [pts[i - 1] || pts[i], pts[i], pts[i + 1], pts[i + 2] || pts[i + 1]]
      const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6]
      const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6]
      line += `C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`
    }
    const id = `f${Math.random().toString(36).slice(2, 7)}`
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`)
    svg.setAttribute('preserveAspectRatio', 'none')
    svg.innerHTML = `<defs><linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".12"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs><path d="${line}L${width} ${height}L0 ${height}Z" fill="url(#${id})"/><path class="line" d="${line}"/>`
    return pts
  }
  function split(node) {
    const parts = [['reading', stats.reading], ['writing', stats.writing], ['done', stats.done], ['queued', stats.queued]]
    node.innerHTML = parts.map(([key, n]) => `<i class="s-${key}" style="flex:${n}" title="${key}: ${n}"></i>`).join('')
  }

  return { dock, current, important, desk, library, stats, commands, greeting, nextGreeting, dateline, esc, $, $$, ago, pct, where, toast, open, upload, composer, keys, chrome, scenes, chart, split, toggleHelp }
})()
