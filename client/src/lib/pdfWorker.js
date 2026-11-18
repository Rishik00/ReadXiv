// One pdf.js worker for the whole app session.
// By default pdf.js starts a fresh background worker for every document, which costs a few hundred ms
// on every paper open (load the 1 MB worker script, start it, handshake). Passing the same PDFWorker to
// every getDocument() skips that. pdf.js leaves a worker you passed in alive when a document is destroyed.
// This is safe with our one-document-at-a-time viewer (see lib/pdfCache.js): documents share the worker,
// not each other's state.
import { GlobalWorkerOptions, PDFWorker } from 'pdfjs-dist/legacy/build/pdf.mjs'
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'

GlobalWorkerOptions.workerSrc = pdfWorkerUrl

let sharedWorker = null

/** The session's pdf.js worker, started on first use. If it ever dies, the next call starts a new one. */
export function getSharedPdfWorker() {
  if (!sharedWorker || sharedWorker.destroyed) sharedWorker = new PDFWorker({ name: 'readxiv-pdf' })
  return sharedWorker
}
