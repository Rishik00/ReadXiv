import express from 'express';
import cors from 'cors';
import os from 'os';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { initDB } from './db.js';
import { checkScheduledBackup } from './backup.js';
import papersRouter from './routes/papers.js';
import searchRouter from './routes/search.js';
import arxivRouter, { addArxivPaper } from './routes/arxiv.js';
import readerRouter from './routes/reader.js';
import todoistRouter from './routes/todoist.js';
import semanticScholarSettingsRouter from './routes/semanticScholarSettings.js';
import analyticsRouter from './routes/analytics.js';
import dashboardRouter from './routes/dashboard.js';
import backupRouter from './routes/backup.js';
import publishRouter from './routes/publish.js';
import collectionsRouter from './routes/collections.js';
const app = express();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDistPath = path.resolve(__dirname, '../client/dist');
// Todoist & Semantic Scholar keys: ~/.papyrus/config.json from Settings UI; env vars override (see Help).
const PORT = process.env.PORT || 7474;

// Middleware
app.use(cors());
app.use(express.json());

// Initialize database (async)
let isDbReady = false;
const dbReadyPromise = initDB().then(() => {
  isDbReady = true;
  console.log('✅ Database ready');
  checkScheduledBackup();
}).catch(err => {
  console.error('❌ Database initialization failed:', err);
  process.exit(1);
});

app.use(async (req, res, next) => {
  if (isDbReady || req.path === '/health') return next();
  try {
    await dbReadyPromise;
    return next();
  } catch (error) {
    return next(error);
  }
});

// Routes
app.use('/api/papers', papersRouter);
app.use('/api/search', searchRouter);
app.use('/api/arxiv', arxivRouter);
app.use('/api/reader', readerRouter);
app.use('/api/todoist', todoistRouter);
app.use('/api/semantic-scholar', semanticScholarSettingsRouter);
app.use('/api/instrumentation', analyticsRouter);
app.use('/api/dashboard', dashboardRouter);
app.use('/api/backup', backupRouter);
app.use('/api/publish', publishRouter);
app.use('/api/collections', collectionsRouter);

// One-click add link, for pages like Roundup: GET /add?arxiv=<id or arXiv URL>.
// Same add as the app and the extension (POST /api/arxiv/add): the paper goes in now and gets its
// title, authors and PDF in the background, ending up Queued. A paper already in the library is left
// as it is. Answers with a small page linking to the paper. No auth, like the rest of the server:
// reachable only on this machine and over Tailscale.
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function addLinkPage({ heading, detail, paperId, ok }) {
  const links = paperId
    ? `<a href="/p/${encodeURIComponent(paperId)}">Open in ReadXiv</a> · <a href="/library">Open Library</a> · <a href="https://arxiv.org/abs/${encodeURIComponent(paperId)}">arXiv page</a>`
    : '<a href="/library">Open Library</a>';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(heading)} · ReadXiv</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#17181c;color:#e4e5ea;font:16px/1.5 Georgia,serif}
main{max-width:30rem;padding:1.5rem 1.75rem;border:1px solid #2e313b;border-left:3px solid ${ok ? '#7d9a8c' : '#f87171'};background:#1f2128}
h1{margin:0 0 .35rem;font-size:1.25rem}p{margin:0 0 1rem;color:#8b909e;font-family:"Courier New",monospace;font-size:.85rem}a{color:#7d9a8c}</style>
</head><body><main><h1>${escapeHtml(heading)}</h1><p>${escapeHtml(detail)}</p><div>${links}</div></main></body></html>`;
}

app.get('/add', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const paper = await addArxivPaper(req.query.arxiv);
    const title = paper.title && !String(paper.title).startsWith('arXiv:') ? paper.title : `arXiv:${paper.id}`;
    res.status(paper.alreadyExists ? 200 : 201).send(addLinkPage({
      ok: true,
      heading: paper.alreadyExists ? 'Already in your library' : 'Added to ReadXiv',
      detail: paper.alreadyExists
        ? `${title} (status: ${paper.status})`
        : `${title}. Title, authors and PDF are loading; it will show as Queued.`,
      paperId: paper.id,
    }));
  } catch (error) {
    res.status(error.status || 500).send(addLinkPage({
      ok: false,
      heading: 'Paper not added',
      detail: error.status === 400 ? 'Give an arXiv ID or link, like /add?arxiv=2301.07041' : error.message,
    }));
  }
});

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

if (fs.existsSync(clientDistPath)) {
  app.use(express.static(clientDistPath, {
    setHeaders(res, filePath) {
      if (path.basename(filePath) === 'index.html') {
        res.setHeader('Cache-Control', 'no-store');
      } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  }));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.setHeader('Cache-Control', 'no-store');
    return res.sendFile(path.join(clientDistPath, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => {
    res.status(503).send(
      'ReadXiv client build is missing. Run "npm run build" from the ReadXiv package directory.'
    );
  });
}

function getLocalIP() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return null;
}

// Background work (PDF downloads, scheduled saves, backups) runs outside the request cycle,
// so a stray throw there would otherwise kill the server and leave the UI with a dead backend.
process.on('unhandledRejection', (reason) => {
  console.error('⚠️ Unhandled promise rejection (server kept running):', reason);
});
process.on('uncaughtException', (err) => {
  console.error('⚠️ Uncaught exception (server kept running):', err);
});

const server = app.listen(PORT, '0.0.0.0', () => {
  const hostname = os.hostname();
  const localIP = getLocalIP();
  console.log(`ReadXiv running on http://localhost:${PORT}`);
  console.log('LAN access:');
  console.log(`- http://${hostname}:${PORT}`);
  if (localIP) console.log(`- http://${localIP}:${PORT}`);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`❌ Port ${PORT} is already in use. Is another ReadXiv server running?`);
  } else {
    console.error('❌ Server failed to start:', err);
  }
  process.exit(1);
});
