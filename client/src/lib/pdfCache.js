// Raw PDF bytes for the reader slots, kept in memory so switching papers skips the download.
// We cache bytes, not parsed pdf.js documents: pdf.js 5.4 keeps the page count in a global (PagesMapper),
// so only one parsed document can be live at a time. Each viewer still parses and destroys its own copy.
const MAX_FILES = 4
const files = new Map() // url -> Promise<ArrayBuffer>, least recently used first

function remember(url, promise) {
  files.delete(url)
  files.set(url, promise)
  while (files.size > MAX_FILES) files.delete(files.keys().next().value)
}

/** Fetch PDFs in the background so opening them later is instant; failures are just dropped. */
export function preloadPdfFiles(urls) {
  for (const url of urls.slice(0, MAX_FILES)) {
    if (files.has(url)) continue
    const promise = fetch(url).then((response) => {
      if (!response.ok) throw new Error(`PDF ${response.status}`)
      return response.arrayBuffer()
    })
    promise.catch(() => {
      if (files.get(url) === promise) files.delete(url)
    })
    remember(url, promise)
  }
}

/**
 * What to hand pdf.js's getDocument: cached bytes when we have them, otherwise the URL (streamed as before).
 * pdf.js transfers the buffer to its worker, which empties it, so every caller gets its own copy.
 */
export async function pdfSource(url) {
  const cached = files.get(url)
  if (!cached) return { url }
  try {
    const buffer = await cached
    remember(url, cached)
    return { data: new Uint8Array(buffer.slice(0)) }
  } catch {
    return { url }
  }
}
