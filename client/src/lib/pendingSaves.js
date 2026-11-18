import axios from 'axios'

// Saves that must not be lost when the app closes, reloads, or goes to the background.
// A page (the Reader) registers a function that sends whatever it hasn't saved yet;
// flushPendingSaves() runs all of them. App.jsx calls it when the page is hidden or unloading,
// and Electron calls it (through preload) before the window closes and the server stops.
const flushers = new Set()

/** Register a flush function; returns a function that unregisters it. */
export function registerPendingSave(flush) {
  flushers.add(flush)
  return () => flushers.delete(flush)
}

/** Run every registered flush. Resolves when all of them have finished or failed. */
export function flushPendingSaves() {
  return Promise.allSettled([...flushers].map((flush) => flush()))
}

// keepalive lets a request finish after the page is gone, but browsers cap keepalive bodies at 64 KB,
// so bigger notes go out as a normal request (fine in Electron, which waits for the flush to finish).
const KEEPALIVE_LIMIT = 60 * 1024

/** Send a JSON request that can outlive the page. Throws if the server doesn't answer with 2xx. */
export async function sendBeforeLeaving(path, method, body) {
  const payload = JSON.stringify(body)
  const response = await fetch(`${axios.defaults.baseURL || ''}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: payload,
    keepalive: payload.length < KEEPALIVE_LIMIT,
  })
  if (!response.ok) throw new Error(`Save failed: ${response.status}`)
}
