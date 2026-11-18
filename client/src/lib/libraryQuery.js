import { useEffect, useState } from 'react'
import axios from 'axios'

// Mirrors server/utils/libraryQuery.js: the server filters, this side explains and completes.
export const STATUSES = ['queued', 'reading', 'writing', 'done']

/** The status the `s` key moves a paper to: queued → reading → writing → done → queued. */
export const nextStatus = (status) => STATUSES[(STATUSES.indexOf(status || 'queued') + 1) % STATUSES.length]
const FILTER_KEYS = ['status', 'notes', 'collection']
const TOKEN = /(?:[^\s"]+|"[^"]*"?)+/g
const FILTER_TOKEN = /^(status|notes|collection|keyword):(.*)$/i
const YES = new Set(['yes', 'y', 'true', '1'])
const NO = new Set(['no', 'n', 'false', '0', 'none'])

const normalize = (name) => String(name || '').trim().toLowerCase().replace(/\s+/g, '-')
const quoteIfNeeded = (name) => (/\s/.test(name) ? `"${name}"` : name)

export const hasFilterTokens = (query) => /(^|\s)(status|notes|collection|keyword):/i.test(query)

function tokenize(query) {
  return [...String(query || '').matchAll(TOKEN)].map((match) => ({
    raw: match[0],
    start: match.index,
    end: match.index + match[0].length,
  }))
}

// Filters that can match nothing (unknown status, collection, or notes value), so the menu can say why.
export function findLibraryQueryProblems(query, collections = []) {
  return tokenize(query).flatMap(({ raw }) => {
    const match = raw.match(FILTER_TOKEN)
    if (!match) return []
    const key = match[1].toLowerCase()
    const value = match[2].replace(/"/g, '')
    const parts = value.split(',').map((part) => part.trim().toLowerCase()).filter(Boolean)
    if (!parts.length) return []
    if (key === 'status') {
      const unknown = parts.filter((part) => !STATUSES.some((status) => status.startsWith(part)))
      return unknown.map((part) => ({ label: `No status “${part}”`, detail: STATUSES.join(' · ') }))
    }
    if (key === 'notes') {
      return YES.has(value.toLowerCase()) || NO.has(value.toLowerCase()) ? [] : [{ label: `notes:${value} isn’t a filter`, detail: 'yes · no' }]
    }
    if (key === 'collection' && collections.length) {
      const unknown = parts.filter((part) => !collections.some((collection) => normalize(collection.name).startsWith(normalize(part))))
      return unknown.map((part) => ({ label: `No collection “${part}”`, detail: collections.map((collection) => collection.name).join(' · ') }))
    }
    return []
  })
}

// Completions for the token under the caret (only when the caret is at the end of the text).
export function suggestLibraryQuery(query, collections = []) {
  const text = String(query || '')
  const last = tokenize(text).at(-1)
  if (!last || last.end !== text.length) return []
  const complete = (insert, label, detail) => ({
    label,
    detail,
    query: `${text.slice(0, last.start)}${insert}${insert.endsWith(':') ? '' : ' '}`,
  })

  const match = last.raw.match(FILTER_TOKEN)
  if (!match) {
    const partial = last.raw.toLowerCase()
    return FILTER_KEYS
      .filter((key) => key.startsWith(partial))
      .map((key) => complete(`${key}:`, `${key}:`, key === 'status' ? STATUSES.join(' · ') : key === 'notes' ? 'yes · no' : 'by name'))
  }

  const key = match[1].toLowerCase()
  const value = match[2].replace(/"/g, '')
  const commaAt = value.lastIndexOf(',')
  const chosen = value.slice(0, commaAt + 1)
  const partial = value.slice(commaAt + 1).toLowerCase()
  const taken = new Set(chosen.split(',').map((part) => part.trim().toLowerCase()).filter(Boolean))

  let candidates = []
  if (key === 'status') candidates = STATUSES.filter((status) => !taken.has(status))
  else if (key === 'notes' && !chosen) candidates = ['yes', 'no']
  else if (key === 'collection') {
    candidates = collections.map((collection) => collection.name).filter((name) => !taken.has(name.toLowerCase()))
  }
  return candidates
    .filter((candidate) => normalize(candidate).startsWith(normalize(partial)) && candidate.toLowerCase() !== partial)
    .map((candidate) => {
      const collection = key === 'collection' && collections.find((item) => item.name === candidate)
      const detail = collection && Number.isFinite(Number(collection.paper_count)) ? `${collection.paper_count} ${Number(collection.paper_count) === 1 ? 'paper' : 'papers'}` : ''
      return complete(`${key}:${chosen}${quoteIfNeeded(candidate)}`, candidate, detail)
    })
}

export function useCollectionList() {
  const [collections, setCollections] = useState([])
  useEffect(() => {
    let cancelled = false
    axios.get('/api/collections')
      .then(({ data }) => { if (!cancelled) setCollections(Array.isArray(data) ? data : []) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])
  return collections
}
