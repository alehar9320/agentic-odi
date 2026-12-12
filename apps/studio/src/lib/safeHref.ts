/**
 * The one href safety policy for stored, externally-supplied URLs.
 *
 * Only `http://`, `https://`, and `mailto:` links render as anchors.
 * Everything else — `javascript:`, `data:`, `vbscript:`, `file:`, and any
 * other scheme (including legitimate-but-not-navigable URIs like
 * `resource://`) — must render as plain text. This is the policy chat
 * markdown always enforced; connector-supplied evidence URLs and
 * marketplace docs URLs flow through the same guard so a third-party
 * record can never turn a routine click into script execution.
 */
const SAFE_HREF = /^(https?:\/\/|mailto:)/i;
const UNSAFE_HREF = /^(javascript:|data:|vbscript:|file:)/i;

export function isSafeHref(href: string | null | undefined): boolean {
  return (
    typeof href === "string" &&
    href.length > 0 &&
    SAFE_HREF.test(href) &&
    !UNSAFE_HREF.test(href)
  );
}
