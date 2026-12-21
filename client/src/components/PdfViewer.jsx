import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import axios from 'axios';
import { getDocument, AnnotationMode } from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  EventBus,
  PDFFindController,
  PDFLinkService,
  PDFViewer,
  ScrollMode,
} from 'pdfjs-dist/web/pdf_viewer.mjs';
import 'pdfjs-dist/web/pdf_viewer.css';
import { captureAction, captureAppError, captureTiming, elapsedSince, startTimer } from '../lib/instrumentation';
import { pdfSource } from '../lib/pdfCache';
import { paperMemory, rememberLayout, rememberPaper } from '../lib/readerSession';
import { getSharedPdfWorker } from '../lib/pdfWorker';
import { IS_IPAD } from '../lib/device';
import { isCitationLink, readPdfCitation } from '../lib/pdfReferences';
import { isKey } from '../lib/keymap';
import {
  collectWords,
  firstVisibleWord,
  lineEdgeWord,
  rangeFor,
  relocateWord,
  sameSignature,
  textLayerSignature,
  wordOnNearbyLine,
} from '../lib/pdfTextCursor';

// Question: whats a good way to do private global variables in JS? I dont want globale variables to be accessible via the app.
const SCALE_MIN = 0.5;
const SCALE_MAX = 4;
const SCALE_STEP = 1.12;
const VALID_ZOOM_PRESETS = new Set(['actual', 'page-width', 'page-fit', 'auto']);
// pdf.js zoom presets whose size depends on the panel, so they must be refitted when the panel resizes.
const FIT_PRESETS = new Set(['page-width', 'page-fit', 'auto']);
// Holding j/k: after this delay the step-scroll turns into one continuous scroll at this speed.
const HOLD_SCROLL_DELAY_MS = 220;
const HOLD_SCROLL_PX_PER_MS = 0.9;

// Put this in a utils file or in the lib folder or something. Use stuff globally pls. 
function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function normalizeZoomPreset(value) {
  return VALID_ZOOM_PRESETS.has(value) ? value : 'actual';
}

function toPdfJsZoomPreset(value) {
  // "actual" is our settings label; PDF.js calls the same preset
  // "page-actual". Passing the label through produces a console error.
  return value === 'actual' ? 'page-actual' : value;
}

const PdfViewer = forwardRef(function PdfViewer(
  {
    paperId,
    paperTitle,
    continuousScroll = true,
    defaultZoom = 'actual',
    initialPage = 1,
    initialDarkMode = false,
    onPageProgress,
    onInsertQuote,
    onInsertFigure,
    onCitation,
    onToolbarState,
    onDocumentOutline,
    onNotify,
  },
  ref
) {
  const rootRef = useRef(null);
  const containerRef = useRef(null);
  const viewerRef = useRef(null);
  const loadingTaskRef = useRef(null);
  const pdfDocumentRef = useRef(null);
  const pdfViewerRef = useRef(null);
  const linkServiceRef = useRef(null);
  const findControllerRef = useRef(null);
  const onCitationRef = useRef(onCitation);
  onCitationRef.current = onCitation;
  const clickedLinkLabelRef = useRef('');

  // Question: what does eventBusRef do? 
  const eventBusRef = useRef(null);
  const findQueryRef = useRef('');
  const defaultZoomRef = useRef(normalizeZoomPreset(defaultZoom));
  const highlightsRef = useRef([]);
  const initialPageRef = useRef(Math.max(1, Number(initialPage) || 1));
  const requestedPageRef = useRef(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  // Bumped by "Try again" after a failed load to rebuild the viewer and fetch the PDF again.
  const [reloadNonce, setReloadNonce] = useState(0);
  const [numPages, setNumPages] = useState(0);
  const [page, setPage] = useState(1);
  const [scale, setScale] = useState(1);
  const [pdfDarkMode, setPdfDarkMode] = useState(initialDarkMode);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findStatus, setFindStatus] = useState('');
  const [highlightMode, setHighlightMode] = useState(false);
  const [highlights, setHighlights] = useState([]);
  const [bookmarks, setBookmarks] = useState([]);
  const [bookmarksReady, setBookmarksReady] = useState(false);
  const [bookmarkBusy, setBookmarkBusy] = useState(false);
  const [figureMode, setFigureMode] = useState(false);
  const [figureSelection, setFigureSelection] = useState(null);
  const figureDragRef = useRef(null);
  const [figureBusy, setFigureBusy] = useState(false);
  const [pendingHighlight, setPendingHighlight] = useState(null);
  // The saved highlight you clicked, with where to show its menu: { highlight, x, y, busy, error }.
  const [activeHighlight, setActiveHighlight] = useState(null);
  // Keyboard highlighting (v): null when off, otherwise { selecting } (true once v dropped the start).
  // The cursor itself lives in a ref: { words, signature, focus, anchor, goalX } (indexes into words).
  const [textCursor, setTextCursor] = useState(null);
  const textCursorRef = useRef(null);

  const pdfUrl = useMemo(() => (paperId ? `/api/reader/${paperId}/pdf` : null), [paperId]);


  // Why do these effect calls have to be chained like this? 
  // What are each of them doing? 

  
  useEffect(() => {
    findQueryRef.current = findQuery;
  }, [findQuery]);

  useEffect(() => {
    defaultZoomRef.current = normalizeZoomPreset(defaultZoom);
  }, [defaultZoom]);

  useEffect(() => {
    highlightsRef.current = highlights;
  }, [highlights]);

  useEffect(() => {
    let cancelled = false;
    setBookmarksReady(false);
    setBookmarks([]);
    axios.get(`/api/reader/${encodeURIComponent(paperId)}/bookmarks`).then(({ data }) => {
      if (!cancelled) { setBookmarks(Array.isArray(data) ? data : []); setBookmarksReady(true); }
    }).catch(() => { if (!cancelled) onNotify?.('Could not load page bookmarks. Reopen the paper to retry.', 'error'); });
    return () => { cancelled = true; };
  }, [paperId]);

  async function togglePageBookmark(targetPage = page) {
    if (!bookmarksReady || bookmarkBusy) return;
    const saved = bookmarks.some((bookmark) => bookmark.page === targetPage);
    setBookmarkBusy(true);
    try {
      const url = `/api/reader/${encodeURIComponent(paperId)}/bookmarks/${targetPage}`;
      await (saved ? axios.delete(url) : axios.put(url));
      setBookmarks((previous) => saved ? previous.filter((bookmark) => bookmark.page !== targetPage)
        : [...previous, { page: targetPage }].sort((first, second) => first.page - second.page));
    } catch {
      onNotify?.('Could not save the page bookmark. Try again.', 'error');
    } finally { setBookmarkBusy(false); }
  }

  useEffect(() => {
    if (!paperId) {
      setHighlights([]);
      return undefined;
    }
    let cancelled = false;
    axios
      .get(`/api/reader/${encodeURIComponent(paperId)}/highlights`)
      .then(({ data }) => {
        if (!cancelled) setHighlights(Array.isArray(data) ? data : []);
      })
      .catch((error) => {
        captureAppError(error, {
          route: 'reader',
          source: 'pdf_highlights_load',
          paperId,
        });
      });
    return () => {
      cancelled = true;
    };
  }, [paperId]);

  useEffect(() => {
    const container = containerRef.current;
    const viewer = viewerRef.current;
    if (!container || !viewer || !pdfUrl) return undefined;

    let cancelled = false;
    const abortController = new AbortController();
    
    // QUestion: What the fuck is this? 
    const eventBus = new EventBus();
    const linkService = new PDFLinkService({ eventBus });
    // Citation links open the app's References tab. Other internal links keep
    // PDF.js navigation, and failed extraction falls back to the PDF destination.
    const navigateToDestination = linkService.goToDestination.bind(linkService);
    linkService.goToDestination = async (destination) => {
      const label = clickedLinkLabelRef.current;
      clickedLinkLabelRef.current = '';
      if (!onCitationRef.current || !isCitationLink(destination, label)) return navigateToDestination(destination);
      try {
        const citation = await readPdfCitation(pdfDocumentRef.current, destination, label);
        if (!cancelled) onCitationRef.current?.(citation);
      } catch {
        if (!cancelled) {
          onNotify?.('Could not read that citation. Opening its PDF destination.', 'info');
          return navigateToDestination(destination);
        }
      }
    };
    const findController = new PDFFindController({ eventBus, linkService });
    const pdfViewer = new PDFViewer({
      container,
      viewer,
      eventBus,
      linkService,
      findController,
      annotationMode: AnnotationMode.ENABLE_FORMS,
      textLayerMode: 1,
      removePageBorders: true,
      abortSignal: abortController.signal,
    });

    eventBusRef.current = eventBus;
    linkServiceRef.current = linkService;
    findControllerRef.current = findController;
    pdfViewerRef.current = pdfViewer;
    linkService.setViewer(pdfViewer);

    const applyDefaultZoom = () => {
      pdfViewer.currentScaleValue = toPdfJsZoomPreset(defaultZoomRef.current);
      setScale(pdfViewer.currentScale || 1);
    };

    // Open where you left off on this device: your zoom for this paper (else the default zoom setting),
    // then the exact spot on the page. The saved spot is only used when it's on the page we're opening at;
    // if you read further on another device, the server's page wins and we open at the top of that page.
    // Until this has run, view updates are not saved, so the initial layout can't overwrite your spot.
    let positionRestored = false;
    const onPagesInit = () => {
      pdfViewer.scrollMode = continuousScroll ? ScrollMode.VERTICAL : ScrollMode.PAGE;
      const memory = paperMemory(paperId);
      if (Number.isFinite(memory.zoom)) {
        pdfViewer.currentScale = clamp(memory.zoom, SCALE_MIN, SCALE_MAX);
        setScale(pdfViewer.currentScale);
      } else {
        applyDefaultZoom();
      }
      const target = clamp(requestedPageRef.current ?? initialPageRef.current, 1, pdfDocumentRef.current?.numPages || 1);
      requestedPageRef.current = null;
      const location = memory.location;
      if (location?.pageNumber === target && Number.isFinite(location.top)) {
        pdfViewer.scrollPageIntoView({
          pageNumber: target,
          destArray: [null, { name: 'XYZ' }, location.left ?? null, location.top, null],
          allowNegativeOffset: true,
        });
      } else if (target > 1) {
        pdfViewer.currentPageNumber = target;
      }
      positionRestored = true;
    };
    // pdf.js reports the view position (page + top/left in PDF units) as you scroll; remember it.
    const onUpdateViewArea = ({ location }) => {
      if (!positionRestored || !location?.pageNumber) return;
      rememberPaper(paperId, { location: { pageNumber: location.pageNumber, top: location.top, left: location.left } });
    };
    const onPageChanging = ({ pageNumber }) => {
      setPage(pageNumber);
      onPageProgress?.({ page: pageNumber, totalPages: pdfDocumentRef.current?.numPages || 0 });
    };
    const onScaleChanging = ({ scale: nextScale }) => setScale(nextScale || pdfViewer.currentScale || 1);
    // pdf.js redraws pages one at a time (scrolling, zooming); re-add highlights to that page only.
    const onPageRendered = ({ pageNumber }) => renderHighlightLayer(pageNumber);
    const onFindState = ({ state, matchesCount }) => {
      if (!findQueryRef.current.trim()) {
        setFindStatus('');
        return;
      }
      if (state === 1) setFindStatus('Not found');
      else if (matchesCount?.total) setFindStatus(`${matchesCount.current || 1}/${matchesCount.total}`);
      else setFindStatus('Searching');
    };

    eventBus._on('pagesinit', onPagesInit);
    eventBus._on('updateviewarea', onUpdateViewArea);
    eventBus._on('pagechanging', onPageChanging);
    eventBus._on('scalechanging', onScaleChanging);
    eventBus._on('pagerendered', onPageRendered);
    eventBus._on('updatefindcontrolstate', onFindState);
    eventBus._on('updatefindmatchescount', onFindState);

    // Question: why function inside function, in python tbis is a red flag for me. 
    async function loadPdf() {
      const startedAt = startTimer();
      setLoading(true);
      setError(null);
      setNumPages(0);
      setPage(1);
      setFindQuery('');
      setFindStatus('');

      try {
        // Reader slots preload PDF bytes; anything else streams from the URL as before.
        const source = await pdfSource(pdfUrl);
        if (cancelled) return;
        const task = getDocument({
          ...source,
          stopAtErrors: false,
          // One worker for the whole session instead of a new one per paper (see lib/pdfWorker.js).
          worker: getSharedPdfWorker(),
        });
        loadingTaskRef.current = task;
        const pdfDocument = await task.promise;
        if (cancelled) {
          await pdfDocument.destroy();
          return;
        }
        pdfDocumentRef.current = pdfDocument;
        linkService.setDocument(pdfDocument, null);
        findController.setDocument(pdfDocument);
        pdfViewer.setDocument(pdfDocument);
        setNumPages(pdfDocument.numPages);
        const documentOutline = await pdfDocument.getOutline().catch(() => []);
        if (!cancelled) onDocumentOutline?.(documentOutline || []);
        onPageProgress?.({
          page: clamp(initialPageRef.current, 1, pdfDocument.numPages),
          totalPages: pdfDocument.numPages,
        });
        captureTiming('pdf_load', elapsedSince(startedAt), {
          route: 'reader',
          paperId,
          paperTitle,
          numPages: pdfDocument.numPages,
        });
      } catch (err) {
        if (!cancelled) {
          setError(err?.message || 'Failed to load PDF');
          captureAppError(err, {
            route: 'reader',
            source: 'pdf_load',
            paperId,
            paperTitle,
            pdfUrl,
          });
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadPdf();

    // Question: bro why do we want to return all of this? what is this telling us? 
    // Question: what is an eventBus? 
    return () => {
      cancelled = true;
      abortController.abort();
      eventBus._off?.('pagesinit', onPagesInit);
      eventBus._off?.('updateviewarea', onUpdateViewArea);
      eventBus._off?.('pagechanging', onPageChanging);
      eventBus._off?.('scalechanging', onScaleChanging);
      eventBus._off?.('pagerendered', onPageRendered);
      eventBus._off?.('updatefindcontrolstate', onFindState);
      eventBus._off?.('updatefindmatchescount', onFindState);
      pdfViewer.setDocument(null);
      findController.setDocument(null);
      linkService.setDocument(null);
      loadingTaskRef.current?.destroy?.();
      pdfDocumentRef.current?.destroy?.();
      loadingTaskRef.current = null;
      pdfDocumentRef.current = null;
      pdfViewerRef.current = null;
      linkServiceRef.current = null;
      findControllerRef.current = null;
      eventBusRef.current = null;
    };
  }, [pdfUrl, continuousScroll, onPageProgress, onDocumentOutline, reloadNonce]);

  useEffect(() => {
    onToolbarState?.({
      scale,
      page,
      numPages,
      highlightMode,
      bookmarks,
      bookmarksReady,
      bookmarkBusy,
      figureMode,
      pdfDarkMode,
      highlightsCount: highlights.length,
      docReady: Boolean(pdfDocumentRef.current && !loading && !error),
      loading,
      error: Boolean(error),
    });
  }, [scale, page, numPages, highlightMode, highlights.length, pdfDarkMode, loading, error, onToolbarState, bookmarks, bookmarksReady, bookmarkBusy, figureMode]);

  // Highlights changed (or the document loaded): redraw the highlight layers on every page that has one.
  useEffect(() => {
    renderHighlightOverlays();
  }, [highlights, numPages]);

  // Remember PDF dark mode for every paper you open next (see lib/readerSession.js).
  useEffect(() => {
    rememberLayout({ pdfDarkMode });
  }, [pdfDarkMode]);

  // Ctrl+scroll (and trackpad pinch, which arrives as Ctrl+scroll) zooms around the cursor.
  // updateScale with a drawing delay stretches the pages already drawn and only redraws them sharp once
  // you stop, instead of redrawing every page on every scroll step (same path as iPad pinch below).
  // The zoom step follows how far you scrolled, so trackpads zoom smoothly and a mouse notch is ~1.2x.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    const onWheel = (event) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const viewer = pdfViewerRef.current;
      if (!viewer?.pdfDocument) return;
      const deltaPixels = event.deltaMode === 1 ? event.deltaY * 33 : event.deltaY;
      const current = viewer.currentScale;
      const target = clamp(current * Math.exp(-clamp(deltaPixels, -150, 150) * 0.002), SCALE_MIN, SCALE_MAX);
      if (Math.abs(target - current) < 0.001) return;
      viewer.updateScale({ scaleFactor: target / current, origin: [event.clientX, event.clientY], drawingDelay: 250 });
      rememberPaper(paperId, { zoom: viewer.currentScale });
    };
    container.addEventListener('wheel', onWheel, { passive: false });
    return () => container.removeEventListener('wheel', onWheel);
  }, [paperId]);

  // Fit-to-panel zoom (page width / page fit / auto) follows the panel: dragging the split, switching
  // views (1/2/3) or resizing the window refits the page once the size settles. A zoom you set yourself
  // (a number, not a preset) is left alone.
  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return undefined;
    let timer = null;
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const viewer = pdfViewerRef.current;
        if (!viewer?.pdfDocument || !FIT_PRESETS.has(viewer.currentScaleValue)) return;
        viewer.currentScaleValue = viewer.currentScaleValue;
      }, 120);
    });
    observer.observe(container);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, []);

  // Holding j/k (or the arrow keys) scrolls: a tap moves one smooth step; holding turns into one
  // continuous scroll until you let go, instead of key-repeat smooth scrolls piling up and stuttering.
  const holdScrollRef = useRef({ timer: null, frame: null });
  function stopHoldScroll() {
    clearTimeout(holdScrollRef.current.timer);
    cancelAnimationFrame(holdScrollRef.current.frame);
    holdScrollRef.current = { timer: null, frame: null };
  }
  function startHoldScroll(direction, isRepeat) {
    if (isRepeat) return;
    stopHoldScroll();
    const container = containerRef.current;
    if (!container) return;
    container.scrollBy({ top: direction * 140, behavior: 'smooth' });
    holdScrollRef.current.timer = setTimeout(() => {
      let last = performance.now();
      const step = (now) => {
        container.scrollTop += direction * HOLD_SCROLL_PX_PER_MS * (now - last);
        last = now;
        holdScrollRef.current.frame = requestAnimationFrame(step);
      };
      holdScrollRef.current.frame = requestAnimationFrame(step);
    }, HOLD_SCROLL_DELAY_MS);
  }
  useEffect(() => {
    const onKeyUp = (event) => {
      if (['j', 'k', 'J', 'K', 'ArrowDown', 'ArrowUp'].includes(event.key)) stopHoldScroll();
    };
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', stopHoldScroll);
    return () => {
      stopHoldScroll();
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', stopHoldScroll);
    };
  }, []);

  // iPad: pinch zooms the PDF (around the fingers) instead of the whole page.
  // Safari's gesture* events carry a cumulative `scale`; cancelling them stops
  // the browser's own page zoom. Desktop keeps Ctrl+wheel above.
  useEffect(() => {
    const container = containerRef.current;
    if (!IS_IPAD || !container) return undefined;
    let lastGestureScale = 1;
    const onGestureStart = (event) => {
      event.preventDefault();
      lastGestureScale = 1;
    };
    const onGestureChange = (event) => {
      event.preventDefault();
      const viewer = pdfViewerRef.current;
      if (!viewer?.pdfDocument || !event.scale) return;
      const current = viewer.currentScale;
      const target = clamp(current * (event.scale / lastGestureScale), SCALE_MIN, SCALE_MAX);
      lastGestureScale = event.scale;
      if (Math.abs(target - current) < 0.005) return;
      viewer.updateScale({ scaleFactor: target / current, origin: [event.clientX, event.clientY], drawingDelay: 300 });
    };
    const onGestureEnd = (event) => {
      event.preventDefault();
      const viewer = pdfViewerRef.current;
      if (!viewer) return;
      setScale(viewer.currentScale);
      rememberPaper(paperId, { zoom: viewer.currentScale });
      captureAction('pdf_zoom', { route: 'reader', paperId, scale: Number(viewer.currentScale.toFixed(3)), source: 'pinch' });
    };
    container.addEventListener('gesturestart', onGestureStart, { passive: false });
    container.addEventListener('gesturechange', onGestureChange, { passive: false });
    container.addEventListener('gestureend', onGestureEnd, { passive: false });
    return () => {
      container.removeEventListener('gesturestart', onGestureStart);
      container.removeEventListener('gesturechange', onGestureChange);
      container.removeEventListener('gestureend', onGestureEnd);
    };
  }, [paperId]);

  // iPad: text is selected by long-press and dragging handles, which never
  // fires a mouseup, so in highlight mode we watch the selection instead and
  // open the highlight popup once it settles.
  useEffect(() => {
    if (!IS_IPAD || !highlightMode) return undefined;
    let timer = null;
    const onSelectionChange = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const selection = window.getSelection();
        if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
        if (!containerRef.current?.contains(selection.anchorNode)) return;
        const rects = selection.getRangeAt(selection.rangeCount - 1).getClientRects();
        const last = rects[rects.length - 1];
        if (!last) return;
        // Put the popup under the end of the selection, clear of iOS's Copy menu.
        const pending = buildPendingHighlight(selection, { clientX: last.left, clientY: last.bottom + 24 });
        if (pending) setPendingHighlight(pending);
      }, 450);
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('selectionchange', onSelectionChange);
    };
  }, [highlightMode]);

  useEffect(() => {
    if (!findOpen || !findQuery.trim()) return;
    const id = setTimeout(() => {
      eventBusRef.current?.dispatch('find', {
        source: rootRef.current,
        type: '',
        query: findQuery,
        phraseSearch: true,
        caseSensitive: false,
        entireWord: false,
        highlightAll: true,
        findPrevious: false,
        matchDiacritics: false,
      });
    }, 150);
    return () => clearTimeout(id);
  }, [findOpen, findQuery]);

  // Question: once again, why does this need to be inside the function? Can't we move it out? 
  function setViewerScale(nextScale) {
    const viewer = pdfViewerRef.current;
    if (!viewer) return;
    viewer.currentScale = clamp(nextScale, SCALE_MIN, SCALE_MAX);
    setScale(viewer.currentScale);
    rememberPaper(paperId, { zoom: viewer.currentScale });
    captureAction('pdf_zoom', {
      route: 'reader',
      paperId,
      scale: Number(viewer.currentScale.toFixed(3)),
    });
  }

  function jumpToPage(nextPage) {
    const viewer = pdfViewerRef.current;
    if (!viewer || !numPages) { requestedPageRef.current = Number(nextPage) || 1; return; }
    const targetPage = clamp(Number(nextPage) || 1, 1, numPages);
    viewer.currentPageNumber = targetPage;
    captureAction('pdf_jump_to_page', {
      route: 'reader',
      paperId,
      page: targetPage,
      numPages,
    });
  }

  async function jumpToDestination(destination) {
    const viewer = pdfViewerRef.current;
    const document = pdfDocumentRef.current;
    if (!destination || !viewer || !document) return;

    try {
      const resolvedDestination = typeof destination === 'string'
        ? await document.getDestination(destination)
        : destination;
      if (!Array.isArray(resolvedDestination) || resolvedDestination[0] == null) return;

      const pageIndex = typeof resolvedDestination[0] === 'number' ? resolvedDestination[0] : await document.getPageIndex(resolvedDestination[0]);
      const pageNumber = pageIndex + 1;
      viewer.scrollPageIntoView({ pageNumber, destArray: resolvedDestination });
      captureAction('pdf_jump_to_outline', { route: 'reader', paperId, page: pageNumber });
    } catch (error) {
      captureAppError(error, { route: 'reader', source: 'pdf_outline_navigation', paperId });
    }
  }

  function runFind(findPrevious = false) {
    if (!findQuery.trim()) return;
    captureAction('pdf_find', {
      route: 'reader',
      paperId,
      queryLength: findQuery.trim().length,
      direction: findPrevious ? 'previous' : 'next',
    });
    eventBusRef.current?.dispatch('find', {
      source: rootRef.current,
      type: 'again',
      query: findQuery,
      phraseSearch: true,
      caseSensitive: false,
      entireWord: false,
      highlightAll: true,
      findPrevious,
      matchDiacritics: false,
    });
  }

  function getHighlightColor(color) {
    if (color === 'blue') return 'rgba(96, 165, 250, 0.34)';
    if (color === 'pink') return 'rgba(244, 114, 182, 0.34)';
    if (color === 'green') return 'rgba(74, 222, 128, 0.32)';
    return 'rgba(250, 204, 21, 0.34)';
  }

  // Draw one page's highlight layer: remove the old one, then add a mark per saved rectangle.
  // Marks are positioned in % of the page, so they stay right at any zoom.
  function renderHighlightLayer(pageNumber) {
    const viewer = viewerRef.current;
    if (!viewer || !pageNumber) return;
    const pageEl = viewer.querySelector(`.page[data-page-number="${pageNumber}"]`);
    if (!pageEl) return;
    pageEl.querySelector('.readxiv-pdf-highlight-layer')?.remove();
    const pageHighlights = highlightsRef.current.filter((highlight) => Number(highlight.page) === pageNumber);
    if (!pageHighlights.length) return;

    const layer = document.createElement('div');
    layer.className = 'readxiv-pdf-highlight-layer';
    layer.setAttribute('aria-hidden', 'true');
    for (const highlight of pageHighlights) {
      const rects = Array.isArray(highlight.rect?.rects) ? highlight.rect.rects : [];
      for (const rect of rects) {
        const mark = document.createElement('div');
        mark.className = 'readxiv-pdf-highlight-mark';
        mark.dataset.highlightId = highlight.id;
        mark.style.left = `${rect.left}%`;
        mark.style.top = `${rect.top}%`;
        mark.style.width = `${rect.width}%`;
        mark.style.height = `${rect.height}%`;
        mark.style.background = getHighlightColor(highlight.color);
        layer.appendChild(mark);
      }
    }
    pageEl.appendChild(layer);
  }

  // Redraw every page's highlight layer (after highlights are added, deleted or first loaded).
  function renderHighlightOverlays() {
    const viewer = viewerRef.current;
    if (!viewer) return;
    viewer.querySelectorAll('.readxiv-pdf-highlight-layer').forEach((node) => node.remove());
    const pages = new Set(highlightsRef.current.map((highlight) => Number(highlight.page)).filter(Boolean));
    pages.forEach((pageNumber) => renderHighlightLayer(pageNumber));
  }

  function buildPendingHighlight(selection, event) {
    const text = selection.toString().trim().replace(/\s+/g, ' ');
    if (!text) return null;

    const pageRects = new Map();
    for (const range of Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i))) {
      for (const rect of Array.from(range.getClientRects())) {
        if (rect.width < 2 || rect.height < 2) continue;
        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + rect.height / 2;
        // Find the page by position, not elementFromPoint: parts of a long (keyboard) selection can be
        // scrolled off screen, and overlays like the key bar can sit on top of the text.
        const pageEl = Array.from(containerRef.current?.querySelectorAll('.page[data-page-number]') || []).find((candidate) => {
          const box = candidate.getBoundingClientRect();
          return centerX >= box.left && centerX <= box.right && centerY >= box.top && centerY <= box.bottom;
        });
        if (!pageEl) continue;
        const pageNumber = Number(pageEl.dataset.pageNumber);
        const pageBox = pageEl.getBoundingClientRect();
        const clippedLeft = clamp(rect.left, pageBox.left, pageBox.right);
        const clippedRight = clamp(rect.right, pageBox.left, pageBox.right);
        const clippedTop = clamp(rect.top, pageBox.top, pageBox.bottom);
        const clippedBottom = clamp(rect.bottom, pageBox.top, pageBox.bottom);
        const normalized = {
          left: ((clippedLeft - pageBox.left) / pageBox.width) * 100,
          top: ((clippedTop - pageBox.top) / pageBox.height) * 100,
          width: ((clippedRight - clippedLeft) / pageBox.width) * 100,
          height: ((clippedBottom - clippedTop) / pageBox.height) * 100,
        };
        if (normalized.width <= 0 || normalized.height <= 0) continue;
        if (!pageRects.has(pageNumber)) pageRects.set(pageNumber, []);
        pageRects.get(pageNumber).push(normalized);
      }
    }

    const groups = Array.from(pageRects.entries()).map(([pageNumber, rects]) => ({ pageNumber, rects }));
    if (groups.length === 0) return null;
    const rootBox = rootRef.current.getBoundingClientRect();
    return {
      text,
      groups,
      color: 'yellow',
      note: '',
      x: clamp(event.clientX - rootBox.left + 12, 12, rootBox.width - 260),
      y: clamp(event.clientY - rootBox.top + 12, 12, rootBox.height - 180),
    };
  }

  // Save the pending highlight (one record per page it spans), then add it to the notes as a quote.
  // On failure the popup stays open with an error so nothing is silently lost; pages that did save are
  // removed from it so Save again won't create duplicates.
  async function savePendingHighlight() {
    if (!pendingHighlight || !paperId) return;
    const created = [];
    try {
      for (const group of pendingHighlight.groups) {
        const { data } = await axios.post(`/api/reader/${encodeURIComponent(paperId)}/highlights`, {
          page: group.pageNumber,
          text: pendingHighlight.text,
          color: pendingHighlight.color,
          rect: { rects: group.rects },
          note: pendingHighlight.note,
        });
        created.push(data);
      }
      setHighlights((prev) => [...prev, ...created]);
      onInsertQuote?.({ text: pendingHighlight.text, page: pendingHighlight.groups[0]?.pageNumber, note: pendingHighlight.note });
      captureAction('pdf_highlight_create', {
        route: 'reader',
        paperId,
        pages: pendingHighlight.groups.length,
        quoteInserted: true,
        fromKeyboard: Boolean(pendingHighlight.fromKeyboard),
      });
      setPendingHighlight(null);
      window.getSelection()?.removeAllRanges();
    } catch (error) {
      captureAppError(error, {
        route: 'reader',
        source: 'pdf_highlight_create',
        paperId,
      });
      if (created.length) setHighlights((prev) => [...prev, ...created]);
      const savedPages = new Set(created.map((item) => Number(item.page)));
      setPendingHighlight((prev) => prev && {
        ...prev,
        groups: prev.groups.filter((group) => !savedPages.has(group.pageNumber)),
        error: 'Could not save this highlight. Try again.',
      });
    }
  }

  // Clicking (or tapping) a saved highlight opens its menu. Highlight marks don't take clicks themselves,
  // so text under them stays selectable; instead we check whether the click landed inside one.
  function findHighlightAt(clientX, clientY) {
    const marks = viewerRef.current?.querySelectorAll('.readxiv-pdf-highlight-mark') || [];
    for (const mark of marks) {
      const box = mark.getBoundingClientRect();
      if (clientX >= box.left && clientX <= box.right && clientY >= box.top && clientY <= box.bottom) {
        return highlightsRef.current.find((item) => item.id === mark.dataset.highlightId) || null;
      }
    }
    return null;
  }

  function handlePdfClick(event) {
    if (pendingHighlight) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) return;
    const highlight = findHighlightAt(event.clientX, event.clientY);
    if (!highlight) {
      setActiveHighlight(null);
      return;
    }
    const rootBox = rootRef.current.getBoundingClientRect();
    setActiveHighlight({
      highlight,
      x: clamp(event.clientX - rootBox.left + 12, 12, rootBox.width - 260),
      y: clamp(event.clientY - rootBox.top + 12, 12, rootBox.height - 180),
      busy: false,
      error: null,
    });
  }

  // PDF annotations are transparent links over the text layer. Read only the
  // characters beneath the clicked annotation to recognize numeric/author-year
  // citations even when the PDF uses unnamed destinations.
  function capturePdfLinkLabel(event) {
    clickedLinkLabelRef.current = '';
    const link = event.target.closest?.('.annotationLayer a');
    if (!link) return;
    const box = link.getBoundingClientRect();
    const pageElement = link.closest('.page');
    const characters = [];
    for (const span of pageElement?.querySelectorAll('.textLayer span') || []) {
      const spanBox = span.getBoundingClientRect();
      if (spanBox.bottom < box.top || spanBox.top > box.bottom || spanBox.right < box.left || spanBox.left > box.right) continue;
      for (const textNode of span.childNodes) {
        if (textNode.nodeType !== Node.TEXT_NODE) continue;
        for (let index = 0; index < textNode.length; index += 1) {
          const range = document.createRange();
          range.setStart(textNode, index); range.setEnd(textNode, index + 1);
          const character = range.getBoundingClientRect();
          const centerX = (character.left + character.right) / 2;
          if (centerX >= box.left - 1 && centerX <= box.right + 1) characters.push(textNode.textContent[index]);
        }
      }
    }
    clickedLinkLabelRef.current = characters.join('').trim();
  }

  async function deleteActiveHighlight() {
    const highlight = activeHighlight?.highlight;
    if (!highlight || !paperId) return;
    setActiveHighlight((prev) => prev && { ...prev, busy: true, error: null });
    try {
      await axios.delete(`/api/reader/${encodeURIComponent(paperId)}/highlights/${encodeURIComponent(highlight.id)}`);
      setHighlights((prev) => prev.filter((item) => item.id !== highlight.id));
      setActiveHighlight(null);
      captureAction('pdf_highlight_delete', { route: 'reader', paperId });
    } catch (error) {
      captureAppError(error, { route: 'reader', source: 'pdf_highlight_delete', paperId });
      setActiveHighlight((prev) => prev && { ...prev, busy: false, error: 'Could not delete. Try again.' });
    }
  }

  // ── Keyboard highlighting ────────────────────────────────────────────────────────────────────────
  // v starts a cursor on the first word you can see. h/l and j/k move it by word and line; v drops the
  // start of the selection, so later moves grow it; Enter opens the usual highlight popup for it.
  // The selection is a real browser selection on the text layer, so the popup, Ctrl+C and the saved
  // highlight boxes all work exactly as they do for a mouse selection.
  function startTextCursor() {
    const viewer = viewerRef.current;
    const container = containerRef.current;
    if (!viewer || !container) return;
    const words = collectWords(viewer);
    if (!words.length) {
      onNotify?.('No selectable text here (scanned page?)', 'info');
      return;
    }
    setPendingHighlight(null);
    setActiveHighlight(null);
    setFigureMode(false);
    setFigureSelection(null);
    const focus = firstVisibleWord(words, container);
    textCursorRef.current = { words, signature: textLayerSignature(viewer), focus, anchor: null, goalX: null };
    showTextCursor();
    setTextCursor({ selecting: false });
  }

  function stopTextCursor() {
    textCursorRef.current = null;
    setTextCursor(null);
    window.getSelection()?.removeAllRanges();
  }

  // Scrolling renders new pages and zooming re-renders old ones; rebuild the word list when the text
  // layers changed and put the cursor (and the selection start) back on the same words.
  function refreshTextCursorWords() {
    const cursor = textCursorRef.current;
    const signature = textLayerSignature(viewerRef.current);
    if (sameSignature(signature, cursor.signature)) return;
    const focusWord = cursor.words[cursor.focus];
    const anchorWord = cursor.anchor == null ? null : cursor.words[cursor.anchor];
    const words = collectWords(viewerRef.current);
    if (!words.length) return;
    const focus = relocateWord(words, focusWord);
    const anchor = anchorWord ? relocateWord(words, anchorWord) : -1;
    Object.assign(cursor, {
      words,
      signature,
      focus: focus >= 0 ? focus : firstVisibleWord(words, containerRef.current),
      anchor: anchorWord && anchor >= 0 ? anchor : null,
    });
  }

  // Select the cursor word (or anchor -> cursor) and keep the cursor word in view, clear of the key bar.
  function showTextCursor() {
    const cursor = textCursorRef.current;
    const focusWord = cursor.words[cursor.focus];
    const anchorWord = cursor.anchor == null ? focusWord : cursor.words[cursor.anchor];
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(rangeFor(anchorWord, focusWord));
    const container = containerRef.current;
    const box = container.getBoundingClientRect();
    const wordBox = rangeFor(focusWord).getBoundingClientRect();
    const topMargin = 48;
    const bottomMargin = 96;
    if (wordBox.top < box.top + topMargin) container.scrollTop -= box.top + topMargin - wordBox.top;
    else if (wordBox.bottom > box.bottom - bottomMargin) container.scrollTop += wordBox.bottom - (box.bottom - bottomMargin);
  }

  // Enter: hand the selection to the normal highlight popup, placed under the end of the selection.
  function highlightTextCursorSelection() {
    const selection = window.getSelection();
    const rects = selection?.rangeCount ? selection.getRangeAt(0).getClientRects() : [];
    const last = rects[rects.length - 1];
    const pending = last ? buildPendingHighlight(selection, { clientX: last.left, clientY: last.bottom + 8 }) : null;
    textCursorRef.current = null;
    setTextCursor(null);
    if (pending) setPendingHighlight({ ...pending, fromKeyboard: true });
    else window.getSelection()?.removeAllRanges();
  }

  // While the cursor is on, its keys win over every other Reader shortcut (capture phase), and other bare
  // keys are swallowed so a stray s or * doesn't change the paper mid-selection. Ctrl/Alt combos (Ctrl+C
  // to copy, Ctrl+1..9 slots) pass through.
  useEffect(() => {
    if (!textCursor) return undefined;
    const onKeyDown = (event) => {
      const cursor = textCursorRef.current;
      if (!cursor || event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (isKey(event, 'textCursor', 'cancel')) { stopTextCursor(); return; }
      if (isKey(event, 'textCursor', 'highlight')) { highlightTextCursorSelection(); return; }
      if (isKey(event, 'textCursor', 'anchor')) {
        cursor.anchor = cursor.anchor == null ? cursor.focus : null;
        showTextCursor();
        setTextCursor({ selecting: cursor.anchor != null });
        return;
      }
      const backwards = ['h', 'k', 'ArrowLeft', 'ArrowUp', '0'].includes(event.key);
      const moves = [
        ['word', () => {
          cursor.goalX = null;
          return Math.max(0, Math.min(cursor.focus + (backwards ? -1 : 1), cursor.words.length - 1));
        }],
        ['line', () => {
          if (cursor.goalX == null) cursor.goalX = cursor.words[cursor.focus].left;
          return wordOnNearbyLine(cursor.words, cursor.focus, backwards ? -1 : 1, cursor.goalX);
        }],
        ['lineEdge', () => {
          cursor.goalX = null;
          return lineEdgeWord(cursor.words, cursor.focus, backwards ? -1 : 1);
        }],
      ];
      const move = moves.find(([id]) => isKey(event, 'textCursor', id));
      if (!move) return;
      refreshTextCursorWords();
      cursor.focus = move[1]();
      showTextCursor();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [textCursor]);

  function quoteActiveHighlight() {
    const highlight = activeHighlight?.highlight;
    if (!highlight) return;
    onInsertQuote?.({ text: highlight.text, page: Number(highlight.page), note: highlight.note, reveal: true });
    setActiveHighlight(null);
  }

  // While a highlight popup is open, Esc closes it (instead of leaving the Reader).
  useEffect(() => {
    if (!pendingHighlight && !activeHighlight && !figureMode) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setPendingHighlight(null);
      setActiveHighlight(null);
      setFigureMode(false);
      setFigureSelection(null);
      figureDragRef.current = null;
      window.getSelection()?.removeAllRanges();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [pendingHighlight, activeHighlight, figureMode]);

  function handleSelectionMouseUp(event) {
    if (!highlightMode || figureMode) return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return;
    const pending = buildPendingHighlight(selection, event);
    if (pending) setPendingHighlight(pending);
  }

  // Select one rectangle on one PDF page. Coordinates remain relative to the
  // page, so the crop is independent of zoom, display density, and dark mode.
  function startFigureSelection(event) {
    if (!figureMode || figureBusy || event.button !== 0) return;
    const pageElement = event.target.closest?.('.page');
    if (!pageElement) return;
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    const box = pageElement.getBoundingClientRect();
    const selection = { page: Number(pageElement.dataset.pageNumber), startX: clamp((event.clientX - box.left) / box.width, 0, 1), startY: clamp((event.clientY - box.top) / box.height, 0, 1), x: 0, y: 0, width: 0, height: 0 };
    figureDragRef.current = selection;
    setFigureSelection(selection);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveFigureSelection(event) {
    const selection = figureDragRef.current;
    if (!selection) return;
    const pageElement = viewerRef.current?.querySelector(`.page[data-page-number="${selection.page}"]`);
    if (!pageElement) return;
    const box = pageElement.getBoundingClientRect();
    const endX = clamp((event.clientX - box.left) / box.width, 0, 1);
    const endY = clamp((event.clientY - box.top) / box.height, 0, 1);
    const next = { ...selection, x: Math.min(selection.startX, endX), y: Math.min(selection.startY, endY), width: Math.abs(endX - selection.startX), height: Math.abs(endY - selection.startY) };
    figureDragRef.current = next;
    setFigureSelection(next);
  }

  // Letting go of the drag adds the figure straight away (no confirm step: if you don't like it, delete
  // it from your notes). A tiny drag is treated as a stray click and ignored.
  function finishFigureSelection(event) {
    if (!figureDragRef.current) return;
    moveFigureSelection(event);
    const selection = figureDragRef.current;
    const pageElement = viewerRef.current?.querySelector(`.page[data-page-number="${selection.page}"]`);
    const box = pageElement?.getBoundingClientRect();
    figureDragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (!box || selection.width * box.width < 12 || selection.height * box.height < 12) {
      setFigureSelection(null);
      return;
    }
    insertSelectedFigure(selection);
  }

  // Crop the selected rectangle from the page, upload it, and put it in the notes. Errors show as a toast
  // and leave figure mode on, so you can drag again.
  async function insertSelectedFigure(selected) {
    if (!selected?.width || figureBusy) return;
    setFigureBusy(true);
    try {
      // Render the selected page at 2x for a sharp crop, including pages that
      // PDF.js has not drawn at full resolution after a zoom.
      const pdfPage = await pdfDocumentRef.current.getPage(selected.page);
      const viewport = pdfPage.getViewport({ scale: 2 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width * selected.width);
      canvas.height = Math.ceil(viewport.height * selected.height);
      await pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport,
        transform: [1, 0, 0, 1, -viewport.width * selected.x, -viewport.height * selected.y] }).promise;
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('Could not create the figure image.');
      const form = new FormData();
      form.append('image', blob, `page-${selected.page}-figure.png`);
      const { data } = await axios.post('/api/reader/images', form);
      onInsertFigure?.({ url: data.url, page: selected.page });
      setFigureSelection(null);
      setFigureMode(false);
    } catch (error) {
      setFigureSelection(null);
      onNotify?.(error.response?.status === 404
        ? 'Image upload is unavailable. Restart ReadXiv and try again.'
        : error.response?.data?.error || 'Could not add the figure. Try again.', 'error');
    } finally { setFigureBusy(false); }
  }

  async function copyPageToClipboard() {
    const pdfDocument = pdfDocumentRef.current;
      if (!pdfDocument) return;
      try {
      const currentPage = await pdfDocument.getPage(page);
      const viewport = currentPage.getViewport({ scale: 2 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      const context = canvas.getContext('2d');
      await currentPage.render({ canvasContext: context, viewport }).promise;
      canvas.toBlob(async (blob) => {
        try {
          if (!blob) return;
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
          captureAction('copy_pdf_page_to_clipboard', { route: 'reader', paperId, page });
          onNotify?.(`Page ${page} copied`, 'success');
        } catch (error) {
          onNotify?.('Could not copy the page', 'error');
          captureAppError(error, {
            route: 'reader',
            source: 'copy_pdf_page_to_clipboard',
            paperId,
            page,
          });
        } finally {
          canvas.width = 0;
          canvas.height = 0;
        }
      }, 'image/png');
    } catch (error) {
      captureAppError(error, {
        route: 'reader',
        source: 'copy_pdf_page_to_clipboard',
        paperId,
        page,
      });
      // Clipboard/image APIs are best-effort and vary by browser/Electron version.
      onNotify?.('Could not copy the page', 'error');
    }
  }

  useImperativeHandle(ref, () => ({
    zoomIn: () => setViewerScale((pdfViewerRef.current?.currentScale || scale) * SCALE_STEP),
    zoomOut: () => setViewerScale((pdfViewerRef.current?.currentScale || scale) / SCALE_STEP),
    jumpToPage,
    jumpToDestination,
    focusScrollArea: () => containerRef.current?.focus(),
    togglePdfDarkMode: () => setPdfDarkMode((value) => !value),
    toggleHighlightMode: () => {
      setHighlightMode((value) => !value);
      setPendingHighlight(null);
      setFigureMode(false);
      setFigureSelection(null);
    },
    openFind: () => {
      setFindOpen(true);
      requestAnimationFrame(() => rootRef.current?.querySelector('[data-pdf-find-input]')?.focus());
    },
    copyPageToClipboard,
    togglePageBookmark,
    startTextCursor,
    toggleFigureMode: () => {
      setFigureMode((value) => !value);
      setFigureSelection(null);
      setPendingHighlight(null);
      setActiveHighlight(null);
      setHighlightMode(false);
    },
    handleKeyDown: (event) => {
      if (!pdfViewerRef.current) return;
      const meta = event.ctrlKey || event.metaKey;
      if (meta && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        setFindOpen(true);
        requestAnimationFrame(() => rootRef.current?.querySelector('[data-pdf-find-input]')?.focus());
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        const container = containerRef.current;
        const maxLeft = Math.max(0, (container?.scrollWidth || 0) - (container?.clientWidth || 0));
        if (container && container.scrollLeft < maxLeft - 1) {
          container.scrollBy({ left: Math.min(180, maxLeft - container.scrollLeft), behavior: 'auto' });
        } else {
          pdfViewerRef.current?.nextPage();
        }
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        const container = containerRef.current;
        if (container && container.scrollLeft > 1) {
          container.scrollBy({ left: -Math.min(180, container.scrollLeft), behavior: 'auto' });
        } else {
          pdfViewerRef.current?.previousPage();
        }
      } else if (event.key === 'j' || event.key === 'ArrowDown') {
        event.preventDefault();
        startHoldScroll(1, event.repeat);
      } else if (event.key === 'k' || event.key === 'ArrowUp') {
        event.preventDefault();
        startHoldScroll(-1, event.repeat);
      } else if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        setViewerScale((pdfViewerRef.current?.currentScale || scale) * SCALE_STEP);
      } else if (event.key === '-' || event.key === '_') {
        event.preventDefault();
        setViewerScale((pdfViewerRef.current?.currentScale || scale) / SCALE_STEP);
      } else if ((event.ctrlKey || event.metaKey) && event.key === '0') {
        event.preventDefault();
        if (pdfViewerRef.current) {
          pdfViewerRef.current.currentScaleValue = toPdfJsZoomPreset(defaultZoomRef.current);
          setScale(pdfViewerRef.current.currentScale || 1);
          rememberPaper(paperId, { zoom: null });
        }
      } else if (event.key === 'G' && event.shiftKey) {
        event.preventDefault();
        jumpToPage(numPages);
      }
    },
  }));

  return (
    <div
      ref={rootRef}
      className={`readxiv-pdfjs-root ${pdfDarkMode ? 'readxiv-pdfjs-dark' : ''} ${highlightMode ? 'readxiv-pdfjs-highlight-mode' : ''} ${figureMode ? 'readxiv-pdfjs-figure-mode' : ''}`}
      aria-label={paperTitle ? `PDF viewer for ${paperTitle}` : 'PDF viewer'}
    >
      {findOpen && (
        <div className="readxiv-pdfjs-find">
          <input
            data-pdf-find-input
            value={findQuery}
            onChange={(event) => setFindQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                setFindOpen(false);
                setFindQuery('');
                setFindStatus('');
                eventBusRef.current?.dispatch('findbarclose', { source: rootRef.current });
              } else if (event.key === 'Enter') {
                event.preventDefault();
                runFind(event.shiftKey);
              }
            }}
            placeholder="Find in PDF"
            className="readxiv-pdfjs-find-input"
          />
          <button type="button" onClick={() => runFind(true)} className="readxiv-pdfjs-find-button">
            Prev
          </button>
          <button type="button" onClick={() => runFind(false)} className="readxiv-pdfjs-find-button">
            Next
          </button>
          <span className="readxiv-pdfjs-find-status">{findStatus}</span>
          <button
            type="button"
            onClick={() => {
              setFindOpen(false);
              setFindQuery('');
              setFindStatus('');
              eventBusRef.current?.dispatch('findbarclose', { source: rootRef.current });
            }}
            className="readxiv-pdfjs-find-button"
          >
            Close
          </button>
        </div>
      )}
      {loading && (
        <div className="readxiv-pdfjs-status">
          <div className="h-2 w-36 rounded skeleton-shimmer" />
          <span>Loading PDF…</span>
        </div>
      )}
      {error && (
        <div className="readxiv-pdfjs-status text-red-300">
          <span>Could not open this PDF: {error}</span>
          <button type="button" className="readxiv-pdfjs-find-button" onClick={() => setReloadNonce((value) => value + 1)}>
            Try again
          </button>
        </div>
      )}
      {textCursor && (
        <div className="reader-figure-controls" role="region" aria-label="Keyboard highlighting">
          <span>
            {textCursor.selecting
              ? 'Selecting: h j k l grow it, v drops the start, Enter highlights, Esc stops'
              : 'h j k l move, v starts selecting, Esc stops'}
          </span>
        </div>
      )}
      {highlightMode && !pendingHighlight && !textCursor && (
        <div className="readxiv-pdfjs-highlight-hint">Select text to highlight</div>
      )}
      {pendingHighlight && (
        <div
          className="readxiv-pdfjs-highlight-popover"
          style={{ left: `${pendingHighlight.x}px`, top: `${pendingHighlight.y}px` }}
        >
          <div className="readxiv-pdfjs-highlight-text">{pendingHighlight.text}</div>
          {pendingHighlight.error && <div className="mb-2 text-very-small text-danger" role="alert">{pendingHighlight.error}</div>}
          <textarea
            value={pendingHighlight.note}
            onChange={(event) => setPendingHighlight((prev) => ({ ...prev, note: event.target.value }))}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                savePendingHighlight();
              }
            }}
            // A keyboard highlight (v … Enter) lands here, so the hands never leave the keys.
            autoFocus={Boolean(pendingHighlight.fromKeyboard)}
            placeholder="Annotation note (Ctrl+Enter saves)"
            className="readxiv-pdfjs-highlight-note"
            rows={2}
          />
          <div className="readxiv-pdfjs-highlight-actions">
            {['yellow', 'green', 'blue', 'pink'].map((color) => (
              <button
                key={color}
                type="button"
                className={`readxiv-pdfjs-highlight-swatch ${pendingHighlight.color === color ? 'is-active' : ''}`}
                style={{ background: getHighlightColor(color) }}
                onClick={() => setPendingHighlight((prev) => ({ ...prev, color }))}
                aria-label={`${color} highlight`}
              />
            ))}
            <button type="button" onClick={() => savePendingHighlight()} className="readxiv-pdfjs-highlight-button" title="Save the highlight and add it to your notes (Ctrl+Enter)">
              Save
            </button>
            <button
              type="button"
              onClick={() => {
                setPendingHighlight(null);
                window.getSelection()?.removeAllRanges();
              }}
              className="readxiv-pdfjs-highlight-button"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {activeHighlight && (
        <div
          className="readxiv-pdfjs-highlight-popover"
          style={{ left: `${activeHighlight.x}px`, top: `${activeHighlight.y}px` }}
          role="dialog"
          aria-label="Highlight"
        >
          <div className="readxiv-pdfjs-highlight-text">{activeHighlight.highlight.text}</div>
          {activeHighlight.highlight.note && (
            <div className="mb-2 text-very-small text-muted">{activeHighlight.highlight.note}</div>
          )}
          {activeHighlight.error && <div className="mb-2 text-very-small text-danger" role="alert">{activeHighlight.error}</div>}
          <div className="readxiv-pdfjs-highlight-actions">
            <button type="button" onClick={quoteActiveHighlight} className="readxiv-pdfjs-highlight-button" disabled={activeHighlight.busy}>
              Quote into notes
            </button>
            <button type="button" onClick={deleteActiveHighlight} className="readxiv-pdfjs-highlight-button text-danger" disabled={activeHighlight.busy}>
              {activeHighlight.busy ? 'Deleting…' : 'Delete'}
            </button>
            <button type="button" onClick={() => setActiveHighlight(null)} className="readxiv-pdfjs-highlight-button">
              Close
            </button>
          </div>
        </div>
      )}
      <div
        ref={containerRef}
        tabIndex={0}
        data-pdf-scroll
        className="readxiv-pdfjs-container"
        onMouseUp={handleSelectionMouseUp}
        onClick={handlePdfClick}
        onClickCapture={capturePdfLinkLabel}
        onPointerDown={startFigureSelection}
        onPointerMove={moveFigureSelection}
        onPointerUp={finishFigureSelection}
        onPointerCancel={() => { figureDragRef.current = null; setFigureSelection(null); }}
      >
        <div ref={viewerRef} className="pdfViewer" />
        {figureSelection && <FigureSelectionBox selection={figureSelection} viewerRef={viewerRef} containerRef={containerRef} />}
      </div>
    </div>
  );
});

export default PdfViewer;

function FigureSelectionBox({ selection, viewerRef, containerRef }) {
  const pageElement = viewerRef.current?.querySelector(`.page[data-page-number="${selection.page}"]`);
  const box = pageElement?.getBoundingClientRect();
  const containerBox = containerRef.current?.getBoundingClientRect();
  if (!box || !containerBox) return null;
  return <div className="reader-figure-selection" aria-hidden="true" style={{
    left: box.left - containerBox.left + containerRef.current.scrollLeft + box.width * selection.x,
    top: box.top - containerBox.top + containerRef.current.scrollTop + box.height * selection.y,
    width: box.width * selection.width, height: box.height * selection.height,
  }} />;
}
