// A word-by-word cursor over pdf.js text layers, used to highlight with the keyboard (v in the Reader).
// pdf.js only builds text layers for pages near the viewport, so the word list covers those pages and is
// rebuilt when the set of layers changes (scrolling renders new pages, zoom re-renders old ones).

// Every word on the rendered pages, in the PDF's reading order (DOM order of the text layer).
// Each word: { node, start, end, page, left, top, height, line }. Positions are relative to the page box,
// so they stay valid while you scroll. `line` numbers runs of words that sit on the same visual line.
export function collectWords(viewerElement) {
  const words = []
  for (const layer of textLayersOf(viewerElement)) {
    const pageElement = layer.closest('.page[data-page-number]')
    const page = Number(pageElement.dataset.pageNumber)
    const pageBox = pageElement.getBoundingClientRect()
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const match of node.textContent.matchAll(/\S+/g)) {
        const start = match.index
        const end = start + match[0].length
        const box = rangeFor({ node, start, end }).getBoundingClientRect()
        if (!box.width || !box.height) continue
        words.push({ node, start, end, page, left: box.left - pageBox.left, top: box.top - pageBox.top, height: box.height })
      }
    }
  }

  // Line grouping: a new line starts on a new page or when the vertical centre jumps by more than ~half
  // a line. Superscripts (citations, footnote marks) move less than that, so they stay on their line.
  let line = -1
  words.forEach((word, index) => {
    const previous = words[index - 1]
    const centreGap = previous ? Math.abs((word.top + word.height / 2) - (previous.top + previous.height / 2)) : Infinity
    if (!previous || previous.page !== word.page || centreGap > Math.max(word.height, previous.height) * 0.6) line += 1
    word.line = line
  })
  return words
}

// A cheap fingerprint of the rendered text layers; when it changes, collectWords must run again.
export function textLayerSignature(viewerElement) {
  return textLayersOf(viewerElement).map((layer) => layer.childNodes.length)
}

export function sameSignature(a, b) {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

// After a rebuild, find the word the cursor was on: the same text node if it survived, otherwise the
// nearest word on the same page (zoom replaces the nodes but keeps the page-relative layout roughly).
export function relocateWord(words, previous) {
  if (!previous) return -1
  const same = words.findIndex((word) => word.node === previous.node && word.start === previous.start)
  if (same >= 0) return same
  let best = -1
  let bestDistance = Infinity
  words.forEach((word, index) => {
    if (word.page !== previous.page) return
    const distance = Math.hypot(word.left - previous.left, word.top - previous.top)
    if (distance < bestDistance) { best = index; bestDistance = distance }
  })
  return best
}

// The first word whose line is inside the scroll area, so v starts where you're looking.
export function firstVisibleWord(words, scrollElement) {
  const box = scrollElement.getBoundingClientRect()
  const index = words.findIndex((word) => {
    const rect = rangeFor(word).getBoundingClientRect()
    return rect.top >= box.top && rect.bottom <= box.bottom
  })
  return index >= 0 ? index : 0
}

// Up/down one line, landing on the word closest to goalX (kept across repeated j/k, like a text editor).
export function wordOnNearbyLine(words, index, delta, goalX) {
  const targetLine = words[index].line + delta
  let best = index
  let bestDistance = Infinity
  for (let i = 0; i < words.length; i += 1) {
    if (words[i].line !== targetLine) continue
    const distance = Math.abs(words[i].left - goalX)
    if (distance < bestDistance) { best = i; bestDistance = distance }
  }
  return best
}

// First (edge = -1) or last (edge = 1) word on the cursor's line.
export function lineEdgeWord(words, index, edge) {
  let i = index
  while (words[i + edge] && words[i + edge].line === words[index].line) i += edge
  return i
}

// A DOM range covering one word, or from one word to another (either order).
export function rangeFor(from, to = from) {
  const [first, last] = comesBefore(to, from) ? [to, from] : [from, to]
  const range = document.createRange()
  range.setStart(first.node, first.start)
  range.setEnd(last.node, last.end)
  return range
}

function comesBefore(a, b) {
  if (a.node === b.node) return a.start < b.start
  return Boolean(a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING)
}

function textLayersOf(viewerElement) {
  return Array.from(viewerElement?.querySelectorAll('.page[data-page-number] .textLayer') || [])
}
