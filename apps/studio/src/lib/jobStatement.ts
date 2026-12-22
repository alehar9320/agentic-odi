/**
 * Massage conversational job input into the Job-to-be-Done format.
 *
 * The type-safe twin of `packages/core/src/agentic_odi_core/job_statements.py`.
 * A Job-to-be-Done is `[Verb] + [Object] + [Contextual Clarifier]` — "Pass on
 * life lessons to children". When a person describes the job in conversation,
 * their sentence carries first-person framing; storing it verbatim copies the
 * conversation instead of the job.
 *
 * This helper removes that framing, tidies punctuation, capitalises the opener,
 * and fits the stored job-name bounds. It never invents a verb, object, or
 * context. Both this module and the Python one read
 * `packages/core/tests/fixtures/job-statements.json`, so the two cannot drift.
 */

/** The ODI job statement form: verb, object, and when/where/for whom. */
export const JOB_STATEMENT_FORMAT = "[Verb] + [Object] + [Contextual Clarifier]";

/** The canonical illustration of {@link JOB_STATEMENT_FORMAT}. */
export const JOB_STATEMENT_EXAMPLE = "Pass on life lessons to children";

/** Mirrors `JOB_NAME_MAX_LENGTH` in `packages/core/.../models.py`. */
export const JOB_NAME_MAX_LENGTH = 64;

const WRAPPING_QUOTES = "\"'‘’“”«»";
const DISALLOWED = /[^A-Za-z0-9 _-]/g;
const DISALLOWED_KEEP_APOSTROPHE = /[^A-Za-z0-9 _'\u2019-]/g;
const WHITESPACE = /\s+/g;

/**
 * Conversational lead-ins stripped before the job statement is stored. Keep in
 * step with `_JOB_FRAME_PATTERNS` in the Python module.
 */
const FRAME_PATTERNS: RegExp[] = [
  /^(?:so|well|basically|honestly|actually)[,:]?\s+/i,
  /^(?:ok|okay)(?:[,:]\s+|\s+(?=(?:so|well|basically|honestly|actually|please|i(?:'m|\u2019m|'d|\u2019d)?|we(?:'re|\u2019re|'d|\u2019d)?|they(?:'re|\u2019re|'d|\u2019d)?)\b))/i,
  /^(?:please\s+)?help\s+me\s+(?:to\s+)?/i,
  /^(?:what\s+)?(?:(?:i|we|they)\s+(?:am|are)|i(?:'m|’m)|(?:we|they)(?:'re|’re))\s+(?:(?:really|just|mainly|actually|simply|only|currently)\s+)*(?:trying|looking|hoping|wanting|needing|attempting)\s+to\s+/i,
  /^(?:my|our|their|the)\s+[a-z][a-z -]*?\s+(?:is|are)\s+(?:(?:really|just|mainly|actually|simply|only|currently)\s+)*(?:trying|looking|hoping|wanting|needing|attempting)\s+to\s+/i,
  /^(?:(?:i|we|they)\s+(?:(?:really|just|mainly|actually|simply|only|also)\s+)*(?:want|need|have|would\s+like)|(?:i|we|they)(?:'d|’d)\s+(?:(?:really|just|simply)\s+)?like)\s+to\s+/i,
  /^(?:i|we)\s+want\s+(?:a|an)\s+way\s+to\s+/i,
  /^(?:customers?|users?|people)\s+(?:(?:are|is)\s+)?(?:(?:really|just|mainly|actually|simply)\s+)*(?:trying|wanting|needing|looking|hoping)\s+to\s+/i,
  /^(?:the|our|my)\s+(?:core\s+|main\s+|real\s+)?job(?:\s+to\s+be\s+done)?\s+(?:here\s+)?(?:is|would\s+be)\s+(?:to\s+)?/i,
  /^to\s+/i,
];

function stripWrappingQuotes(text: string): string {
  let result = text;
  while (
    result.length >= 2 &&
    WRAPPING_QUOTES.includes(result[0]) &&
    WRAPPING_QUOTES.includes(result[result.length - 1])
  ) {
    result = result.slice(1, -1).trim();
  }
  return result;
}

function cleanJobText(text: string, keepApostrophes = false): string {
  const disallowed = keepApostrophes ? DISALLOWED_KEEP_APOSTROPHE : DISALLOWED;
  return text
    .replace(WHITESPACE, " ")
    .trim()
    .replace(/[.!?]+$/, "")
    .replace(disallowed, " ")
    .replace(WHITESPACE, " ")
    .trim();
}

function stripFrames(text: string): string {
  let candidate = text;
  for (;;) {
    const previous = candidate;
    for (const pattern of FRAME_PATTERNS) {
      candidate = candidate.replace(pattern, "");
    }
    if (candidate === previous) {
      break;
    }
  }
  return candidate;
}

function capitaliseFirst(text: string): string {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

function fitJobName(text: string): string {
  if (text.length <= JOB_NAME_MAX_LENGTH) {
    return text;
  }
  let cut = text.slice(0, JOB_NAME_MAX_LENGTH);
  const lastSpace = cut.lastIndexOf(" ");
  if (lastSpace !== -1) {
    cut = cut.slice(0, lastSpace);
  }
  return cut.replace(/[ -]+$/, "");
}

/**
 * Rewrite conversational job input into a stored Job-to-be-Done name.
 *
 * Already-clean statements pass through unchanged, so the function is
 * idempotent. A message that was only framing ("I want to") keeps the cleaned
 * original instead of collapsing to an empty name.
 */
export function toJobStatement(raw: string): string {
  const text = stripWrappingQuotes(raw.trim()).replace(WHITESPACE, " ");
  const original = cleanJobText(text);
  if (!original) {
    return "";
  }

  let candidate = stripFrames(text.replace(/[.!?]+$/, ""));
  candidate = stripFrames(cleanJobText(candidate, true));
  candidate = cleanJobText(candidate);
  while (candidate) {
    const nextCandidate = cleanJobText(stripFrames(candidate));
    if (nextCandidate === candidate) {
      break;
    }
    candidate = nextCandidate;
  }

  const chosen = candidate || original;
  return fitJobName(capitaliseFirst(chosen));
}
