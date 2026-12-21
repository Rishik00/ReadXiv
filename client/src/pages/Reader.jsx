import {
  forwardRef,
  Profiler,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import axios from 'axios';
import MarkdownIt from 'markdown-it';
import {
  MDXEditor,
  codeBlockPlugin,
  headingsPlugin,
  imagePlugin,
  InsertImage,
  linkPlugin,
  listsPlugin,
  markdownShortcutPlugin,
  quotePlugin,
  tablePlugin,
  thematicBreakPlugin,
  toolbarPlugin,
} from '@mdxeditor/editor';
import '@mdxeditor/editor/style.css';
import PdfViewer from '../components/PdfViewer';
import ReaderPdfFloatingToolbar, { createToolbarMetricsStore, ReaderTabBar } from '../components/ReaderPdfFloatingToolbar';
import { InsertEquation, latexEditorPlugin } from '../components/LatexEditorPlugin';
import { Card, CardContent } from '../components/ui/card';
import { Button } from '../components/ui/button';
import {
  captureAction,
  captureAppError,
  captureEvent,
  captureTiming,
  elapsedSince,
  getInstrumentationSessionId,
  startTimer,
} from '../lib/instrumentation';
import useReadingSession from '../lib/useReadingSession';
import { buildTitleOnlyNote, getPaperNoteTitle, NOTE_TEMPLATES } from '../lib/noteTemplates';
import CollectionAssignModal from '../components/CollectionAssignModal';
import { isKey, isTypingTarget, keyIndex } from '../lib/keymap';
import { nextStatus } from '../lib/libraryQuery';
import { lastPageFor, readerToolbarHidden, readingFocusActive, rememberedLayout, rememberLayout, rememberPage, setReaderToolbarHidden, setReadingFocus } from '../lib/readerSession';
import { IS_IPAD } from '../lib/device';
import IpadNav from '../components/IpadNav';
import { registerPendingSave, sendBeforeLeaving } from '../lib/pendingSaves';
import { matchReferenceIndex } from '../lib/pdfReferences';

const DEFAULT_SPLIT = 68;
const PERF_FLAG = 'readxiv-perf';
const NOTE_BENCHMARK_FLAG = 'readxiv-note-benchmark';
const md = new MarkdownIt({ 
  html: true, 
  linkify: true, 
  breaks: true,
  typographer: true
});

// Add task list support
md.use((md) => {
  const defaultRenderer = md.renderer.rules.list_item_open || function(tokens, idx, options, env, self) {
    return self.renderToken(tokens, idx, options);
  };

  md.renderer.rules.list_item_open = function(tokens, idx, options, env, self) {
    const token = tokens[idx];
    const nextToken = tokens[idx + 2];
    
    if (nextToken && nextToken.content) {
      const match = nextToken.content.match(/^\[([ xX])\]\s+/);
      if (match) {
        const checked = match[1].toLowerCase() === 'x';
        nextToken.content = nextToken.content.replace(/^\[([ xX])\]\s+/, '');
        token.attrSet('class', 'task-list-item');
        return `<li class="task-list-item"><input type="checkbox" ${checked ? 'checked' : ''} disabled>`;
      }
    }
    
    return defaultRenderer(tokens, idx, options, env, self);
  };
});

function referenceIsAddableToShelf(ref) {
  return (
    ref?.arxivId &&
    typeof ref.arxivId === 'string' &&
    /^\d{4}\.\d{4,5}(?:v\d+)?$/i.test(ref.arxivId.trim())
  );
}

/** Comma-separated author string from API → first `max` names, then "et al." */
function formatReferenceAuthorsEtAl(authorsStr, max = 5) {
  if (!authorsStr || typeof authorsStr !== 'string') return '';
  const parts = authorsStr
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) return '';
  if (parts.length <= max) return parts.join(', ');
  return `${parts.slice(0, max).join(', ')}, et al.`;
}

function referenceExternalLinkHref(ref) {
  if (ref?.doi && String(ref.doi).trim()) {
    return `https://doi.org/${encodeURIComponent(String(ref.doi).trim())}`;
  }
  if (ref?.arxivId && typeof ref.arxivId === 'string') {
    return `https://arxiv.org/abs/${encodeURIComponent(ref.arxivId.trim())}`;
  }
  return null;
}

function readPerfEnabled() {
  try {
    return localStorage.getItem(PERF_FLAG) === '1';
  } catch {
    return false;
  }
}

function readNoteBenchmarkEnabled() {
  try {
    return localStorage.getItem(NOTE_BENCHMARK_FLAG) === '1';
  } catch {
    return false;
  }
}

function perfLog(label, payload = {}) {
  if (!readPerfEnabled()) return;
  if (typeof window !== 'undefined') {
    window.__readxivPerfEvents = window.__readxivPerfEvents || [];
    window.__readxivPerfEvents.push({
      kind: 'event',
      label,
      at: performance.now(),
      payload,
    });
  }
  console.log(`[readxiv:perf] ${label}`, payload);
}

function profileRender(id, phase, actualDuration, baseDuration, startTime, commitTime) {
  if (!readPerfEnabled()) return;
  if (typeof window !== 'undefined') {
    window.__readxivPerfEvents = window.__readxivPerfEvents || [];
    window.__readxivPerfEvents.push({
      kind: 'profiler',
      id,
      phase,
      actualDuration,
      baseDuration,
      startTime,
      commitTime,
    });
  }
  console.log(`[readxiv:profiler] ${id}`, {
    phase,
    actualMs: Number(actualDuration.toFixed(2)),
    baseMs: Number(baseDuration.toFixed(2)),
    startMs: Number(startTime.toFixed(2)),
    commitMs: Number(commitTime.toFixed(2)),
  });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForFrames(count = 2) {
  return new Promise((resolve) => {
    let remaining = count;
    const tick = () => {
      remaining -= 1;
      if (remaining <= 0) resolve();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

function countNoteWords(value) {
  let words = 0;
  let insideWord = false;
  for (let index = 0; index < value.length; index += 1) {
    const charCode = value.charCodeAt(index);
    const whitespace = charCode <= 32;
    if (!whitespace && !insideWord) words += 1;
    insideWord = !whitespace;
  }
  return words;
}

function makeSyntheticMarkdown(targetKb) {
  const target = targetKb * 1024;
  const paragraphs = [];
  let i = 1;
  while (paragraphs.join('\n\n').length < target) {
    paragraphs.push(
      `## Section ${i}\n\n` +
        `This synthetic benchmark paragraph contains representative paper notes, equations like $x_${i} = y + z$, ` +
        `short observations, citation reminders, and action items for later reading. ` +
        `The goal is to approximate normal markdown editing cost without relying on any one real note.`
    );
    i += 1;
  }
  return paragraphs.join('\n\n').slice(0, target);
}

function summarizeEvents(events, sizeKb, markdown, editCount, elapsedMs) {
  const profilers = events.filter((event) => event.kind === 'profiler');
  const byId = new Map();
  for (const event of profilers) {
    const current = byId.get(event.id) || { count: 0, total: 0, max: 0 };
    current.count += 1;
    current.total += event.actualDuration;
    current.max = Math.max(current.max, event.actualDuration);
    byId.set(event.id, current);
  }
  const lines = markdown.split('\n').length;
  const words = markdown.split(/\s+/).filter(Boolean).length;
  const row = {
    sizeKb,
    chars: markdown.length,
    lines,
    words,
    edits: editCount,
    elapsedMs: Number(elapsedMs.toFixed(1)),
    readerCommits: events.filter((e) => e.label === 'Reader commit').length,
    onChanges: events.filter((e) => e.label === 'MDXEditor onChange').length,
    outlineRuns: events.filter((e) => e.label === 'notesOutline recomputed').length,
  };
  for (const [id, stats] of byId) {
    const shortId = id.replace(/^Reader\./, '');
    row[`${shortId} commits`] = stats.count;
    row[`${shortId} avgMs`] = Number((stats.total / stats.count).toFixed(2));
    row[`${shortId} maxMs`] = Number(stats.max.toFixed(2));
  }
  return row;
}

function normalizeReaderView(value) {
  return value === 'pdf' || value === 'notes' ? value : 'split';
}

function extractMarkdownTitle(markdown) {
  if (!markdown || typeof markdown !== 'string') return null;
  const lines = markdown.split('\n');
  for (const line of lines) {
    const match = line.match(/^#\s+(.+?)\s*$/);
    if (!match) continue;
    const title = match[1]
      .replace(/[`*_~]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return title || null;
  }
  return null;
}

function normalizeMarkdownForComparison(markdown) {
  return String(markdown || '').replace(/\r\n/g, '\n').trim();
}

function isStarterNote(markdown, paper) {
  const normalized = normalizeMarkdownForComparison(markdown);
  if (!normalized) return true;

  const title = getPaperNoteTitle(paper);
  const placeholderTitle = paper?.id ? `arXiv:${paper.id}` : null;
  const titleOnlyCandidates = [
    `# ${title}`,
    placeholderTitle ? `# ${placeholderTitle}` : null,
  ].filter(Boolean);
  if (titleOnlyCandidates.includes(normalized)) return true;

  return NOTE_TEMPLATES.some((template) => {
    if (template.id === 'none') return false;
    return normalizeMarkdownForComparison(template.build(paper)) === normalized;
  });
}

// Longer than any template can be (templates are a few headings plus the abstract), so skip comparing.
const MAX_TEMPLATE_CHARS = 20000;

function inferNoteTemplateId(markdown, paper) {
  if (String(markdown || '').length > MAX_TEMPLATE_CHARS) return 'custom';
  const normalized = normalizeMarkdownForComparison(markdown);
  if (!normalized) return 'none';

  const title = getPaperNoteTitle(paper);
  const placeholderTitle = paper?.id ? `arXiv:${paper.id}` : null;
  if (normalized === `# ${title}` || (placeholderTitle && normalized === `# ${placeholderTitle}`)) {
    return 'none';
  }

  const matchedTemplate = NOTE_TEMPLATES.find((template) => (
    template.id !== 'none' &&
    normalizeMarkdownForComparison(template.build(paper)) === normalized
  ));
  return matchedTemplate?.id || 'custom';
}

function isPlaceholderPaperTitle(paper) {
  if (!paper?.id || !paper?.title) return false;
  return String(paper.title).trim() === `arXiv:${paper.id}`;
}

const Reader = forwardRef(function Reader(
  { paper, setSelectedPaper, setPage, settings, initialTab = 'edit', addToast, onExit, onHome, onLibrary, slots = [], onOpenSlot, onSlotsChanged },
  ref
) {
  const renderCountRef = useRef(0);
  renderCountRef.current += 1;
  const normalizedInitialTab = initialTab === 'references' ? 'references' : 'edit';
  const [readerPaper, setReaderPaper] = useState(paper);
  const [collectionModalOpen, setCollectionModalOpen] = useState(false);
  const [notes, setNotes] = useState('');
  const [serverNotes, setServerNotes] = useState('');
  const [notesStatus, setNotesStatus] = useState('idle');
  const [noteTab, setNoteTab] = useState(normalizedInitialTab);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  // Bumped by "Try again" on the load-error screen to rerun the reader data load.
  const [reloadNonce, setReloadNonce] = useState(0);
  // A slot switch keeps the layout of the reader you just left; a normal open uses the settings default.
  // Every paper opens in the layout you last left the Reader in (view, split width, PDF dark mode;
  // see lib/readerSession.js). The very first time, the old "Default reader view" setting seeds it.
  const [remembered] = useState(() => rememberedLayout());
  const [leftWidth, setLeftWidth] = useState(remembered?.leftWidth ?? DEFAULT_SPLIT);
  const [focusedPanel, setFocusedPanel] = useState('pdf');
  // Focus mode (f / F11): only the PDF page, full screen. It carries over a slot switch.
  const [focusMode, setFocusMode] = useState(readingFocusActive);
  const initialReaderView = focusMode ? 'pdf' : normalizeReaderView(remembered?.view ?? settings?.defaultReaderView);
  const [pdfCollapsed, setPdfCollapsed] = useState(initialReaderView === 'notes');
  const [notesCollapsed, setNotesCollapsed] = useState(initialReaderView === 'pdf');
  const [showOutline, setShowOutline] = useState(false);
  const [foldedSections, setFoldedSections] = useState(new Set());
  // The PDF's live state goes straight to the toolbar through this store, not through Reader state,
  // so page turns and zooming don't redraw the Reader and its notes editor.
  const [toolbarMetricsStore] = useState(createToolbarMetricsStore);
  const [readerToolbarExpanded, setReaderToolbarExpanded] = useState(() => !readerToolbarHidden());
  // The g tab menu: null (closed), 'pending' (g pressed, waiting a moment for a digit), 'open' (bar shown).
  const [tabMenu, setTabMenu] = useState(null);
  const tabMenuTimerRef = useRef(null);
  const progressSaveTimerRef = useRef(null);
  const lastReadingProgressRef = useRef(null);
  const [pageInputFocusNonce, setPageInputFocusNonce] = useState(0);
  const [documentOutline, setDocumentOutline] = useState([]);
  const [paperReferences, setPaperReferences] = useState([]);
  const [selectedCitation, setSelectedCitation] = useState(null);
  const referencePanelRef = useRef(null);
  const selectedReferenceIndex = useMemo(() => matchReferenceIndex(selectedCitation, paperReferences), [selectedCitation, paperReferences]);
  const [referencesLoading, setReferencesLoading] = useState(false);
  const [referencesLoadedForPaperId, setReferencesLoadedForPaperId] = useState(null);
  const [addingReferenceKeys, setAddingReferenceKeys] = useState(() => new Set());
  const [addedReferenceKeys, setAddedReferenceKeys] = useState(() => new Set());
  const [selectedNoteTemplate, setSelectedNoteTemplate] = useState('paper-digest');
  const splitRootRef = useRef(null);
  const saveTimerRef = useRef(null);
  // Which paper the notes in state belong to, and any edit not yet saved; slot switching can change
  // paperId inside the 500 ms save window, so saves are tied to the paper the text came from.
  const notesPaperIdRef = useRef(null);
  const unsavedNotesRef = useRef(null);
  // Failed note saves retry on their own with a growing delay (2 s, 4 s, ... up to 30 s).
  const saveFailuresRef = useRef(0);
  const saveRetryTimerRef = useRef(null);
  const [saveRetryNonce, setSaveRetryNonce] = useState(0);
  const pdfPanelRef = useRef(null);
  const mdxEditorRef = useRef(null);
  // The last markdown the editor itself reported (onChange). Lets the sync effect below skip work
  // when the notes change because you typed, which is almost always.
  const lastEditorMarkdownRef = useRef(null);
  const pdfViewerRef = useRef(null);
  const benchmarkRanRef = useRef(false);
  const benchmarkActiveRef = useRef(false);
  const notesTitleSyncRef = useRef(new Set());
  const paperId = useMemo(() => readerPaper?.id || paper?.id, [readerPaper?.id, paper?.id]);
  useReadingSession(paperId);

  const saveReadingProgress = useCallback(({ page, totalPages }) => {
    if (!paperId) return;
    rememberPage(paperId, page);
    lastReadingProgressRef.current = { page, totalPages };
    if (progressSaveTimerRef.current) clearTimeout(progressSaveTimerRef.current);
    progressSaveTimerRef.current = setTimeout(() => {
      axios.put(`/api/papers/${encodeURIComponent(paperId)}/progress`, { page, totalPages })
        .then(() => window.dispatchEvent(new Event('readxiv:paper-accessed')))
        .catch(() => {});
      progressSaveTimerRef.current = null;
    }, 700);
  }, [paperId]);

  useEffect(() => () => {
    if (!progressSaveTimerRef.current || !paperId || !lastReadingProgressRef.current) return;
    clearTimeout(progressSaveTimerRef.current);
    axios.put(
      `/api/papers/${encodeURIComponent(paperId)}/progress`,
      lastReadingProgressRef.current
    ).catch(() => {});
  }, [paperId]);

  useEffect(() => {
    perfLog('Reader commit', {
      render: renderCountRef.current,
      paperId,
      notesLength: notes.length,
      noteTab,
      pdfCollapsed,
      notesCollapsed,
    });
  });

  const [imageUploadError, setImageUploadError] = useState('');
  // Where the editor's buttons (image, $, $$) render: the Notes / References header, not their own row.
  const notesToolsSlotRef = useRef(null);
  const mdxPlugins = useMemo(
    () => [
      headingsPlugin(),
      listsPlugin(),
      quotePlugin(),
      linkPlugin(),
      tablePlugin(),
      thematicBreakPlugin(),
      codeBlockPlugin({ defaultCodeBlockLanguage: 'txt' }),
      markdownShortcutPlugin(),
      latexEditorPlugin(),
      imagePlugin({
        imageUploadHandler: async (file) => {
          setImageUploadError('');
          try {
            if (file.size > 10 * 1024 * 1024) throw new Error('Choose an image smaller than 10 MB.');
            const form = new FormData();
            form.append('image', file);
            const { data } = await axios.post('/api/reader/images', form);
            return data.url;
          } catch (error) {
            setImageUploadError(error.response?.status === 404
              ? 'Image upload is unavailable. Restart ReadXiv and try again.'
              : error.response?.data?.error || (error.response ? 'Could not upload the image. Try again.' : error.message) || 'Could not upload the image.');
            throw error;
          }
        },
        // Markdown keeps a portable relative URL; Electron previews resolve it
        // against the same server base URL used for API calls.
        imagePreviewHandler: async (source) => source.startsWith('/api/reader/images/')
          ? new URL(source, axios.defaults.baseURL || window.location.origin).href : source,
      }),
      toolbarPlugin({ toolbarContents: () => <NotesHeaderTools slotRef={notesToolsSlotRef} /> }),
    ],
    []
  );

  const setReaderView = useCallback((mode) => {
    captureAction('reader_view_change', { route: 'reader', paperId, mode });
    if (mode === 'split') {
      setPdfCollapsed(false);
      setNotesCollapsed(false);
    } else if (mode === 'pdf') {
      setPdfCollapsed(false);
      setNotesCollapsed(true);
    } else {
      setPdfCollapsed(true);
      setNotesCollapsed(false);
    }
  }, [paperId]);


  const handleToolbarState = toolbarMetricsStore.set;

  const handleDocumentOutline = useCallback((outline) => {
    setDocumentOutline(Array.isArray(outline) ? outline : []);
  }, []);

  const changeStatus = useCallback(async (nextStatus) => {
    if (!paperId) return;
    const previousStatus = readerPaper?.status;
    if (nextStatus === previousStatus) {
      if (nextStatus === 'done') onExit?.();
      return;
    }
    // optimistic
    setReaderPaper((prev) => (prev ? { ...prev, status: nextStatus } : prev));
    setSelectedPaper?.((prev) => (prev?.id === paperId ? { ...prev, status: nextStatus } : prev));
    try {
      await axios.patch(`/api/papers/${encodeURIComponent(paperId)}`, { status: nextStatus });
      captureAction('reader_status_change', { route: 'reader', paperId, fromStatus: previousStatus, toStatus: nextStatus });
      if (nextStatus === 'done') {
        // Finishing unstars the paper on the server, which frees its tab.
        onSlotsChanged?.();
        addToast?.('Marked done', 'success');
        onExit?.();
      } else {
        addToast?.(`Status: ${nextStatus}`, 'success');
      }
    } catch (err) {
      // rollback
      setReaderPaper((prev) => (prev ? { ...prev, status: previousStatus } : prev));
      setSelectedPaper?.((prev) => (prev?.id === paperId ? { ...prev, status: previousStatus } : prev));
      addToast?.(err.response?.data?.error || 'Could not update status', 'error');
    }
  }, [paperId, readerPaper?.status, setSelectedPaper, addToast, onExit, onSlotsChanged]);

  // * stars / unstars the paper. A star is a tab (important papers and tabs are one list), so starring
  // is refused once every tab allowed in Settings is taken; the server picks the lowest free number.
  const toggleImportant = useCallback(async () => {
    if (!paperId) return;
    const important = Number(readerPaper?.important) !== 1;
    if (important && slots.filter(Boolean).length >= slots.length) {
      addToast?.(slots.length ? `All ${slots.length} tabs are taken. Unstar or finish one first.` : 'Tabs are off (turn them on in Settings)', 'info');
      return;
    }
    try {
      const { data } = await axios.patch(`/api/papers/${encodeURIComponent(paperId)}`, { important });
      setReaderPaper((prev) => (prev ? { ...prev, ...data } : prev));
      setSelectedPaper?.((prev) => (prev?.id === paperId ? { ...prev, ...data } : prev));
      onSlotsChanged?.();
      addToast?.(important ? 'Starred, and added to your tabs' : 'Unstarred, and removed from your tabs', 'success');
    } catch (err) {
      addToast?.(err.response?.data?.error || 'Could not update important papers', 'error');
    }
  }, [paperId, readerPaper?.important, setSelectedPaper, addToast, slots, onSlotsChanged]);

  const copyPaperLink = useCallback(() => {
    const link = readerPaper?.url || (readerPaper?.id ? `https://arxiv.org/abs/${readerPaper.id}` : null);
    if (!link) return;
    navigator.clipboard.writeText(link)
      .then(() => addToast?.('Link copied', 'success'))
      .catch(() => addToast?.('Could not copy', 'error'));
  }, [readerPaper?.id, readerPaper?.url, addToast]);

  const readerView = pdfCollapsed ? 'notes' : notesCollapsed ? 'pdf' : 'split';

  // Focus mode forces PDF-only for a while; that isn't a layout choice, so it isn't remembered.
  useEffect(() => {
    if (focusMode) return;
    rememberLayout({ view: readerView, leftWidth });
  }, [readerView, leftWidth, focusMode]);

  // Enter or leave focus mode. Entering shows the PDF alone, full screen, toolbar hidden.
  // Leaving goes back to the layout you had before (the remembered one, which focus mode never overwrote).
  const toggleFocusMode = useCallback(() => {
    const next = !focusMode;
    setReadingFocus(next);
    setFocusMode(next);
    if (next) {
      setPdfCollapsed(false);
      setNotesCollapsed(true);
      requestAnimationFrame(() => pdfViewerRef.current?.focusScrollArea?.());
    } else {
      setReaderView(normalizeReaderView(rememberedLayout()?.view));
    }
    captureAction('reader_focus_mode', { route: 'reader', paperId, on: next });
  }, [focusMode, paperId, setReaderView]);
  const toggleFocusModeRef = useRef(toggleFocusMode);
  useEffect(() => {
    toggleFocusModeRef.current = toggleFocusMode;
  }, [toggleFocusMode]);

  // F11 in the desktop app comes through Electron (see electron/main.js).
  useEffect(() => window.electron?.onF11?.(() => toggleFocusModeRef.current()), []);

  // While in focus mode, Esc leaves focus mode first (instead of leaving the Reader). Popups that use
  // Esc themselves (a highlight menu, Find in PDF) still get it first.
  useEffect(() => {
    if (!focusMode) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('.readxiv-pdfjs-highlight-popover, .readxiv-pdfjs-find, [role="dialog"][aria-modal="true"]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      toggleFocusModeRef.current();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [focusMode]);

  // In a browser tab (not Electron), leaving full screen with the browser's own Esc also ends focus mode.
  useEffect(() => {
    if (!focusMode || window.electron?.isElectron) return undefined;
    const onFullscreenChange = () => {
      if (!document.fullscreenElement && readingFocusActive()) toggleFocusModeRef.current();
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, [focusMode]);


  useEffect(() => {
    setReaderToolbarHidden(!readerToolbarExpanded);
  }, [readerToolbarExpanded]);
  const pdfSolo = readerView === 'pdf';

  const addShelfReference = useCallback(
    async (arxivId, dedupeKey) => {
      if (!arxivId || dedupeKey == null) return;
      setAddingReferenceKeys((prev) => new Set(prev).add(dedupeKey));
      try {
        await axios.post('/api/arxiv/add', { input: `https://arxiv.org/abs/${arxivId}` });
        setAddedReferenceKeys((prev) => new Set(prev).add(dedupeKey));
        addToast?.('Added to library', 'success');
      } catch {
        addToast?.(`Could not add ${arxivId} to the library`, 'error');
      } finally {
        setAddingReferenceKeys((prev) => {
          const next = new Set(prev);
          next.delete(dedupeKey);
          return next;
        });
      }
    },
    [addToast]
  );

  const notesOutline = useMemo(() => {
    const startedAt = performance.now();
    const lines = notes.split('\n');
    const outline = [];
    lines.forEach((line, index) => {
      const match = line.match(/^(#{1,6})\s+(.+)$/);
      if (match) {
        outline.push({
          level: match[1].length,
          text: match[2],
          line: index,
        });
      }
    });
    perfLog('notesOutline recomputed', {
      notesLength: notes.length,
      lines: lines.length,
      headings: outline.length,
      ms: Number((performance.now() - startedAt).toFixed(2)),
    });
    return outline;
  }, [notes]);
  const notesWordCount = useMemo(() => countNoteWords(notes), [notes]);

  function renderOutlineHeadingInline(source) {
    const s = source ?? '';
    try {
      return md.renderInline(s);
    } catch {
      return md.utils.escapeHtml(s);
    }
  }

  useEffect(() => {
    setNoteTab(normalizedInitialTab);
  }, [normalizedInitialTab, paperId]);


  useEffect(() => {
    setPaperReferences([]);
    setSelectedCitation(null);
    setReferencesLoadedForPaperId(null);
    setAddingReferenceKeys(new Set());
    setAddedReferenceKeys(new Set());
  }, [paperId]);

  // Wait for both the tab and any remote metadata before bringing the match
  // into view. A PDF excerpt remains available when no remote record matches.
  useEffect(() => {
    if (noteTab !== 'references' || !selectedCitation) return;
    const target = selectedReferenceIndex >= 0
      ? referencePanelRef.current?.querySelector(`[data-reference-index="${selectedReferenceIndex}"]`)
      : referencePanelRef.current?.querySelector('[data-cited-reference]');
    target?.scrollIntoView({ block: 'center', behavior: 'auto' });
    target?.focus({ preventScroll: true });
  }, [noteTab, selectedCitation, selectedReferenceIndex, referencesLoading]);

  const openCitedReference = useCallback((citation) => {
    setSelectedCitation(citation);
    setNoteTab('references');
    setPdfCollapsed(false);
    setNotesCollapsed(false);
    setFocusedPanel('notes');
    setReadingFocus(false);
    setFocusMode(false);
  }, []);

  useEffect(() => {
    if (noteTab !== 'references' || !paperId) return undefined;
    if (referencesLoadedForPaperId === paperId) return undefined;
    let cancelled = false;
    setReferencesLoading(true);
    axios
      .get(`/api/reader/${encodeURIComponent(paperId)}/references`)
      .then(({ data }) => {
        if (cancelled) return;
        const list = Array.isArray(data?.references) ? data.references : [];
        setPaperReferences(list);
        setReferencesLoadedForPaperId(paperId);
      })
      .catch(() => {
        if (cancelled) return;
        setPaperReferences([]);
        setReferencesLoadedForPaperId(paperId);
      })
      .finally(() => {
        if (!cancelled) setReferencesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [noteTab, paperId, referencesLoadedForPaperId]);

  useEffect(() => {
    if (paperId) pdfPanelRef.current?.focus();
  }, [paperId]);

  useEffect(() => {
    const inferredTemplateId = inferNoteTemplateId(notes, readerPaper || paper);
    if (inferredTemplateId && inferredTemplateId !== selectedNoteTemplate) {
      setSelectedNoteTemplate(inferredTemplateId);
    }
  }, [notes, readerPaper, paper, selectedNoteTemplate]);

  useEffect(() => {
    let mounted = true;
    let pollTimer = null;
    let pollAttempts = 0;
    async function loadReaderData() {
      if (!paperId) return;
      const startedAt = startTimer();
      notesPaperIdRef.current = null;
      setNotes('');
      setServerNotes('');
      setNotesStatus('saved');
      const optimistic = Boolean(paper?.id && paper.id === paperId);
      if (optimistic) {
        setReaderPaper(paper);
        setLoading(false);
      } else {
        setLoading(true);
      }
      setError(null);
      try {
        const { data } = await axios.get(`/api/reader/${paperId}`);
        if (!mounted) return;
        setReaderPaper(data);
        notesPaperIdRef.current = paperId;
        setNotes(data.notes || '');
        setServerNotes(data.notes || '');
        setNotesStatus('saved');
        // While the PDF downloads (or the title is still a placeholder), check back: every 2 s for the
        // first 2 minutes, then every 10 s for as long as the Reader is open, so a slow download never
        // leaves "Preparing PDF" stuck. Stops once the PDF and metadata are ready, or the download failed.
        if ((!data.hasPdf && data.status === 'loading') || isPlaceholderPaperTitle(data)) {
          const checkAgain = async () => {
            pollTimer = null;
            try {
              pollAttempts += 1;
              const { data: refreshed } = await axios.get(`/api/reader/${paperId}`, {
                params: { brief: 1 },
              });
              if (!mounted) return;
              setReaderPaper((prev) => ({ ...prev, ...refreshed }));
              const pdfPreparationFinished = refreshed.hasPdf || refreshed.status !== 'loading';
              const metadataPreparationFinished = !isPlaceholderPaperTitle(refreshed);
              if (pdfPreparationFinished && (metadataPreparationFinished || pollAttempts >= 60)) return;
            } catch {
              /* keep polling */
            }
            if (mounted) pollTimer = setTimeout(checkAgain, pollAttempts < 60 ? 2000 : 10000);
          };
          pollTimer = setTimeout(checkAgain, 2000);
        }
        captureTiming('paper_load', elapsedSince(startedAt), {
          route: 'reader',
          paperId,
          paperTitle: data.title,
          hasPdf: Boolean(data.hasPdf),
          status: data.status,
        });
      } catch (err) {
        if (!mounted) return;
        const message = err.response?.data?.error || 'Failed to load reader data';
        setError(message);
        captureAppError(err, {
          route: 'reader',
          source: 'reader_data_load',
          paperId,
          message,
        });
      } finally {
        if (mounted) setLoading(false);
      }
    }
    loadReaderData();
    return () => {
      mounted = false;
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [paperId, paper?.id, reloadNonce]);

  useEffect(() => {
    if (!paperId) return;
    captureEvent('paper_view', {
      route: 'reader',
      paperId,
      paperTitle: readerPaper?.title || paper?.title,
    });
    axios.post(`/api/papers/${paperId}/access`, {
      sessionId: getInstrumentationSessionId(),
      source: 'reader',
    }).catch(() => {
      // Best-effort analytics update for recents; ignore failures.
    });
  }, [paperId]);

  useEffect(() => {
    if (!paperId || !notes || !isPlaceholderPaperTitle(readerPaper)) return;
    const nextTitle = extractMarkdownTitle(notes);
    if (!nextTitle || nextTitle === readerPaper.title || nextTitle === `arXiv:${paperId}`) return;
    const syncKey = `${paperId}:${nextTitle}`;
    if (notesTitleSyncRef.current.has(syncKey)) return;
    notesTitleSyncRef.current.add(syncKey);
    axios
      .patch(`/api/papers/${paperId}`, { title: nextTitle })
      .then(({ data }) => {
        setReaderPaper((prev) => ({ ...prev, ...data }));
        setSelectedPaper?.((prev) => (prev?.id === paperId ? { ...prev, ...data } : prev));
        addToast?.('Paper title updated from notes', 'success');
      })
      .catch(() => {
        notesTitleSyncRef.current.delete(syncKey);
      });
  }, [paperId, notes, readerPaper?.title, setSelectedPaper, addToast]);

  useEffect(() => {
    if (benchmarkActiveRef.current) return undefined;
    if (!paperId || notes === serverNotes || notesPaperIdRef.current !== paperId) return undefined;
    if (saveFailuresRef.current === 0) setNotesStatus('saving');
    unsavedNotesRef.current = { paperId, content: notes };
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    if (saveRetryTimerRef.current) clearTimeout(saveRetryTimerRef.current);
    saveTimerRef.current = setTimeout(async () => {
      try {
        await axios.put(`/api/reader/${paperId}/notes`, { content: notes });
        if (unsavedNotesRef.current?.content === notes) unsavedNotesRef.current = null;
        if (saveFailuresRef.current > 0) addToast?.('Notes saved', 'success');
        saveFailuresRef.current = 0;
        setServerNotes(notes);
        setNotesStatus('saved');
      } catch {
        // Keep the edit in unsavedNotesRef, tell the user once, and try again later on our own.
        saveFailuresRef.current += 1;
        setNotesStatus('error');
        if (saveFailuresRef.current === 1) addToast?.('Notes did not save. Retrying…', 'error');
        const delay = Math.min(30000, 2000 * 2 ** (saveFailuresRef.current - 1));
        saveRetryTimerRef.current = setTimeout(() => setSaveRetryNonce((value) => value + 1), delay);
      }
    }, 500);
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [notes, serverNotes, paperId, saveRetryNonce, addToast]);

  useEffect(() => () => {
    if (saveRetryTimerRef.current) clearTimeout(saveRetryTimerRef.current);
  }, []);

  // Closing the app, reloading, or sending it to the background sends any unsaved notes and the
  // reading position right away instead of waiting for the debounce timers (see lib/pendingSaves.js).
  useEffect(() => {
    if (!paperId) return undefined;
    return registerPendingSave(async () => {
      const work = [];
      const unsaved = unsavedNotesRef.current;
      if (unsaved) {
        work.push(
          sendBeforeLeaving(`/api/reader/${encodeURIComponent(unsaved.paperId)}/notes`, 'PUT', { content: unsaved.content })
            .then(() => {
              if (unsavedNotesRef.current?.content === unsaved.content) unsavedNotesRef.current = null;
            })
        );
      }
      if (progressSaveTimerRef.current && lastReadingProgressRef.current) {
        clearTimeout(progressSaveTimerRef.current);
        progressSaveTimerRef.current = null;
        work.push(sendBeforeLeaving(`/api/papers/${encodeURIComponent(paperId)}/progress`, 'PUT', lastReadingProgressRef.current));
      }
      await Promise.allSettled(work);
    });
  }, [paperId]);

  // Leaving a paper (slot switch or closing the reader) saves whatever the debounce hadn't sent yet.
  useEffect(() => () => {
    const unsaved = unsavedNotesRef.current;
    unsavedNotesRef.current = null;
    if (unsaved) axios.put(`/api/reader/${unsaved.paperId}/notes`, { content: unsaved.content }).catch(() => {});
  }, [paperId]);

  useEffect(() => {
    if (!readPerfEnabled() || !readNoteBenchmarkEnabled()) return undefined;
    if (benchmarkRanRef.current || noteTab !== 'edit' || loading || !paperId) return undefined;
    let cancelled = false;
    benchmarkRanRef.current = true;

    async function runBenchmark() {
      const sizes = [10, 25, 50, 100, 250];
      const editCount = 8;
      const results = [];
      benchmarkActiveRef.current = true;
      setNotesStatus('idle');
      perfLog('note benchmark started', { sizes, editCount });

      try {
        for (const sizeKb of sizes) {
          if (cancelled) return;
          const synthetic = makeSyntheticMarkdown(sizeKb);
          setNotes(synthetic);
          await wait(800);
          await waitForFrames(3);

          if (cancelled) return;
          window.__readxivPerfEvents = [];
          const startedAt = performance.now();
          for (let i = 0; i < editCount; i += 1) {
            mdxEditorRef.current?.insertMarkdown?.(` bench${i}`);
            await wait(120);
          }
          await wait(700);
          await waitForFrames(3);
          const elapsedMs = performance.now() - startedAt;
          const events = window.__readxivPerfEvents || [];
          results.push(summarizeEvents(events, sizeKb, synthetic, editCount, elapsedMs));
        }

        if (cancelled) return;
        window.__readxivNoteBenchmarkResults = results;
        console.table(results);
        perfLog('note benchmark complete', {
          results,
          note: 'Results are also available at window.__readxivNoteBenchmarkResults',
        });
      } finally {
        benchmarkActiveRef.current = false;
        setNotesStatus('idle');
      }
    }

    runBenchmark();
    return () => {
      cancelled = true;
      benchmarkActiveRef.current = false;
    };
  }, [noteTab, loading, paperId]);

  useEffect(() => {
    if (noteTab !== 'edit') return;
    if (notes === lastEditorMarkdownRef.current) return;
    const startedAt = performance.now();
    const editorMarkdown = mdxEditorRef.current?.getMarkdown?.();
    perfLog('MDX sync effect checked', {
      notesLength: notes.length,
      editorLength: editorMarkdown?.length,
      changed: editorMarkdown !== undefined && editorMarkdown !== notes,
      ms: Number((performance.now() - startedAt).toFixed(2)),
    });
    if (editorMarkdown !== undefined && editorMarkdown !== notes) {
      mdxEditorRef.current?.setMarkdown(notes);
    }
  }, [notes, noteTab, paperId]);

  // g opens the tab menu. A digit typed right after g (within ~200 ms) jumps straight to that tab, so
  // g1…g9 never flash the bar; otherwise the tab bar slides in where the toolbar is.
  function openTabMenu() {
    setTabMenu('pending');
    clearTimeout(tabMenuTimerRef.current);
    tabMenuTimerRef.current = setTimeout(() => setTabMenu((menu) => (menu === 'pending' ? 'open' : menu)), 200);
  }

  const closeTabMenu = useCallback(() => {
    clearTimeout(tabMenuTimerRef.current);
    setTabMenu(null);
  }, []);

  // While the tab menu is pending or open, its keys come first (capture phase, before the 1/2/3 view keys):
  // 1-9 open that tab, Esc or g closes. Any other key closes the menu and then does its usual thing.
  useEffect(() => {
    if (!tabMenu) return undefined;
    const onKeyDown = (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey) { closeTabMenu(); return; }
      const tabIndex = keyIndex(event, 'tabs', 'jump');
      if (tabIndex >= 0) {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeTabMenu();
        const target = slots[tabIndex];
        if (target && target.id !== paperId) onOpenSlot?.(target);
        return;
      }
      if (isKey(event, 'tabs', 'close') || isKey(event, 'reader', 'tabs')) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      closeTabMenu();
    };
    const onPointerDown = (event) => {
      if (!event.target.closest?.('.reader-tab-bar')) closeTabMenu();
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [tabMenu, slots, paperId, onOpenSlot, closeTabMenu]);
  useEffect(() => () => clearTimeout(tabMenuTimerRef.current), []);

  // Keys come from lib/keymap.js (reader, paper, and notes sections), which is also what Help shows.
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.defaultPrevented) return;
      if (isKey(e, 'reader', 'focus')) {
        e.preventDefault();
        setFocusedPanel((prev) => {
          const next = prev === 'pdf' ? 'notes' : 'pdf';
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              if (next === 'pdf') {
                pdfPanelRef.current?.focus();
              } else {
                setNoteTab('edit');
                setTimeout(() => {
                  mdxEditorRef.current?.focus?.();
                }, 80);
              }
            });
          });
          return next;
        });
        return;
      }
      // Ctrl+1…9 never types anything, so slots switch even while the cursor is in your notes.
      const slotIndex = keyIndex(e, 'reader', 'slot');
      if (slotIndex >= 0) {
        e.preventDefault();
        const target = slots[slotIndex];
        if (target && target.id !== paperId) onOpenSlot?.(target);
        return;
      }
      const notesShortcuts = [
        ['h1', () => insertAtCursor('\n# ')],
        ['h2', () => insertAtCursor('\n## ')],
        ['list', () => insertAtCursor('\n- ')],
        ['code', () => wrapSelection('`', '`')],
      ];
      const notesMatch = notesShortcuts.find(([id]) => isKey(e, 'notes', id));
      if (notesMatch) {
        e.preventDefault();
        notesMatch[1]();
        return;
      }
      // Bare keys only act while you're reading, never while typing in notes or the page box.
      if (isTypingTarget() || e.ctrlKey || e.metaKey || e.altKey) return;
      const actions = [
        ['reader', 'pdf', () => setReaderView('pdf')],
        ['reader', 'split', () => setReaderView('split')],
        ['reader', 'notes', () => setReaderView('notes')],
        ['reader', 'jump', () => setPageInputFocusNonce((value) => value + 1)],
        ['reader', 'dark', () => pdfViewerRef.current?.togglePdfDarkMode?.()],
        ['reader', 'select', () => pdfViewerRef.current?.startTextCursor?.()],
        ['reader', 'tabs', openTabMenu],
        ['reader', 'toolbar', () => setReaderToolbarExpanded((value) => !value)],
        ['reader', 'focusMode', toggleFocusMode],
        ['paper', 'status', () => changeStatus(nextStatus(readerPaper?.status))],
        ['paper', 'important', toggleImportant],
        ['paper', 'collection', () => readerPaper && setCollectionModalOpen(true)],
        ['paper', 'copyLink', copyPaperLink],
      ];
      const match = actions.find(([section, id]) => isKey(e, section, id));
      if (!match) return;
      e.preventDefault();
      match[2]();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [changeStatus, copyPaperLink, onOpenSlot, paperId, readerPaper, setReaderView, slots, toggleFocusMode, toggleImportant]);

  function startResize(event) {
    event.preventDefault();
    const rootRect = splitRootRef.current?.getBoundingClientRect();
    if (!rootRect) return;

    function onMove(e) {
      const relative = ((e.clientX - rootRect.left) / rootRect.width) * 100;
      const next = Math.max(40, Math.min(78, relative));
      setLeftWidth(next);
    }

    function onUp() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    }

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  // iPad: finger drag on the seam. Mouse and trackpad keep using startResize
  // (onMouseDown); this path only takes touch and Pencil pointers.
  function startTouchResize(event) {
    if (event.pointerType === 'mouse') return;
    event.preventDefault();
    const rootRect = splitRootRef.current?.getBoundingClientRect();
    if (!rootRect) return;
    const seam = event.currentTarget;
    seam.setPointerCapture?.(event.pointerId);

    function onMove(e) {
      const relative = ((e.clientX - rootRect.left) / rootRect.width) * 100;
      setLeftWidth(Math.max(40, Math.min(78, relative)));
    }

    function onUp() {
      seam.removeEventListener('pointermove', onMove);
      seam.removeEventListener('pointerup', onUp);
      seam.removeEventListener('pointercancel', onUp);
    }

    seam.addEventListener('pointermove', onMove);
    seam.addEventListener('pointerup', onUp);
    seam.addEventListener('pointercancel', onUp);
  }

  function resetSplit() {
    setLeftWidth(DEFAULT_SPLIT);
    setPdfCollapsed(false);
    setNotesCollapsed(false);
  }

  function wrapSelection(prefix, suffix = '') {
    const selected = mdxEditorRef.current?.getSelectionMarkdown?.();
    if (!selected) return;
    mdxEditorRef.current?.insertMarkdown?.(`${prefix}${selected}${suffix}`);
  }

  function insertAtCursor(text) {
    if (noteTab !== 'edit') {
      setNoteTab('edit');
      setTimeout(() => mdxEditorRef.current?.insertMarkdown?.(text), 80);
    } else {
      mdxEditorRef.current?.insertMarkdown?.(text);
    }
  }

  function applyNoteTemplate(templateId) {
    const template = NOTE_TEMPLATES.find((item) => item.id === templateId) || NOTE_TEMPLATES[0];
    const activePaper = readerPaper || paper;
    const markdown = template.id === 'none'
      ? buildTitleOnlyNote(activePaper)
      : `${template.build(activePaper).trimEnd()}\n`;

    setSelectedNoteTemplate(template.id);
    setNoteTab('edit');
    setNotes((prev) => {
      if (isStarterNote(prev, activePaper)) return markdown;
      if (template.id === 'none') return prev;
      return `${prev.trimEnd()}\n\n${markdown}`;
    });
    captureAction('apply_note_template', {
      paperId,
      templateId: template.id,
    });
    if (template.id !== 'none') {
      addToast?.(`${template.label} template applied`, 'success');
    }
  }

  function ensureReaderSections(content) {
    let next = content || '';
    if (!/##\s+Quotes from the paper/i.test(next)) {
      next = `${next.trimEnd()}\n\n## Quotes from the paper\n`;
    }
    if (!/##\s+Opinions and Questions/i.test(next)) {
      next = `${next.trimEnd()}\n\n## Opinions and Questions\n`;
    }
    return next;
  }

  // Every saved highlight lands here as a quote (and the Quote button on an old highlight does the same).
  // In: the highlight's text, page and note. Out: a blockquote placed before "Opinions and Questions",
  // ending in a [Page N] link that jumps the PDF back (followNotePageLink). `reveal` switches to the
  // notes editor; automatic quotes don't, so highlighting never pulls you out of the References tab.
  function insertQuoteFromHighlight({ text, page: quotePage, note, reveal = false }) {
    const quoteText = (text || '').trim();
    if (!quoteText) return;
    // Notes for this paper haven't loaded yet: writing now would be overwritten when they arrive.
    if (notesPaperIdRef.current !== paperId) {
      addToast?.('Notes are still loading, so the quote was not added', 'info');
      return;
    }
    const pageLink = `/p/${encodeURIComponent(paperId)}?page=${quotePage}`;
    const noteText = (note || '').trim();
    const quoteBlock = [
      `> ${quoteText}`,
      '>',
      `> [Page ${quotePage}](${pageLink})`,
      ...(noteText ? ['', noteText] : []),
    ].join('\n');
    setNotes((prev) => {
      const withSections = ensureReaderSections(prev);
      const opinionsHeaderRegex = /\n##\s+Opinions and Questions/i;
      const opinionsMatch = withSections.match(opinionsHeaderRegex);
      const insertAt = opinionsMatch ? opinionsMatch.index : withSections.length;
      return `${withSections.slice(0, insertAt).trimEnd()}\n\n${quoteBlock}\n\n${withSections.slice(insertAt).trimStart()}`;
    });
    if (reveal) setNoteTab('edit');
  }

  function insertFigureIntoNotes({ url, page: figurePage }) {
    const pageLink = `/p/${encodeURIComponent(paperId)}?page=${figurePage}`;
    const figureMarkdown = `\n\n![Figure from page ${figurePage}](${url})\n\n[Source: page ${figurePage}](${pageLink})\n`;
    setNotes((previous) => `${previous.trimEnd()}${figureMarkdown}`);
    setNoteTab('edit');
    setPdfCollapsed(false);
    setNotesCollapsed(false);
    setFocusedPanel('notes');
    setReadingFocus(false);
    setFocusMode(false);
    addToast?.('Figure added to notes.', 'success');
  }

  // Source links in notes return to this PDF without unloading the editor or
  // sending an internal link to Electron's external browser tabs.
  function followNotePageLink(event) {
    const anchor = event.target.closest?.('a[href]');
    if (!anchor) return;
    const url = new URL(anchor.getAttribute('href'), window.location.href);
    if (url.pathname !== `/p/${encodeURIComponent(paperId)}` || url.origin !== window.location.origin) return;
    const targetPage = Number(url.searchParams.get('page'));
    if (!Number.isInteger(targetPage) || targetPage < 1) return;
    event.preventDefault();
    event.stopPropagation();
    setPdfCollapsed(false);
    setFocusedPanel('pdf');
    requestAnimationFrame(() => pdfViewerRef.current?.jumpToPage?.(targetPage));
  }

  function scrollToOutlineItem(lineNumber) {
    setNoteTab('edit');
    requestAnimationFrame(() => {
      mdxEditorRef.current?.focus?.();
      const headingText = notes.split('\n')[lineNumber]?.replace(/^#{1,6}\s+/, '').trim();
      if (!headingText) return;
      const editable = document.querySelector('.readxiv-mdx-editor [contenteditable="true"]');
      const heading = Array.from(editable?.querySelectorAll('h1,h2,h3,h4,h5,h6') || [])
        .find((el) => el.textContent?.trim() === headingText);
      heading?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  }

  function toggleSectionFold(lineNumber) {
    setFoldedSections((prev) => {
      const next = new Set(prev);
      if (next.has(lineNumber)) {
        next.delete(lineNumber);
      } else {
        next.add(lineNumber);
      }
      return next;
    });
  }

  const displayNotes = useMemo(() => {
    const startedAt = performance.now();
    if (foldedSections.size === 0) return notes;
    
    const lines = notes.split('\n');
    const result = [];
    let skipUntilLevel = null;
    
    lines.forEach((line, index) => {
      const match = line.match(/^(#{1,6})\s+(.+)$/);
      
      if (match) {
        const level = match[1].length;
        if (skipUntilLevel !== null && level > skipUntilLevel) {
          return;
        }
        skipUntilLevel = null;
        
        if (foldedSections.has(index)) {
          skipUntilLevel = level;
        }
      } else if (skipUntilLevel !== null) {
        return;
      }
      
      result.push(line);
    });
    
    const folded = result.join('\n');
    perfLog('displayNotes recomputed', {
      notesLength: notes.length,
      foldedLength: folded.length,
      foldedSections: foldedSections.size,
      ms: Number((performance.now() - startedAt).toFixed(2)),
    });
    return folded;
  }, [notes, foldedSections]);


  if (!paperId) {
    return (
      <div className="p-8 max-w-[980px] mx-auto flex flex-col items-center justify-center min-h-[50vh]">
        <p className="text-muted text-small">Select a paper from the Library to begin reading.</p>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="p-6 w-full max-w-[1800px] mx-auto h-screen flex flex-col overflow-hidden animate-fade-in">
        <div className="flex gap-0 flex-1 min-h-0">
          <div className="w-[68%] border border-border rounded-lg rounded-r-none border-r-0 p-4 space-y-4">
            <div className="flex gap-2 mb-4">
              <div className="h-7 w-16 bg-surface rounded skeleton-shimmer" />
              <div className="h-7 w-24 bg-surface rounded skeleton-shimmer" />
              <div className="h-7 w-20 bg-surface rounded skeleton-shimmer" />
            </div>
            <div className="space-y-3">
              <div className="h-[600px] bg-surface rounded skeleton-shimmer" />
            </div>
          </div>
          <div className="w-4" />
          <div className="flex-1 border border-border rounded-lg rounded-l-none border-l-0 p-8 space-y-3">
            <div className="h-4 bg-surface rounded w-3/4 skeleton-shimmer" />
            <div className="h-4 bg-surface rounded w-full skeleton-shimmer" />
            <div className="h-4 bg-surface rounded w-5/6 skeleton-shimmer" />
            <div className="h-4 bg-surface rounded w-full skeleton-shimmer" />
            <div className="h-4 bg-surface rounded w-2/3 skeleton-shimmer" />
          </div>
        </div>
      </div>
    );
  }

  // Load failed: say what happened and offer a way forward (try again, or go back), on every device.
  if (error) {
    return (
      <div className="p-8 max-w-[980px] mx-auto">
        <Card variant="error">
          <CardContent className="text-danger">
            <p>{error}</p>
            <div className="mt-4 flex gap-2">
              <Button onClick={() => setReloadNonce((value) => value + 1)}>Try again</Button>
              <Button variant="ghost" onClick={() => onExit?.()}>Back</Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  const readerToolbarProps = {
    pdfViewerRef,
    pdfPanelRef,
    metricsStore: toolbarMetricsStore,
    viewMode: readerView,
    onSetView: setReaderView,
    pageInputFocusNonce,
    documentOutline,
    selectedNoteTemplate,
    noteTemplates: NOTE_TEMPLATES,
    onChangeNoteTemplate: applyNoteTemplate,
    status: readerPaper?.status || 'queued',
    onChangeStatus: changeStatus,
    // iPad: Back / Home / Library sit in the toolbar, since Esc and l need a keyboard.
    nav: IS_IPAD ? { onBack: onExit, onHome, onLibrary, onTabs: () => setTabMenu('open') } : null,
  };
  // The toolbar shows even before the PDF is ready (or if it failed): status, view and template still
  // work, and the PDF-only buttons are disabled until a document is loaded.
  // The g tab bar takes the toolbar's spot while it's open (and shows even when the toolbar is hidden).
  const pdfToolbarShown = readerToolbarExpanded && !focusMode && tabMenu !== 'open';
  const showPdfViewer = readerPaper?.hasPdf ?? (readerPaper?.status !== 'loading' && readerPaper?.status !== 'error');

  return (
    <div className={`reader-workspace w-full mx-auto font-sans h-screen flex flex-col overflow-hidden animate-view-fade ${
      pdfSolo ? 'reader-workspace-pdf-solo max-w-none p-0' : 'max-w-[1800px] p-[0.85rem] sm:p-[1.0625rem]'
    }`}>

      <div ref={splitRootRef} className={`reader-split-shell flex gap-0 flex-1 min-h-0 relative ${pdfSolo ? 'reader-split-shell-solo' : ''}`}>
        {!pdfCollapsed && (
          <div
            ref={pdfPanelRef}
            tabIndex={0}
            style={{ width: notesCollapsed ? '100%' : `${leftWidth}%` }}
            className={`reader-panel reader-pdf-panel overflow-hidden relative ${notesCollapsed ? 'reader-pdf-panel--solo' : ''} ${notesCollapsed ? '' : 'rounded-r-none'} h-full min-h-0 transition-colors ${focusedPanel === 'pdf' ? 'reader-panel-focused' : ''}`}
            onClick={(e) => {
              setFocusedPanel('pdf');
              if (e.target.closest('[data-pdf-scroll]')) {
                pdfViewerRef.current?.focusScrollArea?.();
              } else {
                pdfPanelRef.current?.focus();
              }
            }}
            onFocus={() => setFocusedPanel('pdf')}
            onKeyDown={(e) => focusedPanel === 'pdf' && pdfViewerRef.current?.handleKeyDown(e)}
          >
            <Profiler id="Reader.PdfViewer" onRender={profileRender}>
              {showPdfViewer ? (
                <PdfViewer
                  ref={pdfViewerRef}
                  paperId={paperId}
                  paperTitle={readerPaper?.title}
                  continuousScroll={settings?.continuousScroll !== false}
                  defaultZoom={settings?.defaultPdfZoom ?? 'actual'}
                  initialPage={lastPageFor(paperId) ?? (readerPaper?.current_page || 1)}
                  initialDarkMode={Boolean(remembered?.pdfDarkMode)}
                  onPageProgress={saveReadingProgress}
                  onInsertQuote={insertQuoteFromHighlight}
                  onInsertFigure={insertFigureIntoNotes}
                  onCitation={openCitedReference}
                  onNotify={addToast}
                  onToolbarState={handleToolbarState}
                  onDocumentOutline={handleDocumentOutline}
                />
              ) : (
                <div className="h-full w-full flex items-center justify-center bg-[var(--pdf-canvas-bg)] px-6 text-center">
                  <div className="max-w-sm rounded-lg border border-border/70 bg-background/85 px-5 py-4 shadow-xl">
                    <div className="text-small font-semibold text-foreground">
                      {readerPaper?.status === 'error' ? 'PDF unavailable' : 'Preparing PDF'}
                    </div>
                    <div className="mt-1.5 text-very-small leading-5 text-muted">
                      {readerPaper?.status === 'error'
                        ? 'The PDF download failed. You can keep notes here or try adding the paper again later.'
                        : 'ReadXiv is fetching the document. Notes are ready while the PDF is being prepared.'}
                    </div>
                  </div>
                </div>
              )}
            </Profiler>
            {pdfToolbarShown && (
              <Profiler id="Reader.PdfToolbar" onRender={profileRender}>
                <ReaderPdfFloatingToolbar {...readerToolbarProps} />
              </Profiler>
            )}
          </div>
        )}

        {pdfCollapsed && (
          <>
            <button
              type="button"
              onClick={() => {
                setPdfCollapsed(false);
                setNotesCollapsed(false);
              }}
              className="reader-collapse-rail w-10 flex items-center justify-center transition-colors shrink-0"
              title="Expand PDF panel"
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6"/></svg>
            </button>
            {pdfToolbarShown && (
              <Profiler id="Reader.PdfToolbar.CollapsedPdf" onRender={profileRender}>
                <ReaderPdfFloatingToolbar {...readerToolbarProps} />
              </Profiler>
            )}
          </>
        )}

        {tabMenu === 'open' && (
          <ReaderTabBar
            slots={slots}
            currentPaperId={paperId}
            onOpenSlot={(paper) => { closeTabMenu(); if (paper.id !== paperId) onOpenSlot?.(paper); }}
            pdfPanelRef={pdfCollapsed ? null : pdfPanelRef}
          />
        )}

        {/* iPad fallback: with no PDF toolbar on screen, keep a way out of the Reader. */}
        {IS_IPAD && !pdfToolbarShown && !focusMode && (
          <IpadNav page="reader" onBack={onExit} onHome={onHome} onLibrary={onLibrary} />
        )}

        {!pdfCollapsed && !notesCollapsed && (
          <div
            className="reader-resize-seam w-3 cursor-col-resize flex items-center justify-center z-10 -ml-1.5 -mr-1.5 relative select-none"
            onMouseDown={startResize}
            onPointerDown={IS_IPAD ? startTouchResize : undefined}
            onDoubleClick={resetSplit}
            title="Drag to resize. Double-click to reset."
          >
            <div className="reader-resize-grip w-px h-10 rounded-full" />
          </div>
        )}

        {!notesCollapsed && (
          <div
            style={{ width: pdfCollapsed ? '100%' : `${100 - leftWidth}%` }}
            className={`reader-panel reader-notes-panel flex flex-col overflow-hidden ${pdfCollapsed ? '' : 'rounded-l-none'} h-full min-h-0 transition-colors ${focusedPanel === 'notes' ? 'reader-panel-focused' : ''} notes-editor-container`}
            onClick={() => setFocusedPanel('notes')}
          >
          <div className="flex-1 min-h-0 p-0 overflow-hidden flex flex-col min-w-0">
            <div className="flex items-center justify-between gap-3 px-8 sm:px-12 py-3 border-b border-border/20 shrink-0 bg-background/10">
              <div className="flex items-center gap-6 min-w-0">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setNoteTab('edit');
                  }}
                  className={`relative flex items-center gap-1.5 py-1.5 text-small font-medium transition-colors ${
                    noteTab === 'edit'
                      ? 'text-foreground'
                      : 'text-muted hover:text-foreground'
                  }`}
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>
                  <span className="truncate">Notes</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setNoteTab('references');
                  }}
                  className={`relative flex items-center gap-1.5 py-1.5 text-small font-medium transition-colors ${
                    noteTab === 'references'
                      ? 'text-foreground'
                      : 'text-muted hover:text-foreground'
                  }`}
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/><path d="M8 7h6"/><path d="M8 11h8"/></svg>
                  <span className="truncate">
                    <span className="sm:hidden">Refs</span>
                    <span className="hidden sm:inline">References</span>
                  </span>
                </button>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <div ref={notesToolsSlotRef} className="notes-header-tools" onClick={(e) => e.stopPropagation()} />
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowOutline((v) => !v);
                  }}
                  className={`h-8 w-8 flex items-center justify-center rounded-md transition-colors ${
                    showOutline
                      ? 'text-secondary bg-secondary/10'
                      : 'text-muted hover:text-foreground'
                  }`}
                  title="Notes outline"
                  aria-label="Notes outline"
                  aria-pressed={showOutline}
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
                </button>
              </div>
            </div>
            {showOutline && notesOutline.length === 0 && (
              <div className="border-b border-border/50 bg-surface/30 px-4 py-3 text-very-small text-muted">
                No headings yet. Start a line with # to add one.
              </div>
            )}
            {showOutline && notesOutline.length > 0 && (
              <div className="border-b border-border/50 bg-surface/30 backdrop-blur-sm p-4 max-h-64 overflow-auto">
                <div className="flex items-center gap-2 text-very-small font-semibold text-muted uppercase tracking-wider mb-3">
                  <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
                  Notes outline
                </div>
                <div className="space-y-0.5 notes-outline-panel">
                  {notesOutline.map((item, idx) => (
                    <div
                      key={idx}
                      role="button"
                      tabIndex={0}
                      onClick={(e) => {
                        if (e.target.closest('a')) return;
                        scrollToOutlineItem(item.line);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          scrollToOutlineItem(item.line);
                        }
                      }}
                      className="block w-full cursor-pointer rounded px-2 py-1.5 text-left transition-colors hover:bg-surface/50 group"
                      style={{ paddingLeft: `${8 + (item.level - 1) * 14}px` }}
                    >
                      <span
                        data-level={item.level}
                        className="notes-outline-heading markdown-preview block truncate"
                        dangerouslySetInnerHTML={{ __html: renderOutlineHeadingInline(item.text) }}
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}
            {noteTab === 'references' ? (
              <div
                ref={referencePanelRef}
                tabIndex={0}
                className="flex-1 min-h-0 overflow-y-auto px-8 sm:px-10 py-6 text-foreground select-text"
                onFocus={() => setFocusedPanel('notes')}
              >
                <h2 className="text-very-large sm:text-extra-large font-semibold tracking-tight text-foreground mb-5 max-w-[720px] mx-auto">
                  References
                </h2>
                {selectedCitation && (
                  <div data-cited-reference tabIndex={-1} className="reader-cited-reference">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <strong>Cited reference: {selectedCitation.label}</strong>
                      <button type="button" onClick={() => pdfViewerRef.current?.jumpToDestination?.(selectedCitation.destination)}>View in PDF · page {selectedCitation.page}</button>
                    </div>
                    <p className="whitespace-pre-line mt-2">{selectedCitation.text || 'This PDF does not expose text for the reference.'}</p>
                    {!referencesLoading && selectedReferenceIndex < 0 && paperReferences.length > 0 && <p className="mt-2 text-small">Showing the PDF entry; no matching library reference was found.</p>}
                  </div>
                )}
                {referencesLoading ? (
                  <div className="max-w-[720px] mx-auto rounded-lg border border-border/60 bg-surface/40 p-4">
                    <div className="h-3 w-40 rounded skeleton-shimmer" />
                    <div className="mt-3 h-2.5 w-5/6 rounded skeleton-shimmer" />
                    <div className="mt-2 h-2.5 w-2/3 rounded skeleton-shimmer" />
                  </div>
                ) : paperReferences.length === 0 ? (
                  <div className="rx-empty-state !h-auto max-w-[720px] mx-auto rounded-lg border border-border/60 bg-surface/35">
                    <div className="rx-empty-state-inner">
                      <div className="rx-empty-state-title">No reference metadata available</div>
                      <div className="rx-empty-state-copy">{selectedCitation
                        ? 'The cited PDF entry is shown above.'
                        : 'Reference metadata could not be found. Linked PDF citations can still show their entry here.'}</div>
                    </div>
                  </div>
                ) : (
                  <ul className="space-y-6 max-w-[720px] mx-auto">
                    {paperReferences.map((ref, idx) => {
                      const rowKey = ref.label || `${ref.arxivId || ''}-${ref.doi || ''}-${idx}`;
                      const busy = addingReferenceKeys.has(rowKey);
                      const added = addedReferenceKeys.has(rowKey);
                      const linkHref = referenceExternalLinkHref(ref);
                      const authorsShort = formatReferenceAuthorsEtAl(ref.authors, 5);
                      return (
                        <li
                          key={rowKey}
                          data-reference-index={idx}
                          tabIndex={-1}
                          className={`pb-5 border-b border-border/25 last:border-0 last:pb-0 ${idx === selectedReferenceIndex ? 'reader-reference-selected' : ''}`}
                        >
                          <div className="flex flex-col sm:flex-row sm:items-start gap-2 sm:gap-3">
                            <div className="flex-1 min-w-0">
                              <p className="text-small text-foreground leading-snug">{ref.title}</p>
                              {authorsShort ? (
                                <p className="text-very-small text-muted/70 mt-1">{authorsShort}</p>
                              ) : null}
                            </div>
                            <div className="flex flex-wrap items-center gap-2 shrink-0 self-start">
                              {linkHref ? (
                                <a
                                  href={linkHref}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center justify-center px-1 py-1 text-very-small font-medium text-muted hover:text-foreground transition-colors"
                                >
                                  Link
                                </a>
                              ) : null}
                              {referenceIsAddableToShelf(ref) && <button
                                type="button"
                                disabled={busy || added}
                                onClick={() => addShelfReference(ref.arxivId.trim(), rowKey)}
                                className={`inline-flex items-center justify-center px-1 py-1 text-very-small font-medium transition-colors ${
                                  added
                                    ? 'text-muted cursor-default'
                                    : 'text-secondary hover:text-foreground disabled:opacity-50'
                                }`}
                              >
                                {added ? 'Added' : busy ? 'Adding…' : 'Add'}
                              </button>}
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            ) : (
              <div
                className="flex-1 min-h-0 flex flex-col relative overflow-hidden select-text"
                onClickCapture={followNotePageLink}
                onFocusCapture={() => setFocusedPanel('notes')}
              >
                <Profiler id="Reader.MDXEditor" onRender={profileRender}>
                  <MDXEditor
                    ref={mdxEditorRef}
                    markdown={notes}
                    plugins={mdxPlugins}
                    className="readxiv-mdx-editor markdown-editor flex-1 min-h-0 w-full overflow-y-auto bg-transparent px-8 sm:px-12 pt-7 pb-8 text-medium text-foreground select-text"
                    contentEditableClassName="readxiv-focus-delegated readxiv-mdx-content markdown-preview max-w-[750px] mx-auto min-h-full"
                    placeholder="Start writing your thoughts…"
                    onChange={(markdown) => {
                      perfLog('MDXEditor onChange', {
                        previousLength: notes.length,
                        nextLength: markdown.length,
                      });
                      lastEditorMarkdownRef.current = markdown;
                      setNotes(markdown);
                    }}
                    onError={(payload) => {
                      console.warn('MDXEditor markdown parse error', payload);
                    }}
                  />
                </Profiler>
                {imageUploadError && (
                  <div role="alert" className="notes-image-error">
                    {imageUploadError}
                    <button type="button" onClick={() => setImageUploadError('')}>Dismiss</button>
                  </div>
                )}
                {foldedSections.size > 0 && (
                  <div className="absolute top-4 right-4 text-very-small text-muted bg-surface/80 px-2 py-1 rounded border border-border">
                    {foldedSections.size} section(s) folded
                  </div>
                )}
                <div className="editor-status-bar shrink-0 flex flex-wrap items-center justify-between gap-2 px-8 sm:px-12 py-2 border-t border-border/20">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-very-small text-muted/60">
                    <span className="flex items-center gap-1.5">
                      <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/></svg>
                      {notesWordCount} words
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`flex items-center gap-1.5 text-very-small ${notesStatus === 'saved' ? 'text-muted/60' : notesStatus === 'saving' ? 'text-secondary/80' : 'text-red-400/80'}`}>
                      {notesStatus === 'saved' && (
                        <>
                          <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
                          Saved
                        </>
                      )}
                      {notesStatus === 'saving' && (
                        <>
                          <svg className="animate-spin" xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>
                          Saving
                        </>
                      )}
                      {notesStatus === 'error' && (
                        <>
                          <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
                          Not saved · retrying
                        </>
                      )}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
        )}

        {notesCollapsed && (
          <button
            type="button"
            onClick={() => {
              setNotesCollapsed(false);
              setPdfCollapsed(false);
            }}
            className="reader-collapse-rail w-10 flex items-center justify-center transition-colors"
            title="Expand notes panel"
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6"/></svg>
          </button>
        )}
      </div>

      {/* Focus mode's only control: a quiet way out (also Esc, f or F11). Brightens on hover. */}
      {focusMode && (
        <button type="button" className="reader-focus-exit" onClick={toggleFocusMode} title="Leave focus mode (Esc)">
          Exit focus
        </button>
      )}

      {collectionModalOpen && readerPaper && (
        <CollectionAssignModal paper={readerPaper} onClose={() => setCollectionModalOpen(false)} addToast={addToast} />
      )}
    </div>
  );
});

export default Reader;

// The notes editor's buttons, drawn into the header slot through a portal. A portal keeps them inside
// the editor's React context (they need the active editor), while placing them in the header row.
// The editor only exists on the Notes tab, so the buttons disappear on References by themselves.
function NotesHeaderTools({ slotRef }) {
  const [slot, setSlot] = useState(null);
  useEffect(() => { setSlot(slotRef.current); }, [slotRef]);
  if (!slot) return null;
  return createPortal(<><InsertImage /><InsertEquation /><InsertEquation display /></>, slot);
}
