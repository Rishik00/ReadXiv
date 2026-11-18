import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { IS_IPAD } from '../lib/device';
import { keyLabel } from '../lib/keymap';

const dropdownPanelClass =
  'absolute bottom-[calc(100%+10px)] left-1/2 z-[101] flex -translate-x-1/2 flex-col gap-0.5 rounded-xl border border-border bg-surface p-1.5 shadow-[0_10px_25px_rgba(0,0,0,0.5)] transition-all duration-200';

const dropdownOpenClass = 'pointer-events-auto translate-y-0 opacity-100';
const dropdownClosedClass = 'pointer-events-none translate-y-2 opacity-0';

/**
 * A tiny store for the PDF's live state (page, zoom, page count, highlight mode, ...).
 * PdfViewer writes to it and only this toolbar reads it, so turning a page or zooming redraws the
 * toolbar alone instead of the whole Reader (and its notes editor).
 */
export function createToolbarMetricsStore() {
  let metrics = null;
  const listeners = new Set();
  return {
    get: () => metrics,
    set: (next) => {
      metrics = next;
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function flattenOutline(items, depth = 0) {
  return items.flatMap((item) => [
    { ...item, depth },
    ...flattenOutline(Array.isArray(item.items) ? item.items : [], depth + 1),
  ]);
}

/**
 * Bottom-left PDF toolbar. t (reader) opens page jump; h hides the toolbar (see lib/keymap.js).
 */
const STATUS_OPTIONS = [
  { id: 'queued', label: 'Queued' },
  { id: 'reading', label: 'Reading' },
  { id: 'writing', label: 'Writing' },
  { id: 'done', label: 'Done' },
];

function statusColor(status) {
  if (status === 'reading') return 'var(--status-reading)';
  if (status === 'writing') return 'var(--status-writing)';
  if (status === 'done') return 'var(--status-done)';
  return 'var(--status-queued)';
}

export default function ReaderPdfFloatingToolbar({
  pdfViewerRef,
  pdfPanelRef,
  metricsStore,
  viewMode,
  onSetView,
  pageInputFocusNonce = 0,
  documentOutline = [],
  noteTemplates = [],
  selectedNoteTemplate,
  onChangeNoteTemplate,
  status = 'queued',
  onChangeStatus,
  slots = [],
  slotSourceName,
  currentPaperId,
  onOpenSlot,
  nav = null,
}) {
  const [stripOpen, setStripOpen] = useState(true);
  const [mouseActive, setMouseActive] = useState(true);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [statusMenuOpen, setStatusMenuOpen] = useState(false);
  const [templateMenuOpen, setTemplateMenuOpen] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [pageInput, setPageInput] = useState('');
  const barRef = useRef(null);
  const pageInputRef = useRef(null);
  const idleTimerRef = useRef(null);

  const toolbarMetrics = useSyncExternalStore(metricsStore.subscribe, metricsStore.get) || {};
  const docReady = toolbarMetrics?.docReady;
  const scalePct = toolbarMetrics?.scale != null ? Math.round(toolbarMetrics.scale * 100) : null;
  const numPages = toolbarMetrics?.numPages ?? 0;
  const currentPage = toolbarMetrics?.page ?? 1;
  const highlightMode = Boolean(toolbarMetrics?.highlightMode);
  const highlightsCount = toolbarMetrics?.highlightsCount ?? 0;

  const run = useCallback(
    (method) => () => {
      pdfViewerRef.current?.[method]?.();
    },
    [pdfViewerRef]
  );

  useEffect(() => {
    const resetIdleTimer = () => {
      setMouseActive(true);
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      idleTimerRef.current = setTimeout(() => {
        setMouseActive(false);
      }, 1800);
    };

    resetIdleTimer();
    window.addEventListener('mousemove', resetIdleTimer, { passive: true });
    window.addEventListener('mousedown', resetIdleTimer, { passive: true });
    window.addEventListener('wheel', resetIdleTimer, { passive: true });
    window.addEventListener('keydown', resetIdleTimer);
    // iPad: a finger touch wakes the toolbar the way a mouse move does on desktop.
    if (IS_IPAD) window.addEventListener('touchstart', resetIdleTimer, { passive: true });
    return () => {
      window.removeEventListener('touchstart', resetIdleTimer);
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      window.removeEventListener('mousemove', resetIdleTimer);
      window.removeEventListener('mousedown', resetIdleTimer);
      window.removeEventListener('wheel', resetIdleTimer);
      window.removeEventListener('keydown', resetIdleTimer);
    };
  }, []);

  useEffect(() => {
    if (!viewMenuOpen && !outlineOpen && !statusMenuOpen && !templateMenuOpen) return;
    const close = (e) => {
      if (barRef.current?.contains(e.target)) return;
      setViewMenuOpen(false);
      setOutlineOpen(false);
      setStatusMenuOpen(false);
      setTemplateMenuOpen(false);
    };
    document.addEventListener('mousedown', close, true);
    return () => document.removeEventListener('mousedown', close, true);
  }, [viewMenuOpen, outlineOpen, statusMenuOpen, templateMenuOpen]);

  useEffect(() => {
    if (pageInputFocusNonce < 1) return;
    setViewMenuOpen(false);
    setOutlineOpen(false);
    setTemplateMenuOpen(false);
    const id = requestAnimationFrame(() => pageInputRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(id);
  }, [pageInputFocusNonce]);

  useEffect(() => {
    setPageInput(String(currentPage));
  }, [currentPage]);

  const openViewMenu = () => {
    setOutlineOpen(false);
    setStatusMenuOpen(false);
    setTemplateMenuOpen(false);
    setViewMenuOpen((o) => !o);
  };

  const openOutlineMenu = () => {
    setViewMenuOpen(false);
    setStatusMenuOpen(false);
    setTemplateMenuOpen(false);
    setOutlineOpen((o) => !o);
  };

  const openStatusMenu = () => {
    setViewMenuOpen(false);
    setOutlineOpen(false);
    setTemplateMenuOpen(false);
    setStatusMenuOpen((o) => !o);
  };

  const openTemplateMenu = () => {
    setViewMenuOpen(false);
    setOutlineOpen(false);
    setStatusMenuOpen(false);
    setTemplateMenuOpen((open) => !open);
  };

  const submitPageInput = () => {
    const target = Number.parseInt(pageInput, 10);
    if (!Number.isFinite(target) || target < 1 || target > numPages) {
      setPageInput(String(currentPage));
      return;
    }
    pdfViewerRef.current?.jumpToPage?.(target);
  };

  const viewLabel =
    viewMode === 'pdf' ? 'PDF' : viewMode === 'notes' ? 'Notes' : 'Split';
  const statusLabel = (STATUS_OPTIONS.find((s) => s.id === status) || STATUS_OPTIONS[0]).label;
  const outlineItems = flattenOutline(documentOutline);
  const templateLabel = (noteTemplates.find((template) => template.id === selectedNoteTemplate)?.label) || 'Custom';

  const toolIconBtn =
    'flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-border bg-background text-foreground transition-colors hover:bg-border disabled:opacity-40';

  const bar = (
    <div
      ref={barRef}
      className={`reader-pdf-toolbar-m8 pointer-events-auto flex items-center gap-1.5 ${stripOpen ? 'reader-pdf-toolbar-m8-expanded' : ''} ${!stripOpen && !mouseActive ? 'reader-pdf-toolbar-m8-idle' : ''}`}
      onMouseEnter={() => setMouseActive(true)}
    >
      <button
        type="button"
        className="reader-pdf-toolbar-m8-toggle flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border bg-surface text-foreground shadow-[0_3px_10px_rgba(0,0,0,0.45)] transition-colors hover:bg-surface/90"
        title={stripOpen ? 'Collapse toolbar' : 'Expand toolbar'}
        aria-expanded={stripOpen}
        onClick={() => setStripOpen((v) => !v)}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="transition-transform duration-300"
          style={{ transform: stripOpen ? 'rotate(180deg)' : 'none' }}
        >
          <polyline points="9 18 15 12 9 6" />
        </svg>
      </button>

      <div className="reader-pdf-toolbar-m8-panel flex max-w-[min(100vw-4rem,52rem)] flex-wrap items-center gap-1 rounded-[18px] border border-border bg-surface px-1.5 py-1.5 shadow-[0_3px_14px_rgba(0,0,0,0.45)]">
        {nav && (
          <>
            <nav className="flex items-center rounded-[14px] border border-border bg-background p-0.5" aria-label="Navigation">
              <button type="button" className="reader-toolbar-nav-btn" onClick={nav.onBack} aria-label="Back">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
                Back
              </button>
              <button type="button" className="reader-toolbar-nav-btn" onClick={nav.onHome}>Home</button>
              <button type="button" className="reader-toolbar-nav-btn" onClick={nav.onLibrary}>Library</button>
            </nav>
            <div className="h-4 w-px shrink-0 bg-border" aria-hidden />
          </>
        )}
        {slots.length > 0 && (
          <>
            <nav className="flex items-center rounded-[14px] border border-border bg-background p-0.5" aria-label={`Reader slots: ${slotSourceName}`}>
              {slots.map((slot, index) => (
                <button
                  key={slot.id}
                  type="button"
                  className="reader-slot"
                  aria-current={slot.id === currentPaperId}
                  title={`Ctrl+${index + 1} · ${slot.title || slot.id}${slotSourceName ? ` (${slotSourceName})` : ''}`}
                  onClick={() => slot.id !== currentPaperId && onOpenSlot?.(slot)}
                >
                  {index + 1}
                </button>
              ))}
            </nav>
            <div className="h-4 w-px shrink-0 bg-border" aria-hidden />
          </>
        )}
        <div className="flex items-center rounded-[14px] border border-border bg-background p-0.5">
          <button
            type="button"
            className="flex h-7 w-7 items-center justify-center rounded-full text-medium text-foreground transition-colors hover:bg-border disabled:opacity-40"
            onClick={run('zoomOut')}
            disabled={!docReady}
            title="Zoom out"
          >
            −
          </button>
          <span className="w-9 text-center font-mono text-very-small text-muted tabular-nums sm:w-11 sm:text-very-small">
            {scalePct != null ? `${scalePct}%` : '—'}
          </span>
          <button
            type="button"
            className="flex h-7 w-7 items-center justify-center rounded-full text-medium text-foreground transition-colors hover:bg-border disabled:opacity-40"
            onClick={run('zoomIn')}
            disabled={!docReady}
            title="Zoom in"
          >
            +
          </button>
        </div>

        <div className="h-4 w-px shrink-0 bg-border" aria-hidden />

        <div className="relative">
          <button
            type="button"
            className={`flex items-center gap-1 rounded-[14px] border border-border bg-background px-2 py-1 font-mono text-very-small text-foreground transition-colors hover:bg-border ${viewMenuOpen ? 'ring-1 ring-secondary/40' : ''}`}
            onClick={openViewMenu}
          >
            <span className="max-w-[4.5rem] truncate sm:max-w-none">{viewLabel}</span>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="shrink-0 sm:w-[14px] sm:h-[14px]">
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>

          <div
            className={`${dropdownPanelClass} min-w-[10rem] ${viewMenuOpen ? dropdownOpenClass : dropdownClosedClass}`}
          >
            {[
              { id: 'pdf', label: 'PDF only', hint: keyLabel('reader', 'pdf') },
              { id: 'split', label: 'Split view', hint: keyLabel('reader', 'split') },
              { id: 'notes', label: 'Notes only', hint: keyLabel('reader', 'notes') },
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left font-mono text-very-small transition-colors hover:bg-border sm:gap-3 sm:px-3 sm:text-small ${
                  viewMode === opt.id ? 'bg-secondary/10 text-secondary' : 'text-foreground'
                }`}
                onClick={() => {
                  onSetView(opt.id);
                  setViewMenuOpen(false);
                }}
              >
                <span>{opt.label}</span>
                <span className="text-very-small text-muted sm:text-very-small">{opt.hint}</span>
              </button>
            ))}
          </div>
        </div>

        {onChangeStatus && (
          <>
            <div className="relative">
              <button
                type="button"
                className={`flex items-center gap-1 rounded-[14px] border border-border bg-background px-2 py-1 font-mono text-very-small text-foreground transition-colors hover:bg-border ${statusMenuOpen ? 'ring-1 ring-secondary/40' : ''}`}
                onClick={openStatusMenu}
                title="Set status"
              >
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ background: statusColor(status) }}
                  aria-hidden
                />
                <span className="max-w-[4.5rem] truncate sm:max-w-none">{statusLabel}</span>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="shrink-0 sm:w-[14px] sm:h-[14px]">
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>

              <div className={`${dropdownPanelClass} min-w-[10rem] ${statusMenuOpen ? dropdownOpenClass : dropdownClosedClass}`}>
                {STATUS_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left font-mono text-very-small transition-colors hover:bg-border sm:gap-3 sm:px-3 sm:text-small ${
                      status === opt.id ? 'bg-secondary/10 text-secondary' : 'text-foreground'
                    }`}
                    onClick={() => {
                      setStatusMenuOpen(false);
                      onChangeStatus(opt.id);
                    }}
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ background: statusColor(opt.id) }}
                        aria-hidden
                      />
                      {opt.label}
                    </span>
                    {opt.id === 'done' && <span className="text-very-small text-muted sm:text-very-small">& close</span>}
                  </button>
                ))}
              </div>
            </div>

            <div className="h-4 w-px shrink-0 bg-border" aria-hidden />
          </>
        )}

        <div
          className="readxiv-focus-within-control flex cursor-text items-center rounded-[14px] border border-border bg-background font-mono text-very-small text-foreground"
          onMouseDown={(event) => {
            if (event.target === pageInputRef.current) return;
            event.preventDefault();
            pageInputRef.current?.focus({ preventScroll: true });
          }}
        >
          <input
            ref={pageInputRef}
            type="text"
            inputMode="numeric"
            aria-label="Page number"
            title={`Go to page (${keyLabel('reader', 'jump')})`}
            disabled={!docReady || !numPages}
            value={docReady && numPages ? pageInput : '—'}
            onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ''))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                submitPageInput();
                pageInputRef.current?.blur();
              }
              if (e.key === 'Escape') {
                setPageInput(String(currentPage));
                pageInputRef.current?.blur();
              }
            }}
            onBlur={() => setPageInput(String(currentPage))}
            className="readxiv-focus-delegated w-10 rounded-l-[14px] bg-transparent py-1 pl-2 text-right tabular-nums disabled:opacity-40 sm:w-11"
          />
          <span className="pr-2.5 text-muted tabular-nums sm:pr-3">/ {numPages || '—'}</span>
        </div>

        {outlineItems.length > 0 && (
          <div className="relative">
            <button
              type="button"
            className={`flex h-7 items-center gap-1 rounded-[14px] border border-border bg-background px-2 font-mono text-very-small text-foreground transition-colors hover:bg-border ${outlineOpen ? 'ring-1 ring-secondary/50 text-secondary' : ''}`}
              onClick={openOutlineMenu}
              title="PDF outline"
              aria-label="PDF outline"
              aria-expanded={outlineOpen}
            >
              <span>PDF outline</span>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="6 9 12 15 18 9" /></svg>
            </button>
            <div className={`${dropdownPanelClass} max-h-[min(70vh,34rem)] w-[min(88vw,24rem)] overflow-y-auto !p-2 ${outlineOpen ? dropdownOpenClass : dropdownClosedClass}`}>
              {outlineItems.map((item, index) => (
                <button
                  key={`${item.title || 'section'}-${index}`}
                  type="button"
                  className="w-full rounded-lg px-3 py-2 text-left text-small text-foreground transition-colors hover:bg-border"
                  style={{ paddingLeft: `${12 + item.depth * 16}px` }}
                  onClick={() => {
                    pdfViewerRef.current?.jumpToDestination?.(item.dest);
                    setOutlineOpen(false);
                  }}
                >
                  {item.title || 'Untitled section'}
                </button>
              ))}
            </div>
          </div>
        )}

        <button type="button" className={toolIconBtn}
          disabled={!docReady || !toolbarMetrics.bookmarksReady || toolbarMetrics.bookmarkBusy}
          onClick={run('togglePageBookmark')}
          aria-label={toolbarMetrics.bookmarks?.some((bookmark) => bookmark.page === currentPage) ? 'Remove page bookmark' : 'Bookmark this page'}
          aria-pressed={Boolean(toolbarMetrics.bookmarks?.some((bookmark) => bookmark.page === currentPage))}
          title="Bookmark this page">
          <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2"
            fill={toolbarMetrics.bookmarks?.some((bookmark) => bookmark.page === currentPage) ? 'currentColor' : 'none'}>
            <path d="M6 3h12v18l-6-4-6 4z" />
          </svg>
        </button>
        <details className="reader-bookmarks-menu" onKeyDown={(event) => {
          if (event.key !== 'Escape' || !event.currentTarget.open) return;
          event.preventDefault(); event.stopPropagation();
          event.currentTarget.open = false;
          event.currentTarget.querySelector('summary').focus();
        }}>
          <summary>Bookmarks ({toolbarMetrics.bookmarks?.length || 0})</summary>
          <div className="reader-bookmarks-list" aria-label="Page bookmarks">
            {!toolbarMetrics.bookmarksReady && <p>Bookmarks unavailable.</p>}
            {toolbarMetrics.bookmarksReady && !toolbarMetrics.bookmarks?.length && <p>No saved pages yet.</p>}
            {toolbarMetrics.bookmarks?.map((bookmark) => (
              <div key={bookmark.page}>
                <button type="button" onClick={(event) => {
                  pdfViewerRef.current?.jumpToPage?.(bookmark.page);
                  event.currentTarget.closest('details').open = false;
                }}>Page {bookmark.page}</button>
                <button type="button" disabled={toolbarMetrics.bookmarkBusy}
                  aria-label={`Remove bookmark for page ${bookmark.page}`}
                  onClick={() => pdfViewerRef.current?.togglePageBookmark?.(bookmark.page)}>Remove</button>
              </div>
            ))}
          </div>
        </details>
        <button type="button" className={`${toolIconBtn} reader-figure-toggle`} disabled={!docReady}
          onClick={run('toggleFigureMode')} aria-label="Select figure for notes"
          aria-pressed={Boolean(toolbarMetrics.figureMode)} title="Select figure for notes">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <rect x="3" y="3" width="18" height="18" rx="2" /><path d="m3 16 5-5 4 4 3-3 6 6" /><circle cx="15" cy="8" r="1" />
          </svg>
        </button>

        {onChangeNoteTemplate && (
          <div className="relative">
            <button
              type="button"
              className={`flex h-7 max-w-36 items-center gap-1 rounded-[14px] border border-border bg-background px-2 font-mono text-very-small text-foreground transition-colors hover:bg-border sm:max-w-44 ${templateMenuOpen ? 'ring-1 ring-secondary/40' : ''}`}
              onClick={openTemplateMenu}
              aria-label="Choose note template"
              aria-expanded={templateMenuOpen}
              title="Choose note template"
            >
              <span className="truncate">{templateLabel}</span>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="shrink-0"><polyline points="6 9 12 15 18 9" /></svg>
            </button>
            <div className={`${dropdownPanelClass} min-w-[12rem] ${templateMenuOpen ? dropdownOpenClass : dropdownClosedClass}`}>
              {selectedNoteTemplate === 'custom' && <span className="px-3 py-2 font-mono text-very-small text-muted">Custom notes</span>}
              {noteTemplates.map((template) => (
                <button
                  key={template.id}
                  type="button"
                  className={`w-full rounded-lg px-3 py-2 text-left font-mono text-very-small transition-colors hover:bg-border sm:text-small ${template.id === selectedNoteTemplate ? 'bg-secondary/10 text-secondary' : 'text-foreground'}`}
                  onClick={() => {
                    onChangeNoteTemplate(template.id);
                    setTemplateMenuOpen(false);
                  }}
                >
                  {template.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="h-4 w-px shrink-0 bg-border" aria-hidden />

        <button
          type="button"
          className={toolIconBtn}
          onClick={run('togglePdfDarkMode')}
          disabled={!docReady}
          title="PDF dark mode"
          aria-label="Toggle PDF dark mode"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
          </svg>
        </button>
        <button
          type="button"
          className={`${toolIconBtn} ${highlightMode ? 'ring-1 ring-secondary/50 text-secondary' : ''}`}
          onClick={run('toggleHighlightMode')}
          disabled={!docReady}
          title={highlightMode ? 'Highlight mode on' : 'Highlight text'}
          aria-label="Highlight text"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="m9 11-6 6v4h4l6-6" />
            <path d="m22 12-8.5-8.5a2.1 2.1 0 0 0-3 0l-2 2a2.1 2.1 0 0 0 0 3L17 17" />
            <path d="M7 17h8" />
          </svg>
          {highlightsCount > 0 && (
            <span className="sr-only">{highlightsCount} saved highlights</span>
          )}
        </button>
        <button
          type="button"
          className={toolIconBtn}
          onClick={run('copyPageToClipboard')}
          disabled={!docReady}
          title="Copy page"
          aria-label="Copy page to clipboard"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
            <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
          </svg>
        </button>
      </div>
    </div>
  );

  return createPortal(
    <div className="pointer-events-none fixed bottom-10 left-5 z-[100] max-w-[calc(100vw-2.5rem)]">{bar}</div>,
    document.body
  );
}
