// Reader memory. The Reader remounts for every paper, so anything that should outlive it is kept here.
//   - lastPages: the page you were on, for this app session (newer than the server's current_page).
//   - layout: PDF/notes view, split width and PDF dark mode. One layout for the whole app, saved to
//     localStorage, so every paper opens the way you last left the Reader, even after a restart.
//   - paper memory: zoom and exact scroll position per paper, saved to localStorage. This is per device
//     on purpose: the iPad and the desktop want different zoom levels.

import { registerPendingSave } from './pendingSaves'

const lastPages = new Map() // paperId -> last page seen in this session

/** Newer than the paper's stored current_page, which can lag behind by a save or a refetch. */
export const lastPageFor = (paperId) => lastPages.get(paperId)
export const rememberPage = (paperId, page) => {
  if (paperId && page) lastPages.set(paperId, page)
}

function readJson(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null')
    return value && typeof value === 'object' ? value : fallback
  } catch {
    return fallback
  }
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Storage full or unavailable: memory is a convenience, never an error.
  }
}

/* ---------- layout: { view, leftWidth, pdfDarkMode } ---------- */

const LAYOUT_KEY = 'readxiv-reader-layout-v1'
let layout = readJson(LAYOUT_KEY, null)

/** The layout you last left the Reader in, or null the very first time. */
export const rememberedLayout = () => layout
export const rememberLayout = (next) => {
  layout = { ...layout, ...next }
  writeJson(LAYOUT_KEY, layout)
}

/* ---------- per-paper memory: { zoom, location: { pageNumber, top, left }, at } ---------- */

const PAPERS_KEY = 'readxiv-reader-papers-v1'
const MAX_PAPERS = 500 // oldest entries are dropped past this, so storage stays small
let papers = readJson(PAPERS_KEY, {})
let saveTimer = null

function writePapersNow() {
  clearTimeout(saveTimer)
  saveTimer = null
  const ids = Object.keys(papers)
  if (ids.length > MAX_PAPERS) {
    ids
      .sort((a, b) => (papers[a].at || 0) - (papers[b].at || 0))
      .slice(0, ids.length - MAX_PAPERS)
      .forEach((id) => { delete papers[id] })
  }
  writeJson(PAPERS_KEY, papers)
}

function savePapersSoon() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(writePapersNow, 400)
}

// Closing or reloading the app writes a pending save right away (see lib/pendingSaves.js).
registerPendingSave(async () => {
  if (saveTimer) writePapersNow()
})

/** What we remember about one paper on this device: { zoom?, location? }, or {} for a new paper. */
export const paperMemory = (paperId) => (paperId && papers[paperId]) || {}

/**
 * Update one paper's memory. Pass zoom: null to forget the zoom (back to the default zoom setting).
 * location is pdf.js's view position: page number plus top/left in PDF units, so it survives zoom changes.
 */
export const rememberPaper = (paperId, next) => {
  if (!paperId) return
  const merged = { ...papers[paperId], ...next, at: Date.now() }
  if (merged.zoom == null) delete merged.zoom
  papers = { ...papers, [paperId]: merged }
  savePapersSoon()
}

/* ---------- focus mode: only the page, full screen ---------- */
// Kept here (not in the Reader) so it survives a slot switch, which remounts the Reader for the next paper.
// App turns it off when you leave the Reader. The <html data-reading-focus> attribute lets CSS hide the
// window chrome while it's on.
let readingFocus = false

export const readingFocusActive = () => readingFocus

export function setReadingFocus(on) {
  readingFocus = Boolean(on)
  document.documentElement.toggleAttribute('data-reading-focus', readingFocus)
  if (window.electron?.windowControls?.setFullScreen) {
    window.electron.windowControls.setFullScreen(readingFocus)
  } else if (readingFocus) {
    document.documentElement.requestFullscreen?.().catch(() => {})
  } else if (document.fullscreenElement) {
    document.exitFullscreen?.().catch(() => {})
  }
}

const TOOLBAR_HIDDEN_KEY = 'readxiv-reader-toolbar-hidden'
export const readerToolbarHidden = () => localStorage.getItem(TOOLBAR_HIDDEN_KEY) === '1'
export const setReaderToolbarHidden = (hidden) => localStorage.setItem(TOOLBAR_HIDDEN_KEY, hidden ? '1' : '0')
