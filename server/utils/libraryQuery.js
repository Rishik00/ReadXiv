import fs from 'fs-extra';
import path from 'path';

// Keep in sync with client/src/lib/libraryQuery.js, which parses the same grammar for chips and autocomplete.
const STATUSES = ['queued', 'reading', 'writing', 'done'];
const YES = new Set(['yes', 'y', 'true', '1']);
const NO = new Set(['no', 'n', 'false', '0', 'none']);
const TOKEN = /(?:[^\s"]+|"[^"]*"?)+/g;

export const normalizeCollectionName = (name) => String(name || '').trim().toLowerCase().replace(/\s+/g, '-');

// Splits a Library query into filter tokens and the leftover keyword text.
// Grammar: status:reading (prefixes and commas ok, e.g. status:read,q), notes:yes|no,
// collection:aisi or collection:"Long Name" (prefixes and commas ok), keyword:<word>; any bare word is a keyword.
export function parseLibraryQuery(raw) {
  const filters = { statuses: null, notes: null, collections: null };
  const keywords = [];
  for (const token of String(raw || '').match(TOKEN) || []) {
    const match = token.match(/^(status|notes|collection|keyword):(.*)$/i);
    if (!match) {
      keywords.push(token.replace(/"/g, ''));
      continue;
    }
    const key = match[1].toLowerCase();
    const value = match[2].replace(/"/g, '').toLowerCase();
    const parts = value.split(',').map((part) => part.trim()).filter(Boolean);
    // A bare "status:" is still being typed; ignore it instead of emptying the list.
    if (key !== 'notes' && !parts.length) continue;
    if (key === 'keyword') {
      keywords.push(value);
    } else if (key === 'status') {
      const wanted = parts.flatMap((part) => STATUSES.filter((status) => status.startsWith(part)));
      // An unknown status should match nothing rather than silently match everything.
      filters.statuses = [...new Set([...(filters.statuses || []), ...wanted])];
    } else if (key === 'notes') {
      if (YES.has(value)) filters.notes = true;
      else if (NO.has(value)) filters.notes = false;
    } else if (key === 'collection') {
      filters.collections = [...(filters.collections || []), ...parts.map(normalizeCollectionName)];
    }
  }
  return { filters, keyword: keywords.join(' ') };
}

// The default notes file is only headings, so any other non-empty line counts as written notes.
function hasWrittenNotes(notesDir, paperId) {
  try {
    const content = fs.readFileSync(path.join(notesDir, `${paperId}.md`), 'utf8');
    return content.split('\n').some((line) => line.trim() && !line.trim().startsWith('#'));
  } catch {
    return false;
  }
}

// collectionNamesByPaper maps paper id -> normalized collection names; only needed for collection filters.
export function applyLibraryFilters(papers, filters, notesDir, collectionNamesByPaper = new Map()) {
  return papers.filter((paper) => {
    if (filters.statuses !== null && !filters.statuses.includes(paper.status || 'queued')) return false;
    if (filters.collections !== null) {
      const names = collectionNamesByPaper.get(paper.id) || [];
      if (!filters.collections.some((wanted) => names.some((name) => name.startsWith(wanted)))) return false;
    }
    if (filters.notes !== null && hasWrittenNotes(notesDir, paper.id) !== filters.notes) return false;
    return true;
  });
}
