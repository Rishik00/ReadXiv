import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import axios from 'axios'
import HomeDesk, { HomeNumbers } from '../components/HomeDesk'
import { Button } from '../components/ui/button'
import { captureAction, captureAppError, captureTiming, elapsedSince, startTimer } from '../lib/instrumentation'
import { findLibraryQueryProblems, hasFilterTokens, suggestLibraryQuery, useCollectionList } from '../lib/libraryQuery'
import { isKey, isTypingTarget, keyLabel } from '../lib/keymap'

function isArxivInput(val) {
  if (!val?.trim()) return false
  const trimmed = val.trim()
  return /arxiv\.org\/(?:abs|pdf)\/\d{4}\.\d{4,5}(?:v\d+)?/i.test(trimmed) || /^\d{4}\.\d{4,5}(?:v\d+)?$/i.test(trimmed)
}

function isHttpsUrl(val) {
  try {
    return new URL(val?.trim()).protocol === 'https:'
  } catch {
    return false
  }
}

function splitImportInputs(value) {
  return value
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function getArxivId(val) {
  const trimmed = val?.trim() || ''
  const urlMatch = trimmed.match(/arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5})(?:v\d+)?/i)
  if (urlMatch) return urlMatch[1]
  const idMatch = trimmed.match(/^(\d{4}\.\d{4,5})(?:v\d+)?$/i)
  return idMatch?.[1] || null
}

// Classify every pasted token so Add mode can show what will be imported before Enter.
function parseAddInput(text) {
  const seen = new Set()
  return splitImportInputs(text).map((token) => {
    const id = getArxivId(token)
    const kind = id ? 'arxiv' : isHttpsUrl(token) ? 'link' : 'bad'
    const key = id || token
    if (kind !== 'bad' && seen.has(key)) return { token, kind: 'repeat' }
    seen.add(key)
    return { token, id, kind }
  })
}

let greetingIndexForPageLoad = null

function pickGreetingIndex(count) {
  if (greetingIndexForPageLoad !== null) return greetingIndexForPageLoad

  const storageKey = 'readxiv-last-greeting-index'
  let previousIndex = -1
  try {
    previousIndex = Number.parseInt(sessionStorage.getItem(storageKey) || '-1', 10)
  } catch {}

  const randomIndex = Math.floor(Math.random() * count)
  greetingIndexForPageLoad = count > 1 && randomIndex === previousIndex
    ? (randomIndex + 1) % count
    : randomIndex

  try {
    sessionStorage.setItem(storageKey, String(greetingIndexForPageLoad))
  } catch {}
  return greetingIndexForPageLoad
}

export default function Home({
  setPage,
  openPaper,
  focusNonce,
  initialArxivInput,
  onInitialArxivInputConsumed,
  startInAdd = false,
  onStartInAddConsumed,
  onSearchQuery,
  addToast,
  collectionContext,
  onClearCollectionContext,
}) {
  const [mode, setMode] = useState('find')
  const [query, setQuery] = useState('')
  const [addText, setAddText] = useState('')
  const [isFocused, setIsFocused] = useState(false)
  const [loading, setLoading] = useState(false)
  const [batchImport, setBatchImport] = useState(null)
  const [recentPapers, setRecentPapers] = useState([])
  const [importantPapers, setImportantPapers] = useState([])
  const [homeSummary, setHomeSummary] = useState(null)
  const [liveResults, setLiveResults] = useState([])
  const [resultIndex, setResultIndex] = useState(0)
  const [wheelIndex, setWheelIndex] = useState(0)
  const [flashKey, setFlashKey] = useState(null)
  const [scene, setScene] = useState(0)
  const [showKeys, setShowKeys] = useState(() => {
    try { return localStorage.getItem('readxiv-home-show-keys') === '1' } catch { return false }
  })
  const shellRef = useRef(null)
  const scrollRef = useRef(null)
  const slotRef = useRef(null)
  const dockRef = useRef(null)
  const resultsRef = useRef(null)
  const inputRef = useRef(null)
  const areaRef = useRef(null)
  const fileInputRef = useRef(null)
  const pollingRef = useRef(null)
  const handledInitialArxivInputRef = useRef(null)

  // Errors go to the app's toasts, like every other action's feedback. setError(null) is a no-op,
  // kept so the add/upload handlers can clear before they start.
  const setError = useCallback((message) => {
    if (message) addToast?.(message, 'error')
  }, [addToast])

  const GREETINGS = [
    <>Your brain is a <em>sponge</em>. Feed it papers.</>,
    <>Another day, another paper to the <em>pile</em>.</>,
    <>Another one.</>,
    <>Really, you&apos;re back here again? What&apos;s wrong with you?</>,
    <>Your unread pile called. It&apos;s <em>thriving</em>.</>,
    <>Let&apos;s pretend this one won&apos;t become technical debt.</>,
    <>One more PDF. As a <em>treat</em>.</>,
    <>Today&apos;s plan: skim boldly, understand eventually.</>,
    <>Drop the paper. We&apos;ll judge it together.</>,
    <>Another abstract to overestimate and under-read.</>,
    <>Sure, add it. Future you can handle the consequences.</>,
    <>Let&apos;s add the paper and call it progress.</>,

    <>Your reading list <em>{'>>>>>>'}</em> your friends list.</>,
    <>New paper? Did you finish the last one?</>,
    <>Another paper enters. Your weekend leaves.</>,
    <>Add it now, panic about the <em>related work</em> later.</>,
    <>Hoarding PDFs is basically a personality now?</>,
    <>Seriously? Can we stop and go touch some grass?</>,

    <>Ah yes, more papers. That reading list won&apos;t <em>not</em> finish itself.</>,
    <>Bold of you to add another one when your last paper is still at page 2.</>,
    <>At this point you&apos;re just <em>collecting</em> PDFs like Pokémon.</>,
    <>You&apos;re not going to read this one either, but sure.</>,
    <>Citation count: impressive. Papers actually read: <em>we both know</em>.</>,

  ]

  const [greeting] = useState(() => GREETINGS[pickGreetingIndex(GREETINGS.length)])
  const dateline = useMemo(() => new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }), [])

  useEffect(() => () => {
    if (pollingRef.current) clearInterval(pollingRef.current)
  }, [])

  const refreshHomeData = useCallback(() => {
    let cancelled = false
    Promise.allSettled([
      axios.get('/api/papers/recents', { params: { limit: 10 } }),
      axios.get('/api/papers/important'),
      axios.get('/api/dashboard/summary', { params: { days: 182 } }),
    ])
      .then(([recentsResult, importantResult, summaryResult]) => {
        if (cancelled) return
        if (recentsResult.status === 'fulfilled') {
          setRecentPapers(Array.isArray(recentsResult.value.data) ? recentsResult.value.data : [])
        }
        if (importantResult.status === 'fulfilled') {
          setImportantPapers(Array.isArray(importantResult.value.data) ? importantResult.value.data : [])
        }
        if (summaryResult.status === 'fulfilled') {
          setHomeSummary(summaryResult.value.data)
        }
      })
    return () => { cancelled = true }
  }, [])

  useEffect(() => refreshHomeData(), [refreshHomeData])

  useEffect(() => {
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') refreshHomeData()
    }
    window.addEventListener('focus', refreshWhenVisible)
    window.addEventListener('readxiv:paper-accessed', refreshWhenVisible)
    document.addEventListener('visibilitychange', refreshWhenVisible)
    return () => {
      window.removeEventListener('focus', refreshWhenVisible)
      window.removeEventListener('readxiv:paper-accessed', refreshWhenVisible)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
    }
  }, [refreshHomeData])

  const continuePaper = useMemo(() => {
    const fallback = recentPapers.find((paper) => Number(paper.current_page) > 1 || paper.status === 'reading') || recentPapers[0] || null
    return homeSummary?.continuePaper || fallback
  }, [homeSummary, recentPapers])

  const wheelPapers = useMemo(
    () => importantPapers.filter((paper) => paper.id !== continuePaper?.id && Number(paper.important) === 1).slice(0, 10),
    [continuePaper, importantPapers]
  )

  const selectWheel = useCallback((index) => {
    const n = wheelPapers.length
    if (!n) return
    setWheelIndex(n >= 5 ? ((index % n) + n) % n : Math.max(0, Math.min(index, n - 1)))
  }, [wheelPapers.length])

  // Relative steps use the functional form so fast repeated J/K presses all land.
  const stepWheel = useCallback((delta) => {
    const n = wheelPapers.length
    if (!n) return
    setWheelIndex((index) => (n >= 5 ? (((index + delta) % n) + n) % n : Math.max(0, Math.min(index + delta, n - 1))))
  }, [wheelPapers.length])

  useEffect(() => {
    if (wheelIndex >= wheelPapers.length) setWheelIndex(0)
  }, [wheelIndex, wheelPapers.length])

  /* ---------- the bar: Find and Add ---------- */

  // Filter queries (status:reading, notes:yes) only mean something to the Library, so skip live fuzzy search.
  const isFilterQuery = hasFilterTokens(query)
  const collectionList = useCollectionList()
  const querySuggestions = useMemo(() => (mode === 'find' ? suggestLibraryQuery(query, collectionList) : []), [collectionList, mode, query])
  const liveQuery = mode === 'find' && !isFilterQuery && !isArxivInput(query) && !isHttpsUrl(query) ? query.trim() : ''

  useEffect(() => {
    if (liveQuery.length < 2) {
      setLiveResults([])
      return undefined
    }
    let cancelled = false
    const timer = setTimeout(() => {
      axios.get('/api/search', { params: { q: liveQuery } })
        .then(({ data }) => {
          if (!cancelled) setLiveResults((Array.isArray(data) ? data : []).slice(0, 6))
        })
        .catch(() => { if (!cancelled) setLiveResults([]) })
    }, 180)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [liveQuery])

  const clearBar = useCallback(() => {
    setQuery('')
    setAddText('')
    setMode('find')
    setResultIndex(0)
  }, [])

  // Find / Add from the desk or numbers: scroll back up to the bar first, since it no longer follows you.
  const enterMode = useCallback((next) => {
    if (scrollRef.current?.scrollTop > 0) scrollRef.current.scrollTo({ top: 0, behavior: 'smooth' })
    setMode(next)
    setIsFocused(true)
    requestAnimationFrame(() => (next === 'add' ? areaRef.current : inputRef.current)?.focus())
  }, [])

  const handleSearchLaunch = (searchText) => {
    captureAction('home_search_launch', {
      route: 'home',
      queryLength: searchText.trim().length,
    })
    onSearchQuery(searchText.trim())
    clearBar()
    setIsFocused(false)
  }

  // Adding a paper keeps you on Home (Enter); pass { open: true } to go straight to the Reader (Ctrl+Enter).
  const handleArxivAdd = async (query, { open = false } = {}) => {
    const startedAt = startTimer()
    setLoading(true)
    setError(null)
    try {
      const response = await axios.post('/api/arxiv/add', { input: query.trim() })
      if (collectionContext?.id && response.data?.id) await axios.put(`/api/collections/${collectionContext.id}/papers/${encodeURIComponent(response.data.id)}`)
      captureTiming('paper_load', elapsedSince(startedAt), {
        route: 'home',
        source: 'arxiv_add',
        paperId: response.data?.id,
        paperTitle: response.data?.title,
        loadingInBackground: Boolean(response.data?.loadingInBackground),
      })
      captureAction('add_paper', {
        route: 'home',
        source: 'arxiv',
        paperId: response.data?.id,
        paperTitle: response.data?.title,
      })

      if (response.data?.loadingInBackground && response.data?.id) {
        const paperId = response.data.id
        let attempts = 0
        const maxAttempts = 120
        const pollInterval = setInterval(async () => {
          attempts++
          if (attempts > maxAttempts) {
            clearInterval(pollInterval)
            pollingRef.current = null
            return
          }
          try {
            const res = await axios.get(`/api/papers/${paperId}`)
            if (res.data?.status === 'queued') {
              clearInterval(pollInterval)
              pollingRef.current = null
            } else if (res.data?.status === 'error') {
              clearInterval(pollInterval)
              pollingRef.current = null
            }
          } catch {}
        }, 2500)
        pollingRef.current = pollInterval
      }

      clearBar()
      if (open) openPaper?.(response.data)
      else addToast?.(collectionContext?.id ? `Added to ${collectionContext.name}` : 'Added to your library', 'success')
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to add paper')
      captureAppError(err, {
        route: 'home',
        source: 'arxiv_add',
        inputKind: isArxivInput(query) ? 'arxiv' : 'unknown',
      })
      console.error('Error adding paper:', err)
    } finally {
      setLoading(false)
    }
  }

  const handleExternalPdfImport = async (query, { open = false } = {}) => {
    const startedAt = startTimer()
    setLoading(true)
    setError(null)
    try {
      const response = await axios.post('/api/papers/import-url', { url: query.trim() })
      if (collectionContext?.id && response.data?.id) await axios.put(`/api/collections/${collectionContext.id}/papers/${encodeURIComponent(response.data.id)}`)
      captureTiming('paper_load', elapsedSince(startedAt), {
        route: 'home',
        source: 'external_pdf_import',
        paperId: response.data?.id,
        paperTitle: response.data?.title,
      })
      captureAction('add_paper', {
        route: 'home',
        source: response.data?.source || 'external',
        paperId: response.data?.id,
        paperTitle: response.data?.title,
      })
      clearBar()
      if (response.data?.readerSupported === false) {
        addToast?.('OpenReview papers are not supported in Reader yet. Find it in Library and press B to open it in your browser.', 'info')
        return
      }
      if (open) openPaper?.(response.data)
      else addToast?.(response.data?.alreadyExists ? 'Already in your library' : collectionContext?.id ? `Added to ${collectionContext.name}` : 'Added to your library', 'success')
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to import PDF')
      captureAppError(err, {
        route: 'home',
        source: 'external_pdf_import',
        inputKind: isHttpsUrl(query) ? 'https_url' : 'unknown',
      })
      console.error('Error importing PDF:', err)
    } finally {
      setLoading(false)
    }
  }

  const handleBulkUrlImport = async (queries) => {
    const entries = queries.map((query) => ({ query, status: 'waiting' }))
    setLoading(true)
    setError(null)
    setBatchImport({ total: entries.length, completed: 0, entries })

    for (let index = 0; index < queries.length; index += 1) {
      const query = queries[index]
      entries[index] = { query, status: 'importing' }
      setBatchImport({ total: entries.length, completed: index, entries: [...entries] })
      try {
        let response
        if (isArxivInput(query)) {
          response = await axios.post('/api/arxiv/add', { input: query })
        } else if (isHttpsUrl(query)) {
          response = await axios.post('/api/papers/import-url', { url: query })
        } else {
          throw new Error('Enter an arXiv ID or URL, or an HTTPS PDF link.')
        }
        const paper = response.data
        if (collectionContext?.id && paper?.id) await axios.put(`/api/collections/${collectionContext.id}/papers/${encodeURIComponent(paper.id)}`)
        entries[index] = {
          query,
          status: paper?.alreadyExists ? 'duplicate' : 'success',
          title: paper?.title || query,
          readerSupported: paper?.readerSupported !== false,
        }
        captureAction('add_paper', {
          route: 'home',
          source: paper?.source || (isArxivInput(query) ? 'arxiv' : 'external'),
          paperId: paper?.id,
          batch: true,
        })
      } catch (err) {
        entries[index] = {
          query,
          status: 'failed',
          error: err.response?.data?.error || err.message || 'Import failed',
        }
        captureAppError(err, { route: 'home', source: 'bulk_import', input: query })
      }
      setBatchImport({ total: entries.length, completed: index + 1, entries: [...entries] })
    }

    const added = entries.filter((entry) => entry.status === 'success').length
    const duplicates = entries.filter((entry) => entry.status === 'duplicate').length
    const failures = entries.filter((entry) => entry.status === 'failed').length
    const summary = [
      `${added} added`,
      duplicates ? `${duplicates} already in library` : null,
      failures ? `${failures} failed` : null,
    ].filter(Boolean).join(', ')
    addToast?.(
      summary,
      failures ? 'info' : 'success'
    )
    clearBar()
    setLoading(false)
  }

  const handleBulkPdfUpload = async (files) => {
    const entries = files.map((file) => ({ query: file.name, status: 'waiting' }))
    setLoading(true)
    setError(null)
    setBatchImport({ total: entries.length, completed: 0, entries })
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index]
      entries[index] = { query: file.name, status: 'importing' }
      setBatchImport({ total: entries.length, completed: index, entries: [...entries] })
      try {
        const formData = new FormData()
        formData.append('pdf', file)
        const response = await axios.post('/api/papers/upload', formData, {
          headers: { 'Content-Type': 'multipart/form-data' },
        })
        entries[index] = {
          query: file.name,
          status: response.data?.alreadyExists ? 'duplicate' : 'success',
          title: response.data?.title || file.name,
        }
        captureAction('upload_pdf_complete', { route: 'home', paperId: response.data?.id, batch: true })
      } catch (err) {
        entries[index] = {
          query: file.name,
          status: 'failed',
          error: err.response?.data?.error || 'Upload failed',
        }
        captureAppError(err, { route: 'home', source: 'bulk_pdf_upload', fileName: file.name })
      }
      setBatchImport({ total: entries.length, completed: index + 1, entries: [...entries] })
    }

    const uploaded = entries.filter((entry) => entry.status === 'success').length
    const duplicates = entries.filter((entry) => entry.status === 'duplicate').length
    const failures = entries.filter((entry) => entry.status === 'failed').length
    const summary = [
      `${uploaded} uploaded`,
      duplicates ? `${duplicates} already in library` : null,
      failures ? `${failures} failed` : null,
    ].filter(Boolean).join(', ')
    addToast?.(summary, failures ? 'info' : 'success')
    setLoading(false)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const handlePdfUpload = async (event) => {
    const files = Array.from(event.target.files || [])
    const file = files[0]
    if (!file) return
    if (files.length > 1) {
      await handleBulkPdfUpload(files)
      return
    }
    const startedAt = startTimer()
    captureAction('upload_pdf_start', {
      route: 'home',
      fileSize: file.size,
    })
    setLoading(true)
    setError(null)
    try {
      const formData = new FormData()
      formData.append('pdf', file)
      const response = await axios.post('/api/papers/upload', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      })
      captureTiming('paper_load', elapsedSince(startedAt), {
        route: 'home',
        source: 'pdf_upload',
        paperId: response.data?.id,
        paperTitle: response.data?.title,
        fileSize: file.size,
      })
      captureAction('upload_pdf_complete', {
        route: 'home',
        paperId: response.data?.id,
        alreadyExists: Boolean(response.data?.alreadyExists),
      })
      if (response.data?.alreadyExists) {
        addToast?.('Paper already found, moving to the reader', 'success')
      } else {
        addToast?.('PDF uploaded, moving to the reader', 'success')
      }
      openPaper?.(response.data)
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to upload PDF')
      captureAppError(err, {
        route: 'home',
        source: 'pdf_upload',
        fileSize: file.size,
      })
    } finally {
      setLoading(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const runBackup = useCallback(async () => {
    setLoading(true)
    try {
      await axios.post('/api/backup')
      addToast?.('Backup saved to ~/.papyrus/backups/', 'success')
    } catch (err) {
      addToast?.(err.response?.data?.error || 'Backup failed', 'error')
    } finally {
      setLoading(false)
    }
  }, [addToast])

  // One key per destination. These replace the old slash commands.
  // Keyed commands come from lib/keymap.js; Backup is rare, so it's only typed in Find.
  const commands = useMemo(() => [
    { binding: ['global', 'library'], label: 'Library', run: () => onSearchQuery?.('') },
    { binding: ['home', 'add'], label: 'Add', run: () => enterMode('add') },
    { binding: ['home', 'upload'], label: 'Upload', run: () => fileInputRef.current?.click() },
    { binding: ['home', 'collections'], label: 'Collections', run: () => setPage('collections') },
    { binding: ['home', 'help'], label: 'Help', run: () => setPage('help') },
    { label: 'Backup', run: runBackup },
    { binding: ['home', 'settings'], label: 'Settings', run: () => setPage('settings') },
  ].map((command) => ({ ...command, key: command.binding ? keyLabel(...command.binding).toUpperCase() : null })), [enterMode, onSearchQuery, runBackup, setPage])

  const runCommand = useCallback((command) => {
    captureAction('home_key_command', { route: 'home', command: command.label.toLowerCase() })
    setFlashKey({ key: command.key, at: Date.now() })
    command.run()
  }, [])

  const findRows = useMemo(() => {
    const q = query.trim()
    if (mode !== 'find' || !q) return []
    const rows = []
    if (isArxivInput(q) || isHttpsUrl(q)) {
      rows.push({ kind: 'add', label: `Add ${getArxivId(q) ? `arXiv ${getArxivId(q)}` : 'this PDF link'}`, detail: 'fetch it into the library' })
      return rows
    }
    const completionRows = querySuggestions.map((suggestion) => ({
      kind: 'complete',
      suggestion,
      label: suggestion.label,
      detail: suggestion.detail,
    }))
    if (isFilterQuery) {
      rows.push(...completionRows)
      findLibraryQueryProblems(q, collectionList).forEach((problem) => rows.push({ kind: 'problem', ...problem }))
      rows.push({ kind: 'library', label: `Filter the library: ${q}`, detail: 'open Library with these filters' })
      return rows
    }
    if (q.length > 1) {
      commands
        .filter((command) => command.label.toLowerCase().startsWith(q.toLowerCase()))
        .forEach((command) => rows.push({ kind: 'command', command, label: command.label, detail: 'command' }))
    }
    liveResults.forEach((paper) => rows.push({
      kind: 'paper',
      paper,
      label: paper.title || paper.id,
      detail: [paper.year, paper.authors].filter(Boolean).join(' · ') || paper.id,
    }))
    // Filter-name completions ("st" → status:) sit below real results so Enter still searches.
    rows.push(...completionRows)
    rows.push({ kind: 'library', label: `Search the library for “${q}”`, detail: 'open Library with this query' })
    return rows
  }, [collectionList, commands, isFilterQuery, liveResults, mode, query, querySuggestions])

  useEffect(() => { setResultIndex(0) }, [query, mode])

  // Fit the results list to the space left below the bar, and keep the highlighted row in view.
  useLayoutEffect(() => {
    const list = resultsRef.current
    if (!list) return undefined
    const fit = () => {
      list.style.maxHeight = `${Math.max(160, window.innerHeight - list.getBoundingClientRect().top - 24)}px`
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [findRows.length, scene])

  useEffect(() => {
    resultsRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [resultIndex, findRows])

  const parsedAdd = useMemo(() => (mode === 'add' ? parseAddInput(addText) : []), [addText, mode])
  const addable = parsedAdd.filter((item) => item.kind === 'arxiv' || item.kind === 'link')

  // Enter adds and stays on Home; Ctrl+Enter adds and opens the Reader (one paper only: a batch never opens).
  const submitAdd = async ({ open = false } = {}) => {
    const inputs = addable.map((item) => item.token)
    if (!inputs.length) {
      setError(addText.trim() ? 'Nothing to add. Paste arXiv IDs, arXiv links, or HTTPS PDF links.' : null)
      return
    }
    clearBar()
    areaRef.current?.blur()
    if (inputs.length > 1) await handleBulkUrlImport(inputs)
    else if (isArxivInput(inputs[0])) await handleArxivAdd(inputs[0], { open })
    else await handleExternalPdfImport(inputs[0], { open })
  }

  const actOnRow = async (row, { open = false } = {}) => {
    if (!row) return
    const q = query.trim()
    if (row.kind === 'complete') {
      setQuery(row.suggestion.query)
      inputRef.current?.focus()
    } else if (row.kind === 'problem') {
      inputRef.current?.focus()
    } else if (row.kind === 'paper') {
      clearBar()
      openPaper?.(row.paper)
    } else if (row.kind === 'command') {
      clearBar()
      inputRef.current?.blur()
      runCommand(row.command)
    } else if (row.kind === 'library') {
      handleSearchLaunch(q)
    } else if (row.kind === 'add') {
      clearBar()
      inputRef.current?.blur()
      if (isArxivInput(q)) await handleArxivAdd(q, { open })
      else await handleExternalPdfImport(q, { open })
    }
  }

  const onFindKeyDown = (event) => {
    if (event.key === 'ArrowDown' || (event.ctrlKey && event.key === 'j')) {
      event.preventDefault()
      setResultIndex((index) => Math.min(index + 1, Math.max(0, findRows.length - 1)))
    } else if (event.key === 'ArrowUp' || (event.ctrlKey && event.key === 'k')) {
      event.preventDefault()
      setResultIndex((index) => Math.max(index - 1, 0))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      actOnRow(findRows[resultIndex], { open: event.ctrlKey || event.metaKey })
    } else if (isKey(event, 'home', 'complete') && querySuggestions.length) {
      event.preventDefault()
      const highlighted = findRows[resultIndex]
      setQuery((highlighted?.kind === 'complete' ? highlighted.suggestion : querySuggestions[0]).query)
    } else if (isKey(event, 'home', 'complete')) {
      event.preventDefault()
      setAddText(query)
      setQuery('')
      enterMode('add')
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (query) setQuery('')
      else inputRef.current?.blur()
    }
  }

  const onAddKeyDown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      submitAdd({ open: event.ctrlKey || event.metaKey })
    } else if (event.key === 'Tab' && !event.shiftKey) {
      event.preventDefault()
      setQuery(splitImportInputs(addText)[0] || '')
      setAddText('')
      enterMode('find')
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (addText) setAddText('')
      else {
        setMode('find')
        areaRef.current?.blur()
      }
    }
  }

  const onBarBlur = () => {
    requestAnimationFrame(() => {
      if (dockRef.current?.contains(document.activeElement)) return
      setIsFocused(false)
      if (mode === 'add' && !addText.trim()) setMode('find')
    })
  }

  const barFilled = mode === 'find' ? Boolean(query.trim()) : Boolean(addText.trim())
  const barActive = isFocused || barFilled

  /* ---------- scenes: greeting, then the desk; the bar stays under the greeting ---------- */

  // The bar lives outside the scroller (so its results can overflow), but it is pinned to the slot
  // under the greeting and scrolls away with it. It never docks at the top of the desk.
  useLayoutEffect(() => {
    const scroller = scrollRef.current
    const shell = shellRef.current
    if (!scroller || !shell) return undefined
    const sync = () => {
      setScene(Math.round(scroller.scrollTop / Math.max(1, scroller.clientHeight)))
      const slotTop = (slotRef.current?.getBoundingClientRect().top || 0) - shell.getBoundingClientRect().top
      if (dockRef.current) dockRef.current.style.top = `${slotTop}px`
    }
    const observer = new ResizeObserver(sync)
    observer.observe(shell)
    scroller.addEventListener('scroll', sync, { passive: true })
    document.fonts?.ready.then(sync)
    sync()
    return () => {
      observer.disconnect()
      scroller.removeEventListener('scroll', sync)
    }
  }, [])

  const goScene = useCallback((index) => {
    const scroller = scrollRef.current
    if (!scroller) return
    scroller.scrollTo({ top: Math.max(0, Math.min(index, 2)) * scroller.clientHeight, behavior: 'smooth' })
  }, [])
  const currentScene = () => {
    const scroller = scrollRef.current
    return scroller ? Math.round(scroller.scrollTop / Math.max(1, scroller.clientHeight)) : 0
  }
  const onDesk = () => currentScene() === 1

  const toggleKeys = useCallback(() => {
    setShowKeys((shown) => {
      try { localStorage.setItem('readxiv-home-show-keys', shown ? '0' : '1') } catch {}
      return !shown
    })
  }, [])

  /* ---------- keys ---------- */

  useEffect(() => {
    const onKeyDown = (event) => {
      // Ctrl+/ shows or hides every key hint on Home, even while typing.
      if (isKey(event, 'home', 'hints')) {
        event.preventDefault()
        toggleKeys()
        return
      }
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || isTypingTarget()) return
      const actions = [
        ['home', 'find', () => enterMode('find')],
        ['home', 'resume', () => continuePaper && openPaper?.(continuePaper)],
        ['home', 'wheelNext', () => { if (!onDesk()) goScene(1); stepWheel(1) }],
        ['home', 'wheelPrev', () => { if (!onDesk()) goScene(1); stepWheel(-1) }],
        ['home', 'sceneNext', () => goScene(currentScene() + 1)],
        ['home', 'scenePrev', () => goScene(currentScene() - 1)],
        ['global', 'back', () => goScene(0)],
      ]
      if (isKey(event, 'home', 'open')) {
        if (onDesk() && wheelPapers[wheelIndex]) {
          event.preventDefault()
          openPaper?.(wheelPapers[wheelIndex])
        }
        return
      }
      const action = actions.find(([section, id]) => isKey(event, section, id))
      if (action) {
        event.preventDefault()
        action[2]()
        return
      }
      const command = commands.find((item) => item.binding && isKey(event, ...item.binding))
      if (command) {
        event.preventDefault()
        runCommand(command)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [commands, continuePaper, enterMode, goScene, openPaper, runCommand, stepWheel, toggleKeys, wheelIndex, wheelPapers])

  // Arriving on Home focuses the bar: in Add mode when asked for (then the request is used up), else Find.
  useEffect(() => {
    if (!focusNonce) return
    if (startInAdd) {
      enterMode('add')
      onStartInAddConsumed?.()
    } else {
      enterMode('find')
    }
  }, [focusNonce, enterMode])

  useEffect(() => {
    if (!initialArxivInput) return
    if (handledInitialArxivInputRef.current === initialArxivInput) return
    handledInitialArxivInputRef.current = initialArxivInput
    handleArxivAdd(initialArxivInput).finally(() => {
      onInitialArxivInputConsumed?.()
    })
  }, [initialArxivInput])

  return (
    <div ref={shellRef} className={`home-shell ${barFilled ? 'is-searching' : ''} ${showKeys ? 'show-keys' : ''}`}>
      <div className="home-gradient-layer" />
      <div className="home-grain" />

      <div ref={scrollRef} className="home-scroll">
        <section className="home-scene home-scene-greeting" aria-label="Home">
          <div className="home-greeting">
            <p className="home-dateline">{dateline}</p>
            <h1 className="home-greeting-title">{greeting}</h1>
            <div ref={slotRef} className="home-bar-slot" aria-hidden="true" />
          </div>
          <button type="button" className="home-cue home-hint" onClick={() => goScene(1)} tabIndex={-1}>
            <kbd>↓</kbd> your desk
          </button>
        </section>

        <section className="home-scene home-scene-desk" aria-label="Desk">
          <HomeDesk
            continuePaper={continuePaper}
            importantPapers={wheelPapers}
            selectedIndex={wheelIndex}
            onSelect={selectWheel}
            openPaper={openPaper}
          />
        </section>

        <section className="home-scene home-scene-numbers" aria-label="Numbers">
          <HomeNumbers summary={homeSummary} />
        </section>
      </div>

      <nav className="home-rail" aria-label="Sections">
        {['Find', 'Desk', 'Numbers'].map((name, index) => (
          <span key={name} aria-current={scene === index} title={name} />
        ))}
      </nav>

      <div ref={dockRef} className="home-dock" data-active={barActive} data-mode={mode}>
        {collectionContext && (
          <div className="home-dock-context" style={{ borderColor: collectionContext.color || 'var(--secondary)' }}>
            <span>Adding papers to <strong>{collectionContext.name}</strong></span>
            <Button variant="ghost" size="link" onClick={onClearCollectionContext}>Clear</Button>
          </div>
        )}
        <div className="home-bar">
          <span className="home-bar-mode">{mode === 'find' ? 'Find' : 'Add'}</span>
          {mode === 'find' ? (
            <input
              ref={inputRef}
              className="home-bar-input readxiv-focus-delegated"
              type="text"
              value={query}
              placeholder="Search your library"
              aria-label="Search your library"
              autoComplete="off"
              spellCheck={false}
              disabled={loading}
              onChange={(event) => setQuery(event.target.value)}
              onFocus={() => setIsFocused(true)}
              onBlur={onBarBlur}
              onKeyDown={onFindKeyDown}
            />
          ) : (
            <textarea
              ref={areaRef}
              className="home-bar-area readxiv-focus-delegated"
              rows={1}
              value={addText}
              placeholder="Paste arXiv IDs, arXiv links, or PDF links. As many as you like."
              aria-label="Paste paper links to add"
              spellCheck={false}
              disabled={loading}
              onChange={(event) => setAddText(event.target.value)}
              onFocus={() => setIsFocused(true)}
              onBlur={onBarBlur}
              onKeyDown={onAddKeyDown}
            />
          )}
          {barActive && (
            <span className="home-bar-hint home-hint">
              {mode === 'find' ? <><kbd>Tab</kbd> {querySuggestions.length ? 'complete' : 'add'}</> : <><kbd>⏎</kbd> add <kbd>Ctrl ⏎</kbd> add &amp; read <kbd>Tab</kbd> find</>}
            </span>
          )}
        </div>

        {mode === 'find' && findRows.length > 0 && (
          <div ref={resultsRef} className="home-bar-out" role="listbox" aria-label="Results">
            {findRows.map((row, index) => (
              <button
                key={`${row.kind}-${row.paper?.id || row.label}`}
                type="button"
                role="option"
                aria-selected={index === resultIndex}
                className="home-row"
                data-kind={row.kind}
                tabIndex={-1}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setResultIndex(index)}
                onClick={() => actOnRow(row)}
              >
                <span className="home-row-glyph">
                  {row.kind === 'command' ? (row.command.key ? <kbd>{row.command.key}</kbd> : '›') : row.kind === 'add' ? '+' : row.kind === 'library' ? '⌕' : row.kind === 'complete' ? '→' : row.kind === 'problem' ? '!' : '↗'}
                </span>
                <span className="home-row-copy">
                  <strong>{row.label}</strong>
                  <small>{row.detail}</small>
                </span>
                <span className="home-row-act">{row.kind === 'complete' ? 'Tab' : row.kind === 'problem' ? '' : '⏎'}</span>
              </button>
            ))}
          </div>
        )}

        {mode === 'add' && parsedAdd.length > 0 && (
          <div className="home-bar-out" aria-live="polite">
            <div className="home-queue-head">
              <span><b>{addable.length}</b> ready{parsedAdd.length > addable.length ? ` · ${parsedAdd.length - addable.length} skipped` : ''}</span>
              <span className="home-hint"><kbd>⏎</kbd> add all</span>
            </div>
            <ol className="home-queue">
              {parsedAdd.map((item, index) => (
                <li key={`${item.token}-${index}`} data-kind={item.kind}>
                  <span className="home-queue-token">{item.id || item.token}</span>
                  <span className="home-queue-kind">
                    {item.kind === 'arxiv' ? 'arXiv' : item.kind === 'link' ? 'PDF link' : item.kind === 'repeat' ? 'duplicate' : 'not a paper link'}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>

      <p className="home-keys home-hint" aria-label="Keyboard commands">
        {commands.filter((command) => command.key).map((command) => (
          <span key={flashKey?.key === command.key ? `${command.key}-${flashKey.at}` : command.key} className={flashKey?.key === command.key ? 'is-hit' : ''}>
            <kbd>{command.key}</kbd>{command.label}
          </span>
        ))}
      </p>

      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,application/pdf"
        multiple
        className="hidden"
        onChange={handlePdfUpload}
      />

      {batchImport && (
        <section aria-live="polite" className="fixed bottom-5 right-5 z-[1000] max-h-[min(28rem,calc(100vh-2.5rem))] w-[min(31rem,calc(100vw-2.5rem))] overflow-auto rounded-[10px] border border-divider bg-surface-1 p-4 shadow-elevation-3">
          <div className="mb-3 flex items-center justify-between gap-4">
            <strong className="text-small">Importing papers</strong>
            <Button variant="ghost" size="link" onClick={() => setBatchImport(null)}>Dismiss</Button>
          </div>
          <div className="mb-3 font-code text-very-small text-text-muted">
            {batchImport.completed} / {batchImport.total} processed
          </div>
          <div className="grid gap-1.5">
            {batchImport.entries.map((entry, index) => {
              const label = entry.title || entry.query
              const detail = entry.status === 'success' ? 'Added'
                : entry.status === 'duplicate' ? 'Already in library'
                  : entry.status === 'failed' ? entry.error
                    : entry.status === 'importing' ? 'Importing…' : 'Waiting'
              const color = entry.status === 'failed' ? '#f87171'
                : entry.status === 'success' || entry.status === 'duplicate' ? '#4ade80' : 'var(--muted)'
              return (
                <div key={`${entry.query}-${index}`} className="rounded-md border border-divider px-2.5 py-2">
                  <div className="truncate text-small">{label}</div>
                  <div className="mt-0.5 truncate font-code text-very-small" style={{ color }}>{detail}</div>
                </div>
              )
            })}
          </div>
        </section>
      )}

    </div>
  )
}
