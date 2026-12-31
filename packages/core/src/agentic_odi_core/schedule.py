"""Parsing and next-run computation for scheduled work."""

import re
from datetime import datetime, timedelta, timezone

_CRON_ALIASES = {
    "@yearly": "0 0 1 1 *",
    "@annually": "0 0 1 1 *",
    "@monthly": "0 0 1 * *",
    "@weekly": "0 0 * * 0",
    "@daily": "0 0 * * *",
    "@midnight": "0 0 * * *",
    "@hourly": "0 * * * *",
}

_RELATIVE_UNITS = {
    "s": "seconds",
    "m": "minutes",
    "h": "hours",
    "d": "days",
    "w": "weeks",
}


def _parse_field(field: str, lo: int, hi: int) -> set[int]:
    values: set[int] = set()
    for part in field.split(","):
        part = part.strip()
        if not part:
            raise ValueError("empty cron field")
        step = 1
        has_step = "/" in part
        if has_step:
            base, step_s = part.split("/", 1)
            step = int(step_s)
            if step <= 0:
                raise ValueError("invalid step")
        else:
            base = part
        if base == "*":
            start, end = lo, hi
        elif "-" in base:
            a, b = base.split("-", 1)
            start, end = int(a), int(b)
        else:
            # Standard cron: N/step strides from N to the field maximum.
            start = int(base)
            end = hi if has_step else start
        if start < lo or end > hi or start > end:
            raise ValueError("cron field out of range")
        for v in range(start, end + 1, step):
            values.add(v)
    if not values:
        raise ValueError("empty cron field")
    return values


def _parse_cron(
    expr: str,
) -> tuple[set[int], set[int], set[int], set[int], set[int], bool, bool]:
    fields = expr.split()
    if len(fields) != 5:
        raise ValueError("cron expression must have 5 fields")
    minute = _parse_field(fields[0], 0, 59)
    hour = _parse_field(fields[1], 0, 23)
    dom = _parse_field(fields[2], 1, 31)
    month = _parse_field(fields[3], 1, 12)
    dow = _parse_field(fields[4], 0, 6)
    # Vixie cron sets DOM_STAR/DOW_STAR from the field's first character, so
    # ``*/2`` is a star field even though it selects only some days.
    dom_star = fields[2].startswith("*")
    dow_star = fields[4].startswith("*")
    return minute, hour, dom, month, dow, dom_star, dow_star


def _day_matches(day: datetime, parsed) -> bool:
    """Month + day-rule match for one calendar day.

    Vixie cron ORs the day fields when neither starts with ``*``; if either
    starts with ``*`` (including ``*/2``), it ANDs them. A bare ``*`` matches
    every value, so only the other field restricts that AND.
    """
    _minute, _hour, dom, month, dow, dom_star, dow_star = parsed
    if day.month not in month:
        return False
    # python weekday: Monday=0..Sunday=6; cron dow: Sunday=0
    cron_dow = (day.weekday() + 1) % 7
    dom_match = day.day in dom
    dow_match = cron_dow in dow
    if dom_star or dow_star:
        return dom_match and dow_match
    return dom_match or dow_match


def _parse_relative(expr: str) -> timedelta:
    # +1h, +30m, +1d, +2w, +45s, +1h30m
    body = expr[1:]
    total = timedelta()
    i = 0
    num = ""
    while i < len(body):
        ch = body[i]
        if ch.isdigit():
            num += ch
            i += 1
            continue
        if ch in _RELATIVE_UNITS and num:
            n = int(num)
            if ch == "s":
                total += timedelta(seconds=n)
            elif ch == "m":
                total += timedelta(minutes=n)
            elif ch == "h":
                total += timedelta(hours=n)
            elif ch == "d":
                total += timedelta(days=n)
            elif ch == "w":
                total += timedelta(weeks=n)
            num = ""
            i += 1
            continue
        raise ValueError("invalid relative schedule expression")
    if num:
        raise ValueError("invalid relative schedule expression")
    if total == timedelta():
        raise ValueError("invalid relative schedule expression")
    return total


_BASIC_ISO = re.compile(r"^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(.*))?$")
_HOUR_ONLY_OFFSET = re.compile(r"([+-]\d{2})$")


def _normalize_iso(text: str) -> str:
    """Expand the ISO forms ``fromisoformat`` only accepts from Python 3.11.

    The Studio port normalizes the same shapes, so whether a schedule is a valid
    one-shot must not depend on the interpreter running the sidecar.
    """
    basic = _BASIC_ISO.match(text)
    if basic:
        year, month, day, hour, minute, second, rest = basic.groups()
        text = (
            f"{year}-{month}-{day}T{hour}:{minute}:{second}{rest or ''}"
            if hour
            else f"{year}-{month}-{day}"
        )
    if "T" in text or " " in text:
        return _HOUR_ONLY_OFFSET.sub(r"\1:00", text)
    return text


def _looks_like_iso(expr: str) -> bool:
    """True for strings shaped like a date/timestamp attempt, never cron."""
    if "T" in expr:
        return True
    return (
        len(expr) >= 10
        and expr[:4].isdigit()
        and expr[4:5] == "-"
        and expr[5:7].isdigit()
        and expr[7:8] == "-"
        and expr[8:10].isdigit()
    )


def compute_next_run(expression: str, now: datetime | None = None) -> datetime:
    if now is None:
        now = datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    expr = expression.strip()
    if expr in _CRON_ALIASES:
        expr = _CRON_ALIASES[expr]
    if expr.startswith("+"):
        try:
            return now + _parse_relative(expr)
        except OverflowError as exc:
            raise ValueError(f"relative schedule expression out of range: {expression!r}") from exc
    # ISO timestamp: probe first, verdict second. Only a parse failure may
    # fall through to cron; a parsed timestamp decides here, so a past time
    # raises its own error instead of being swallowed into a cron complaint.
    try:
        dt = datetime.fromisoformat(_normalize_iso(expr.replace("Z", "+00:00")))
    except ValueError:
        dt = None
    if dt is not None:
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        if dt <= now:
            raise ValueError("schedule time is in the past")
        return dt.astimezone(timezone.utc)
    if _looks_like_iso(expr):
        raise ValueError(f"invalid ISO-8601 timestamp: {expr!r}")
    # cron: step by day over a multi-year horizon (Feb-29 recurs every four
    # years, eight across a non-leap century year), then take the earliest
    # hour/minute inside the first matching day.
    parsed = _parse_cron(expr)
    minute, hour = parsed[0], parsed[1]
    start = now.astimezone(timezone.utc).replace(second=0, microsecond=0) + timedelta(minutes=1)
    first_day = start.date()
    for offset in range(366 * 9 + 1):
        day = first_day + timedelta(days=offset)
        probe = datetime(day.year, day.month, day.day, tzinfo=timezone.utc)
        if not _day_matches(probe, parsed):
            continue
        for h in sorted(hour):
            for m in sorted(minute):
                candidate = probe.replace(hour=h, minute=m)
                if candidate >= start:
                    return candidate.astimezone(timezone.utc)
    raise ValueError("no upcoming run for schedule expression")


def validate_schedule_expression(expression: str) -> None:
    compute_next_run(expression)


MAX_RETRY_ATTEMPTS = 3
MAX_RETRY_DELAY_MINUTES = 30


def retry_delay_minutes(attempts: int) -> int:
    """Backoff for a run that just failed, capped so a flaky run never waits forever.

    ``attempts`` is the number of consecutive failures so far, so the first
    failure (``attempts == 1``) waits two minutes, the second four, and every
    failure after the cap waits ``MAX_RETRY_DELAY_MINUTES``.
    """
    return min(2**attempts, MAX_RETRY_DELAY_MINUTES)


def is_due(expression: str, last_run: datetime | None = None, now: datetime | None = None) -> bool:
    if now is None:
        now = datetime.now(timezone.utc)
    try:
        nxt = compute_next_run(expression, now=last_run or (now - timedelta(seconds=1)))
    except ValueError:
        return False
    return nxt <= now
