/**
 * The one number-clamping helper for the Studio UI.
 *
 * Lives outside `primitives.tsx` so exporting it does not trip the
 * react-refresh rule (component files may only export components).
 * Truncating/rounding variants are different operations and stay with
 * their owners (`clampStep`, `clampScore`).
 */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
