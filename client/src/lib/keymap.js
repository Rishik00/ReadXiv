// Every keyboard shortcut, grouped by where it works. Handlers match keys through isKey() and the Help
// page renders this list, so a binding can't be documented without existing (or the other way round).
// `doc: true` marks bindings owned by a third-party component (pdf.js viewer, notes editor) that we only describe.

export const KEYMAP = {
  global: {
    title: 'Everywhere',
    bindings: {
      library: { keys: ['l'], label: 'Open Library (inside Library, l moves focus right)' },
      back: { keys: ['Escape'], label: 'Close what’s open, or go back one page' },
    },
  },
  home: {
    title: 'Home',
    bindings: {
      find: { keys: ['/'], label: 'Find: search your library, or filter with status:, notes:, collection:' },
      complete: { keys: ['Tab'], label: 'In Find: complete a filter, otherwise switch to Add' },
      add: { keys: ['a'], label: 'Add: paste arXiv IDs, arXiv links, or PDF links. Enter adds, Ctrl+Enter adds and opens the Reader' },
      upload: { keys: ['u'], label: 'Upload PDFs' },
      collections: { keys: ['c'], label: 'Open Collections' },
      help: { keys: ['?'], label: 'Open Help' },
      settings: { keys: ['s'], label: 'Open Settings' },
      resume: { keys: ['r'], label: 'Resume the paper you are reading' },
      wheelNext: { keys: ['j'], label: 'Turn the Important papers wheel forward' },
      wheelPrev: { keys: ['k'], label: 'Turn the Important papers wheel back' },
      open: { keys: ['Enter'], label: 'Open the paper in the wheel’s lens' },
      sceneNext: { keys: ['ArrowDown', 'PageDown'], label: 'Next section: Find → desk → numbers' },
      scenePrev: { keys: ['ArrowUp', 'PageUp'], label: 'Previous section' },
      hints: { keys: ['Ctrl+/'], label: 'Show or hide the key hints' },
    },
    note: 'Backup has no key: type “backup” in Find.',
  },
  paper: {
    title: 'Selected paper (Library and Reader)',
    bindings: {
      status: { keys: ['s'], label: 'Next status: queued → reading → writing → done' },
      important: { keys: ['*'], label: 'Star or unstar. A star is a tab: it takes the next free number' },
      collection: { keys: ['x'], label: 'Add to or remove from collections' },
      copyLink: { keys: ['c'], label: 'Copy the paper link' },
    },
  },
  library: {
    title: 'Library',
    bindings: {
      search: { keys: ['/'], label: 'Focus the search box' },
      down: { keys: ['j', 'ArrowDown'], label: 'Next paper (in details: scroll down; in actions: next action)' },
      up: { keys: ['k', 'ArrowUp'], label: 'Previous paper (in details: scroll up; in actions: previous action)' },
      panelLeft: { keys: ['h'], label: 'Move focus left: actions → details → results' },
      panelRight: { keys: ['l'], label: 'Move focus right: results → details → actions' },
      open: { keys: ['Enter', 'o'], label: 'Open the selected paper (in actions: run the highlighted action)' },
      actions: { keys: ['Tab'], label: 'Show or hide the actions rail' },
      browser: { keys: ['b'], label: 'Open in your browser' },
      notes: { keys: ['n'], label: 'Open the published notes' },
      preview: { keys: ['p'], label: 'Preview notes (actions rail open)' },
      schedule: { keys: ['d'], label: 'Schedule in Todoist' },
      offline: { keys: ['f'], label: 'Keep available offline' },
      reproduce: { keys: ['r'], label: 'Reproduce: send to Notion Reproduction Letters (press again to turn off; the Notion row stays)' },
      edit: { keys: ['e'], label: 'Edit title, authors, abstract' },
      metadata: { keys: ['m'], label: 'Fetch missing metadata' },
      delete: { keys: ['Shift+Delete'], label: 'Delete the paper (asks first)' },
      slot: {
        keys: ['Ctrl+1', 'Ctrl+2', 'Ctrl+3', 'Ctrl+4', 'Ctrl+5', 'Ctrl+6', 'Ctrl+7', 'Ctrl+8', 'Ctrl+9'],
        display: 'Ctrl+1 … Ctrl+9',
        label: 'Put the paper in tab 1–9 and star it (press again to take it out and unstar)',
      },
      prevPage: { keys: ['[', 'ArrowLeft'], label: 'Previous page of results' },
      nextPage: { keys: [']', 'ArrowRight'], label: 'Next page of results' },
    },
  },
  reader: {
    title: 'Reader',
    bindings: {
      pdf: { keys: ['1'], label: 'PDF only' },
      split: { keys: ['2'], label: 'PDF and notes side by side' },
      notes: { keys: ['3'], label: 'Notes only' },
      jump: { keys: ['t'], label: 'Jump to a page' },
      dark: { keys: ['d'], label: 'PDF dark mode' },
      toolbar: { keys: ['h'], label: 'Hide or show the reader toolbar' },
      // F11 also toggles focus mode in the desktop app; Electron catches it and calls the Reader directly.
      focusMode: { keys: ['f'], display: 'f / F11', label: 'Focus mode: only the page, full screen (Esc leaves)' },
      focus: { keys: ['Ctrl+Shift+M'], label: 'Move the cursor between the PDF and your notes' },
      select: { keys: ['v'], label: 'Highlight with the keyboard (keys below)' },
      tabs: { keys: ['g'], label: 'Show your tabs (g then 1–9 jumps straight to one)' },
      slot: {
        keys: ['Ctrl+1', 'Ctrl+2', 'Ctrl+3', 'Ctrl+4', 'Ctrl+5', 'Ctrl+6', 'Ctrl+7', 'Ctrl+8', 'Ctrl+9'],
        display: 'Ctrl+1 … Ctrl+9',
        label: 'Switch to tab 1–9 (fill tabs from the Library with the same keys)',
      },
      scroll: { keys: ['j', 'k'], label: 'Scroll the PDF (or ↓ / ↑)', doc: true },
      turn: { keys: ['ArrowLeft', 'ArrowRight'], label: 'Previous / next page', doc: true },
      zoom: { keys: ['+', '-', 'Ctrl+0'], label: 'Zoom in / out / reset', doc: true },
      end: { keys: ['Shift+G'], label: 'Last page', doc: true },
    },
  },
  tabs: {
    title: 'Tabs (after g)',
    bindings: {
      jump: { keys: ['1', '2', '3', '4', '5', '6', '7', '8', '9'], display: '1 … 9', label: 'Open that tab' },
      close: { keys: ['Escape'], display: 'Esc / g', label: 'Close the tabs' },
    },
  },
  textCursor: {
    title: 'Highlighting with the keyboard (after v)',
    bindings: {
      word: { keys: ['h', 'l', 'ArrowLeft', 'ArrowRight'], display: 'h / l', label: 'Previous / next word' },
      line: { keys: ['k', 'j', 'ArrowUp', 'ArrowDown'], display: 'k / j', label: 'Line up / down' },
      lineEdge: { keys: ['0', '$'], display: '0 / $', label: 'Start / end of the line' },
      anchor: { keys: ['v'], label: 'Start selecting here (press again to drop the start)' },
      highlight: { keys: ['Enter'], label: 'Highlight the selection: pick a colour, add a note, Ctrl+Enter saves it to the PDF and your notes' },
      cancel: { keys: ['Escape'], label: 'Stop without highlighting' },
    },
  },
  notes: {
    title: 'Notes editor',
    bindings: {
      h1: { keys: ['Ctrl+Shift+1'], label: 'Heading 1' },
      h2: { keys: ['Ctrl+Shift+2'], label: 'Heading 2' },
      list: { keys: ['Ctrl+Shift+L'], label: 'List item' },
      code: { keys: ['Ctrl+Shift+K'], label: 'Inline code' },
    },
  },
  collections: {
    title: 'Collections',
    bindings: {
      down: { keys: ['j', 'ArrowDown'], label: 'Select the next collection' },
      up: { keys: ['k', 'ArrowUp'], label: 'Select the previous collection' },
      open: { keys: ['Enter'], label: 'Open the collection in Library' },
      add: { keys: ['a'], label: 'Add papers to the collection' },
      hide: { keys: ['h'], label: 'Hide or show its papers in Library' },
      edit: { keys: ['e'], label: 'Rename or recolor the collection' },
      delete: { keys: ['Shift+Delete'], label: 'Delete the collection (asks first; papers stay in Library)' },
    },
  },
}

function parse(spec) {
  const parts = spec.split('+')
  const key = parts.pop()
  return { key, ctrl: parts.includes('Ctrl'), shift: parts.includes('Shift'), alt: parts.includes('Alt') }
}

// Bare single characters ignore Shift unless the spec asks for it, so "*" and "?" match however they're
// typed. Named keys and Ctrl/Alt chords match Shift exactly, so Ctrl+1 and Ctrl+Shift+1 stay distinct.
function matchesSpec(event, spec) {
  const want = parse(spec)
  if (Boolean(event.ctrlKey || event.metaKey) !== want.ctrl || event.altKey !== want.alt) return false
  if (want.key.length > 1) return event.key === want.key && event.shiftKey === want.shift
  if ((want.ctrl || want.alt) && event.shiftKey !== want.shift) return false
  if (want.shift && !event.shiftKey) return false
  // With Shift held, digits arrive as symbols ("!" for 1), so fall back to the physical key.
  if (/^\d$/.test(want.key) && event.code === `Digit${want.key}`) return true
  return event.key.toLowerCase() === want.key.toLowerCase()
}

export function isKey(event, section, id) {
  const binding = KEYMAP[section]?.bindings[id]
  if (!binding) throw new Error(`Unknown key binding ${section}.${id}`)
  return binding.keys.some((spec) => matchesSpec(event, spec))
}

/** Which of a binding's keys was pressed (e.g. 2 for Ctrl+3 on the slot binding), or -1. */
export function keyIndex(event, section, id) {
  return KEYMAP[section].bindings[id].keys.findIndex((spec) => matchesSpec(event, spec))
}

export const keyLabel = (section, id) => KEYMAP[section].bindings[id].keys[0]

const KEY_NAMES = { Escape: 'Esc', ArrowDown: '↓', ArrowUp: '↑', ArrowLeft: '←', ArrowRight: '→', Delete: 'Del', PageDown: 'PgDn', PageUp: 'PgUp' }
export const displayKey = (spec) => spec.split('+').map((part) => KEY_NAMES[part] || part).join('+')

export function isTypingTarget(target = document.activeElement) {
  const tag = target?.tagName?.toLowerCase()
  return tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(target?.isContentEditable)
}
