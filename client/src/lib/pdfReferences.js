// PDF citation destinations and Semantic Scholar references have different IDs
// and ordering. Match by content, never by the position in the remote list.
export function isCitationLink(destination, label = '') {
  return (typeof destination === 'string' && /^(?:cite[.:_-]|bib(?:item)?[.:_-]|ref(?:erence)?[.:_-])/i.test(destination))
    || /^\s*\[\s*\d+(?:\s*[,–-]\s*\d+)*\s*\]\s*$/.test(label)
    || /\b(?:19|20)\d{2}[a-z]?\b/.test(label);
}

function normalizeReferenceText(value) {
  return String(value || '').normalize('NFKD').replace(/-\s*\n\s*/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function matchReferenceIndex(citation, references) {
  if (!citation?.text) return -1;
  const text = normalizeReferenceText(citation.text);
  let bestIndex = -1;
  let bestScore = 0;
  references.forEach((reference, index) => {
    const title = normalizeReferenceText(reference.title);
    const identifiers = [reference.doi, reference.arxivId].filter(Boolean).map(normalizeReferenceText);
    const exactPosition = title.length >= 16 ? text.indexOf(title) : -1;
    const titleWords = [...new Set(title.split(' ').filter((word) => word.length > 3))];
    const textWords = new Set(text.split(' '));
    const overlap = titleWords.filter((word) => textWords.has(word)).length;
    const score = identifiers.some((identifier) => text.includes(identifier)) ? 3
      : exactPosition >= 0 ? 2 - exactPosition / Math.max(text.length, 1)
      : titleWords.length >= 4 && overlap >= 4 && overlap / titleWords.length >= 0.8 ? overlap / titleWords.length : 0;
    if (score > bestScore) { bestIndex = index; bestScore = score; }
  });
  return bestIndex;
}

// Read the entry at the PDF destination, including two-column bibliographies.
// Keep the PDF excerpt available when remote metadata cannot identify the entry.
export async function readPdfCitation(pdfDocument, destination, label = '') {
  const resolved = typeof destination === 'string' ? await pdfDocument.getDestination(destination) : destination;
  if (!Array.isArray(resolved)) throw new Error('Citation destination is unavailable.');
  const pageIndex = typeof resolved[0] === 'number' ? resolved[0] : await pdfDocument.getPageIndex(resolved[0]);
  const page = await pdfDocument.getPage(pageIndex + 1);
  const { items } = await page.getTextContent();
  const width = page.view[2] - page.view[0];
  const middle = page.view[0] + width / 2;
  const textItems = items.filter((item) => item.str?.trim() && item.transform);
  const crossing = textItems.filter((item) => item.transform[4] < middle && item.transform[4] + item.width > middle + 10).length;
  const hasColumns = crossing < 4 && textItems.filter((item) => item.transform[4] > middle).length > 6;
  const targetX = resolved[1]?.name === 'XYZ' && Number.isFinite(resolved[2]) ? resolved[2] : page.view[0];
  const targetY = resolved[1]?.name === 'XYZ' && Number.isFinite(resolved[3]) ? resolved[3]
    : resolved[1]?.name === 'FitH' && Number.isFinite(resolved[2]) ? resolved[2] : null;
  const lines = [];
  for (const item of textItems) {
    if (hasColumns && (item.transform[4] >= middle) !== (targetX >= middle)) continue;
    const y = item.transform[5];
    let line = lines.find((candidate) => Math.abs(candidate.y - y) < 3);
    if (!line) { line = { y, items: [] }; lines.push(line); }
    line.items.push(item);
  }
  lines.sort((first, second) => second.y - first.y);
  const lineText = lines.map((line) => line.items.sort((first, second) => first.transform[4] - second.transform[4]).map((item) => item.str).join(' '));
  let start = 0;
  if (targetY != null) {
    start = lines.reduce((nearest, line, index) => Math.abs(line.y - targetY) < Math.abs(lines[nearest].y - targetY) ? index : nearest, 0);
  } else {
    const number = label.match(/\d+/)?.[0];
    const match = number ? lineText.findIndex((line) => new RegExp(`^\\s*\\[?${number}[\\].)]\\s`).test(line)) : -1;
    if (match >= 0) start = match;
  }
  const excerpt = [];
  for (let index = start; index < Math.min(start + 12, lines.length); index += 1) {
    if (index > start && /^\s*(?:\[\d+\]|\d+[.)])\s/.test(lineText[index])) break;
    excerpt.push(lineText[index]);
  }
  return { label: label || (typeof destination === 'string' ? destination.replace(/^cite[.:_-]/i, '') : 'Citation'), text: excerpt.join('\n'), page: pageIndex + 1, destination: resolved };
}
