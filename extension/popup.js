const button = document.querySelector('#add-button');
const buttonLabel = document.querySelector('#button-label');
const visitButton = document.querySelector('#visit-button');
const status = document.querySelector('#status');
const paperTitle = document.querySelector('#paper-title');
const paperNumber = document.querySelector('#paper-number');
const reproduceToggle = document.querySelector('#reproduce-toggle');

let activeUrl = null;
let isAdding = false;
let capturedPaperId = null;

function showStatus(copy) {
  status.hidden = false;
  status.dataset.kind = copy.kind;
  status.textContent = copy.message;
}

function setReady(tab) {
  const id = ReadXivExtension.getArxivId(tab?.url);
  activeUrl = id ? tab.url : null;
  paperNumber.textContent = id || '—';
  paperTitle.textContent = id
    ? (tab.title || `arXiv:${id}`)
    : 'Open an arXiv abstract or PDF page first.';
  button.disabled = !id;
  if (id) button.focus();
  if (id) loadReproduceState();
}

// Reproduce toggle: shows the paper's current state, and on change asks ReadXiv to send it to
// Notion "Reproduction Letters" (on) or just clear the flag (off; the Notion row stays).
async function loadReproduceState() {
  const response = await chrome.runtime.sendMessage({ type: 'GET_REPRODUCE', url: activeUrl }).catch(() => null);
  reproduceToggle.checked = !!response?.reproduce;
  reproduceToggle.disabled = !response?.ok;
}

async function changeReproduce() {
  const reproduce = reproduceToggle.checked;
  reproduceToggle.disabled = true;
  showStatus({ kind: 'added', message: reproduce ? 'Sending to Reproduction Letters…' : 'Turning Reproduce off…' });
  const response = await chrome.runtime.sendMessage({ type: 'SET_REPRODUCE', url: activeUrl, reproduce })
    .catch(() => ({ ok: false, error: 'The extension could not reach ReadXiv. Reload it and try again.' }));
  if (response.ok) {
    reproduceToggle.checked = response.reproduce;
    const message = !reproduce
      ? 'Reproduce off. The Notion row is kept.'
      : `${response.added ? 'Added to your library and ' : ''}${response.created ? 'sent to Reproduction Letters.' : 'already in Reproduction Letters.'}`;
    showStatus({ kind: 'added', message: message.charAt(0).toUpperCase() + message.slice(1) });
    if (response.added) {
      buttonLabel.textContent = 'Added';
      button.disabled = true;
    }
  } else {
    reproduceToggle.checked = !reproduce;
    showStatus({ kind: 'error', message: response.error });
  }
  reproduceToggle.disabled = false;
}

async function capturePaper() {
  if (!activeUrl || isAdding) return;
  isAdding = true;
  button.disabled = true;
  buttonLabel.textContent = 'Adding…';
  status.hidden = true;

  try {
    const response = await chrome.runtime.sendMessage({ type: 'ADD_PAPER', url: activeUrl });
    showStatus(response.copy);
    capturedPaperId = response.ok ? response.paper?.id : null;
    buttonLabel.textContent = response.ok
      ? (response.copy.kind === 'exists' ? 'Already added' : 'Added')
      : 'Try again';
    button.disabled = response.ok;
    visitButton.hidden = !capturedPaperId;
  } catch (_error) {
    showStatus({ kind: 'error', message: 'The extension could not reach ReadXiv. Reload it and try again.' });
    buttonLabel.textContent = 'Try again';
    button.disabled = false;
  } finally {
    isAdding = false;
  }
}

button.addEventListener('click', capturePaper);
reproduceToggle.addEventListener('change', changeReproduce);
visitButton.addEventListener('click', async () => {
  if (!capturedPaperId) return;
  await chrome.tabs.create({
    url: `http://localhost:7474/p/${encodeURIComponent(capturedPaperId)}`,
  });
  window.close();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !button.disabled) capturePaper();
});

chrome.tabs.query({ active: true, currentWindow: true })
  .then(([tab]) => setReady(tab))
  .catch(() => setReady(null));
