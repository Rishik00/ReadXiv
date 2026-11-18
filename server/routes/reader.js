import express from 'express';
import fs from 'fs-extra';
import path from 'path';
import multer from 'multer';
import { getDB, saveDB, PAPYRUS_DIR } from '../db.js';
import { fetchReferencesFromSemanticScholar } from '../semanticScholarReferences.mjs';
import { ensureArxivPaperReady } from './arxiv.js';
import { buildPaperDigestNotes } from '../utils/noteTemplates.js';

async function resolvePdfPathForPaper(paper) {
  if (!paper?.id) return null;
  if (paper.pdf_path) {
    if (await fs.pathExists(paper.pdf_path)) {
      const st = await fs.stat(paper.pdf_path);
      if (st.size > 0) return paper.pdf_path;
    }
  }
  const offlinePath = path.join(PAPYRUS_DIR, 'offline', `${paper.id}.pdf`);
  if (await fs.pathExists(offlinePath)) {
    const st = await fs.stat(offlinePath);
    if (st.size > 0) return offlinePath;
  }
  return null;
}
import { randomUUID } from 'crypto';

const router = express.Router();

// Keep note images outside Markdown so autosave stays small. Only raster image
// bytes are served, using generated names rather than user-supplied file paths.
const noteImagesDir = path.join(PAPYRUS_DIR, 'notes', 'images');
const imageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });

router.post('/images', (req, res) => {
  imageUpload.single('image')(req, res, async (uploadError) => {
    if (uploadError) return res.status(400).json({ error: 'Choose an image smaller than 10 MB.' });
    const bytes = req.file?.buffer;
    if (!bytes) return res.status(400).json({ error: 'Choose an image to upload.' });
    const extension = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? 'png'
      : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? 'jpg'
      : ['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString()) ? 'gif'
      : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP' ? 'webp' : null;
    if (!extension) return res.status(400).json({ error: 'Use a PNG, JPEG, GIF, or WebP image.' });
    try {
      const filename = `${randomUUID()}.${extension}`;
      await fs.ensureDir(noteImagesDir);
      await fs.writeFile(path.join(noteImagesDir, filename), bytes);
      return res.json({ url: `/api/reader/images/${filename}` });
    } catch (error) {
      return res.status(500).json({ error: 'Could not save the image.' });
    }
  });
});

router.get('/images/:filename', (req, res) => {
  if (!/^[a-f0-9-]{36}\.(png|jpg|gif|webp)$/.test(req.params.filename)) return res.sendStatus(404);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(path.join(noteImagesDir, req.params.filename), (error) => {
    if (error && !res.headersSent) res.sendStatus(error.statusCode || 500);
  });
});

function rowToObject(row, columns) {
  const obj = {};
  columns.forEach((col, i) => {
    obj[col] = row[i];
  });
  return obj;
}

async function getPaperById(id) {
  const db = await getDB();
  const result = db.exec('SELECT * FROM papers WHERE id = ?', [id]);
  if (result.length === 0 || result[0].values.length === 0) return null;
  return rowToObject(result[0].values[0], result[0].columns);
}

function getNotesPath(paperId) {
  return path.join(PAPYRUS_DIR, 'notes', `${paperId}.md`);
}

function parseByteRange(range, fileSize) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(range || '').trim());
  if (!match) return null;

  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return null;

  if (!startStr) {
    const suffixLength = Number(endStr);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return null;
    const start = Math.max(fileSize - suffixLength, 0);
    return { start, end: fileSize - 1 };
  }

  const start = Number(startStr);
  const end = endStr ? Number(endStr) : fileSize - 1;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    start >= fileSize
  ) {
    return null;
  }

  return { start, end: Math.min(end, fileSize - 1) };
}

router.get('/:id/references', async (req, res) => {
  try {
    const paper = await getPaperById(req.params.id);
    if (!paper) return res.status(404).json({ error: 'Paper not found' });
    const references = await fetchReferencesFromSemanticScholar(paper);
    return res.json({ references });
  } catch (err) {
    console.warn('[reader] references:', err?.message || err);
    return res.json({ references: [] });
  }
});

router.get('/:id/pdf', async (req, res) => {
  try {
    const paper = await getPaperById(req.params.id);
    if (!paper) return res.status(404).json({ error: 'Paper not found' });
    const resolvedPath = await resolvePdfPathForPaper(paper);
    if (!resolvedPath) return res.status(404).json({ error: 'PDF file not found' });
    const stat = await fs.stat(resolvedPath);
    const fileSize = stat.size;
    const range = req.headers.range;
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', 'application/pdf');

    if (range) {
      const parsedRange = parseByteRange(range, fileSize);
      if (!parsedRange) {
        res.status(416);
        res.setHeader('Content-Range', `bytes */${fileSize}`);
        return res.end();
      }
      const { start, end } = parsedRange;
      const chunkSize = end - start + 1;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
      res.setHeader('Content-Length', chunkSize);
      return fs.createReadStream(resolvedPath, { start, end }).pipe(res);
    }

    res.setHeader('Content-Length', fileSize);
    return fs.createReadStream(resolvedPath).pipe(res);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

router.get('/:id', async (req, res) => {
  try {
    const paper = await getPaperById(req.params.id);
    if (!paper) return res.status(404).json({ error: 'Paper not found' });
    const pdfPath = await resolvePdfPathForPaper(paper);
    const hasPlaceholderMetadata =
      paper.title === `arXiv:${paper.id}` || !paper.authors || paper.authors === 'Unknown';
    if (
      paper.source === 'arxiv' &&
      (hasPlaceholderMetadata || (!pdfPath && paper.status === 'loading'))
    ) {
      void ensureArxivPaperReady(paper.id);
    }

    const brief =
      req.query.brief === '1' ||
      req.query.brief === 'true' ||
      req.query.light === '1';

    if (brief) {
      return res.json({
        ...paper,
        hasPdf: Boolean(pdfPath),
        offline_pinned: Number(paper.offline_pinned) === 1 ? 1 : 0,
      });
    }

    const notesPath = getNotesPath(paper.id);
    const notes = (await fs.pathExists(notesPath))
      ? await fs.readFile(notesPath, 'utf8')
      : buildPaperDigestNotes(paper);

    return res.json({
      ...paper,
      notes,
      hasPdf: Boolean(pdfPath),
      offline_pinned: Number(paper.offline_pinned) === 1 ? 1 : 0,
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

router.get('/:id/notes', async (req, res) => {
  try {
    const paper = await getPaperById(req.params.id);
    if (!paper) return res.status(404).json({ error: 'Paper not found' });

    const notesPath = getNotesPath(req.params.id);
    if (!(await fs.pathExists(notesPath))) {
      const initial = buildPaperDigestNotes(paper);
      await fs.writeFile(notesPath, initial, 'utf8');
      return res.json({ content: initial, updatedAt: new Date().toISOString() });
    }

    const content = await fs.readFile(notesPath, 'utf8');
    const stat = await fs.stat(notesPath);
    return res.json({ content, updatedAt: stat.mtime.toISOString() });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

router.put('/:id/notes', async (req, res) => {
  try {
    const paper = await getPaperById(req.params.id);
    if (!paper) return res.status(404).json({ error: 'Paper not found' });

    const content = typeof req.body?.content === 'string' ? req.body.content : '';
    const notesPath = getNotesPath(req.params.id);
    await fs.writeFile(notesPath, content, 'utf8');

    const db = await getDB();
    db.run("UPDATE papers SET updated_at = datetime('now') WHERE id = ?", [req.params.id]);
    saveDB();

    const stat = await fs.stat(notesPath);
    return res.json({ success: true, updatedAt: stat.mtime.toISOString() });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// Bookmarks live in the library database so they are shared across devices and
// included in database backups. Repeated saves/removals are safe to retry.
router.get('/:id/bookmarks', async (req, res) => {
  try {
    if (!(await getPaperById(req.params.id))) return res.status(404).json({ error: 'Paper not found' });
    const db = await getDB();
    const result = db.exec('SELECT page, created_at FROM paper_bookmarks WHERE paper_id = ? ORDER BY page', [req.params.id]);
    return res.json(result.length ? result[0].values.map((row) => rowToObject(row, result[0].columns)) : []);
  } catch (error) { return res.status(500).json({ error: error.message }); }
});

router.put('/:id/bookmarks/:page', async (req, res) => {
  const page = Number(req.params.page);
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) return res.status(400).json({ error: 'Page must be a positive whole number.' });
  try {
    if (!(await getPaperById(req.params.id))) return res.status(404).json({ error: 'Paper not found' });
    const db = await getDB();
    db.run('INSERT OR IGNORE INTO paper_bookmarks (paper_id, page) VALUES (?, ?)', [req.params.id, page]);
    saveDB();
    return res.json({ page });
  } catch (error) { return res.status(500).json({ error: error.message }); }
});

router.delete('/:id/bookmarks/:page', async (req, res) => {
  const page = Number(req.params.page);
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) return res.status(400).json({ error: 'Page must be a positive whole number.' });
  try {
    if (!(await getPaperById(req.params.id))) return res.status(404).json({ error: 'Paper not found' });
    const db = await getDB();
    db.run('DELETE FROM paper_bookmarks WHERE paper_id = ? AND page = ?', [req.params.id, page]);
    saveDB();
    return res.json({ success: true });
  } catch (error) { return res.status(500).json({ error: error.message }); }
});

router.get('/:id/highlights', async (req, res) => {
  try {
    const paper = await getPaperById(req.params.id);
    if (!paper) return res.status(404).json({ error: 'Paper not found' });

    const db = await getDB();
    const result = db.exec(
      'SELECT * FROM highlights WHERE paper_id = ? ORDER BY created_at ASC',
      [req.params.id]
    );

    if (result.length === 0) return res.json([]);

    const rows = result[0].values.map((row) => rowToObject(row, result[0].columns));
    const highlights = rows.map((h) => ({
      ...h,
      rect: h.rect_json ? JSON.parse(h.rect_json) : null,
    }));

    return res.json(highlights);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

router.post('/:id/highlights', async (req, res) => {
  try {
    const paper = await getPaperById(req.params.id);
    if (!paper) return res.status(404).json({ error: 'Paper not found' });

    const { page, text, color = 'yellow', rect, note = '' } = req.body || {};
    if (!page || !rect) {
      return res.status(400).json({ error: 'page and rect are required' });
    }

    const highlightId = randomUUID();
    const db = await getDB();
    db.run(
      `INSERT INTO highlights (id, paper_id, page, text, color, rect_json, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
      [
        highlightId,
        req.params.id,
        Number(page),
        text || '',
        color,
        JSON.stringify(rect),
        note,
      ]
    );
    saveDB();

    return res.status(201).json({
      id: highlightId,
      paper_id: req.params.id,
      page: Number(page),
      text: text || '',
      color,
      rect,
      note,
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

router.delete('/:id/highlights/:highlightId', async (req, res) => {
  try {
    const paper = await getPaperById(req.params.id);
    if (!paper) return res.status(404).json({ error: 'Paper not found' });

    const db = await getDB();
    db.run('DELETE FROM highlights WHERE id = ? AND paper_id = ?', [
      req.params.highlightId,
      req.params.id,
    ]);
    saveDB();

    return res.json({ success: true });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

router.delete('/:id/highlights', async (req, res) => {
  try {
    const paper = await getPaperById(req.params.id);
    if (!paper) return res.status(404).json({ error: 'Paper not found' });

    const db = await getDB();
    db.run('DELETE FROM highlights WHERE paper_id = ?', [req.params.id]);
    saveDB();

    return res.json({ success: true });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

export default router;

