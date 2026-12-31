import { useMediaQuery } from "./useMediaQuery";

/** The one media query every JS-driven animation is gated on. */
export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/**
 * Whether motion should be reduced right now, read outside React.
 *
 * For the imperative edge — a class toggle in an effect — where a hook cannot
 * be called. Anything rendering goes through the hook so one subscription
 * serves the whole page.
 */
export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(REDUCED_MOTION_QUERY).matches
  );
}

/**
 * Whether the person asked the OS for less motion.
 *
 * CSS honours the preference through the token layer, but motion driven from
 * JavaScript — scroll-to-message, scroll-into-view — cannot read a CSS token,
 * so it asks here instead. A `change` listener means toggling the OS setting
 * takes effect immediately, without a reload.
 */
export function useReducedMotion(): boolean {
  return useMediaQuery(REDUCED_MOTION_QUERY);
}
