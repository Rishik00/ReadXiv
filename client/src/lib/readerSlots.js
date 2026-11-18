import { useEffect, useState } from 'react'
import axios from 'axios'
import { preloadPdfFiles } from './pdfCache'

export const DEFAULT_READER_SLOTS = 3
export const MAX_READER_SLOTS = 9

const unfinished = (paper) => paper.status !== 'done'
const importantSince = (paper) => paper.important_at || paper.updated_at || paper.created_at || ''

/**
 * The papers behind Ctrl+1…9 in the Reader. Deliberately small: at most `cap` papers, and finishing a
 * paper frees its slot. For important papers the server unstars a paper when it's marked done, so a done
 * paper here was re-starred on purpose and keeps its slot; collection slots skip done papers.
 * Source is the collection you opened the Reader from, otherwise your important papers, oldest star first.
 */
export function useReaderSlots({ active, collection, cap, refreshKey }) {
  const [slots, setSlots] = useState([])
  const collectionId = collection?.id || null

  useEffect(() => {
    if (!active || cap < 1) {
      setSlots([])
      return undefined
    }
    let cancelled = false
    const request = collectionId
      ? axios.get('/api/papers', { params: { collectionId, pageSize: 50 } })
          .then(({ data }) => (Array.isArray(data?.items) ? data.items : []).slice().reverse().filter(unfinished))
      : axios.get('/api/papers/important')
          .then(({ data }) => (Array.isArray(data) ? data : []).slice().sort((a, b) => importantSince(a).localeCompare(importantSince(b))))
    request
      .then((papers) => {
        if (cancelled) return
        const next = papers.slice(0, cap)
        setSlots(next)
        preloadPdfFiles(next.map((paper) => `/api/reader/${paper.id}/pdf`))
      })
      .catch(() => { if (!cancelled) setSlots([]) })
    return () => { cancelled = true }
  }, [active, cap, collectionId, refreshKey])

  return slots
}
