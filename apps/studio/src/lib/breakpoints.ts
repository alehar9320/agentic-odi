/**
 * The Studio's breakpoint contract (#578).
 *
 * Three named widths, documented in the stylesheet header and used here for
 * the shell's mobile variant. Components must not invent their own layout
 * width: adding a breakpoint means editing this object and the stylesheet
 * contract comment together.
 */
export const BREAKPOINTS = {
  /** The drawer becomes a sheet; primary destinations move to the bottom bar. */
  shellMobile: 1023,
  /** Single-column composer and full-width transcript. */
  compact: 640,
  /** Small-phone safety: no horizontal overflow. */
  smallPhone: 390,
} as const;

export const SHELL_MOBILE_QUERY = `(max-width: ${BREAKPOINTS.shellMobile}px)`;
