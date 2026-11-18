// iPad detection. iPadOS 13+ Safari reports itself as desktop Mac ("MacIntel"),
// so the touch-point check is what tells an iPad apart from a real Mac.
// Everything iPad-specific in the app keys off this flag (or the matching
// `data-device="ipad"` attribute on <html>), so desktop and Electron never change.
export const IS_IPAD =
  typeof navigator !== 'undefined' &&
  (/iPad/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))
