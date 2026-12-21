import express from 'express';
import axios from 'axios';
import { getDB, saveDB } from '../db.js';
import { createHash, randomUUID } from 'crypto';
import { pipeline } from 'stream/promises';
import { Transform } from 'stream';
import dns from 'dns/promises';
import net from 'net';
import fs from 'fs-extra';
import path from 'path';
import multer from 'multer';
import { PAPYRUS_DIR } from '../db.js';
import { applyLibraryFilters, normalizeCollectionName, parseLibraryQuery } from '../utils/libraryQuery.js';
import Fuse from 'fuse.js';
import { extractArxivId, fetchArxivMetadata } from './arxiv.js';
import { buildPaperDigestNotes } from '../utils/noteTemplates.js';
import { checkReproductionSetup, ensureReproductionRow, ReproduceError } from '../reproductionNotion.js';

const router = express.Router();
const upload = multer({ dest: path.join(PAPYRUS_DIR, 'tmp') });
const MAX_EXTERNAL_PDF_BYTES = 100 * 1024 * 1024;
const MAX_EXTERNAL_PDF_REDIRECTS = 5;

// Helper to convert sql.js rows to objects
function rowToObject(row, columns) {
  const obj = {};
  columns.forEach((col, i) => {
    obj[col] = row[i];
  });
  return obj;
}

async function fetchPaperById(id) {
  const db = await getDB();
  const result = db.exec('SELECT * FROM papers WHERE id = ?', [id]);
  if (result.length === 0 || result[0].values.length === 0) return null;
  return rowToObject(result[0].values[0], result[0].columns);
}

function isPlaceholderTitle(title, id) {
  const value = String(title || '').trim();
  if (!value) return true;
  return /^arxiv:/i.test(value) || value === id;
}

function hasUsableMetadata(metadata, paper) {
  if (!metadata || typeof metadata !== 'object') return false;
  const hasTitle = metadata.title && !isPlaceholderTitle(metadata.title, paper.id);
  const hasAbstract = Boolean(String(metadata.abstract || '').trim());
  return hasTitle || hasAbstract;
}

function resolvePaperArxivId(paper) {
  if (!paper) return null;
  return (
    extractArxivId(String(paper.id || '')) ||
    extractArxivId(String(paper.url || '')) ||
    extractArxivId(String(paper.pdf_url || '')) ||
    null
  );
}

function extractNotesTitle(content) {
  const match = String(content || '').match(/^#\s+(.+?)\s*$/m);
  return match ? match[1].trim() : null;
}

function replaceFirstNotesTitle(content, nextTitle) {
  if (!content || !String(content).trim()) return `# ${nextTitle}\n`;
  if (/^#\s+.+?\s*$/m.test(content)) {
    return String(content).replace(/^#\s+.+?\s*$/m, `# ${nextTitle}`);
  }
  return `# ${nextTitle}\n\n${String(content).trimStart()}`;
}

async function syncNotesTitleForMetadataFetch(paper, nextTitle) {
  if (!nextTitle || isPlaceholderTitle(nextTitle, paper.id)) return;

  const notesPath = path.join(PAPYRUS_DIR, 'notes', `${paper.id}.md`);
  if (!(await fs.pathExists(notesPath))) return;

  const content = await fs.readFile(notesPath, 'utf8');
  const currentTitle = extractNotesTitle(content);
  if (!currentTitle) return;

  const rest = String(content)
    .replace(/^#\s+.+?\s*$/m, '')
    .trim();
  const safeToUpdate =
    isPlaceholderTitle(currentTitle, paper.id) ||
    currentTitle === paper.title ||
    (rest === '' && currentTitle);

  if (!safeToUpdate || currentTitle === nextTitle) return;
  await fs.writeFile(notesPath, replaceFirstNotesTitle(content, nextTitle), 'utf8');
}

async function downloadToFile(url, destination) {
  const temporaryPath = `${destination}.download-${randomUUID()}`;
  try {
    const response = await axios.get(url, {
      responseType: 'stream',
      timeout: 120000,
      maxRedirects: 5,
      headers: { 'User-Agent': 'ReadXiv/1.0' },
    });
    await pipeline(response.data, fs.createWriteStream(temporaryPath));
    await fs.move(temporaryPath, destination, { overwrite: true });
  } catch (error) {
    await fs.remove(temporaryPath).catch(() => {});
    throw error;
  }
}

async function hashFile(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

function isPrivateAddress(address) {
  const version = net.isIP(address);
  if (version === 4) {
    const [a, b] = address.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168);
  }
  if (version === 6) {
    const normalized = address.toLowerCase();
    return normalized === '::1' || normalized.startsWith('fe80:') ||
      normalized.startsWith('fc') || normalized.startsWith('fd') ||
      normalized.startsWith('::ffff:127.');
  }
  return true;
}

async function assertSafeExternalUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw Object.assign(new Error('Enter a valid HTTPS PDF link.'), { status: 400 });
  }

  if (url.protocol !== 'https:') {
    throw Object.assign(new Error('Only HTTPS PDF links are supported.'), { status: 400 });
  }
  if (url.username || url.password || url.hostname === 'localhost' || url.hostname.endsWith('.local')) {
    throw Object.assign(new Error('This PDF host is not allowed.'), { status: 400 });
  }

  const literalIp = net.isIP(url.hostname);
  if (literalIp && isPrivateAddress(url.hostname)) {
    throw Object.assign(new Error('This PDF host is not allowed.'), { status: 400 });
  }
  if (!literalIp) {
    let addresses;
    try {
      addresses = await dns.lookup(url.hostname, { all: true });
    } catch {
      throw Object.assign(new Error('Could not resolve the PDF host.'), { status: 400 });
    }
    if (!addresses.length || addresses.some(({ address }) => isPrivateAddress(address))) {
      throw Object.assign(new Error('This PDF host is not allowed.'), { status: 400 });
    }
  }
  return url;
}

function isOpenReviewHost(hostname) {
  return hostname === 'openreview.net' || hostname === 'www.openreview.net';
}

function normalizeOpenReviewPdfUrl(url) {
  if (!isOpenReviewHost(url.hostname)) return url;
  if (url.pathname !== '/forum' && url.pathname !== '/notes') return url;
  const id = url.searchParams.get('id');
  if (!id) return url;
  return new URL(`https://openreview.net/pdf?id=${encodeURIComponent(id)}`);
}

function getOpenReviewNoteId(url) {
  return isOpenReviewHost(url.hostname) ? url.searchParams.get('id') : null;
}

function openReviewForumUrl(id) {
  return `https://openreview.net/forum?id=${encodeURIComponent(id)}`;
}

function openReviewContentValue(content, field) {
  const value = content?.[field];
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value?.value === 'string') return value.value.trim();
  if (Array.isArray(value?.value)) return value.value.join(', ');
  return '';
}

async function fetchOpenReviewMetadata(inputUrl) {
  const url = new URL(inputUrl);
  if (!isOpenReviewHost(url.hostname)) return null;
  const id = url.searchParams.get('id');
  if (!id) return null;

  try {
    const response = await axios.get('https://api.openreview.net/notes', {
      params: { id },
      timeout: 10000,
      headers: { 'User-Agent': 'ReadXiv/1.0' },
    });
    const content = response.data?.notes?.[0]?.content;
    if (!content) return null;
    const title = openReviewContentValue(content, 'title');
    const authors = openReviewContentValue(content, 'authors');
    const abstract = openReviewContentValue(content, 'abstract');
    return title || authors || abstract ? { title, authors, abstract } : null;
  } catch {
    // The PDF is still useful if OpenReview metadata is unavailable.
    return null;
  }
}

function filenameFromResponse(url, contentDisposition) {
  const headerMatch = String(contentDisposition || '').match(/filename\*?=(?:UTF-8''|\")?([^;\"]+)/i);
  const rawName = headerMatch?.[1] || path.basename(decodeURIComponent(url.pathname)) || 'Imported PDF';
  const title = rawName.replace(/\.pdf$/i, '').replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ').trim();
  return title || 'Imported PDF';
}

async function downloadExternalPdf(inputUrl, destination) {
  let currentUrl = normalizeOpenReviewPdfUrl(await assertSafeExternalUrl(inputUrl));
  for (let redirects = 0; redirects <= MAX_EXTERNAL_PDF_REDIRECTS; redirects += 1) {
    await assertSafeExternalUrl(currentUrl.toString());
    let response;
    try {
      response = await axios.get(currentUrl.toString(), {
        responseType: 'stream',
        timeout: 120000,
        maxRedirects: 0,
        validateStatus: (status) => (status >= 200 && status < 300) || (status >= 300 && status < 400),
        headers: { 'User-Agent': 'ReadXiv/1.0', Accept: 'application/pdf,application/octet-stream;q=0.9' },
      });
    } catch (error) {
      const status = error.response?.status;
      if (status) throw Object.assign(new Error(`PDF host returned HTTP ${status}.`), { status: 400 });
      throw error;
    }

    if (response.status >= 300 && response.status < 400) {
      response.data.destroy();
      const location = response.headers.location;
      if (!location) throw Object.assign(new Error('PDF host returned an invalid redirect.'), { status: 400 });
      currentUrl = new URL(location, currentUrl);
      continue;
    }
    if (response.status < 200 || response.status >= 300) {
      response.data.destroy();
      throw Object.assign(new Error(`PDF host returned HTTP ${response.status}.`), { status: 400 });
    }

    const contentLength = Number(response.headers['content-length']);
    if (Number.isFinite(contentLength) && contentLength > MAX_EXTERNAL_PDF_BYTES) {
      response.data.destroy();
      throw Object.assign(new Error('PDF is larger than the 100 MB import limit.'), { status: 413 });
    }

    let bytes = 0;
    const limit = new Transform({
      transform(chunk, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > MAX_EXTERNAL_PDF_BYTES) {
          callback(Object.assign(new Error('PDF is larger than the 100 MB import limit.'), { status: 413 }));
          return;
        }
        callback(null, chunk);
      },
    });
    await pipeline(response.data, limit, fs.createWriteStream(destination));
    const header = await fs.promises.open(destination, 'r').then(async (file) => {
      try {
        const buffer = Buffer.alloc(5);
        await file.read(buffer, 0, buffer.length, 0);
        return buffer;
      } finally {
        await file.close();
      }
    });
    if (!header.equals(Buffer.from('%PDF-'))) {
      throw Object.assign(new Error('The supplied link did not download a PDF file.'), { status: 400 });
    }
    return {
      finalUrl: currentUrl.toString(),
      title: filenameFromResponse(currentUrl, response.headers['content-disposition']),
    };
  }
  throw Object.assign(new Error('PDF link redirected too many times.'), { status: 400 });
}

/** Ensure a non-empty PDF exists at paper.pdf_path (or default pdfs/{id}.pdf); download from pdf_url if needed. Updates DB when downloading. */
async function ensurePaperPdfOnDisk(paper) {
  const db = await getDB();
  const id = paper.id;
  let pdfPath = paper.pdf_path || path.join(PAPYRUS_DIR, 'pdfs', `${id}.pdf`);

  let hasFile = false;
  if (await fs.pathExists(pdfPath)) {
    const st = await fs.stat(pdfPath);
    hasFile = st.size > 0;
  }

  if (!hasFile) {
    const pdfUrl = paper.pdf_url;
    if (!pdfUrl) {
      throw new Error('No local PDF and no download URL. Connect to the internet once to fetch this paper.');
    }
    await fs.ensureDir(path.dirname(pdfPath));
    await downloadToFile(pdfUrl, pdfPath);
    db.run(
      "UPDATE papers SET pdf_path = ?, pdf_url = ?, status = 'queued', updated_at = datetime('now') WHERE id = ?",
      [pdfPath, pdfUrl, id]
    );
    saveDB();
  }

  return pdfPath;
}

// Get all papers
router.get('/', async (req, res) => {
  try {
    const db = await getDB();
    const wantsPaginated =
      Object.prototype.hasOwnProperty.call(req.query, 'q') ||
      Object.prototype.hasOwnProperty.call(req.query, 'page') ||
      Object.prototype.hasOwnProperty.call(req.query, 'pageSize') ||
      Object.prototype.hasOwnProperty.call(req.query, 'collectionId') ||
      req.query.paginate === '1';

    const query = String(req.query.q || '').trim();
    const collectionId = String(req.query.collectionId || '').trim();
    const pageSizeRaw = Number.parseInt(req.query.pageSize, 10);
    const requestedPageSize = Number.isFinite(pageSizeRaw) ? pageSizeRaw : 10;
    const pageSize = Math.max(1, Math.min(requestedPageSize, 50));
    const hiddenCollectionClause = `NOT EXISTS (SELECT 1 FROM paper_collections hidden_pc JOIN collections hidden_collection ON hidden_collection.id = hidden_pc.collection_id WHERE hidden_pc.paper_id = papers.id AND hidden_collection.hidden_in_library = 1)`;

    if (wantsPaginated && !query) {
      const collectionJoin = collectionId ? 'JOIN paper_collections pc ON pc.paper_id = papers.id WHERE pc.collection_id = ?' : `WHERE ${hiddenCollectionClause}`;
      const collectionParams = collectionId ? [collectionId] : [];
      const countResult = db.exec(`SELECT COUNT(*) AS total FROM papers ${collectionJoin}`, collectionParams);
      const total = Number(countResult[0]?.values[0]?.[0] || 0);
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const pageRaw = Number.parseInt(req.query.page, 10);
      const requestedPage = Number.isFinite(pageRaw) ? pageRaw : 1;
      const page = Math.max(1, Math.min(requestedPage, totalPages));
      const collectionColor = `(SELECT c.color FROM paper_collections paper_collection_color JOIN collections c ON c.id = paper_collection_color.collection_id WHERE paper_collection_color.paper_id = papers.id ORDER BY paper_collection_color.created_at ASC LIMIT 1) AS collection_color`;
      const result = db.exec(
        `SELECT papers.*, ${collectionColor} FROM papers ${collectionJoin} ORDER BY papers.created_at DESC LIMIT ? OFFSET ?`,
        [...collectionParams, pageSize, (page - 1) * pageSize]
      );
      const columns = result.length > 0 ? result[0].columns : [];
      const items = result.length > 0
        ? result[0].values.map((row) => rowToObject(row, columns))
        : [];
      return res.json({ items, total, page, pageSize, totalPages, query });
    }

    const { filters, keyword } = parseLibraryQuery(query);
    const filteredCollectionJoin = collectionId ? 'JOIN paper_collections pc ON pc.paper_id = papers.id' : '';
    // Naming a collection in the query is explicit, so it can reach papers in collections hidden from Library.
    const filteredCollectionWhere = collectionId ? 'pc.collection_id = ?' : filters.collections ? '1 = 1' : hiddenCollectionClause;
    const filteredCollectionParams = collectionId ? [collectionId] : [];
    const result = db.exec(`SELECT papers.*, (SELECT c.color FROM paper_collections paper_collection_color JOIN collections c ON c.id = paper_collection_color.collection_id WHERE paper_collection_color.paper_id = papers.id ORDER BY paper_collection_color.created_at ASC LIMIT 1) AS collection_color FROM papers ${filteredCollectionJoin} WHERE ${filteredCollectionWhere} ORDER BY created_at DESC`, filteredCollectionParams);
    const columns = result.length > 0 ? result[0].columns : [];
    const papers = result.length > 0 ? result[0].values.map(row => rowToObject(row, columns)) : [];

    if (!wantsPaginated) {
      return res.json(papers);
    }

    const collectionNamesByPaper = new Map();
    if (filters.collections) {
      const memberships = db.exec('SELECT pc.paper_id, c.name FROM paper_collections pc JOIN collections c ON c.id = pc.collection_id');
      for (const [paperId, name] of memberships[0]?.values || []) {
        collectionNamesByPaper.set(paperId, [...(collectionNamesByPaper.get(paperId) || []), normalizeCollectionName(name)]);
      }
    }
    let filtered = applyLibraryFilters(papers, filters, path.join(PAPYRUS_DIR, 'notes'), collectionNamesByPaper);
    if (keyword) {
      const fuse = new Fuse(filtered, {
        keys: ['title', 'authors', 'abstract'],
        threshold: 0.3,
        includeScore: true,
      });
      filtered = fuse.search(keyword).map((match) => match.item);
    }

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const pageRaw = Number.parseInt(req.query.page, 10);
    const requestedPage = Number.isFinite(pageRaw) ? pageRaw : 1;
    const page = Math.max(1, Math.min(requestedPage, totalPages));
    const pageStart = (page - 1) * pageSize;
    const items = filtered.slice(pageStart, pageStart + pageSize);

    return res.json({
      items,
      total,
      page,
      pageSize,
      totalPages,
      query,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Get recent papers by last access
router.get('/recents', async (req, res) => {
  try {
    const db = await getDB();
    const limitRaw = Number.parseInt(req.query.limit, 10);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(limitRaw, 20)) : 3;
    const result = db.exec(
      'SELECT * FROM papers ORDER BY COALESCE(last_accessed_at, created_at) DESC LIMIT ?',
      [limit]
    );
    if (result.length === 0) {
      return res.json([]);
    }
    const columns = result[0].columns;
    const papers = result[0].values.map((row) => rowToObject(row, columns));
    return res.json(papers);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// This static route must be registered before /:id so Express does not treat
// "important" as a paper identifier and return a false 404.
router.get('/important', async (_req, res) => {
  try {
    const db = await getDB();
    // Important papers are the tabbed ones, in tab order (1 first).
    const result = db.exec(
      `SELECT papers.*, reader_slots.slot AS tab FROM papers
       JOIN reader_slots ON reader_slots.paper_id = papers.id
       ORDER BY reader_slots.slot`
    );
    const columns = result.length > 0 ? result[0].columns : [];
    const papers = result.length > 0
      ? result[0].values.map((row) => rowToObject(row, columns))
      : [];
    return res.json(papers);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// The lowest tab number nobody holds, or null when all 9 are taken.
function lowestFreeSlot(db) {
  const used = new Set((db.exec('SELECT slot FROM reader_slots')[0]?.values || []).map(([slot]) => slot));
  return [1, 2, 3, 4, 5, 6, 7, 8, 9].find((slot) => !used.has(slot)) || null;
}

// Reader slots (tabs) = important papers. Returns [{ slot, paper }] sorted by slot.
// Static routes, so they sit before /:id like /important.
async function listReaderSlots() {
  const db = await getDB();
  const result = db.exec(
    `SELECT reader_slots.slot AS slot, papers.*
     FROM reader_slots JOIN papers ON papers.id = reader_slots.paper_id
     ORDER BY reader_slots.slot`
  );
  if (result.length === 0) return [];
  return result[0].values.map((row) => {
    const { slot, ...paper } = rowToObject(row, result[0].columns);
    return { slot, paper };
  });
}

router.get('/slots', async (_req, res) => {
  try {
    return res.json(await listReaderSlots());
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// Toggle a paper in a slot: if the slot already holds this paper, empty it (and unstar it); otherwise
// the paper moves into the slot and is starred, leaving any slot it was in. A paper it replaces loses
// its star, since tabs and important papers are one list.
router.put('/slots/:slot', async (req, res) => {
  try {
    const slot = Number.parseInt(req.params.slot, 10);
    const paperId = req.body?.paperId;
    if (!(slot >= 1 && slot <= 9)) return res.status(400).json({ error: 'Slot must be 1 to 9' });
    if (!paperId || !(await fetchPaperById(paperId))) return res.status(404).json({ error: 'Paper not found' });

    const db = await getDB();
    const current = db.exec('SELECT paper_id FROM reader_slots WHERE slot = ?', [slot]);
    const previousPaperId = current[0]?.values[0]?.[0] || null;
    const alreadyHere = previousPaperId === paperId;
    db.run('DELETE FROM reader_slots WHERE slot = ? OR paper_id = ?', [slot, paperId]);
    if (alreadyHere) {
      db.run("UPDATE papers SET important = 0, important_at = NULL, updated_at = datetime('now') WHERE id = ?", [paperId]);
    } else {
      db.run('INSERT INTO reader_slots (slot, paper_id) VALUES (?, ?)', [slot, paperId]);
      db.run(`UPDATE papers SET important = 1, important_at = COALESCE(important_at, datetime('now')),
              updated_at = datetime('now') WHERE id = ?`, [paperId]);
      if (previousPaperId) {
        db.run("UPDATE papers SET important = 0, important_at = NULL, updated_at = datetime('now') WHERE id = ?", [previousPaperId]);
      }
    }
    saveDB();
    return res.json({ pinned: !alreadyHere, slots: await listReaderSlots() });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// Copy PDF into ~/.papyrus/offline and mark paper for offline reading
router.post('/:id/offline', async (req, res) => {
  try {
    const enabled = Boolean(req.body?.enabled);
    const paper = await fetchPaperById(req.params.id);
    if (!paper) return res.status(404).json({ error: 'Paper not found' });

    const offlineDir = path.join(PAPYRUS_DIR, 'offline');
    const offlinePath = path.join(offlineDir, `${paper.id}.pdf`);

    if (enabled) {
      const pdfPath = await ensurePaperPdfOnDisk(paper);
      await fs.ensureDir(offlineDir);
      await fs.copy(pdfPath, offlinePath, { overwrite: true });
      const db = await getDB();
      db.run("UPDATE papers SET offline_pinned = 1, updated_at = datetime('now') WHERE id = ?", [paper.id]);
      saveDB();
      const updated = await fetchPaperById(paper.id);
      return res.json(updated);
    }

    if (await fs.pathExists(offlinePath)) {
      await fs.remove(offlinePath);
    }
    const db = await getDB();
    db.run("UPDATE papers SET offline_pinned = 0, updated_at = datetime('now') WHERE id = ?", [paper.id]);
    saveDB();
    const updated = await fetchPaperById(paper.id);
    return res.json(updated);
  } catch (error) {
    console.error('Offline pin failed:', error);
    return res.status(500).json({ error: error.message });
  }
});

// Get single paper
// Reproduce toggle: setup check. Reads the "Reproduction Letters" columns from Notion and writes
// nothing, so it shows whether the token works and the database is shared with the integration.
router.get('/reproduce/setup', async (_req, res) => {
  try {
    res.json(await checkReproductionSetup());
  } catch (error) {
    res.status(error instanceof ReproduceError ? error.status : 500).json({ ok: false, error: error.message, code: error.code });
  }
});

// Reproduce toggle. Body { reproduce: true|false }.
// On: makes sure "Reproduction Letters" has a row for the paper (an existing row with the same arXiv ID
// is reused), then stores reproduce=1 and the row's URL. If Notion fails, the toggle stays off and the
// error says what to fix. Off: stores reproduce=0 only; the Notion row and its URL are kept.
router.post('/:id/reproduce', async (req, res) => {
  try {
    const db = await getDB();
    const result = db.exec('SELECT * FROM papers WHERE id = ?', [req.params.id]);
    if (!result.length || !result[0].values.length) {
      return res.status(404).json({ error: 'Paper not found. Add it to ReadXiv first.' });
    }
    const paper = rowToObject(result[0].values[0], result[0].columns);
    const turnOn = req.body?.reproduce === true;

    let notion = null;
    if (turnOn) {
      notion = await ensureReproductionRow(paper);
      db.run("UPDATE papers SET reproduce = 1, reproduce_notion_url = ?, updated_at = datetime('now') WHERE id = ?", [notion.url, paper.id]);
    } else {
      db.run("UPDATE papers SET reproduce = 0, updated_at = datetime('now') WHERE id = ?", [paper.id]);
    }
    saveDB();

    const updated = db.exec('SELECT * FROM papers WHERE id = ?', [paper.id]);
    res.json({ paper: rowToObject(updated[0].values[0], updated[0].columns), notion });
  } catch (error) {
    if (error instanceof ReproduceError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    res.status(500).json({ error: error.message });
  }
});

router.get('/:id', async (req, res) => {
  try {
    const db = await getDB();
    const result = db.exec('SELECT * FROM papers WHERE id = ?', [req.params.id]);
    if (result.length === 0 || result[0].values.length === 0) {
      return res.status(404).json({ error: 'Paper not found' });
    }
    const columns = result[0].columns;
    const paper = rowToObject(result[0].values[0], columns);
    res.json(paper);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Mark a paper as accessed (for recents)
router.post('/:id/access', async (req, res) => {
  try {
    const db = await getDB();
    db.run("UPDATE papers SET last_accessed_at = datetime('now'), updated_at = datetime('now') WHERE id = ?", [
      req.params.id,
    ]);
    saveDB();

    const result = db.exec('SELECT * FROM papers WHERE id = ?', [req.params.id]);
    if (result.length === 0 || result[0].values.length === 0) {
      return res.status(404).json({ error: 'Paper not found' });
    }
    const columns = result[0].columns;
    const paper = rowToObject(result[0].values[0], columns);
    return res.json(paper);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

router.put('/:id/progress', async (req, res) => {
  try {
    const page = Math.max(1, Number.parseInt(req.body?.page, 10) || 1);
    const totalPagesRaw = Number.parseInt(req.body?.totalPages, 10);
    const totalPages = Number.isFinite(totalPagesRaw) ? Math.max(page, totalPagesRaw) : null;
    const db = await getDB();
    db.run(
      `UPDATE papers
       SET current_page = ?, total_pages = COALESCE(?, total_pages),
           last_read_at = datetime('now'), last_accessed_at = datetime('now'),
           updated_at = datetime('now')
       WHERE id = ?`,
      [page, totalPages, req.params.id]
    );
    saveDB();
    const result = db.exec('SELECT * FROM papers WHERE id = ?', [req.params.id]);
    if (result.length === 0 || result[0].values.length === 0) {
      return res.status(404).json({ error: 'Paper not found' });
    }
    return res.json(rowToObject(result[0].values[0], result[0].columns));
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// Fetch arXiv metadata for placeholder or incomplete papers.
router.post('/:id/fetch-metadata', async (req, res) => {
  try {
    const paper = await fetchPaperById(req.params.id);
    if (!paper) return res.status(404).json({ error: 'Paper not found' });

    const arxivId = resolvePaperArxivId(paper);
    if (!arxivId) {
      return res.status(400).json({ error: 'No arXiv ID available for this paper' });
    }

    const metadata = await fetchArxivMetadata(arxivId, 3);
    if (!hasUsableMetadata(metadata, paper)) {
      return res.status(502).json({ error: 'Metadata fetch returned no usable title or abstract' });
    }

    const nextTitle = metadata.title && !isPlaceholderTitle(metadata.title, paper.id)
      ? metadata.title
      : paper.title;
    const nextAuthors = metadata.authors || paper.authors || null;
    const nextAbstract = String(metadata.abstract || '').trim() || paper.abstract || null;
    const nextYear = Number.isFinite(metadata.year) ? metadata.year : paper.year || null;
    const db = await getDB();

    db.run(
      `UPDATE papers
       SET title = ?, authors = ?, abstract = ?, year = ?, updated_at = datetime('now')
       WHERE id = ?`,
      [nextTitle, nextAuthors, nextAbstract, nextYear, paper.id]
    );
    saveDB();
    await syncNotesTitleForMetadataFetch(paper, nextTitle);

    const updated = await fetchPaperById(paper.id);
    return res.json(updated);
  } catch (error) {
    console.error('Metadata fetch failed:', error);
    return res.status(error.status || 500).json({ error: error.message || 'Metadata fetch failed' });
  }
});

// Create paper
router.post('/', async (req, res) => {
  try {
    const db = await getDB();
    const { id, title, authors, abstract, url, pdf_path, pdf_url, source, year, tags } = req.body;
    
    const paperId = id || randomUUID();
    const tagsJson = tags ? JSON.stringify(tags) : '[]';
    const now = new Date().toISOString();
    
    db.run(`
      INSERT INTO papers (id, title, authors, abstract, url, pdf_path, pdf_url, source, year, tags, created_at, updated_at, last_accessed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      paperId,
      title,
      authors ?? null,
      abstract ?? null,
      url ?? null,
      pdf_path ?? null,
      pdf_url ?? null,
      source || 'arxiv',
      year ?? null,
      tagsJson,
      now,
      now,
      now,
    ]);
    
    saveDB();
    
    const result = db.exec('SELECT * FROM papers WHERE id = ?', [paperId]);
    const columns = result[0].columns;
    const paper = rowToObject(result[0].values[0], columns);
    res.status(201).json(paper);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Import a direct web-hosted PDF. This intentionally stores a local copy so
// Reader, notes, and offline support keep working after the original host changes.
router.post('/import-url', async (req, res) => {
  let temporaryPath = null;
  try {
    const inputUrl = String(req.body?.url || '').trim();
    if (!inputUrl) return res.status(400).json({ error: 'PDF URL is required.' });

    const suppliedUrl = await assertSafeExternalUrl(inputUrl);
    const openReviewId = getOpenReviewNoteId(suppliedUrl);
    if (isOpenReviewHost(suppliedUrl.hostname)) {
      if (!openReviewId) {
        return res.status(400).json({ error: 'OpenReview links must include a paper id.' });
      }

      // OpenReview currently challenges server-side PDF and metadata requests.
      // Keep the paper in the library without pretending that Reader can open it.
      const metadata = await fetchOpenReviewMetadata(inputUrl);
      const paperId = `openreview-${createHash('sha256').update(openReviewId).digest('hex').slice(0, 16)}`;
      const db = await getDB();
      const existingResult = db.exec('SELECT * FROM papers WHERE id = ?', [paperId]);
      if (existingResult.length > 0 && existingResult[0].values.length > 0) {
        const existing = rowToObject(existingResult[0].values[0], existingResult[0].columns);
        return res.json({ ...existing, alreadyExists: true, readerSupported: false });
      }

      const title = metadata?.title || `OpenReview paper (${openReviewId})`;
      const now = new Date().toISOString();
      await fs.writeFile(path.join(PAPYRUS_DIR, 'notes', `${paperId}.md`), buildPaperDigestNotes({ title, id: paperId }), 'utf8');
      db.run(
        `INSERT INTO papers (id, title, authors, abstract, url, pdf_path, pdf_url, source, year, tags, created_at, updated_at, last_accessed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          paperId,
          title,
          metadata?.authors || null,
          metadata?.abstract || null,
          openReviewForumUrl(openReviewId),
          null,
          null,
          'openreview',
          null,
          '[]',
          now,
          now,
          now,
        ]
      );
      saveDB();
      return res.status(201).json({ ...(await fetchPaperById(paperId)), readerSupported: false });
    }

    await fs.ensureDir(path.join(PAPYRUS_DIR, 'tmp'));
    temporaryPath = path.join(PAPYRUS_DIR, 'tmp', `external-${randomUUID()}.pdf`);
    const downloaded = await downloadExternalPdf(inputUrl, temporaryPath);
    const metadata = await fetchOpenReviewMetadata(inputUrl);
    const digest = await hashFile(temporaryPath);
    const paperId = `external-${digest.slice(0, 16)}`;
    const db = await getDB();
    const existingResult = db.exec('SELECT * FROM papers WHERE id = ?', [paperId]);
    if (existingResult.length > 0 && existingResult[0].values.length > 0) {
      await fs.remove(temporaryPath);
      temporaryPath = null;
      const existing = rowToObject(existingResult[0].values[0], existingResult[0].columns);
      return res.json({ ...existing, alreadyExists: true });
    }

    const pdfPath = path.join(PAPYRUS_DIR, 'pdfs', `${paperId}.pdf`);
    await fs.move(temporaryPath, pdfPath, { overwrite: true });
    temporaryPath = null;
    const now = new Date().toISOString();
    const inputHost = new URL(inputUrl).hostname;
    const source = isOpenReviewHost(inputHost) ? 'openreview' : 'external';
    const title = metadata?.title || downloaded.title;
    await fs.writeFile(path.join(PAPYRUS_DIR, 'notes', `${paperId}.md`), buildPaperDigestNotes({ title, id: paperId }), 'utf8');

    db.run(
      `INSERT INTO papers (id, title, authors, abstract, url, pdf_path, pdf_url, source, year, tags, created_at, updated_at, last_accessed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        paperId,
        title,
        metadata?.authors || null,
        metadata?.abstract || null,
        inputUrl,
        pdfPath,
        downloaded.finalUrl,
        source,
        null,
        '[]',
        now,
        now,
        now,
      ]
    );
    saveDB();
    return res.status(201).json(await fetchPaperById(paperId));
  } catch (error) {
    if (temporaryPath) await fs.remove(temporaryPath).catch(() => {});
    return res.status(error.status || 500).json({ error: error.message || 'Could not import this PDF link.' });
  }
});

// Update paper
router.patch('/:id', async (req, res) => {
  try {
    const db = await getDB();
    const updates = { ...(req.body || {}) };
    const allowedFields = ['title', 'authors', 'abstract', 'status', 'tags', 'year', 'deadline', 'scheduled_date', 'citation_count', 'page_count', 'important'];
    let importantChanged = false;

    // Finishing a paper clears its important mark (so it leaves Home's wheel and the reader slots).
    // Only on the move into done, so re-starring a finished paper sticks.
    if (updates.status === 'done' && !Object.prototype.hasOwnProperty.call(updates, 'important')) {
      const current = db.exec('SELECT status FROM papers WHERE id = ?', [req.params.id]);
      if (current[0]?.values[0]?.[0] !== 'done') updates.important = 0;
    }

    if (Object.prototype.hasOwnProperty.call(updates, 'important')) {
      const existing = db.exec('SELECT important FROM papers WHERE id = ?', [req.params.id]);
      if (existing.length === 0 || existing[0].values.length === 0) {
        return res.status(404).json({ error: 'Paper not found' });
      }
      const wasImportant = Number(existing[0].values[0][0]) === 1;
      const nextImportant = updates.important === true || updates.important === 1 || updates.important === '1';
      updates.important = nextImportant ? 1 : 0;
      importantChanged = wasImportant !== nextImportant;
      // Starring takes a tab number; with all 9 taken it's refused (the app's own cap is checked first).
      if (importantChanged && nextImportant && !lowestFreeSlot(db)) {
        return res.status(409).json({ error: 'All 9 tabs are taken. Unstar one first.' });
      }
    }
    
    const setParts = [];
    const values = [];
    
    Object.keys(updates).forEach(key => {
      if (allowedFields.includes(key)) {
        setParts.push(`${key} = ?`);
        values.push(key === 'tags' ? JSON.stringify(updates[key]) : updates[key]);
      }
    });

    if (importantChanged) {
      setParts.push(updates.important ? "important_at = datetime('now')" : 'important_at = NULL');
    }
    
    if (setParts.length === 0) {
      return res.status(400).json({ error: 'No valid fields to update' });
    }
    
    setParts.push("updated_at = datetime('now')");
    values.push(req.params.id);
    
    db.run(`UPDATE papers SET ${setParts.join(', ')} WHERE id = ?`, values);
    // Keep tabs in step with the star: starring takes the lowest free number, unstarring (or finishing
    // the paper) frees it.
    if (importantChanged) {
      if (updates.important) db.run('INSERT INTO reader_slots (slot, paper_id) VALUES (?, ?)', [lowestFreeSlot(db), req.params.id]);
      else db.run('DELETE FROM reader_slots WHERE paper_id = ?', [req.params.id]);
    }
    saveDB();
    
    const result = db.exec('SELECT * FROM papers WHERE id = ?', [req.params.id]);
    const columns = result[0].columns;
    const paper = rowToObject(result[0].values[0], columns);
    res.json(paper);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Delete paper
router.delete('/:id', async (req, res) => {
  try {
    const db = await getDB();
    db.run('DELETE FROM papers WHERE id = ?', [req.params.id]);
    saveDB();
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/upload', upload.single('pdf'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No PDF uploaded' });
    if (!req.file.originalname?.toLowerCase().endsWith('.pdf')) {
      await fs.remove(req.file.path);
      return res.status(400).json({ error: 'Only PDF files are supported' });
    }

    const db = await getDB();
    const digest = await hashFile(req.file.path);
    const paperId = `local-${digest.slice(0, 16)}`;

    const existingResult = db.exec('SELECT * FROM papers WHERE id = ?', [paperId]);
    if (existingResult.length > 0 && existingResult[0].values.length > 0) {
      await fs.remove(req.file.path);
      const existing = rowToObject(existingResult[0].values[0], existingResult[0].columns);
      return res.json({ ...existing, alreadyExists: true });
    }

    const pdfPath = path.join(PAPYRUS_DIR, 'pdfs', `${paperId}.pdf`);
    await fs.move(req.file.path, pdfPath, { overwrite: true });

    const baseTitle = path.basename(req.file.originalname, path.extname(req.file.originalname));
    const title = baseTitle || 'Untitled PDF';
    const now = new Date().toISOString();
    const notesPath = path.join(PAPYRUS_DIR, 'notes', `${paperId}.md`);
    await fs.writeFile(notesPath, buildPaperDigestNotes({ title, id: paperId }), 'utf8');

    db.run(
      `INSERT INTO papers (id, title, authors, abstract, url, pdf_path, pdf_url, source, year, tags, created_at, updated_at, last_accessed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        paperId,
        title,
        null,
        null,
        null,
        pdfPath,
        null,
        'manual',
        null,
        '[]',
        now,
        now,
        now,
      ]
    );
    saveDB();

    const result = db.exec('SELECT * FROM papers WHERE id = ?', [paperId]);
    const paper = rowToObject(result[0].values[0], result[0].columns);
    return res.status(201).json(paper);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

export default router;
