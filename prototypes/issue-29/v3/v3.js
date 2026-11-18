// Shared core for the v3 Home studies: sample data, search, the bar, keys, toast, help.
// Sample data only. Nothing here touches the real library.
window.RX = (() => {
  const library = [
    { id: '2608.08423', title: 'Attention Drift: What Autoregressive Speculative Decoding Models Learn', short: 'Attention Drift', authors: 'Doğaç Eldenk, Payal Mohapatra, Yigitcan Comlek', year: 2026, status: 'reading', page: 13, pages: 19, ago: '2h ago' },
    { id: '2507.11820', title: 'Toward Explainable Offline Reinforcement Learning', short: 'Explainable Offline RL', authors: 'Mira Okafor, Daniel Reyes', year: 2025, status: 'reading', page: 4, pages: 22, ago: '7d ago', star: true },
    { id: '2301.13196', title: 'Looped Transformers as Programmable Computers', short: 'Looped Transformers', authors: 'Angeliki Giannou, Shashank Rajput, et al.', year: 2023, status: 'queued', page: 0, pages: 31, ago: '10d ago', star: true },
    { id: '2502.04567', title: 'PrunePath: Towards High Efficiency Inference', short: 'PrunePath', authors: 'Jun Park, Lena Weiss', year: 2025, status: 'queued', page: 0, pages: 14, ago: '13d ago', star: true },
    { id: '2505.09921', title: 'SlimQwen: Exploring the Limits of Structured Pruning', short: 'SlimQwen', authors: 'Wei Chen, Aarav Mehta', year: 2025, status: 'reading', page: 9, pages: 26, ago: '37d ago', star: true },
    { id: '2005.01643', title: 'Offline Reinforcement Learning: Tutorial, Review, and Perspectives', short: 'Offline RL tutorial', authors: 'Sergey Levine, Aviral Kumar, George Tucker, Justin Fu', year: 2020, status: 'queued', page: 0, pages: 43, ago: '37d ago', star: true },
    { id: '1706.03762', title: 'Attention Is All You Need', authors: 'Ashish Vaswani, Noam Shazeer, et al.', year: 2017, status: 'done', page: 15, pages: 15, ago: '2mo ago' },
    { id: '2211.17192', title: 'Fast Inference from Transformers via Speculative Decoding', authors: 'Yaniv Leviathan, Matan Kalman, Yossi Matias', year: 2022, status: 'done', page: 12, pages: 12, ago: '3w ago' },
    { id: '2312.00752', title: 'Mamba: Linear-Time Sequence Modeling with Selective State Spaces', authors: 'Albert Gu, Tri Dao', year: 2023, status: 'queued', page: 0, pages: 36, ago: '5w ago' },
    { id: '2205.14135', title: 'FlashAttention: Fast and Memory-Efficient Exact Attention', authors: 'Tri Dao, Daniel Y. Fu, et al.', year: 2022, status: 'done', page: 34, pages: 34, ago: '4mo ago' },
    { id: '2203.15556', title: 'Training Compute-Optimal Large Language Models', authors: 'Jordan Hoffmann, Sebastian Borgeaud, et al.', year: 2022, status: 'queued', page: 0, pages: 36, ago: '6w ago' },
    { id: '2001.08361', title: 'Scaling Laws for Neural Language Models', authors: 'Jared Kaplan, Sam McCandlish, et al.', year: 2020, status: 'done', page: 30, pages: 30, ago: '5mo ago' },
  ]
  const current = library[0]
  const desk = [current, ...library.filter(p => p.star)]
  const stats = {
    hours: 28.4, week: 3.2, streak: 6, best: 12, active: 42,
    reading: 7, done: 31, queued: 64,
    days: [0, 1, 1, 0, 2, 3, 1, 0, 0, 2, 4, 3, 1, 1, 0, 2, 5, 3, 2, 0, 1, 3, 2, 4, 6, 3, 2, 3, 4, 3],
  }
  const greetings = [
    'Another day, another paper to the <em>pile.</em>',
    'Your unread pile called. It’s <em>thriving.</em>',
    'One more PDF. As a <em>treat.</em>',
    'You’re not going to read this one either, but <em>sure.</em>',
    'Sure, add it. Future you can handle the <em>consequences.</em>',
    'Bold of you to add another one when your last paper is still at <em>page 2.</em>',
    'Add it now, panic about the <em>related work</em> later.',
    'Today’s plan: skim boldly, understand <em>eventually.</em>',
  ]
  const studies = [['01-seam', 'Seam'], ['03-stage', 'Stage']]

  const esc = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
  const $ = (selector, root = document) => root.querySelector(selector)
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)]
  const dateline = () => new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
  let greetingIndex = Math.floor(Math.random() * greetings.length)
  const greeting = () => greetings[greetingIndex]
  const nextGreeting = () => greetings[greetingIndex = (greetingIndex + 1) % greetings.length]

  function arxivId(query) {
    const text = query.trim()
    if (!text || /\s/.test(text)) return null
    const match = text.match(/^(?:https?:\/\/)?(?:www\.)?arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5})(?:v\d+)?(?:\.pdf)?\/?$/i) || text.match(/^(\d{4}\.\d{4,5})(?:v\d+)?$/)
    return match ? match[1] : null
  }

  // Modeless search: a pasted arXiv link means add, anything else searches. status:reading|done|queued filters.
  function search(query) {
    const id = arxivId(query)
    if (id) {
      const have = library.find(paper => paper.id === id)
      return have ? [{ kind: 'open', paper: have, note: 'Already in the pile. Of course it is.' }] : [{ kind: 'add', id }]
    }
    let status = null
    const words = []
    query.toLowerCase().split(/\s+/).filter(Boolean).forEach(token => {
      const match = token.match(/^status:(\w*)/)
      if (match) status = match[1]
      else words.push(token)
    })
    return library
      .filter(paper => (!status || paper.status.startsWith(status)) && words.every(word => `${paper.title} ${paper.authors} ${paper.id}`.toLowerCase().includes(word)))
      .slice(0, 6)
      .map(paper => ({ kind: 'open', paper }))
  }

  function meta(paper) {
    const where = paper.status === 'reading' ? `p. ${paper.page}/${paper.pages}` : paper.status
    return `${paper.id} · ${paper.year} · ${where}`
  }

  function resultsHTML(items, selected, query) {
    if (!items.length) {
      return `<p class="rx-empty">Nothing in the pile matches <b>“${esc(query)}”</b>. Paste an arXiv link and it can join the others.</p>`
    }
    return items.map((item, index) => item.kind === 'add'
      ? `<div class="rx-row" role="option" data-i="${index}" aria-selected="${index === selected}"><span class="rx-row-mark">+</span><span class="rx-row-copy"><strong>Add arXiv ${esc(item.id)}</strong><small>Fetch metadata, then the PDF</small></span><span class="rx-row-act">⏎ add</span></div>`
      : `<div class="rx-row" role="option" data-i="${index}" aria-selected="${index === selected}"><span class="rx-row-mark">↗</span><span class="rx-row-copy"><strong>${esc(item.paper.title)}</strong><small>${esc(item.note || meta(item.paper))}</small></span><span class="rx-row-act">⏎ open</span></div>`
    ).join('')
  }

  let toastTimer
  function toast(message) {
    let node = $('.rx-toast')
    if (!node) {
      node = document.createElement('div')
      node.className = 'rx-toast'
      node.setAttribute('role', 'status')
      document.body.append(node)
    }
    node.textContent = message
    requestAnimationFrame(() => node.classList.add('on'))
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => node.classList.remove('on'), 2600)
  }

  const open = paper => toast(paper.status === 'reading' ? `Opening “${paper.short || paper.title}” at page ${paper.page}` : `Opening “${paper.short || paper.title}”`)
  const add = id => toast(`Added ${id}. It joins ${stats.queued} others you’ll get to eventually.`)
  const act = item => item.kind === 'add' ? add(item.id) : open(item.paper)

  // Wires an <input> to a results container. Hooks let each study decide how results enter the page.
  function bar({ input, results, onQuery = () => {}, onClear = () => {} }) {
    let items = []
    let selected = 0
    const paint = () => {
      results.innerHTML = resultsHTML(items, selected, input.value.trim())
      $('[aria-selected="true"]', results)?.scrollIntoView({ block: 'nearest' })
    }
    const clear = () => {
      input.value = ''
      items = []
      results.innerHTML = ''
      onClear()
    }
    input.addEventListener('input', () => {
      const query = input.value.trim()
      if (!query) return clear()
      items = search(query)
      selected = 0
      paint()
      onQuery(query, items)
    })
    input.addEventListener('keydown', event => {
      const down = event.key === 'ArrowDown' || (event.ctrlKey && event.key === 'j')
      const up = event.key === 'ArrowUp' || (event.ctrlKey && event.key === 'k')
      if ((down || up) && items.length) {
        event.preventDefault()
        selected = (selected + (down ? 1 : -1) + items.length) % items.length
        paint()
      } else if (event.key === 'Enter') {
        event.preventDefault()
        if (items[selected]) {
          act(items[selected])
          clear()
          input.blur()
        }
      } else if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (input.value) clear()
        else input.blur()
      }
    })
    results.addEventListener('mousemove', event => {
      const row = event.target.closest('[data-i]')
      if (row && Number(row.dataset.i) !== selected) { selected = Number(row.dataset.i); paint() }
    })
    results.addEventListener('mousedown', event => {
      const row = event.target.closest('[data-i]')
      if (!row) return
      event.preventDefault()
      act(items[Number(row.dataset.i)])
      clear()
      input.blur()
    })
    input.addEventListener('blur', () => { if (!input.value) onClear() })
    return { clear, focus: () => input.focus(), get active() { return Boolean(input.value.trim()) } }
  }

  let helpNode
  let helpRows = []
  function help(rows) { helpRows = rows }
  function toggleHelp(force) {
    const show = force ?? !helpNode
    if (!show) { helpNode?.remove(); helpNode = null; return }
    if (helpNode) return
    helpNode = document.createElement('div')
    helpNode.className = 'rx-help'
    helpNode.innerHTML = `<section class="rx-help-sheet" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts"><h2>Keys</h2><p>Nothing here needs a mouse. Shortcuts pause while you type.</p><dl>${helpRows.map(([label, keys]) => `<div><dt>${label}</dt><dd>${keys.map(key => `<kbd>${key}</kbd>`).join('')}</dd></div>`).join('')}</dl></section>`
    helpNode.addEventListener('mousedown', event => { if (event.target === helpNode) toggleHelp(false) })
    document.body.append(helpNode)
  }

  // Global keys. Map entries receive the event; return false to let the browser keep the key.
  function keys(map) {
    document.addEventListener('keydown', event => {
      if (helpNode) {
        if (event.key === 'Escape' || event.key === '?') { event.preventDefault(); toggleHelp(false) }
        return
      }
      const typing = ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        map['/']?.(event)
        return
      }
      if (typing || event.ctrlKey || event.metaKey || event.altKey) return
      if (event.key === '?') { event.preventDefault(); toggleHelp(true); return }
      if (event.key === '[' || event.key === ']') {
        const here = studies.findIndex(([slug]) => location.pathname.endsWith(`${slug}.html`))
        const next = studies[(here + (event.key === ']' ? 1 : -1) + studies.length) % studies.length]
        location.href = `${next[0]}.html`
        return
      }
      const handler = map[event.key] || map[event.key.toLowerCase()]
      if (handler && handler(event) !== false) event.preventDefault()
    })
    // Review aid: ?keys=t,j replays keys, ?q=text types into the bar, so a URL can capture a state.
    const params = new URLSearchParams(location.search)
    setTimeout(() => {
      params.get('keys')?.split(',').forEach(key => document.dispatchEvent(new KeyboardEvent('keydown', { key })))
      const query = params.get('q')
      const input = $('[data-input]')
      if (query && input) {
        input.focus()
        input.value = query
        input.dispatchEvent(new Event('input'))
      }
    }, 200)
  }

  function chrome(active) {
    const top = document.createElement('div')
    top.className = 'rx-top'
    top.innerHTML = `<a class="rx-brand" href="../index.html">ReadXiv<span>.</span></a><nav class="rx-studies" aria-label="Studies">${studies.map(([slug, name]) => `<a href="${slug}.html" ${slug === active ? 'aria-current="page"' : ''} title="${name}">${slug.slice(0, 2)}</a>`).join('')}<a href="../v4/01-wheel.html">v4 →</a><span class="rx-study-name">${studies.find(([slug]) => slug === active)?.[1]} <kbd>[</kbd><kbd>]</kbd></span></nav>`
    document.body.prepend(top)
  }

  function upload() {
    let input = $('#rx-file')
    if (!input) {
      input = Object.assign(document.createElement('input'), { type: 'file', id: 'rx-file', accept: '.pdf,application/pdf', hidden: true })
      input.addEventListener('change', () => {
        if (input.files?.[0]) toast(`“${input.files[0].name}” is on the pile. Congratulations, probably.`)
        input.value = ''
      })
      document.body.append(input)
    }
    input.click()
  }

  // Area chart for the 30-day reading history, drawn into an <svg viewBox="0 0 300 60">.
  function chart(svg, height = 60) {
    const max = Math.max(...stats.days)
    const step = 300 / (stats.days.length - 1)
    const points = stats.days.map((value, index) => [index * step, height - 4 - (value / max) * (height - 10)])
    const line = points.map(([x, y], index) => `${index ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('')
    svg.setAttribute('viewBox', `0 0 300 ${height}`)
    svg.setAttribute('preserveAspectRatio', 'none')
    svg.innerHTML = `<defs><linearGradient id="rxfade" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".16"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs><path class="area" d="${line}L300 ${height}L0 ${height}Z"/><path class="line" d="${line}"/>`
  }

  function split(node) {
    const total = stats.reading + stats.done + stats.queued
    node.innerHTML = [stats.reading, stats.done, stats.queued].map(value => `<i style="flex:${value / total}"></i>`).join('')
  }

  return { library, current, desk, stats, greeting, nextGreeting, dateline, esc, $, $$, search, bar, keys, help, toggleHelp, chrome, toast, open, add, upload, chart, split }
})()
