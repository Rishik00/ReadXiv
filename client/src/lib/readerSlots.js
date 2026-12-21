import { useCallback, useEffect, useMemo, useState } from 'react'
import axios from 'axios'
import { preloadPdfFiles } from './pdfCache'

export const DEFAULT_READER_SLOTS = 3
export const MAX_READER_SLOTS = 9

// Server rows [{ slot, paper }] -> an array of `cap` entries where index i holds slot i+1's paper or null.
// Slots above the cap are kept on the server but hidden, so lowering the cap in Settings is undoable.
const toSlotArray = (rows, cap) => {
  const slots = Array.from({ length: cap }, () => null)
  for (const { slot, paper } of rows) if (slot >= 1 && slot <= cap) slots[slot - 1] = paper
  return slots
}

/**
 * The tabs behind Ctrl+1…9 / g1…g9, which are also your important papers: starring a paper (*) gives it
 * the lowest free number, Ctrl+N in the Library puts it at number N, and unstarring or finishing frees it.
 * At most `cap` tabs (Settings), deliberately small; the app refuses a star once they're full.
 * `preload` loads the tab PDFs into memory (only worth it while the Reader is open).
 * Returns { slots, toggleSlot(index, paper), reloadSlots() }; toggleSlot resolves to true if the paper is
 * now in the slot. Call reloadSlots after a star changes somewhere else.
 */
export function useReaderSlots({ cap, preload, refreshKey }) {
  const [rows, setRows] = useState([])
  const [reloadNonce, setReloadNonce] = useState(0)

  // Reload the saved slots whenever refreshKey changes (page switches, deleted papers, edits).
  useEffect(() => {
    let cancelled = false
    axios.get('/api/papers/slots')
      .then(({ data }) => { if (!cancelled) setRows(Array.isArray(data) ? data : []) })
      .catch(() => { if (!cancelled) setRows([]) })
    return () => { cancelled = true }
  }, [refreshKey, reloadNonce])

  const slots = useMemo(() => toSlotArray(rows, Math.max(0, cap)), [rows, cap])
  const slotPdfKey = slots.map((paper) => paper?.id || '').join(',')

  useEffect(() => {
    if (!preload) return
    preloadPdfFiles(slotPdfKey.split(',').filter(Boolean).map((id) => `/api/reader/${id}/pdf`))
  }, [preload, slotPdfKey])

  const toggleSlot = useCallback(async (index, paper) => {
    const { data } = await axios.put(`/api/papers/slots/${index + 1}`, { paperId: paper.id })
    setRows(Array.isArray(data?.slots) ? data.slots : [])
    return Boolean(data?.pinned)
  }, [])

  const reloadSlots = useCallback(() => setReloadNonce((value) => value + 1), [])

  return { slots, toggleSlot, reloadSlots }
}
