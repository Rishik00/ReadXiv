importScripts('shared.js');

const API_URL = 'http://localhost:7474/api/arxiv/add';
const PAPERS_URL = 'http://localhost:7474/api/papers';

async function addPaper(url) {
  const input = ReadXivExtension.paperUrl(url);
  if (!input) {
    throw new Error('Open an arXiv abstract or PDF page first.');
  }

  let response;
  try {
    response = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input }),
    });
  } catch (_error) {
    throw new Error('ReadXiv is not reachable. Start the local server and try again.');
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `ReadXiv returned status ${response.status}.`);
  }

  return data;
}

// Reproduce toggle helpers. Paper IDs are bare arXiv IDs, the same ones the library uses.
async function readJson(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `ReadXiv returned status ${response.status}.`);
  return data;
}

async function callReadXiv(url, options) {
  try {
    return await fetch(url, options);
  } catch (_error) {
    throw new Error('ReadXiv is not reachable. Start the local server and try again.');
  }
}

// Returns { inLibrary, reproduce } for the paper in the tab.
async function getReproduceState(url) {
  const id = ReadXivExtension.getArxivId(url);
  if (!id) throw new Error('Open an arXiv abstract or PDF page first.');
  const response = await callReadXiv(`${PAPERS_URL}/${encodeURIComponent(id)}`);
  if (response.status === 404) return { inLibrary: false, reproduce: false };
  const paper = await readJson(response);
  return { inLibrary: true, reproduce: Number(paper.reproduce) === 1 };
}

// Turns Reproduce on or off. Turning it on for a paper not yet in the library adds the paper first.
async function setReproduce(url, reproduce) {
  const id = ReadXivExtension.getArxivId(url);
  if (!id) throw new Error('Open an arXiv abstract or PDF page first.');
  let added = false;
  if (reproduce && !(await getReproduceState(url)).inLibrary) {
    await addPaper(url);
    added = true;
  }
  const response = await callReadXiv(`${PAPERS_URL}/${encodeURIComponent(id)}/reproduce`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reproduce }),
  });
  const data = await readJson(response);
  return { reproduce: Number(data.paper?.reproduce) === 1, created: !!data.notion?.created, added };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'GET_REPRODUCE') {
    getReproduceState(message.url)
      .then((state) => sendResponse({ ok: true, ...state }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message?.type === 'SET_REPRODUCE') {
    setReproduce(message.url, message.reproduce)
      .then((state) => sendResponse({ ok: true, ...state }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message?.type !== 'ADD_PAPER') return false;

  addPaper(message.url)
    .then((paper) => {
      const copy = ReadXivExtension.resultCopy(paper);
      sendResponse({ ok: true, paper, copy });
    })
    .catch((error) => {
      const copy = {
        kind: 'error',
        title: 'Paper not added',
        message: error.message,
      };
      sendResponse({ ok: false, error: error.message, copy });
    });

  return true;
});
