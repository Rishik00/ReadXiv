import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

// Exercise the actual upload and serving routes with an isolated data directory.
// No database is initialized, and no user files are read or changed.
test('note images persist and reject unsupported or oversized uploads', async () => {
  const temporaryDir = await mkdtemp(path.join(os.tmpdir(), 'readxiv-images-'));
  process.env.READXIV_DATA_DIR = temporaryDir;
  const { default: readerRouter } = await import('./reader.js');
  const app = express();
  app.use('/api/reader', readerRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  async function uploadImage(bytes, name, type) {
    const form = new FormData();
    form.append('image', new Blob([bytes], { type }), name);
    return fetch(`${base}/api/reader/images`, { method: 'POST', body: form });
  }
  try {
    const uploaded = await uploadImage(png, '../../figure.png', 'image/png');
    assert.equal(uploaded.status, 200);
    const { url } = await uploaded.json();
    assert.match(url, /^\/api\/reader\/images\/[a-f0-9-]+\.png$/);
    const retrieved = await fetch(`${base}${url}`);
    assert.equal(retrieved.status, 200);
    assert.match(retrieved.headers.get('content-type'), /image\/png/);
    assert.equal(retrieved.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await retrieved.arrayBuffer()), png);
    assert.equal((await uploadImage('<svg onload="alert(1)"/>', 'fake.png', 'image/png')).status, 400);
    assert.equal((await uploadImage(Buffer.alloc(10 * 1024 * 1024 + 1), 'large.png', 'image/png')).status, 400);
    assert.equal((await fetch(`${base}/api/reader/images/not-a-generated-name.png`)).status, 404);
    assert.equal((await fetch(`${base}/api/reader/images/00000000-0000-0000-0000-000000000000.png`)).status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(temporaryDir, { recursive: true, force: true });
  }
});
