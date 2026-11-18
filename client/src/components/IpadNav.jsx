// Touch navigation for iPad only. On desktop the same moves are keyboard
// shortcuts (Esc = back, l = Library); without a keyboard there was no way out
// of the Reader. App.jsx renders this only when IS_IPAD is true.
export default function IpadNav({ page, onBack, onHome, onLibrary }) {
  const isHome = page === 'home'
  return (
    <nav className="ipad-nav" aria-label="Navigation">
      {!isHome && (
        <button type="button" className="ipad-nav-btn" onClick={onBack} aria-label="Back">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
          <span>Back</span>
        </button>
      )}
      {!isHome && (
        <button type="button" className="ipad-nav-btn" onClick={onHome} aria-label="Home">
          <span>Home</span>
        </button>
      )}
      {page !== 'search' && (
        <button type="button" className="ipad-nav-btn" onClick={onLibrary} aria-label="Library">
          <span>Library</span>
        </button>
      )}
    </nav>
  )
}
