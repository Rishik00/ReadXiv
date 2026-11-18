import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import initSqlJs from 'sql.js';
import { isCitationLink, matchReferenceIndex, readPdfCitation } from '../../client/src/lib/pdfReferences.js';

test('citation matching uses content rather than remote bibliography order', () => {
  const references = [
    { title: 'Another paper entirely', arxivId: '1234.56789' },
    { title: 'Attention Is All You Need', doi: '10.1234/attention' },
  ];
  assert.equal(matchReferenceIndex({ label: '[1]', text: 'Vaswani et al. Attention Is All You Need. 2017.' }, references), 1);
  assert.equal(matchReferenceIndex({ text: 'An unknown reference' }, references), -1);
  assert.equal(matchReferenceIndex({ text: 'https://doi.org/10.1234/attention' }, references), 1);
  assert.equal(isCitationLink('cite.vaswani2017'), true);
  assert.equal(isCitationLink([{}, { name: 'XYZ' }], '[12]'), true);
  assert.equal(isCitationLink('section.3', 'Results'), false);
});

test('PDF citation excerpt starts at its destination and stops at the next reference', async () => {
  const item = (str, y, x = 40) => ({ str, transform: [10, 0, 0, 10, x, y], width: 220 });
  const citation = await readPdfCitation({
    getDestination: async () => [0, { name: 'XYZ' }, 40, 700, null],
    getPage: async () => ({ view: [0, 0, 600, 800], getTextContent: async () => ({ items: [
      item('References', 750), item('[12] Vaswani et al.', 700),
      item('Attention Is All You Need.', 685), item('2017.', 670), item('[13] Another paper.', 640),
    ] }) }),
  }, 'cite.vaswani', '[12]');
  assert.match(citation.text, /Attention Is All You Need/);
  assert.doesNotMatch(citation.text, /Another paper/);
  assert.equal(citation.page, 1);
});

// The real migration and routes run against a temporary library. Verify retry
// behavior, paper isolation, validation, and persistence in the saved database.
test('page bookmarks persist, are idempotent, and stay with their paper', async () => {
  const temporaryDir = await mkdtemp(path.join(os.tmpdir(), 'readxiv-bookmarks-'));
  process.env.READXIV_DATA_DIR = temporaryDir;
  const { initDB, getDB, DB_PATH } = await import('../db.js');
  await initDB();
  const db = await getDB();
  db.run("INSERT INTO papers (id, title, source) VALUES ('one', 'One', 'upload'), ('two', 'Two', 'upload')");
  const { default: readerRouter } = await import('./reader.js');
  const app = express(); app.use(express.json()); app.use('/api/reader', readerRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/reader`;
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      assert.equal((await fetch(`${base}/one/bookmarks/3`, { method: 'PUT' })).status, 200);
    }
    assert.deepEqual((await (await fetch(`${base}/one/bookmarks`)).json()).map((row) => row.page), [3]);
    assert.deepEqual(await (await fetch(`${base}/two/bookmarks`)).json(), []);
    assert.equal((await fetch(`${base}/missing/bookmarks/3`, { method: 'PUT' })).status, 404);
    for (const invalid of ['0', '-1', '1.5', 'nope']) {
      assert.equal((await fetch(`${base}/one/bookmarks/${invalid}`, { method: 'PUT' })).status, 400);
    }
    const SQL = await initSqlJs();
    const persisted = new SQL.Database(await readFile(DB_PATH));
    assert.deepEqual(persisted.exec('SELECT paper_id, page FROM paper_bookmarks')[0].values, [['one', 3]]);
    persisted.close();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      assert.equal((await fetch(`${base}/one/bookmarks/3`, { method: 'DELETE' })).status, 200);
    }
    assert.deepEqual(await (await fetch(`${base}/one/bookmarks`)).json(), []);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    await rm(temporaryDir, { recursive: true, force: true });
  }
});
