import { useEffect, useMemo, useRef, useState } from 'react'

function relativeTime(value) {
  if (!value) return '—'
  const timestamp = new Date(value).getTime()
  if (!Number.isFinite(timestamp)) return '—'
  const hours = Math.max(0, Math.round((Date.now() - timestamp) / 3600000))
  if (hours < 1) return 'now'
  if (hours < 24) return `${hours}h ago`
  if (hours < 48) return 'yesterday'
  return `${Math.round(hours / 24)}d ago`
}

function formatHours(seconds) {
  const hours = Number(seconds || 0) / 3600
  if (hours >= 100) return Math.round(hours).toLocaleString()
  return hours.toFixed(1).replace(/\.0$/, '')
}

function formatShortDate(value) {
  const date = new Date(`${value}T00:00:00`)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(date)
}

function pageInfo(paper) {
  const current = Math.max(1, Number(paper?.current_page) || 1)
  const total = Math.max(current, Number(paper?.total_pages) || current)
  return { current, total, progress: total > 1 ? Math.min(100, Math.round((current / total) * 100)) : 0 }
}

function paperWhere(paper) {
  const { current, total } = pageInfo(paper)
  if (paper?.status === 'done') return 'done'
  if (total > 1 && current > 1) return `p. ${current} / ${total}`
  return paper?.status || 'queued'
}

/* Catmull-Rom smoothed path through evenly spaced values, in a 0..100 × 0..100 box. */
function smoothPath(values) {
  const max = Math.max(1, ...values)
  const n = values.length
  const pts = values.map((v, i) => [n <= 1 ? 0 : (i / (n - 1)) * 100, 94 - (v / max) * 86])
  if (!pts.length) return { line: '', area: '' }
  let line = `M${pts[0][0]} ${pts[0][1]}`
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[i - 1] || pts[i]
    const p1 = pts[i]
    const p2 = pts[i + 1]
    const p3 = pts[i + 2] || p2
    line += ` C${p1[0] + (p2[0] - p0[0]) / 6} ${p1[1] + (p2[1] - p0[1]) / 6} ${p2[0] - (p3[0] - p1[0]) / 6} ${p2[1] - (p3[1] - p1[1]) / 6} ${p2[0]} ${p2[1]}`
  }
  return { line, area: `${line} L100 100 L0 100 Z` }
}

function ReadsContour({ activity, thisWeek }) {
  const [hover, setHover] = useState(null)
  const values = useMemo(() => activity.map((day) => Number(day?.views || 0)), [activity])
  const { line, area } = useMemo(() => smoothPath(values), [values])
  const n = values.length
  const onMove = (event) => {
    if (!n) return
    const rect = event.currentTarget.getBoundingClientRect()
    setHover(Math.max(0, Math.min(n - 1, Math.round(((event.clientX - rect.left) / rect.width) * (n - 1)))))
  }
  const day = hover === null ? null : activity[hover]
  return (
    <div className="hd-contour">
      <div className="hd-contour-plot" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-label="Papers opened per day, last 30 days">
          <defs>
            <linearGradient id="hd-contour-fill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="currentColor" stopOpacity=".16" />
              <stop offset="1" stopColor="currentColor" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={area} fill="url(#hd-contour-fill)" />
          <path d={line} className="hd-contour-line" />
        </svg>
        {hover !== null && <span className="hd-contour-cursor" style={{ left: `${n <= 1 ? 0 : (hover / (n - 1)) * 100}%` }} />}
      </div>
      <div className="hd-contour-key">
        <span>{day ? `${formatShortDate(day.date)} · ${day.views || 0} opened` : 'papers opened · last 30 days'}</span>
        <span>{thisWeek} this week</span>
      </div>
    </div>
  )
}

/* Important papers on a wrapping picker wheel. The selected paper sits in the lens. */
function ImportantWheel({ papers, selectedIndex, onSelect, onOpen }) {
  const wheelRef = useRef(null)
  const lockRef = useRef(0)
  const hoverSinceRef = useRef(0) // when the cursor came onto the wheel (0 = not on it)
  const n = papers.length
  const wraps = n >= 5

  // Mouse wheel turns the wheel, but never traps page scrolling: it only takes over after the cursor has
  // rested on the wheel for a moment (so scrolling past it moves on to Numbers), and when the list doesn't
  // wrap it lets the scroll through at the first and last paper.
  useEffect(() => {
    const node = wheelRef.current
    if (!node) return undefined
    const onEnter = () => { hoverSinceRef.current = Date.now() }
    const onLeave = () => { hoverSinceRef.current = 0 }
    const onWheel = (event) => {
      if (!hoverSinceRef.current || Date.now() - hoverSinceRef.current < 350) return
      const step = Math.sign(event.deltaY)
      const atEnd = !wraps && ((step < 0 && selectedIndex <= 0) || (step > 0 && selectedIndex >= n - 1))
      if (!step || atEnd) return
      event.preventDefault()
      if (Date.now() - lockRef.current < 140) return
      lockRef.current = Date.now()
      onSelect(selectedIndex + step)
    }
    node.addEventListener('mouseenter', onEnter)
    node.addEventListener('mouseleave', onLeave)
    node.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      node.removeEventListener('mouseenter', onEnter)
      node.removeEventListener('mouseleave', onLeave)
      node.removeEventListener('wheel', onWheel)
    }
  }, [onSelect, selectedIndex, n, wraps])

  if (!n) return <p className="hd-empty">Star a paper (*) and it gets a tab, and turns up here.</p>

  return (
    <div className="hd-wheel" ref={wheelRef}>
      <div className="hd-lens" aria-hidden="true" />
      {papers.map((paper, index) => {
        const half = Math.floor(n / 2)
        const d = wraps ? ((index - selectedIndex + n + half) % n) - half : index - selectedIndex
        const a = Math.abs(d)
        return (
          <button
            key={paper.id}
            type="button"
            className="hd-spoke"
            aria-current={a === 0}
            tabIndex={-1}
            style={{
              transform: `translateY(${d * 58 + (d > 0 ? 22 : 0)}px) scale(${1 - Math.min(a, 3) * 0.1})`,
              opacity: a > 3 ? 0 : [1, 0.45, 0.2, 0.08][a],
            }}
            onClick={() => (a === 0 ? onOpen(paper) : onSelect(index))}
          >
            {/* The paper's tab number (g1…g9 in the Reader), since important papers are the tabs. */}
            <span className="hd-spoke-n">{String(paper.tab ?? index + 1).padStart(2, '0')}</span>
            <span className="hd-spoke-t">{paper.title || paper.id}</span>
            <span className="hd-spoke-m">{paperWhere(paper)} · opened {relativeTime(paper.last_accessed_at || paper.created_at)}</span>
          </button>
        )
      })}
    </div>
  )
}

// Scene 2: the paper you are in, and the important papers. Key hints carry `home-hint` so Ctrl+/ can reveal them.
export default function HomeDesk({ continuePaper, importantPapers = [], selectedIndex, onSelect, openPaper }) {
  const { current, total, progress } = pageInfo(continuePaper)
  return (
    <section className="hd-frame" aria-label="Your desk">
      <div className="hd-top">
        <article className="hd-section hd-continue">
          {continuePaper ? (
            <button type="button" className="hd-continue-body" onClick={() => openPaper?.(continuePaper)} aria-label={`Resume ${continuePaper.title || continuePaper.id}`}>
              <span className="hd-continue-title">{continuePaper.title || continuePaper.id}</span>
              <span className="hd-continue-meta">{[continuePaper.authors, continuePaper.year].filter(Boolean).join(' · ')}</span>
              <span className="hd-folio">
                <span>{total > 1 ? `${current} / ${total}` : 'Ready to start'}</span>
                <kbd className="home-hint">R</kbd>
              </span>
              <span className="hd-progress"><i style={{ width: `${progress}%` }} /></span>
            </button>
          ) : (
            <p className="hd-empty">Your next paper will appear here.</p>
          )}
        </article>

        <div className="hd-section hd-important">
          <p className="hd-cap">
            <span>Important · {importantPapers.length}</span>
            <span className="hd-cap-keys home-hint"><kbd>J</kbd><kbd>K</kbd> turn <kbd>⏎</kbd> open</span>
          </p>
          <ImportantWheel papers={importantPapers} selectedIndex={selectedIndex} onSelect={onSelect} onOpen={(paper) => openPaper?.(paper)} />
        </div>
      </div>
    </section>
  )
}

// Scene 3: the numbers, on their own.
export function HomeNumbers({ summary }) {
  const consistency = summary?.consistency || {}
  const totals = summary?.totals || {}
  const readingTime = summary?.readingTime || {}
  const activity = (consistency.readsByDay || []).slice(-30)
  const reading = Number(totals.readingNow || 0)
  const writing = Number(totals.writingNow || 0)
  const done = Number(totals.completed || 0)
  const all = Number(totals.totalPapers || 0)
  const queued = Math.max(0, all - reading - writing - done)
  const split = [
    { key: 'reading', label: 'reading', n: reading },
    { key: 'writing', label: 'writing', n: writing },
    { key: 'done', label: 'done', n: done },
    { key: 'queued', label: 'queued', n: queued },
  ]

  return (
    <section className="hn" aria-label="Your numbers">
      <div className="hd-figs">
        <div><strong>{formatHours(readingTime.totalSeconds)}<span>h</span></strong><small>read · +{formatHours(readingTime.thisWeekSeconds)}h this week</small></div>
        <div><strong>{consistency.currentStreak || 0}<span>d</span></strong><small>streak · best {consistency.longestStreak || 0}d</small></div>
        <div><strong>{Number(consistency.totalActiveDays || 0)}</strong><small>active days</small></div>
      </div>
      <ReadsContour activity={activity} thisWeek={totals.touchedThisWeek || 0} />
      <div className="hd-library">
        <div className="hd-split">
          {split.map((seg) => seg.n > 0 && <i key={seg.key} className={`s-${seg.key}`} style={{ flex: seg.n }} title={`${seg.label}: ${seg.n}`} />)}
        </div>
        <div className="hd-split-key">
          {split.map((seg) => <span key={seg.key}><i className={`s-${seg.key}`} />{seg.n} {seg.label}</span>)}
          <span className="hd-split-total">{all} in the library</span>
        </div>
      </div>
    </section>
  )
}
