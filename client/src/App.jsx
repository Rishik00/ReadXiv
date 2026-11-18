// Review: Lets rename anything from papyrus to readxiv
// Review: always separate local imports from react imports with a comment. 
// Review: bruh, there are barely any comments in this entire 600+ line file. Please lets have comments. 
// Question: Is this file clean? I hardly think so. it looks like I wrote it and I am a beginner JS programmer. This looks....like garbage, is this how all JS code is? 

import { Suspense, lazy, useEffect, useState, useCallback, useRef } from 'react'
import axios from 'axios'
import Home from './pages/Home'
import { notificationsSupported, showNotification } from './lib/notifications'
import { isKey, isTypingTarget } from './lib/keymap'
import { IS_IPAD } from './lib/device'
import IpadNav from './components/IpadNav'
import { flushPendingSaves } from './lib/pendingSaves'
import { DEFAULT_READER_SLOTS, MAX_READER_SLOTS, useReaderSlots } from './lib/readerSlots'
import { readingFocusActive, setReadingFocus } from './lib/readerSession'
import {
  captureAction,
  capturePageView,
  captureTiming,
  elapsedSince,
  markCurrentRoute,
  startTimer,
} from './lib/instrumentation'
const Reader = lazy(() => import('./pages/Reader'))
const SearchWorkbench = lazy(() => import('./pages/SearchWorkbench'))
const Settings = lazy(() => import('./pages/Settings'))
const Help = lazy(() => import('./pages/Help'))
const Collections = lazy(() => import('./pages/Collections'))

const DESKTOP_SESSION_KEY = 'readxiv-desktop-session-v1'
const RESTORABLE_DESKTOP_PAGES = new Set(['home', 'search', 'settings', 'help', 'reader', 'collections'])

function readDesktopSession() {
  if (!window.electron?.isElectron) return null
  try {
    const session = JSON.parse(localStorage.getItem(DESKTOP_SESSION_KEY) || 'null')
    if (!session || !RESTORABLE_DESKTOP_PAGES.has(session.page)) return null
    return {
      page: session.page,
      paperId: typeof session.paperId === 'string' && session.paperId ? session.paperId : null,
    }
  } catch {
    return null
  }
}

// Question: does this still apply? If not, explain
// Settings button: kept in code but not in use. User will specify placement later.
// Settings remains available by typing “settings” in the Home Find bar.
const clampReaderSlots = (value) => {
  const slots = Number.parseInt(value, 10)
  return Number.isFinite(slots) ? Math.min(Math.max(slots, 0), MAX_READER_SLOTS) : DEFAULT_READER_SLOTS
}

function parsePaperDeepLink(pathname) {
  const m = pathname.match(/^\/p\/([^/]+)\/?$/)
  if (!m) return null
  try {
    return decodeURIComponent(m[1])
  } catch {
    return m[1]
  }
}

function parseArxivDeepLink(pathname) {
  const m = pathname.match(/^\/(?:abs|pdf)\/(\d{4}\.\d{4,5}(?:v\d+)?)\/?$/i)
  if (!m) return null
  return m[1]
}

// Review: bruh, this is only being used once throughout the app. Why keep it like this. 
function readerPathForPaperId(id) {
  return `/p/${encodeURIComponent(id)}`
}

function isLibraryPath(pathname) {
  return pathname === '/library' || pathname === '/library/' || pathname === '/search' || pathname === '/search/'
}

function isDashboardPath(pathname) {
  return pathname === '/dashboard' || pathname === '/dashboard/'
}

function getTabTitle(url) {
  try {
    const u = new URL(url)
    if (u.hostname.includes('arxiv.org')) return 'arXiv'
    return u.hostname.replace(/^www\./, '')
  } catch {
    return 'External'
  }
}

function createClientId() {
  return (
    globalThis.crypto?.randomUUID?.() ||
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  )
}

function App() {
  // Question: This is....a lot of state that you're maintaining. Sure all of this is necessary? 
  // Question: actually, are we using react router? What are we doing right now for routes?
  const [page, setPage] = useState('home')
  const [selectedPaper, setSelectedPaper] = useState(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchWorkspaceState, setSearchWorkspaceState] = useState({
    query: '',
    currentPage: 1,
    selectedPaperId: null,
  })
  const [homeFocusNonce, setHomeFocusNonce] = useState(0)
  const [homeArxivInput, setHomeArxivInput] = useState(null)
  // True when Home should open straight into its Add bar (from Library's empty state or Collections' a).
  const [homeStartInAdd, setHomeStartInAdd] = useState(false)
  const [initialRouteResolved, setInitialRouteResolved] = useState(false)
  const [searchFocusNonce, setSearchFocusNonce] = useState(0)
  const [searchLaunchId, setSearchLaunchId] = useState(0)
  const [collectionFilter, setCollectionFilter] = useState(null)
  // The collection the Reader was opened from (its slots come from there), or null for important papers.
  const [readerSlotCollection, setReaderSlotCollection] = useState(null)
  const [addToCollection, setAddToCollection] = useState(null)
  const [focusLibrarySearchOnMount, setFocusLibrarySearchOnMount] = useState(true)
  const [readerInitialTab, setReaderInitialTab] = useState('edit')
  const [toasts, setToasts] = useState([])
  const pageRef = useRef(page)
  // Back stack for Esc / browser Back: one entry per page you left, oldest first.
  // Each entry is { page, paper, slotCollection }; paper and slotCollection are only set for reader entries.
  const backStackRef = useRef([])
  const selectedPaperRef = useRef(null)
  const readerSlotCollectionRef = useRef(null)

  // Question: I feel uncomfortable having all of this here. Is there a better way of doing this? 
  const [externalTabs, setExternalTabs] = useState([])
  const [activeExternalTabId, setActiveExternalTabId] = useState(null)
  const DEFAULT_THEME = 'monochrome'
  const DEFAULT_FONT = 'dm-sans'
  const DEFAULT_PDF_ZOOM = 'actual'
  const DEFAULT_READER_VIEW = 'split'
  const VALID_THEMES = ['monochrome', 'olive', 'umber']
  const VALID_FONTS = ['dm-sans', 'fraunces']
  const VALID_PDF_ZOOMS = ['actual', 'page-width', 'page-fit', 'auto']
  const VALID_READER_VIEWS = ['split', 'pdf', 'notes']
  const VALID_NOTES_FONTS = ['current', 'source-sans-3', 'atkinson-hyperlegible']

  // Teach Me: what does UseState do? 
  // Question: why is this so big? What is this doing? because this is hardly readable for me. 
  const [settings, setSettings] = useState(() => {
    const raw = localStorage.getItem('papyrus-settings')
    if (!raw)
      return {
        continuousScroll: true,
        theme: DEFAULT_THEME,
        fontFamily: DEFAULT_FONT,
        notesFontFamily: 'current',
        defaultPdfZoom: DEFAULT_PDF_ZOOM,
        defaultReaderView: DEFAULT_READER_VIEW,
        readerSlots: DEFAULT_READER_SLOTS,
      }
    try {
      const parsed = JSON.parse(raw)
      let rawTheme =
        parsed.theme === 'default' || parsed.theme === 'aurora'
          ? DEFAULT_THEME
          : parsed.theme === 'experimental'
            ? 'periwinkle'
            : parsed.theme
      const theme = VALID_THEMES.includes(rawTheme) ? rawTheme : DEFAULT_THEME
      const currentSettings = { ...parsed }
      const defaultPdfZoom = VALID_PDF_ZOOMS.includes(currentSettings.defaultPdfZoom)
        ? currentSettings.defaultPdfZoom
        : DEFAULT_PDF_ZOOM
      const defaultReaderView = VALID_READER_VIEWS.includes(currentSettings.defaultReaderView)
        ? currentSettings.defaultReaderView
        : DEFAULT_READER_VIEW
      const notesFontFamily = VALID_NOTES_FONTS.includes(currentSettings.notesFontFamily)
        ? currentSettings.notesFontFamily
        : 'current'
      const fontFamily = VALID_FONTS.includes(currentSettings.fontFamily)
        ? currentSettings.fontFamily
        : DEFAULT_FONT
      delete currentSettings['live' + 'MarkdownPreview']
      return {
        continuousScroll: true,
        ...currentSettings,
        theme,
        fontFamily,
        defaultPdfZoom,
        defaultReaderView,
        notesFontFamily,
        readerSlots: clampReaderSlots(currentSettings.readerSlots),
      }
    } catch {
      return {
        continuousScroll: true,
        theme: DEFAULT_THEME,
        fontFamily: DEFAULT_FONT,
        notesFontFamily: 'current',
        defaultPdfZoom: DEFAULT_PDF_ZOOM,
        defaultReaderView: DEFAULT_READER_VIEW,
      }
    }
  })
  const supportsViewTransitions =
    typeof document !== 'undefined' && typeof document.startViewTransition === 'function'
  const pageTimerRef = useRef(startTimer())

  useEffect(() => {
    pageRef.current = page
  }, [page])
  useEffect(() => {
    selectedPaperRef.current = selectedPaper
  }, [selectedPaper])
  useEffect(() => {
    readerSlotCollectionRef.current = readerSlotCollection
  }, [readerSlotCollection])

  // Record the page we're leaving before going to targetPage, so Back can return to it.
  // Home is the root and clears the stack. Going to a page that's already in the stack trims the
  // stack back to that point first, so Back never loops (Reader -> Library -> Reader -> Library ...).
  // Moving within the same page (a reader slot switch) records nothing.
  const rememberWhereWeAre = useCallback((targetPage) => {
    const current = pageRef.current
    if (!current || current === targetPage) return
    if (targetPage === 'home') {
      backStackRef.current = []
      return
    }
    const stack = backStackRef.current
    const existing = stack.findIndex((entry) => entry.page === targetPage)
    const trimmed = existing >= 0 ? stack.slice(0, existing) : stack
    backStackRef.current = [
      ...trimmed,
      {
        page: current,
        paper: current === 'reader' ? selectedPaperRef.current : null,
        slotCollection: current === 'reader' ? readerSlotCollectionRef.current : null,
      },
    ]
  }, [])

  const runWithViewTransition = useCallback((update) => {
    const startViewTransition = document.startViewTransition?.bind(document)
    if (!startViewTransition) {
      update()
      return Promise.resolve()
    }

    try {
      const transition = startViewTransition(() => {
        update()
      })
      return transition.finished.catch(() => {})
    } catch {
      update()
      return Promise.resolve()
    }
  }, [])

  useEffect(() => {
    localStorage.setItem('papyrus-settings', JSON.stringify(settings))
    // Apply theme variables to document element
    document.documentElement.setAttribute('data-theme', settings.theme || DEFAULT_THEME)
    document.documentElement.setAttribute('data-font', settings.fontFamily || DEFAULT_FONT)
    document.documentElement.setAttribute('data-notes-font', settings.notesFontFamily || 'current')
  }, [settings])

  useEffect(() => {
    if (!notificationsSupported()) return undefined
    const storageKey = 'readxiv-last-reading-reminder'
    const checkReminders = async () => {
      try {
        const { data } = await axios.get('/api/papers')
        const papers = Array.isArray(data) ? data : data?.items || []
        if (!papers.length) return
        const today = new Date().toISOString().slice(0, 10)
        const committed = papers
          .filter((paper) => paper.scheduled_date === today)
          .sort((a, b) => String(b.last_accessed_at || '').localeCompare(String(a.last_accessed_at || '')))[0]
        const ambient = papers
          .filter((paper) => paper.status === 'reading' || Number(paper.current_page) > 1)
          .sort((a, b) => String(b.last_accessed_at || '').localeCompare(String(a.last_accessed_at || '')))[0]
        const candidate = committed || ambient
        if (!candidate) return
        const last = Number(localStorage.getItem(storageKey) || 0)
        const interval = committed ? 90 * 60 * 1000 : 5 * 60 * 60 * 1000
        if (!last) {
          localStorage.setItem(storageKey, String(Date.now()))
          return
        }
        if (Date.now() - last < interval) return
        const page = Number(candidate.current_page) > 1 ? ` at page ${candidate.current_page}` : ''
        showNotification(
          committed ? 'You left this for today' : 'Your reading is still here',
          `${candidate.title || candidate.id}${page}`,
          { paperId: candidate.id, page: Number(candidate.current_page) || 1 }
        )
        localStorage.setItem(storageKey, String(Date.now()))
      } catch {
        // Reminders are best-effort and should never interrupt reading.
      }
    }
    checkReminders()
    const timer = setInterval(checkReminders, 60 * 1000)
    return () => clearInterval(timer)
  }, [])

  // Never lose unsaved notes or reading position: send them when the page is hidden or unloading
  // (reload, browser tab close, iPad app switch), and when Electron is about to close the window.
  // Electron waits for flushDone (up to 2 s, see electron/main.js) before it closes and stops the server.
  useEffect(() => {
    const flushWhenHidden = () => {
      if (document.visibilityState === 'hidden') flushPendingSaves()
    }
    const flushNow = () => { flushPendingSaves() }
    document.addEventListener('visibilitychange', flushWhenHidden)
    window.addEventListener('pagehide', flushNow)
    const unsubscribeElectron = window.electron?.onFlushBeforeClose?.(() => flushPendingSaves())
    return () => {
      document.removeEventListener('visibilitychange', flushWhenHidden)
      window.removeEventListener('pagehide', flushNow)
      unsubscribeElectron?.()
    }
  }, [])

  useEffect(() => {
    if (!window.electron?.onOpenExternalTab) return
    const unsubscribe = window.electron.onOpenExternalTab((url) => {
      const id = createClientId()
      setExternalTabs((prev) => [...prev, { id, url, title: getTabTitle(url) }])
      setActiveExternalTabId(id)
    })
    return () => unsubscribe?.()
  }, [])

  const closeExternalTab = (id) => {
    setExternalTabs((prev) => prev.filter((t) => t.id !== id))
    setActiveExternalTabId((current) => (current === id ? null : current))
  }

  // Switch to a top-level page without touching the back stack (Back itself uses this).
  const showPage = useCallback(
    (target, { focusLibrarySearch = true } = {}) => {
      runWithViewTransition(() => {
        if (target === 'home') {
          captureAction('navigate', { route: pageRef.current, target: 'home', source: 'navigateTo' })
          setPage('home')
          setHomeFocusNonce((n) => n + 1)
        } else if (target === 'search') {
          captureAction('navigate', { route: pageRef.current, target: 'search', source: 'navigateTo' })
          setPage('search')
          setFocusLibrarySearchOnMount(focusLibrarySearch)
          if (focusLibrarySearch) setSearchFocusNonce((n) => n + 1)
        } else if (target === 'settings') {
          captureAction('navigate', { route: pageRef.current, target: 'settings', source: 'navigateTo' })
          setPage('settings')
        } else if (target === 'help') {
          captureAction('navigate', { route: pageRef.current, target: 'help', source: 'navigateTo' })
          setPage('help')
        } else if (target === 'collections') {
          captureAction('navigate', { route: pageRef.current, target: 'collections', source: 'navigateTo' })
          setPage('collections')
        }
      })
    },
    [runWithViewTransition]
  )

  // Go to a page and remember where we came from.
  const navigateTo = useCallback(
    (target, options) => {
      rememberWhereWeAre(target)
      showPage(target, options)
    },
    [rememberWhereWeAre, showPage]
  )

  const openSearch = useCallback(
    (query = '') => {
      runWithViewTransition(() => {
        captureAction('open_search', {
          route: pageRef.current,
          queryLength: query.length,
          source: 'openSearch',
        })
        rememberWhereWeAre('search')
        setSearchQuery(query)
        if (query) {
          // A launched query replaces the saved Library query once; after that the box is the user's to edit.
          setSearchWorkspaceState((state) => ({ ...state, query, currentPage: 1, selectedPaperId: null, listScrollTop: 0 }))
          setSearchLaunchId((n) => n + 1)
        }
        setPage('search')
        setFocusLibrarySearchOnMount(true)
        setSearchFocusNonce((n) => n + 1)
      })
    },
    [rememberWhereWeAre, runWithViewTransition]
  )

  const openCollectionLibrary = useCallback((collection) => {
    rememberWhereWeAre('search')
    setCollectionFilter(collection)
    setSearchQuery('')
    setFocusLibrarySearchOnMount(false)
    setPage('search')
  }, [rememberWhereWeAre])

  // Go to Home with the Add bar open. With a collection, new papers also go into that collection.
  const openAddPapers = useCallback((collection = null) => {
    rememberWhereWeAre('home')
    setAddToCollection(collection)
    setHomeStartInAdd(true)
    setHomeFocusNonce((value) => value + 1)
    setPage('home')
  }, [rememberWhereWeAre])
  const openCollectionAdd = openAddPapers

  // Teach me: how does UseCallBack work? why do we have multiple callbacks doing these things and why do we not have a utils.js file or something or a callbacks.js to store all the callbacks throughout the app (assuming there are more)
  const openPaper = useCallback(
    (paper, { initialTab = 'edit' } = {}) => {
      if (!paper) return
      runWithViewTransition(() => {
        captureAction('open_paper', {
          route: pageRef.current,
          paperId: paper.id,
          paperTitle: paper.title,
          initialTab,
        })
        // A slot switch (reader -> reader) keeps the back stack as it is.
        if (pageRef.current && pageRef.current !== 'reader') {
          rememberWhereWeAre('reader')
          setReaderSlotCollection(pageRef.current === 'search' ? collectionFilter : null)
        }
        setSelectedPaper(paper)
        setReaderInitialTab(initialTab)
        setPage('reader')
      })
    },
    [collectionFilter, rememberWhereWeAre, runWithViewTransition]
  )

  const readerSlots = useReaderSlots({
    active: page === 'reader',
    collection: readerSlotCollection,
    cap: settings.readerSlots ?? DEFAULT_READER_SLOTS,
    // Refetch when the open paper changes or is starred / finished, since that changes who holds a slot.
    refreshKey: `${selectedPaper?.id}:${selectedPaper?.status}:${selectedPaper?.important}`,
  })

  // One step back: pop the last page off the back stack, or go Home when it's empty.
  // Returning to the Reader reopens the paper you left (the Reader always reopens in your last layout).
  // Returning to Library keeps the selected row instead of focusing the search box.
  const navigateBack = useCallback(() => {
    if (pageRef.current === 'home') return
    const entry = backStackRef.current[backStackRef.current.length - 1]
    backStackRef.current = backStackRef.current.slice(0, -1)
    if (!entry || entry.page === 'home') {
      showPage('home')
    } else if (entry.page === 'reader' && entry.paper) {
      runWithViewTransition(() => {
        setReaderSlotCollection(entry.slotCollection || null)
        setSelectedPaper(entry.paper)
        setPage('reader')
      })
    } else {
      showPage(entry.page, { focusLibrarySearch: false })
    }
  }, [runWithViewTransition, showPage])
  const navigateBackRef = useRef(navigateBack)
  useEffect(() => {
    navigateBackRef.current = navigateBack
  }, [navigateBack])

  // Review: holy fuck this is....a VERY LARGE effect call. Is this normal? Any way we can simplify this? 
  // I think i see a way, everything inside every branch looks like it can be made into a function and then we can do switch case statements to make our lives easier. 

  // Teach me: how does UseEffect work? How does anything in the hook system work? 
  // Only the app-wide keys live here (see lib/keymap.js); each page handles its own.
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.defaultPrevented || isTypingTarget()) return
      // Home and Library handle these keys themselves (on Home, l is a command; in Library, l moves focus).
      if (page === 'home' || page === 'search') return
      if (isKey(event, 'global', 'back') && (page === 'reader' || page === 'settings' || page === 'help' || page === 'collections')) {
        event.preventDefault()
        navigateBack()
      } else if (isKey(event, 'global', 'library')) {
        event.preventDefault()
        navigateTo('search')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [navigateBack, navigateTo, page])

  // Question: again, why not store this in a callbacks.js? 
  // Toasts: the one place actions report back (success, info, error). Errors stay up longer than
  // successes, long messages get extra time to read, and clicking a toast dismisses it early.
  const dismissToast = useCallback((id) => {
    setToasts((prev) => prev.filter((t) => t.id !== id))
  }, [])
  const addToast = useCallback((message, type = 'info') => {
    if (!message) return
    const id = createClientId()
    const baseMs = type === 'error' ? 6000 : 2600
    const durationMs = baseMs + Math.max(0, String(message).length - 60) * 40
    setToasts((prev) => [...prev, { id, message, type, durationMs }])
    setTimeout(() => dismissToast(id), durationMs)
  }, [dismissToast])

  const openPaperById = useCallback(
    async (id, { page: requestedPage } = {}) => {
      try {
        const { data } = await axios.get(`/api/papers/${encodeURIComponent(id)}`)
        const page = Number(requestedPage)
        openPaper(Number.isFinite(page) && page > 0 ? { ...data, current_page: page } : data)
        return true
      } catch (e) {
        addToast(e.response?.status === 404 ? 'Paper not found' : 'Could not open paper', 'error')
        window.history.replaceState(null, '', '/')
        setPage('home')
        setSelectedPaper(null)
        return false
      }
    },
    [addToast, openPaper]
  )

  useEffect(() => {
    const openFromNotification = (payload = {}) => {
      if (payload.paperId) openPaperById(payload.paperId, { page: payload.page })
    }
    const unsubscribeElectron = window.electron?.onNotificationActivated?.(openFromNotification)
    const onBrowserNotification = (event) => openFromNotification(event.detail)
    window.addEventListener('readxiv-notification-activated', onBrowserNotification)
    return () => {
      unsubscribeElectron?.()
      window.removeEventListener('readxiv-notification-activated', onBrowserNotification)
    }
  }, [openPaperById])

  useEffect(() => {
    let cancelled = false
    const resolveInitialRoute = async () => {
      const fromPath = parsePaperDeepLink(window.location.pathname)
      if (fromPath) {
        await openPaperById(fromPath)
        if (!cancelled) setInitialRouteResolved(true)
        return
      }
      const arxivId = parseArxivDeepLink(window.location.pathname)
      if (arxivId) {
        setHomeArxivInput(`https://arxiv.org/abs/${arxivId}`)
        setPage('home')
        setInitialRouteResolved(true)
        return
      }
      if (isLibraryPath(window.location.pathname)) {
        setPage('search')
        setFocusLibrarySearchOnMount(true)
        setSearchFocusNonce((n) => n + 1)
      } else if (isDashboardPath(window.location.pathname)) {
        setPage('home')
      } else {
        const session = readDesktopSession()
        if (session?.page === 'reader' && session.paperId) {
          await openPaperById(session.paperId)
        } else if (session?.page) {
          setPage(session.page)
          if (session.page === 'search') setSearchFocusNonce((n) => n + 1)
        }
      }
      setInitialRouteResolved(true)
    }
    resolveInitialRoute()
    return () => {
      cancelled = true
    }
  }, [openPaperById])

  // Keep the address bar showing the current page (for reload and deep links), without adding history
  // entries. Paths: /p/<id> for the Reader, /library for Library, / for everything else.
  const currentPathRef = useRef(window.location.pathname)
  useEffect(() => {
    if (!initialRouteResolved) return
    const target = page === 'reader' && selectedPaper?.id
      ? readerPathForPaperId(selectedPaper.id)
      : page === 'search' ? '/library' : '/'
    currentPathRef.current = target
    if (window.location.pathname !== target) window.history.replaceState({ readxiv: page }, '', target)
  }, [initialRouteResolved, page, selectedPaper?.id])

  // Browser Back (mouse back button, browser button, iPad swipe) does the same as Esc: one step back in
  // the app. We keep one spare history entry on top; when Back uses it up, we put it back and step back.
  useEffect(() => {
    window.history.pushState({ readxiv: 'back-guard' }, '', window.location.pathname)
    const onPop = () => {
      window.history.pushState({ readxiv: 'back-guard' }, '', currentPathRef.current)
      navigateBackRef.current()
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  // F11 outside the Reader just toggles full screen (in the Reader it toggles focus mode; Reader.jsx).
  // Leaving the Reader always ends focus mode, so other pages never open stuck in full screen.
  useEffect(() => window.electron?.onF11?.(() => {
    if (pageRef.current !== 'reader') window.electron.windowControls?.toggleFullScreen?.()
  }), [])
  useEffect(() => {
    if (page !== 'reader' && readingFocusActive()) setReadingFocus(false)
  }, [page])

  // Warm up the Reader while you're elsewhere: once the app is idle, load the Reader's code (pdf.js +
  // notes editor) and start the shared pdf.js worker, so even the first paper you open shows up fast.
  useEffect(() => {
    if (!initialRouteResolved) return undefined
    const warmUpReader = () => {
      import('./pages/Reader').catch(() => {})
      import('./lib/pdfWorker').then(({ getSharedPdfWorker }) => getSharedPdfWorker()).catch(() => {})
    }
    if (typeof window.requestIdleCallback === 'function') {
      const handle = window.requestIdleCallback(warmUpReader, { timeout: 4000 })
      return () => window.cancelIdleCallback(handle)
    }
    const timer = setTimeout(warmUpReader, 1500)
    return () => clearTimeout(timer)
  }, [initialRouteResolved])

  useEffect(() => {
    if (!initialRouteResolved || !window.electron?.isElectron) return
    if (!RESTORABLE_DESKTOP_PAGES.has(page)) return
    const previous = readDesktopSession()
    localStorage.setItem(DESKTOP_SESSION_KEY, JSON.stringify({
      page,
      paperId: selectedPaper?.id || previous?.paperId || null,
    }))
  }, [initialRouteResolved, page, selectedPaper?.id])

  useEffect(() => {
    if (!initialRouteResolved) return
    markCurrentRoute(page)
    pageTimerRef.current = startTimer()
    capturePageView(page, {
      path: window.location.pathname,
      paperId: page === 'reader' ? selectedPaper?.id : null,
    })
  }, [initialRouteResolved, page, selectedPaper?.id])

  useEffect(() => {
    if (!initialRouteResolved) return undefined
    const startedAt = pageTimerRef.current
    const id = requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        captureTiming('page_load', elapsedSince(startedAt), {
          route: page,
          path: window.location.pathname,
          paperId: page === 'reader' ? selectedPaper?.id : null,
          marker: 'first_two_frames',
        })
      })
    })
    return () => cancelAnimationFrame(id)
  }, [initialRouteResolved, page, selectedPaper?.id])

  // Question: is this how good react codebases do? directly just return the HTML file? 
  return (
    <div className="flex min-h-screen text-foreground font-sans">
      {window.electron?.isElectron && (
        <>
          <div className="electron-drag-region" aria-hidden="true" />
          <div className="electron-window-controls" aria-label="Window controls">
            <button
              type="button"
              className="electron-window-control electron-window-control-minimize"
              aria-label="Minimize window"
              title="Minimize"
              onClick={() => window.electron.windowControls?.minimize()}
            />
            <button
              type="button"
              className="electron-window-control electron-window-control-maximize"
              aria-label="Maximize or restore window"
              title="Maximize / Restore"
              onClick={() => window.electron.windowControls?.toggleMaximize()}
            />
            <button
              type="button"
              className="electron-window-control electron-window-control-close"
              aria-label="Close window"
              title="Close"
              onClick={() => window.electron.windowControls?.close()}
            />
          </div>
        </>
      )}
      {/* In the Reader these buttons live in the PDF toolbar instead (see Reader.jsx). */}
      {IS_IPAD && page !== 'reader' && (
        <IpadNav
          page={page}
          onBack={navigateBack}
          onHome={() => navigateTo('home')}
          onLibrary={() => navigateTo('search')}
        />
      )}
      {/* Toasts sit above every other layer (dialogs, Home's import panel), so feedback is never hidden.
          Error toasts get the danger color so they can't be mistaken for success. */}
      <div className="app-toasts fixed bottom-5 right-5 z-[1100] flex w-[min(92vw,22rem)] flex-col-reverse gap-2 pointer-events-none">
        {toasts.map((toast) => {
          const isError = toast.type === 'error'
          return (
            <button
              type="button"
              key={toast.id}
              role={isError ? 'alert' : 'status'}
              onClick={() => dismissToast(toast.id)}
              title="Dismiss"
              className="pointer-events-auto rounded-xl shadow-2xl animate-toast-in overflow-hidden text-left"
              style={isError
                ? { background: 'color-mix(in srgb, var(--danger) 22%, var(--surface-1))', color: 'var(--text)', border: '1px solid color-mix(in srgb, var(--danger) 60%, transparent)' }
                : { background: 'var(--foreground)', color: 'var(--background)' }}
            >
              <div className="flex items-center gap-2.5 px-4 py-3">
                <span className="text-small shrink-0" style={isError ? { color: 'var(--danger)' } : { opacity: 0.5 }}>
                  {toast.type === 'success' ? '✓' : isError ? '✕' : '·'}
                </span>
                <span className="text-small font-medium leading-snug">{toast.message}</span>
              </div>
              <div
                className="h-[2px] w-full animate-toast-progress origin-left"
                style={{ background: isError ? 'var(--danger)' : 'var(--background)', opacity: isError ? 0.5 : 0.15, animationDuration: `${toast.durationMs}ms` }}
              />
            </button>
          )
        })}
      </div>

      <main className={`app-main flex-1 overflow-auto relative flex flex-col min-w-0 ${page === 'reader' ? 'group' : ''}`}>
        {externalTabs.length > 0 && (
          <div className="flex-shrink-0 flex items-center gap-1 px-4 py-2 border-b border-border bg-surface/80">
            <button
              type="button"
              onClick={() => setActiveExternalTabId(null)}
              className={`px-3 py-1.5 rounded-lg text-small font-medium transition-colors ${
                activeExternalTabId === null ? 'bg-border text-foreground' : 'text-muted hover:text-foreground hover:bg-foreground/5'
              }`}
            >
              ReadXiv
            </button>
            {externalTabs.map((tab) => (
              <div key={tab.id} className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setActiveExternalTabId(tab.id)}
                  className={`px-3 py-1.5 rounded-lg text-small font-medium transition-colors flex items-center gap-2 ${
                    activeExternalTabId === tab.id ? 'bg-border text-foreground' : 'text-muted hover:text-foreground hover:bg-foreground/5'
                  }`}
                >
                  {tab.title}
                </button>
                <button
                  type="button"
                  onClick={() => closeExternalTab(tab.id)}
                  className="p-1 rounded text-muted hover:text-foreground hover:bg-foreground/10"
                  aria-label="Close tab"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
                </button>
              </div>
            ))}
          </div>
        )}
        <div className={`flex-1 overflow-auto ${activeExternalTabId ? 'hidden' : ''}`}>
          <div key={supportsViewTransitions ? 'app-page-shell' : page} className={`relative z-10 ${
            page === 'reader' || page === 'search' || page === 'home' ? '' : 'brutalist-container pl-6 pr-6 pt-6 pb-16'
          } ${supportsViewTransitions ? '' : 'animate-view-fade'}`}>
          {page === 'home' && (
            <Home
              setPage={navigateTo}
              openPaper={openPaper}
              focusNonce={homeFocusNonce}
              initialArxivInput={homeArxivInput}
              startInAdd={homeStartInAdd}
              onStartInAddConsumed={() => setHomeStartInAdd(false)}
              onInitialArxivInputConsumed={() => setHomeArxivInput(null)}
              addToast={addToast}
              onSearchQuery={openSearch}
              collectionContext={addToCollection}
              onClearCollectionContext={() => setAddToCollection(null)}
            />
          )}
          {page === 'search' && (
            <Suspense fallback={
              <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4 animate-fade-in">
                <div className="h-2 w-48 rounded-full overflow-hidden bg-surface">
                  <div className="h-full w-1/3 skeleton-shimmer" />
                </div>
                <span className="text-small text-muted uppercase tracking-widest">Loading library…</span>
              </div>
            }>
              <SearchWorkbench
                initialQuery={searchQuery}
                queryLaunchId={searchLaunchId}
                focusNonce={searchFocusNonce}
                focusOnMount={focusLibrarySearchOnMount}
                setPage={navigateTo}
                onBack={navigateBack}
                onAddPapers={openAddPapers}
                openPaper={openPaper}
                addToast={addToast}
                workspaceState={searchWorkspaceState}
                onWorkspaceStateChange={setSearchWorkspaceState}
                collectionFilter={collectionFilter}
                onClearCollectionFilter={() => setCollectionFilter(null)}
              />
            </Suspense>
          )}
          {page === 'reader' && (
            <Suspense fallback={
              <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4 animate-fade-in">
                <div className="h-2 w-48 rounded-full overflow-hidden bg-surface">
                  <div className="h-full w-1/3 skeleton-shimmer" />
                </div>
                <span className="text-small text-muted uppercase tracking-widest">Loading reader…</span>
              </div>
            }>
              <Reader
                // A fresh Reader per paper: switching slots must not carry one paper's state into another.
                key={selectedPaper?.id}
                paper={selectedPaper}
                setSelectedPaper={setSelectedPaper}
                setPage={setPage}
                settings={settings}
                initialTab={readerInitialTab}
                addToast={addToast}
                onExit={navigateBack}
                onHome={() => navigateTo('home')}
                onLibrary={() => navigateTo('search')}
                slots={readerSlots}
                slotSourceName={readerSlotCollection?.name || 'Important'}
                onOpenSlot={openPaper}
              />
            </Suspense>
          )}
          {page === 'settings' && (
            <Suspense fallback={null}>
              <Settings settings={settings} setSettings={setSettings} setPage={setPage} addToast={addToast} />
            </Suspense>
          )}
          {page === 'help' && (
            <Suspense fallback={null}>
              <Help setPage={setPage} />
            </Suspense>
          )}
          {page === 'collections' && (
            <Suspense fallback={null}><Collections onOpenCollection={openCollectionLibrary} onAddToCollection={openCollectionAdd} addToast={addToast} /></Suspense>
          )}
          </div>
        </div>
        {window.electron?.isElectron && activeExternalTabId && (() => {
          const tab = externalTabs.find((t) => t.id === activeExternalTabId)
          if (!tab) return null
          return (
            <div className="flex-1 flex flex-col min-h-0">
              <webview
                src={tab.url}
                className="flex-1 w-full min-h-0"
                style={{ minHeight: 400 }}
              />
            </div>
          )
        })()}
      </main>
    </div>
  )
}

export default App
