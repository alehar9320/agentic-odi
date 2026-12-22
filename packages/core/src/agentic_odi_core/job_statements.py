"""Massage conversational job input into the Job-to-be-Done format.

A Job-to-be-Done is a stable functional goal a customer is trying to get done,
written as ``[Verb] + [Object] + [Contextual Clarifier]`` — for example,
"Pass on life lessons to children". When a person describes the job in
conversation, their sentence often carries the job inside first-person framing:
"I need to reconcile supplier invoices before the close". Storing that sentence
verbatim as the job name copies the conversation instead of the job.

:func:`massage_job_statement` removes the conversational framing, tidies
punctuation, makes the first letter upper case, and fits the result inside the
stored job-name bounds. It never invents a verb, object, or context: the
semantic rewrite is the assistant's job, guided by
:data:`JOB_STATEMENT_FORMAT` in the prompts. This helper is the deterministic
backstop, so every write path — MCP, CLI, Studio API, and the browser's local
store — stores the job rather than the quote.

The TypeScript twin lives in ``apps/studio/src/lib/jobStatement.ts``. Both sides
read ``packages/core/tests/fixtures/job-statements.json`` so they cannot drift.
"""

from __future__ import annotations

import re

from agentic_odi_core.models import JOB_NAME_MAX_LENGTH

#: The ODI job statement form: a verb, the object it acts on, and when/where/
#: for whom the job is done. One constant, read by the prompts and the docs.
JOB_STATEMENT_FORMAT = "[Verb] + [Object] + [Contextual Clarifier]"

#: The canonical illustration of :data:`JOB_STATEMENT_FORMAT`.
JOB_STATEMENT_EXAMPLE = "Pass on life lessons to children"

_WRAPPING_QUOTES = "\"'\u2018\u2019\u201c\u201d\u00ab\u00bb"
_WHITESPACE = re.compile(r"\s+")
_JOB_NAME_DISALLOWED = re.compile(r"[^A-Za-z0-9 _-]")
_JOB_NAME_DISALLOWED_KEEP_APOSTROPHE = re.compile(r"[^A-Za-z0-9 _'\u2019-]")

#: Conversational lead-ins stripped before the job statement is stored. Each
#: pattern is anchored at the start and removes only framing the speaker added
#: around the job; none of them rewrites the verb or the object. Repeated
#: removal handles stacked framing such as "so, I'm trying to help me ...".
#: ``re.ASCII`` matches JavaScript ``/i`` case-folding so Unicode characters
#: such as ``İ`` behave identically in Python and TypeScript.
#: Keep this list in step with ``apps/studio/src/lib/jobStatement.ts``.
_JOB_FRAME_PATTERNS: tuple[re.Pattern[str], ...] = (
    # Filler openers: "so, ...", "well, ...", "honestly, ..."
    re.compile(
        r"^(?:so|well|basically|honestly|actually)[,:]?\s+",
        re.IGNORECASE | re.ASCII,
    ),
    # "ok, ..." / "okay, ..." or "okay I need to ..." — never strip imperative
    # uses such as "Okay expenses before reimbursement".
    re.compile(
        r"^(?:ok|okay)(?:[,:]\s+|\s+(?=(?:so|well|basically|honestly|actually|please|"
        r"i(?:'m|\u2019m|'d|\u2019d)?|we(?:'re|\u2019re|'d|\u2019d)?|"
        r"they(?:'re|\u2019re|'d|\u2019d)?)\b))",
        re.IGNORECASE | re.ASCII,
    ),
    # "help me (to) ...", "please help me (to) ..."
    re.compile(r"^(?:please\s+)?help\s+me\s+(?:to\s+)?", re.IGNORECASE | re.ASCII),
    # "I'm trying to ...", "we are really looking to ...", "they're hoping to ..."
    re.compile(
        r"^(?:what\s+)?(?:(?:i|we|they)\s+(?:am|are)|i(?:'m|\u2019m)|(?:we|they)(?:'re|\u2019re))\s+"
        r"(?:(?:really|just|mainly|actually|simply|only|currently)\s+)*"
        r"(?:trying|looking|hoping|wanting|needing|attempting)\s+to\s+",
        re.IGNORECASE | re.ASCII,
    ),
    # "my team is trying to ...", "the customer is looking to ..."
    re.compile(
        r"^(?:my|our|their|the)\s+[a-z][a-z -]*?\s+(?:is|are)\s+"
        r"(?:(?:really|just|mainly|actually|simply|only|currently)\s+)*"
        r"(?:trying|looking|hoping|wanting|needing|attempting)\s+to\s+",
        re.IGNORECASE | re.ASCII,
    ),
    # "I want to ...", "we really need to ...", "I'd like to ..."
    re.compile(
        r"^(?:(?:i|we|they)\s+(?:(?:really|just|mainly|actually|simply|only|also)\s+)*"
        r"(?:want|need|have|would\s+like)|(?:i|we|they)(?:'d|\u2019d)\s+"
        r"(?:(?:really|just|simply)\s+)?like)\s+to\s+",
        re.IGNORECASE | re.ASCII,
    ),
    re.compile(r"^(?:i|we)\s+want\s+(?:a|an)\s+way\s+to\s+", re.IGNORECASE | re.ASCII),
    # "customers are trying to ...", "users need to ..."
    re.compile(
        r"^(?:customers?|users?|people)\s+(?:(?:are|is)\s+)?"
        r"(?:(?:really|just|mainly|actually|simply)\s+)*"
        r"(?:trying|wanting|needing|looking|hoping)\s+to\s+",
        re.IGNORECASE | re.ASCII,
    ),
    # "the job is to ...", "our main job to be done is ..."
    re.compile(
        r"^(?:the|our|my)\s+(?:core\s+|main\s+|real\s+)?job(?:\s+to\s+be\s+done)?\s+"
        r"(?:here\s+)?(?:is|would\s+be)\s+(?:to\s+)?",
        re.IGNORECASE | re.ASCII,
    ),
    # An infinitive opener: "to onboard customers"
    re.compile(r"^to\s+", re.IGNORECASE | re.ASCII),
)


def _strip_wrapping_quotes(text: str) -> str:
    """Drop matched quotes the speaker wrapped their sentence in."""
    while len(text) >= 2 and text[0] in _WRAPPING_QUOTES and text[-1] in _WRAPPING_QUOTES:
        text = text[1:-1].strip()
    return text


def _clean_job_text(text: str, *, keep_apostrophes: bool = False) -> str:
    """Tidy one candidate: collapse space, drop end punctuation, keep name chars.

    The stored ``Job.name`` allows only ASCII letters, digits, spaces, hyphens
    and underscores, so other punctuation becomes a word separator rather than
    failing validation after the conversation succeeded.
    """
    disallowed = _JOB_NAME_DISALLOWED_KEEP_APOSTROPHE if keep_apostrophes else _JOB_NAME_DISALLOWED
    text = _WHITESPACE.sub(" ", text).strip().rstrip(".!?")
    text = disallowed.sub(" ", text)
    return _WHITESPACE.sub(" ", text).strip()


def _strip_frames(text: str) -> str:
    """Strip stacked conversational framing prefixes until no pattern matches."""
    candidate = text
    while True:
        previous = candidate
        for pattern in _JOB_FRAME_PATTERNS:
            candidate = pattern.sub("", candidate, count=1)
        if candidate == previous:
            break
    return candidate


def _capitalise_first(text: str) -> str:
    return text[:1].upper() + text[1:] if text else text


def _fit_job_name(text: str) -> str:
    """Shorten to the stored name bound at a word boundary when possible."""
    if len(text) <= JOB_NAME_MAX_LENGTH:
        return text
    cut = text[:JOB_NAME_MAX_LENGTH]
    if " " in cut:
        cut = cut.rsplit(" ", 1)[0]
    return cut.rstrip(" -")


def massage_job_statement(raw: str) -> str:
    """Rewrite conversational job input into a stored Job-to-be-Done name.

    Removes first-person and filler framing, punctuation, and mixed case from
    the opener; it does not invent a verb, object, or context. Input that is
    already a clean job statement is returned unchanged, so calling this twice
    gives the same result as calling it once.
    """
    text = _strip_wrapping_quotes(raw.strip())
    text = _WHITESPACE.sub(" ", text)
    original = _clean_job_text(text)
    if not original:
        return ""

    # Strip framing on raw text first (preserving commas/apostrophes for rules
    # like "Okay, reconcile..." and "I'm trying to..."), then clean punctuation
    # (first keeping apostrophes so "(I'm trying to ...)" and "Please, help me
    # ..." still match, then full cleanup) until fixed point so repeated calls
    # never change the returned name.
    candidate = _strip_frames(text.rstrip(".!?"))
    candidate = _strip_frames(_clean_job_text(candidate, keep_apostrophes=True))
    candidate = _clean_job_text(candidate)
    while candidate:
        next_candidate = _clean_job_text(_strip_frames(candidate))
        if next_candidate == candidate:
            break
        candidate = next_candidate

    # A message that was only framing ("I want to") keeps what the person said
    # rather than collapsing to nothing and failing with a blank-name error.
    chosen = candidate or original
    return _fit_job_name(_capitalise_first(chosen))
