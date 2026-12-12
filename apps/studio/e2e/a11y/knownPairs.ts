import type { KnownPair } from "../../src/test/contrast";

/**
 * The pairs the contrast gate already knows about (issue #543, parent #331).
 *
 * These are the failures the browser walker finds today. They are token-level
 * problems, and every entry names the issue that owns the fix. #542 ("Measure
 * every token pair, then fix the tokens that fail AA") landed the token
 * corrections for the pairs it owned, so those entries are gone. The landscape
 * redesign then removed the opportunity matrix's own axis-label pairs (#335)
 * from the walker findings, so the list is currently empty.
 *
 * This is a ratchet, not a licence:
 *
 *   - An unlisted pair fails the build immediately, with its selector, both
 *     colours, and its ratio.
 *   - `staleKnownPairs` fails the build when an entry here stops failing — for
 *     example the moment a token is corrected — so the list can only shrink.
 *   - Every entry names the issue that owns the fix, so the debt is visible.
 *
 * A pair is keyed by theme, the two colours, and the threshold — not by screen
 * — because one token pair usually appears on several screens.
 */
export const KNOWN_PAIRS: KnownPair[] = [];
