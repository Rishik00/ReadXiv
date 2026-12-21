// Review: again, lets separate local and lib imports. 
// Question: tell me, why not do typescript for this to encode static types. 
// Question: what does this page do? Why is it called SearchWorkBench? 
import { useEffect, useMemo, useRef, useState } from 'react'
import axios from 'axios'
import TodoistTaskModal, { paperHasTodoistTask } from '../components/TodoistTaskModal'
import CollectionAssignModal from '../components/CollectionAssignModal'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { DialogHeader, Modal, ModalContent, ModalFooter } from '../components/ui/modal'
import { Textarea } from '../components/ui/textarea'
import { captureAction, captureAppError, captureTiming, elapsedSince, startTimer } from '../lib/instrumentation'
import { findLibraryQueryProblems, nextStatus, suggestLibraryQuery, useCollectionList } from '../lib/libraryQuery'
import { displayKey, isKey, isTypingTarget, keyIndex, keyLabel } from '../lib/keymap'
import { IS_IPAD } from '../lib/device'

/** Key hint for the actions rail, read from the keymap so it always matches the handler. */
const keyHint = (section, id) => {
  const key = displayKey(keyLabel(section, id))
  return key.length === 1 ? key.toUpperCase() : key
}

// Review: this is a rule of thumb, if a function is not being used more than 3-4 times commonly across the file or many files I wouldn't be putting in a utility function 
// But, at the same time if the function is being used for a purpose then it should be specified in a comment/docstring. 
function isPlaceholderTitle(title, id) {
  // Question: why do this? why not just do typescript? 
  const value = String(title || '').trim()
  if (!value) return true
  return /^arxiv:/i.test(value) || value === id
}

function needsMetadataFetch(paper) {
  if (!paper?.id || String(paper.id).startsWith('local-')) return false
  return isPlaceholderTitle(paper.title, paper.id) || !String(paper.abstract || '').trim()
}

function formatDateAdded(value) {
  if (!value) return 'Unknown'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Unknown'
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date)
}

// Question: what is default? 
export default function SearchWorkbench({
  initialQuery = '',
  queryLaunchId,
  focusNonce,
  focusOnMount = true,
  setPage,
  onBack,
  onAddPapers,
  openPaper,
  addToast,
  workspaceState,
  onWorkspaceStateChange,
  collectionFilter,
  onClearCollectionFilter,
  readerSlots = [],
  onToggleReaderSlot,
  onReaderSlotsChanged,
}) {
  // Question: Why do we have these many UseState calls? why are we going to track the state of all of these things? 
  const [query, setQuery] = useState(workspaceState?.query ?? initialQuery)
  const [results, setResults] = useState([])
  const [loading, setLoading] = useState(true)
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [currentPage, setCurrentPage] = useState(workspaceState?.currentPage || 1)
  const [total, setTotal] = useState(0)
  const [pageSize] = useState(10)
  const [totalPages, setTotalPages] = useState(1)
  const [actionsOpen, setActionsOpen] = useState(false)
  // iPad: double-tap a paper row to toggle the right-hand toolbar (the keyboard
  // keyboard toggle has no touch equivalent). Safari doesn't fire dblclick
  // reliably on touch, so we time two taps on the same row ourselves.
  const lastRowTapRef = useRef({ index: -1, at: 0 })
  const handleRowTap = (idx) => {
    setSelectedIndex(idx)
    setFocusPanel('stack')
    if (!IS_IPAD) return
    const now = Date.now()
    const last = lastRowTapRef.current
    if (last.index === idx && now - last.at < 350) {
      lastRowTapRef.current = { index: -1, at: 0 }
      setActionsOpen((open) => !open)
      return
    }
    lastRowTapRef.current = { index: idx, at: now }
  }
  const [focusPanel, setFocusPanel] = useState('stack')
  const [todoistModalPaper, setTodoistModalPaper] = useState(null)
  const [todoistEntry, setTodoistEntry] = useState(null)
  const [todoistLoading, setTodoistLoading] = useState(false)
  const [deletingPaperId, setDeletingPaperId] = useState(null)
  const [fetchingMetadataId, setFetchingMetadataId] = useState(null)
  const [metadataEditPaper, setMetadataEditPaper] = useState(null)
  const [metadataDraft, setMetadataDraft] = useState({ title: '', authors: '', abstract: '' })
  const [metadataSaving, setMetadataSaving] = useState(false)
  const [publication, setPublication] = useState(null)
  const [publicationLoading, setPublicationLoading] = useState(false)
  // Collections the selected paper belongs to, shown in the Details list of the actions rail.
  const [paperCollections, setPaperCollections] = useState([])
  const [collectionModalPaper, setCollectionModalPaper] = useState(null)
  const inputRef = useRef(null)
  const collectionList = useCollectionList()
  const [searchFocused, setSearchFocused] = useState(false)
  const [queryMenuIndex, setQueryMenuIndex] = useState(0)
  const [queryMenuDismissed, setQueryMenuDismissed] = useState(false)
  const queryMenuRows = useMemo(() => [
    ...suggestLibraryQuery(query, collectionList).map((suggestion) => ({ kind: 'complete', suggestion, label: suggestion.label, detail: suggestion.detail })),
    ...findLibraryQueryProblems(query, collectionList).map((problem) => ({ kind: 'problem', ...problem })),
  ], [collectionList, query])
  // activeElement covers programmatic focus in windows that don't fire focus events (e.g. unfocused windows).
  const searchHasFocus = searchFocused || (typeof document !== 'undefined' && document.activeElement === inputRef.current)
  const queryMenuOpen = searchHasFocus && !queryMenuDismissed && queryMenuRows.length > 0
  useEffect(() => {
    setQueryMenuIndex(0)
    setQueryMenuDismissed(false)
  }, [query])
  const queryMenuRef = useRef(null)
  useEffect(() => {
    queryMenuRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [queryMenuIndex, queryMenuOpen])
  const acceptQueryMenuRow = (row) => {
    if (row?.kind === 'complete') setQuery(row.suggestion.query)
    inputRef.current?.focus()
  }
  // The search box drives its own completion menu; the page-level shortcuts ignore keys while it's focused.
  const onSearchKeyDown = (event) => {
    if (!queryMenuOpen) return
    const completions = queryMenuRows.filter((row) => row.kind === 'complete')
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setQueryMenuIndex((index) => Math.max(0, Math.min(index + step, queryMenuRows.length - 1)))
    } else if ((event.key === 'Tab' && !event.shiftKey) || event.key === 'Enter') {
      if (!completions.length) return
      event.preventDefault()
      const highlighted = queryMenuRows[queryMenuIndex]
      acceptQueryMenuRow(highlighted?.kind === 'complete' ? highlighted : completions[0])
    } else if (event.key === 'Escape') {
      event.preventDefault()
      setQueryMenuDismissed(true)
    }
  }
  const listRef = useRef(null)
  const stackPaneRef = useRef(null)
  const dosPaneRef = useRef(null)
  const dosBodyRef = useRef(null)
  const prevPaperIdRef = useRef(null)
  const pageBarRef = useRef(null)
  const previousQueryRef = useRef(query)
  const workspaceSnapshotRef = useRef({
    query,
    currentPage,
    selectedPaperId: workspaceState?.selectedPaperId || null,
    listScrollTop: workspaceState?.listScrollTop || 0,
  })
  const shouldRestoreScrollRef = useRef(Number(workspaceState?.listScrollTop) > 0)
  const selectedPaper = results[selectedIndex] || null

  // Load the selected paper's collections. Runs when the selection changes while the actions rail is
  // open (that's where Details shows them) and after the collection dialog changes something.
  // The list is cleared first so a previous paper's collections are never shown for this one.
  const selectedPaperIdRef = useRef(null)
  const loadPaperCollections = async (paperId = selectedPaper?.id) => {
    if (!paperId) return
    const { data } = await axios.get(`/api/collections/paper/${encodeURIComponent(paperId)}`)
    if (selectedPaperIdRef.current === paperId) setPaperCollections(Array.isArray(data) ? data : [])
  }
  useEffect(() => {
    selectedPaperIdRef.current = selectedPaper?.id || null
    setPaperCollections([])
    if (!selectedPaper?.id || !actionsOpen) return
    loadPaperCollections(selectedPaper.id).catch(() => {})
  }, [selectedPaper?.id, actionsOpen])

  useEffect(() => {
    if (!selectedPaper?.id || !actionsOpen) {
      return undefined
    }
    let cancelled = false
    setPublicationLoading(true)
    axios.get(`/api/publish/${encodeURIComponent(selectedPaper.id)}`)
      .then(({ data }) => { if (!cancelled) setPublication(data) })
      .catch(() => { if (!cancelled) setPublication(null) })
      .finally(() => { if (!cancelled) setPublicationLoading(false) })
    return () => { cancelled = true }
  }, [selectedPaper?.id, actionsOpen])

  const handlePublishNotes = async () => {
    if (!selectedPaper?.id || publicationLoading) return
    setPublicationLoading(true)
    try {
      const { data } = await axios.post(`/api/publish/${encodeURIComponent(selectedPaper.id)}`)
      setPublication(data)
      addToast?.(data.message || 'Published', data.unchanged ? 'info' : 'success')
    } catch (error) {
      const message = error.response?.data?.error || 'Could not publish notes'
      addToast?.(message, 'error')
      captureAppError(error, { route: 'search', source: 'publish_notes', paperId: selectedPaper.id })
    } finally {
      setPublicationLoading(false)
    }
  }

  const handlePreviewNotes = () => {
    if (!selectedPaper?.id) return
    window.open(
      `/api/publish/${encodeURIComponent(selectedPaper.id)}/preview`,
      '_blank',
      'noopener,noreferrer'
    )
  }

  const openInSystemBrowser = (url) => {
    if (!url) return false
    if (window.electron?.openExternal) window.electron.openExternal(url)
    else window.open(url, '_blank', 'noopener,noreferrer')
    return true
  }

  const paperSourceUrl = (paper = selectedPaper) => paper?.url
    || (paper?.id && !paper.id.startsWith('local') ? `https://arxiv.org/abs/${paper.id}` : null)

  const handleOpenInBrowser = () => {
    const url = paperSourceUrl()
    if (!openInSystemBrowser(url)) {
      addToast?.('No paper link available', 'error')
      return
    }
    captureAction('open_paper_in_browser', { route: 'search', paperId: selectedPaper.id, url })
  }

  const handleOpenPublishedNotes = async () => {
    if (!selectedPaper?.id) return
    try {
      const currentPublication = publication?.publishedUrl
        ? publication
        : (await axios.get(`/api/publish/${encodeURIComponent(selectedPaper.id)}`)).data
      if (!currentPublication?.publishedUrl) {
        addToast?.('Notes have not been published', 'info')
        return
      }
      openInSystemBrowser(currentPublication.publishedUrl)
      captureAction('open_published_notes', { route: 'search', paperId: selectedPaper.id })
    } catch (error) {
      captureAppError(error, { route: 'search', source: 'open_published_notes', paperId: selectedPaper.id })
      addToast?.('Could not open published notes', 'error')
    }
  }

  const handleUnpublishNotes = async () => {
    if (!selectedPaper?.id || publicationLoading) return
    if (!window.confirm(`Remove the published notes for "${selectedPaper.title || selectedPaper.id}"?`)) return
    setPublicationLoading(true)
    try {
      const { data } = await axios.delete(`/api/publish/${encodeURIComponent(selectedPaper.id)}`)
      setPublication((current) => ({ ...current, published: false, publishedUrl: null, changed: true }))
      addToast?.(data.message || 'Unpublished', 'success')
    } catch (error) {
      addToast?.(error.response?.data?.error || 'Could not unpublish notes', 'error')
    } finally {
      setPublicationLoading(false)
    }
  }

  // * stars / unstars. A star is a tab (one list), so starring is refused once every allowed tab is
  // taken; the server gives the paper the lowest free number.
  const handleToggleImportant = async () => {
    if (!selectedPaper?.id) return
    const nextImportant = Number(selectedPaper.important) !== 1
    if (nextImportant && readerSlots.filter(Boolean).length >= readerSlots.length) {
      addToast?.(readerSlots.length ? `All ${readerSlots.length} tabs are taken. Unstar or finish one first.` : 'Tabs are off (turn them on in Settings)', 'info')
      return
    }
    try {
      const { data } = await axios.patch(`/api/papers/${encodeURIComponent(selectedPaper.id)}`, {
        important: nextImportant,
      })
      updateSelectedPaper(() => ({ ...selectedPaper, ...data }))
      onReaderSlotsChanged?.()
      addToast?.(nextImportant ? 'Starred, and added to your tabs' : 'Unstarred, and removed from your tabs', 'success')
    } catch (error) {
      addToast?.(error.response?.data?.error || 'Could not update important papers', 'error')
    }
  }

  // r / Reproduce action: on sends the paper to the Notion database "Reproduction Letters" (the server
  // reuses a row with the same arXiv ID); off only clears the flag in ReadXiv and keeps the Notion row.
  // Not optimistic, because turning it on can fail (no token, database not shared) and the error is shown.
  const [reproducingId, setReproducingId] = useState(null)
  const handleToggleReproduce = async () => {
    if (!selectedPaper?.id || reproducingId) return
    const paper = selectedPaper
    const reproduce = Number(paper.reproduce) !== 1
    setReproducingId(paper.id)
    try {
      const { data } = await axios.post(`/api/papers/${encodeURIComponent(paper.id)}/reproduce`, { reproduce })
      // Update by id: the selection may have moved while Notion answered.
      setResults((prev) => prev.map((row) => (row.id === paper.id ? { ...row, ...data.paper } : row)))
      if (!reproduce) addToast?.('Reproduce off. The Notion row is kept.', 'success')
      else addToast?.(data.notion?.created ? 'Sent to Reproduction Letters' : 'Already in Reproduction Letters', 'success')
    } catch (error) {
      addToast?.(error.response?.data?.error || 'Could not reach ReadXiv to update Reproduce', 'error')
    } finally {
      setReproducingId(null)
    }
  }

  // Apply a query launched from Home only when a new launch arrives, so edits in the box stick.
  const appliedLaunchIdRef = useRef(queryLaunchId)
  useEffect(() => {
    if (appliedLaunchIdRef.current === queryLaunchId) return
    appliedLaunchIdRef.current = queryLaunchId
    setQuery(initialQuery)
    setCurrentPage(1)
  }, [initialQuery, queryLaunchId])

  useEffect(() => {
    if (!focusNonce || !focusOnMount) return undefined
    const timer = setTimeout(() => inputRef.current?.focus(), 0)
    return () => clearTimeout(timer)
  }, [focusNonce, focusOnMount])

  useEffect(() => {
    if (previousQueryRef.current === query) return
    previousQueryRef.current = query
    setCurrentPage(1)
  }, [query])

  useEffect(() => {
    let cancelled = false
    const timer = setTimeout(async () => {
      const startedAt = startTimer()
      setLoading(true)
      try {
        const { data } = await axios.get('/api/papers', {
          params: {
            q: query.trim(),
            page: currentPage,
            pageSize,
            collectionId: collectionFilter?.id || undefined,
          },
        })
        if (cancelled) return
        const items = Array.isArray(data?.items) ? data.items : []
        setResults(items)
        setTotal(Number.isFinite(data?.total) ? data.total : items.length)
        setTotalPages(Number.isFinite(data?.totalPages) ? data.totalPages : 1)
        setCurrentPage(Number.isFinite(data?.page) ? data.page : 1)
        setSelectedIndex((prev) => {
          if (items.length === 0) return 0
          const restoredIndex = items.findIndex((paper) => paper.id === workspaceState?.selectedPaperId)
          if (restoredIndex >= 0) return restoredIndex
          return Math.min(prev, items.length - 1)
        })
        captureTiming('page_load', elapsedSince(startedAt), {
          route: 'search',
          source: 'search_results',
          queryLength: query.trim().length,
          page: currentPage,
          resultCount: items.length,
          total: Number.isFinite(data?.total) ? data.total : items.length,
        })
      } catch (error) {
        if (cancelled) return
        console.error('Error loading search page:', error)
        captureAppError(error, {
          route: 'search',
          source: 'search_results',
          queryLength: query.trim().length,
          page: currentPage,
        })
        setResults([])
        setTotal(0)
        setTotalPages(1)
        setSelectedIndex(0)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }, 140)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query, currentPage, pageSize, collectionFilter?.id])

  useEffect(() => {
    if (loading) return
    onWorkspaceStateChange?.({
      query,
      currentPage,
      selectedPaperId: selectedPaper?.id || null,
      listScrollTop: listRef.current?.scrollTop || 0,
    })
  }, [currentPage, loading, onWorkspaceStateChange, query, selectedPaper?.id])

  useEffect(() => {
    workspaceSnapshotRef.current = {
      query,
      currentPage,
      selectedPaperId: selectedPaper?.id || null,
      listScrollTop: listRef.current?.scrollTop || workspaceSnapshotRef.current.listScrollTop || 0,
    }
  }, [currentPage, query, selectedPaper?.id])

  useEffect(() => () => {
    onWorkspaceStateChange?.({
      ...workspaceSnapshotRef.current,
      listScrollTop: listRef.current?.scrollTop || workspaceSnapshotRef.current.listScrollTop || 0,
    })
  }, [onWorkspaceStateChange])

  useEffect(() => {
    if (loading || !shouldRestoreScrollRef.current) return
    const frame = requestAnimationFrame(() => {
      if (listRef.current) listRef.current.scrollTop = workspaceState?.listScrollTop || 0
      shouldRestoreScrollRef.current = false
    })
    return () => cancelAnimationFrame(frame)
  }, [loading, workspaceState?.listScrollTop])

  const selectedNeedsMetadata = needsMetadataFetch(selectedPaper)
  const selectedMetadataFetching = fetchingMetadataId === selectedPaper?.id
  const selectedIsOpenReview = selectedPaper?.source === 'openreview'
  const selectedScheduleState = (() => {
    if (!selectedPaper?.todoist_task_id) return 'Unscheduled'
    if (todoistLoading) return 'Checking'
    if (todoistEntry?.stale) return 'Stale'
    if (todoistEntry?.todoist) return 'Scheduled'
    return 'Linked'
  })()
  const selectedDetails = selectedPaper ? [
    { label: 'Status', value: selectedPaper.status || 'queued', status: selectedPaper.status || 'queued' },
    { label: 'State', value: Number(selectedPaper.offline_pinned) === 1 ? 'Offline' : 'Online' },
    { label: 'ID', value: selectedPaper.id || 'Unknown' },
    { label: 'Year', value: selectedPaper.year || 'Unknown' },
    { label: 'Pages', value: selectedPaper.total_pages || selectedPaper.page_count || 'Unknown' },
    { label: 'Date added', value: formatDateAdded(selectedPaper.created_at) },
    { label: 'Schedule', value: selectedScheduleState },
    { label: 'Collections', value: paperCollections.length ? paperCollections.map((item) => item.name).join(', ') : 'None', multiline: true },
    { label: 'Authors', value: selectedPaper.authors || 'Unknown', multiline: true },
  ] : []

  useEffect(() => {
    if (!selectedPaper?.id) {
      setTodoistEntry(null)
      setTodoistLoading(false)
      return
    }
    if (!selectedPaper.todoist_task_id) {
      setTodoistEntry({ stale: false, todoist: null })
      setTodoistLoading(false)
      return
    }

    let cancelled = false
    setTodoistLoading(true)
    axios
      .post('/api/todoist/resolve-papers', { paperIds: [selectedPaper.id] })
      .then(({ data }) => {
        if (cancelled) return
        const entry = data && typeof data === 'object' ? data[selectedPaper.id] : null
        setTodoistEntry(entry || { stale: true, todoist: null })
      })
      .catch(() => {
        if (!cancelled) setTodoistEntry({ stale: true, todoist: null })
      })
      .finally(() => {
        if (!cancelled) setTodoistLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [selectedPaper?.id, selectedPaper?.todoist_task_id])

  // Question: not feeling comfortable with these many arrow functions, any reason why we'd prefer doing this? 
  useEffect(() => {
    const row = listRef.current?.querySelector(`[data-index="${selectedIndex}"]`)
    row?.scrollIntoView?.({ block: 'nearest', behavior: 'auto' })
  }, [selectedIndex])

  const totalLabel = useMemo(() => {
    if (total === 0) return 'No papers'
    if (query.trim()) return `${total} matches`
    return `${total} papers`
  }, [query, total])

  const refreshSelectedTodoist = () => {
    if (!selectedPaper?.id) return
    setTodoistEntry(null)
    setTodoistLoading(false)
    axios
      .post('/api/todoist/resolve-papers', { paperIds: [selectedPaper.id] })
      .then(({ data }) => {
        const entry = data && typeof data === 'object' ? data[selectedPaper.id] : null
        setTodoistEntry(entry || { stale: true, todoist: null })
      })
      .catch(() => {
        setTodoistEntry({ stale: true, todoist: null })
      })
  }

  const updateSelectedPaper = (updater) => {
    if (!selectedPaper) return
    setResults((prev) => prev.map((paper, idx) => (idx === selectedIndex ? updater(paper) : paper)))
  }

  const handleOpenSelected = () => {
    if (!selectedPaper) return
    if (selectedPaper.source === 'openreview') {
      handleOpenInBrowser()
      return
    }
    onWorkspaceStateChange?.({
      query,
      currentPage,
      selectedPaperId: selectedPaper.id,
      listScrollTop: listRef.current?.scrollTop || 0,
    })
    captureAction('search_open_selected_paper', {
      route: 'search',
      paperId: selectedPaper.id,
      paperTitle: selectedPaper.title,
      index: selectedIndex,
    })
    openPaper?.(selectedPaper)
  }

  const handleCycleStatus = async () => {
    if (!selectedPaper) return
    const newStatus = nextStatus(selectedPaper.status)
    try {
      const { data } = await axios.patch(`/api/papers/${selectedPaper.id}`, { status: newStatus })
      updateSelectedPaper(() => ({ ...selectedPaper, ...data }))
      // Finishing unstars the paper on the server, which frees its tab.
      if (newStatus === 'done') onReaderSlotsChanged?.()
      captureAction('paper_status_change', {
        route: 'search',
        paperId: selectedPaper.id,
        fromStatus: selectedPaper.status || 'queued',
        toStatus: newStatus,
      })
      addToast?.(`Status: ${newStatus}`, 'success')
    } catch (error) {
      captureAppError(error, { route: 'search', source: 'paper_status_change', paperId: selectedPaper.id })
      addToast?.('Could not update status', 'error')
    }
  }

  const handleOfflineToggle = async () => {
    if (!selectedPaper) return
    const next = !Number(selectedPaper.offline_pinned)
    try {
      const { data } = await axios.post(`/api/papers/${selectedPaper.id}/offline`, { enabled: next })
      updateSelectedPaper(() => ({ ...selectedPaper, ...data }))
      captureAction('paper_offline_toggle', {
        route: 'search',
        paperId: selectedPaper.id,
        enabled: next,
      })
      addToast?.(next ? 'Offline copy ready' : 'Offline copy removed', 'success')
    } catch (err) {
      const msg = err.response?.data?.error || err.message || 'Offline update failed'
      addToast?.(msg, 'error')
    }
  }

  const handleDeletePaper = async () => {
    if (!selectedPaper || deletingPaperId) return
    const confirmed = window.confirm(`Delete "${selectedPaper.title}" from your library?`)
    if (!confirmed) return
    setDeletingPaperId(selectedPaper.id)
    try {
      await axios.delete(`/api/papers/${selectedPaper.id}`)
      captureAction('paper_delete', {
        route: 'search',
        paperId: selectedPaper.id,
        paperTitle: selectedPaper.title,
      })
      addToast?.('Paper deleted', 'success')
      if (results.length === 1 && currentPage > 1) {
        setCurrentPage((p) => Math.max(1, p - 1))
      } else {
        setResults((prev) => prev.filter((paper) => paper.id !== selectedPaper.id))
        setTotal((prev) => Math.max(0, prev - 1))
        setSelectedIndex((prev) => Math.max(0, Math.min(prev, results.length - 2)))
      }
    } catch (error) {
      captureAppError(error, { route: 'search', source: 'paper_delete', paperId: selectedPaper.id })
      addToast?.('Could not delete paper', 'error')
    } finally {
      setDeletingPaperId(null)
    }
  }

  // Ctrl+N on the selected paper: pin it to reader slot N, or unpin it if it's already there.
  // readerSlots has one entry per allowed slot (the Settings cap), so a higher N is refused.
  const handleToggleReaderSlot = async (index) => {
    if (!selectedPaper || !onToggleReaderSlot) return
    if (index >= readerSlots.length) {
      addToast?.(readerSlots.length ? `Only ${readerSlots.length} tabs (change in Settings)` : 'Tabs are off (turn them on in Settings)', 'info')
      return
    }
    try {
      const pinned = await onToggleReaderSlot(index, selectedPaper)
      // A tab is a star: keep the row's star in step (a paper this one replaced loses its star on the server).
      updateSelectedPaper(() => ({ ...selectedPaper, important: pinned ? 1 : 0 }))
      addToast?.(pinned ? `Starred, in tab ${index + 1}` : `Unstarred, removed from tab ${index + 1}`, 'success')
    } catch (error) {
      addToast?.(error.response?.data?.error || 'Could not update reader slot', 'error')
    }
  }

  const handleCopyLink = () => {
    if (!selectedPaper) return
    const url = paperSourceUrl()
    if (!url) { addToast?.('No link available', 'error'); return }
    navigator.clipboard.writeText(url)
      .then(() => {
        captureAction('copy_paper_link', { route: 'search', paperId: selectedPaper.id })
        addToast?.('Link copied', 'success')
      })
      .catch((error) => {
        captureAppError(error, { route: 'search', source: 'copy_paper_link', paperId: selectedPaper.id })
        addToast?.('Could not copy', 'error')
      })
  }

  const openMetadataEditor = (paper = selectedPaper) => {
    if (!paper) return
    setMetadataEditPaper(paper)
    setMetadataDraft({
      title: paper.title || '',
      authors: paper.authors || '',
      abstract: paper.abstract || '',
    })
  }

  const handleSaveMetadata = async (event) => {
    event?.preventDefault?.()
    if (!metadataEditPaper?.id || metadataSaving) return
    const payload = {
      title: metadataDraft.title.trim() || metadataEditPaper.title || metadataEditPaper.id,
      authors: metadataDraft.authors.trim(),
      abstract: metadataDraft.abstract.trim(),
    }
    setMetadataSaving(true)
    try {
      const { data } = await axios.patch(`/api/papers/${metadataEditPaper.id}`, payload)
      setResults((prev) => prev.map((paper) => (paper.id === data.id ? { ...paper, ...data } : paper)))
      setMetadataEditPaper(null)
      captureAction('paper_metadata_save', {
        route: 'search',
        paperId: metadataEditPaper.id,
      })
      addToast?.('Paper details saved', 'success')
    } catch (error) {
      captureAppError(error, { route: 'search', source: 'paper_metadata_save', paperId: metadataEditPaper.id })
      addToast?.('Could not save paper details', 'error')
    } finally {
      setMetadataSaving(false)
    }
  }

  const handleFetchMetadata = async (paper = selectedPaper) => {
    if (!paper?.id || fetchingMetadataId) return
    setFetchingMetadataId(paper.id)
    try {
      const { data } = await axios.post(`/api/papers/${encodeURIComponent(paper.id)}/fetch-metadata`)
      setResults((prev) => prev.map((item) => (item.id === data.id ? { ...item, ...data } : item)))
      captureAction('paper_metadata_fetch', {
        route: 'search',
        paperId: paper.id,
      })
      addToast?.('Paper details filled', 'success')
    } catch (error) {
      captureAppError(error, { route: 'search', source: 'paper_metadata_fetch', paperId: paper.id })
      addToast?.('Fetch failed', 'error')
    } finally {
      setFetchingMetadataId(null)
    }
  }

  const changePage = (nextPage) => {
    const target = Math.max(1, Math.min(nextPage, totalPages))
    if (target === currentPage) return
    captureAction('search_page_change', {
      route: 'search',
      fromPage: currentPage,
      toPage: target,
      totalPages,
    })
    setCurrentPage(target)
    setSelectedIndex(0)
    setFocusPanel('stack')
  }

  // ── scroll active page square into view ──────────────────────────────────────
  useEffect(() => {
    const bar = pageBarRef.current
    if (!bar) return
    bar.querySelector('[data-active="true"]')?.scrollIntoView({ inline: 'center', behavior: 'auto', block: 'nearest' })
  }, [currentPage])

  // ── panel entrance animation on mount ────────────────────────────────────────
  useEffect(() => {
    const animIn = (el, delay) => {
      if (!el) return
      el.style.opacity = '0'
      el.style.transform = 'translateY(10px)'
      el.style.transition = 'none'
      requestAnimationFrame(() => requestAnimationFrame(() => {
        el.style.transition = `opacity .38s ${delay}ms cubic-bezier(.16,1,.3,1), transform .38s ${delay}ms cubic-bezier(.16,1,.3,1)`
        el.style.opacity = '1'
        el.style.transform = 'none'
      }))
    }
    animIn(stackPaneRef.current, 0)
    animIn(dosPaneRef.current, 55)
  }, [])

  // ── dossier cross-fade when selected paper changes ────────────────────────────
  useEffect(() => {
    const id = selectedPaper?.id
    if (!id || !prevPaperIdRef.current) { prevPaperIdRef.current = id; return }
    if (id === prevPaperIdRef.current) return
    prevPaperIdRef.current = id
    const el = dosBodyRef.current
    if (!el) return
    el.style.opacity = '0.3'
    el.style.transform = 'translateY(5px)'
    el.style.transition = 'none'
    requestAnimationFrame(() => requestAnimationFrame(() => {
      el.style.transition = 'opacity .2s ease, transform .2s cubic-bezier(.16,1,.3,1)'
      el.style.opacity = '1'
      el.style.transform = 'none'
    }))
  }, [selectedPaper?.id])

  // The actions rail (Tab). Built once so the rail and the keyboard (j/k + Enter while the rail has
  // focus) always show and run the same list. Labels are sentence case, like the rest of the app.
  const railActions = [
    { name: selectedIsOpenReview ? 'Open in browser' : 'Open in Reader', sub:null, key:keyHint('library','open'), onClick: handleOpenSelected },
    selectedNeedsMetadata ? {
      name: selectedMetadataFetching ? 'Fetching metadata…' : 'Fetch metadata',
      sub:null,
      key:keyHint('library','metadata'),
      onClick: () => handleFetchMetadata(selectedPaper),
      disabled: selectedMetadataFetching,
    } : null,
    { name:'Copy link', sub:null, key:keyHint('paper','copyLink'), onClick: handleCopyLink },
    { name:'Open in browser', sub:null, key:keyHint('library','browser'), onClick: handleOpenInBrowser },
    { name:'Cycle status', sub:null, key:keyHint('paper','status'), onClick: handleCycleStatus },
    { name:'Preview and publish notes', sub:null, key:keyHint('library','preview'), onClick: handlePreviewNotes, disabled: publicationLoading || !publication },
    publication?.publishedUrl ? { name:'Open published notes', sub:null, key:keyHint('library','notes'), onClick: handleOpenPublishedNotes } : null,
    publication?.published ? { name:'Unpublish notes', sub:null, key:null, danger:true, onClick: handleUnpublishNotes, disabled: publicationLoading } : null,
    { name: Number(selectedPaper?.important) === 1 ? 'Remove important mark' : 'Mark as important', sub:null, key:keyHint('paper','important'), onClick: handleToggleImportant },
    { name: Number(selectedPaper?.reproduce) === 1 ? 'Stop reproducing' : 'Reproduce', sub:null, key:keyHint('library','reproduce'), onClick: handleToggleReproduce, disabled: reproducingId === selectedPaper?.id, busyLabel:'Sending to Notion…' },
    { name: paperHasTodoistTask(selectedPaper) ? 'Edit schedule' : 'Schedule', sub:null, key:keyHint('library','schedule'), onClick: () => selectedPaper && setTodoistModalPaper(selectedPaper) },
    { name: Number(selectedPaper?.offline_pinned) === 1 ? 'Remove offline copy' : 'Keep available offline', sub:null, key:keyHint('library','offline'), onClick: handleOfflineToggle },
    { name:'Assign to collection', sub:null, key:keyHint('paper','collection'), onClick: () => selectedPaper && setCollectionModalPaper(selectedPaper) },
    { name:'Delete paper', sub:null, key:keyHint('library','delete'), danger: true, onClick: handleDeletePaper, disabled: deletingPaperId === selectedPaper?.id, busyLabel:'Deleting…' },
  ].filter(Boolean)

  // Which rail action j/k has highlighted. Starts at the top for each paper and each time the rail opens.
  const [railIndex, setRailIndex] = useState(0)
  useEffect(() => { setRailIndex(0) }, [selectedPaper?.id, actionsOpen])
  useEffect(() => {
    if (focusPanel !== 'actions') return
    document.querySelector(`[data-rail-index="${railIndex}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [focusPanel, railIndex])

  useEffect(() => {
    const moveSelection = (delta) => {
      if (results.length === 0) return
      setSelectedIndex((prev) => Math.max(0, Math.min(prev + delta, results.length - 1)))
      setFocusPanel('stack')
    }

    const movePanel = (direction) => {
      const panels = actionsOpen ? ['stack', 'dossier', 'actions'] : ['stack', 'dossier']
      const current = panels.indexOf(focusPanel)
      const next = current + direction
      if (next >= 0 && next < panels.length) setFocusPanel(panels[next])
    }

    // j/k act on whichever panel has focus (h/l move it): results pick a paper, details scroll the
    // abstract, actions move the highlight.
    const moveInFocusedPanel = (delta) => {
      if (focusPanel === 'dossier') {
        dosBodyRef.current?.scrollBy({ top: delta * 120, behavior: 'auto' })
      } else if (focusPanel === 'actions' && actionsOpen) {
        setRailIndex((index) => Math.max(0, Math.min(index + delta, railActions.length - 1)))
      } else {
        moveSelection(delta)
      }
    }

    // Keys come from lib/keymap.js (library + paper sections), which is also what Help shows.
    const onKeyDown = (event) => {
      if (event.defaultPrevented) return
      const inputFocused = isTypingTarget()

      if (isKey(event, 'global', 'back')) {
        event.preventDefault()
        if (inputFocused) {
          inputRef.current?.blur()
          setFocusPanel('stack')
        } else if (actionsOpen) {
          setActionsOpen(false)
          setFocusPanel('dossier')
        } else {
          // Same Back as every other page: return to wherever Library was opened from.
          onBack?.()
        }
        return
      }
      if (inputFocused) return

      const actions = [
        ['library', 'actions', () => {
          setActionsOpen((prev) => !prev)
          setFocusPanel((prev) => (!actionsOpen ? 'actions' : prev === 'actions' ? 'dossier' : prev))
        }],
        ['library', 'search', () => inputRef.current?.focus()],
        ['library', 'down', () => moveInFocusedPanel(1)],
        ['library', 'up', () => moveInFocusedPanel(-1)],
        ['library', 'panelLeft', () => movePanel(-1)],
        ['library', 'panelRight', () => movePanel(1)],
        ['library', 'prevPage', () => changePage(currentPage - 1)],
        ['library', 'nextPage', () => changePage(currentPage + 1)],
        ['library', 'open', () => {
          if (focusPanel === 'actions') {
            const action = railActions[railIndex]
            if (action && !action.disabled) action.onClick()
          } else {
            handleOpenSelected()
          }
        }],
        ['library', 'browser', handleOpenInBrowser],
        ['library', 'notes', handleOpenPublishedNotes],
        ['library', 'preview', () => actionsOpen && handlePreviewNotes()],
        ['library', 'schedule', () => {
          if (!actionsOpen) setActionsOpen(true)
          if (selectedPaper) setTodoistModalPaper(selectedPaper)
          setFocusPanel('actions')
        }],
        ['library', 'offline', handleOfflineToggle],
        ['library', 'reproduce', handleToggleReproduce],
        ['library', 'edit', openMetadataEditor],
        ['library', 'metadata', () => selectedNeedsMetadata && handleFetchMetadata(selectedPaper)],
        ['library', 'delete', handleDeletePaper],
        ['paper', 'status', handleCycleStatus],
        ['paper', 'important', handleToggleImportant],
        ['paper', 'collection', () => selectedPaper && setCollectionModalPaper(selectedPaper)],
        ['paper', 'copyLink', handleCopyLink],
      ]
      // Ctrl+1…9: put the selected paper in that reader slot, or take it out if it's already there.
      const slotIndex = keyIndex(event, 'library', 'slot')
      if (slotIndex >= 0) {
        event.preventDefault()
        handleToggleReaderSlot(slotIndex)
        return
      }
      // Shift+Delete and Ctrl+1…9 are the only shortcuts here with a modifier; everything else is a bare key.
      if ((event.ctrlKey || event.metaKey || event.altKey) && !isKey(event, 'library', 'delete')) return
      const match = actions.find(([section, id]) => isKey(event, section, id))
      if (!match) return
      event.preventDefault()
      match[2]()
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [actionsOpen, currentPage, fetchingMetadataId, focusPanel, query, railActions, railIndex, results.length, selectedNeedsMetadata, selectedPaper, onBack, totalPages, paperCollections, readerSlots, onToggleReaderSlot, reproducingId])

  // ── inline style helpers ──────────────────────────────────────────────────────
  // Panel box. The panel that has keyboard focus (h/l) gets a brighter border so you can see where j/k go.
  const paneBase = (active) => ({
    background: 'color-mix(in srgb, var(--surface) 94%, var(--background))',
    border: `1px solid ${active ? 'var(--focus-ring)' : 'var(--border)'}`,
    borderRadius: '8px',
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    minHeight: 0,
    transition: 'border-color .18s ease',
  })

  return (
    <div className="rx-workbench">

      {/* ── Pagination bar — centered, bigger squares ──────────── */}
      {/* ── Board ──────────────────────────────────────────────── */}
      <div className="rx-workbench-board" data-actions-open={actionsOpen}>

        {/* Stack - library search lives inside here now */}
        <section ref={stackPaneRef} style={paneBase(focusPanel === 'stack')}>
          {/* Search input as the pane header */}
          <div className="relative flex shrink-0 items-center gap-2 border-b border-divider px-3 py-3.5">
            <div className="rx-library-search min-w-0 flex-1">
              <input
                ref={inputRef}
                className="readxiv-focus-delegated w-full min-w-0 border-0 bg-transparent font-ui text-medium font-medium text-text"
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onSearchKeyDown}
                onFocus={() => setSearchFocused(true)}
                onBlur={() => setSearchFocused(false)}
                placeholder="Your Library…  try status:reading"
                autoComplete="off"
                spellCheck={false}
              />
            </div>
            <div className="flex shrink-0 items-center gap-1.5 border-l border-divider pl-2">
              <span className="whitespace-nowrap font-code text-small text-text-muted">{totalLabel}</span>
            </div>
            {queryMenuOpen && (
              <div ref={queryMenuRef} className="rx-query-menu" role="listbox" aria-label="Filter suggestions">
                {queryMenuRows.map((row, index) => (
                  <button
                    key={`${row.kind}-${row.label}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    className="rx-query-menu-row"
                    data-kind={row.kind}
                    aria-selected={index === queryMenuIndex}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setQueryMenuIndex(index)}
                    onClick={() => acceptQueryMenuRow(row)}
                  >
                    <strong>{row.label}</strong>
                    <small>{row.detail}</small>
                    {row.kind === 'complete' && <kbd>Tab</kbd>}
                  </button>
                ))}
              </div>
            )}
          </div>
          {collectionFilter && <div className="flex items-center justify-between gap-2 border-b border-divider bg-[color-mix(in_srgb,var(--accent)_7%,transparent)] px-3 py-2"><span className="font-code text-very-small text-accent">collection: {collectionFilter.name}</span><Button variant="ghost" size="link" onClick={onClearCollectionFilter}>Clear</Button></div>}

          {/* Results. Placeholder rows only show on the very first load; after that the previous results
              stay on screen (slightly dimmed) until the new ones arrive, so typing doesn't flicker. */}
          <div
            ref={listRef}
            aria-busy={loading}
            style={{ flex:1, overflowY:'auto', padding:'6px', opacity: loading && results.length ? 0.6 : 1, transition: 'opacity .15s ease' }}
          >
            {loading && results.length === 0 ? (
              <div style={{ display:'flex', flexDirection:'column', gap:'5px' }}>
                {[1,2,3,4,5].map(i => (
                  <div key={i} className="rx-list-skeleton-row">
                    <div className="skeleton-shimmer" style={{ height:'13px', width:'80%', borderRadius:'3px', marginBottom:'8px' }} />
                    <div className="skeleton-shimmer" style={{ height:'8px', width:'45%', borderRadius:'3px', marginBottom:'8px' }} />
                    <div className="skeleton-shimmer" style={{ height:'8px', width:'62%', borderRadius:'3px' }} />
                  </div>
                ))}
              </div>
            ) : results.length === 0 ? (
              <div className="rx-empty-state">
                <div className="rx-empty-state-inner">
                  {/* Empty states always offer the next step: clear the search, or go add papers. */}
                  <div className="rx-empty-state-title">
                    {query.trim() ? 'No matching papers' : collectionFilter ? 'This collection is empty' : 'Your library is empty'}
                  </div>
                  <div className="rx-empty-state-copy">
                    {query.trim()
                      ? 'Try a title word, author name, or arXiv ID.'
                      : 'Paste arXiv links or PDF links, and they will show up here.'}
                  </div>
                  <div className="mt-4">
                    {query.trim() ? (
                      <Button variant="secondary" onClick={() => { setQuery(''); inputRef.current?.focus() }}>Clear search</Button>
                    ) : (
                      <Button variant="secondary" onClick={() => onAddPapers?.(collectionFilter || null)}>
                        {collectionFilter ? `Add papers to ${collectionFilter.name}` : 'Add papers'}
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div style={{ display:'flex', flexDirection:'column', gap:'5px' }}>
                {results.map((paper, idx) => {
                  const active = idx === selectedIndex
                  return (
                    <button
                      key={paper.id}
                      type="button"
                      data-index={idx}
                      onClick={() => handleRowTap(idx)}
                      className="rx-paper-row animate-stagger-fade"
                      data-active={active}
                      data-collection-colored={Boolean(paper.collection_color)}
                      style={{
                        animationDelay: `${Math.min(idx, 7) * 30}ms`,
                        ...(paper.collection_color ? { '--collection-color': paper.collection_color } : {}),
                      }}
                    >
                      <div className="rx-paper-title" style={{ marginBottom:'6px' }}>
                        {Number(paper.important) === 1 && <span title="Important" style={{ color:'#f5c451', marginRight:'6px' }}>★</span>}
                        {paper.title}
                      </div>
                      <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:'8px' }}>
                        <span className="rx-paper-row-meta rx-meta">{paper.id}</span>
                        <span className="rx-status-mark" data-status={paper.status || 'queued'}>
                          <span className="rx-status-dot" />
                          <span>{paper.status || 'queued'}</span>
                        </span>
                      </div>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </section>

        {/* Dossier */}
        <section ref={dosPaneRef} style={{ ...paneBase(focusPanel === 'dossier'), position:'relative' }}>
          <div style={{ position:'absolute', inset:0, pointerEvents:'none', background:'linear-gradient(180deg, color-mix(in srgb, var(--foreground) 1.5%, transparent), transparent 42%)', zIndex:0 }} />
          <div ref={dosBodyRef} style={{ flex:1, overflowY:'auto', padding:'28px 22px 16px', display:'flex', flexDirection:'column', gap:'11px', position:'relative', zIndex:1 }}>
            {!selectedPaper ? (
              <div className="flex flex-1 items-center justify-center text-center font-code text-small text-text-muted">
                Select a paper from the results.
              </div>
            ) : (
              <>
                <h2 className="rx-dossier-title m-0 max-w-[56rem] border-b border-divider pb-3.5 font-medium leading-[1.18] text-text">
                  {selectedPaper.title || selectedPaper.id}
                </h2>

                {selectedIsOpenReview ? (
                  <div
                    role="note"
                    className="text-very-small"
                    style={{
                      border:'1px solid color-mix(in srgb, #f59e0b 46%, var(--border))',
                      background:'color-mix(in srgb, #f59e0b 9%, transparent)',
                      borderRadius:'7px',
                      color:'color-mix(in srgb, #fbbf24 82%, var(--foreground))',
                      lineHeight:1.55,
                      padding:'9px 11px',
                    }}
                  >
                    <strong className="text-very-small tracking-[0.07em]">WARNING</strong>
                    <span style={{ display:'block', marginTop:'3px' }}>
                      OpenReview papers cannot be opened in ReadXiv yet. Press <kbd className="font-code text-very-small">Enter</kbd> to open this paper in your browser.
                    </span>
                  </div>
                ) : null}

                {selectedNeedsMetadata ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="secondary"
                      size="small"
                      onClick={() => handleFetchMetadata(selectedPaper)}
                      disabled={selectedMetadataFetching}
                    >
                      {selectedMetadataFetching ? 'Fetching metadata…' : 'Fetch metadata'}
                    </Button>
                  </div>
                ) : null}

                {/* chips — bigger and bolder */}
                {/* authors */}
                {/* abstract */}
                <div className="text-very-small font-bold uppercase tracking-[0.08em] text-text-muted">
                  Abstract
                </div>
                <p className="m-0 flex-1 overflow-y-auto pr-1 text-medium leading-[1.72] text-text">
                  {selectedPaper.abstract || 'No abstract available.'}
                </p>
              </>
            )}
          </div>
        </section>

        {/* Actions rail */}
        {actionsOpen && (
          <aside className="animate-actions-in" style={paneBase(focusPanel === 'actions')}>
            <div className="shrink-0 px-5 pb-2 pt-3.5 text-very-small font-bold uppercase tracking-[0.08em] text-text-muted">
              Actions
            </div>
            <div style={{ flex:1, overflowY:'auto', padding:'6px', display:'flex', flexDirection:'column', gap:'1px' }}>
              {railActions.map((act, actIndex) => (
                <button
                  key={act.name}
                  type="button"
                  data-rail-index={actIndex}
                  data-active={focusPanel === 'actions' && actIndex === railIndex}
                  onClick={act.onClick}
                  disabled={!selectedPaper || act.disabled}
                  className={'rx-rail-action ' + (act.danger
                    ? 'flex w-full items-center justify-between gap-2.5 rounded-[7px] border border-transparent bg-transparent px-2.5 py-2 text-left transition-colors hover:border-red-500/25 hover:bg-red-500/[0.07] disabled:opacity-40'
                    : 'flex w-full items-center justify-between gap-2.5 rounded-[7px] border border-transparent bg-transparent px-2.5 py-2 text-left transition-colors hover:border-divider hover:bg-foreground/[0.05] disabled:opacity-40')
                  }
                >
                  <div>
                    <div className="rx-action-name font-medium" style={{ color: act.danger ? 'var(--danger)' : 'var(--text)' }}>{act.busyLabel && act.disabled ? act.busyLabel : act.name}</div>
                    {act.sub && <div className="mt-0.5 text-very-small text-text-muted">{act.sub}</div>}
                  </div>
                  {act.key ? (
                    <span className="shrink-0 whitespace-nowrap rounded border border-divider px-1.5 py-0.5 font-code text-very-small text-text-muted">{act.key}</span>
                  ) : null}
                </button>
              ))}
              <div className="mx-2.5 mb-1 mt-3 border-t border-divider pt-3">
                <div className="mb-2 text-very-small font-bold uppercase tracking-[0.08em] text-text-muted">
                  Details
                </div>
                <div className="flex flex-col gap-2">
                  {selectedDetails.map((item) => (
                    <div key={item.label} className="grid grid-cols-[76px_minmax(0,1fr)] items-baseline gap-2.5">
                      <div className="font-code text-very-small text-text-muted">
                        {item.label}
                      </div>
                      <div className="min-w-0 font-code text-very-small text-text" style={{
                        overflow:'hidden',
                        textOverflow: item.multiline ? 'clip' : 'ellipsis',
                        whiteSpace: item.multiline ? 'normal' : 'nowrap',
                        lineHeight: item.multiline ? 1.45 : undefined,
                      }}>
                        {item.status ? (
                          <span className="rx-status-mark" data-status={item.status}>
                            <span className="rx-status-dot" />
                            <span>{item.value}</span>
                          </span>
                        ) : item.value}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </aside>
        )}
      </div>

      {totalPages > 1 && (
        <div
          ref={pageBarRef}
          className="flex shrink-0 items-center justify-center gap-1 overflow-x-auto py-0.5 [scrollbar-width:none]"
        >
          {Array.from({ length: totalPages }, (_, i) => i + 1).map(page => {
            const active = page === currentPage
            return (
              <button
                key={page}
                type="button"
                data-active={active}
                onClick={() => changePage(page)}
                style={{
                  flexShrink: 0,
                  width: '34px', height: '34px',
                  borderRadius: '8px',
                  border: `1px solid ${active ? 'var(--control-border)' : 'var(--border)'}`,
                  background: active ? 'var(--surface-2)' : 'transparent',
                  color: active ? 'var(--foreground)' : 'var(--muted)',
                  fontWeight: active ? 700 : 400,
                  cursor: 'pointer',
                  transition: 'all .12s ease',
                  display: 'grid',
                  placeItems: 'center',
                }}
                className={`text-very-small ${active ? '' : 'hover:border-secondary/40 hover:text-foreground hover:bg-foreground/[0.07]'}`}
              >
                {page}
              </button>
            )
          })}
        </div>
      )}

      {todoistModalPaper && (
        <TodoistTaskModal
          paper={todoistModalPaper}
          addToast={addToast}
          onCreated={(taskId) => {
            setResults((prev) => prev.map((paper) => (
              paper.id === todoistModalPaper.id ? { ...paper, todoist_task_id: taskId } : paper
            )))
            refreshSelectedTodoist()
          }}
          onUpdated={refreshSelectedTodoist}
          onClose={() => setTodoistModalPaper(null)}
        />
      )}
      {collectionModalPaper && <CollectionAssignModal paper={collectionModalPaper} onClose={() => setCollectionModalPaper(null)} onChanged={() => loadPaperCollections(collectionModalPaper.id).catch(() => {})} addToast={addToast} />}
      {metadataEditPaper && (
          <Modal
            as="form"
            open
            onClose={() => !metadataSaving && setMetadataEditPaper(null)}
            onSubmit={handleSaveMetadata}
            className="max-w-2xl"
            aria-labelledby="edit-paper-details-title"
          >
            <DialogHeader
              title="Edit paper details"
              titleId="edit-paper-details-title"
              onClose={() => setMetadataEditPaper(null)}
              closeDisabled={metadataSaving}
            />
            <ModalContent className="space-y-4">
              <label className="block">
                <span className="mb-1 block text-very-small font-medium uppercase tracking-wider text-muted">Title</span>
                <Input
                  value={metadataDraft.title}
                  onChange={(e) => setMetadataDraft((prev) => ({ ...prev, title: e.target.value }))}
                  autoFocus
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-very-small font-medium uppercase tracking-wider text-muted">Authors</span>
                <Input
                  value={metadataDraft.authors}
                  onChange={(e) => setMetadataDraft((prev) => ({ ...prev, authors: e.target.value }))}
                  placeholder="Comma-separated names"
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-very-small font-medium uppercase tracking-wider text-muted">Abstract</span>
                <Textarea
                  value={metadataDraft.abstract}
                  onChange={(e) => setMetadataDraft((prev) => ({ ...prev, abstract: e.target.value }))}
                  rows={9}
                  className="resize-y"
                />
              </label>
            </ModalContent>
            <ModalFooter>
              <Button
                variant="ghost"
                onClick={() => setMetadataEditPaper(null)}
                disabled={metadataSaving}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={metadataSaving}
              >
                {metadataSaving ? 'Saving…' : 'Save'}
              </Button>
            </ModalFooter>
          </Modal>
      )}
    </div>
  )
}
