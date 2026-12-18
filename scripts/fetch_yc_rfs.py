#!/usr/bin/env python3
"""Store Y Combinator's Requests for Startups as a versioned snapshot.

Studio reads the committed JSON at build time, so the app never calls
ycombinator.com while it runs. A maintainer refreshes the snapshot on demand:

    python3 scripts/fetch_yc_rfs.py            # fetch and rewrite the snapshot
    python3 scripts/fetch_yc_rfs.py --check    # validate the committed snapshot
    python3 scripts/fetch_yc_rfs.py --from-file page.html --out /tmp/rfs.json

Stdlib only: the snapshot is data, not a runtime dependency.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.request import Request, urlopen

SOURCE_URL = "https://www.ycombinator.com/rfs"
SCHEMA_VERSION = 1
SNAPSHOT_PATH = (
    Path(__file__).resolve().parent.parent
    / "apps"
    / "studio"
    / "src"
    / "data"
    / "yc-rfs.snapshot.json"
)

_SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
_WAYBACK_PREFIX = re.compile(r"^https?://web\.archive\.org/web/\d+/")

# HTMLParser never emits an end tag for these, so they must not be pushed onto
# the depth stack: doing so would shift every later depth comparison.
_VOID_ELEMENTS = frozenset(
    {
        "area",
        "base",
        "br",
        "col",
        "embed",
        "hr",
        "img",
        "input",
        "link",
        "meta",
        "param",
        "source",
        "track",
        "wbr",
    }
)


def _clean(text: str) -> str:
    """Collapse source whitespace while keeping paragraph breaks."""
    paragraphs = []
    for block in re.split(r"\n\s*\n", text):
        line = " ".join(block.split())
        if line:
            paragraphs.append(line)
    return "\n\n".join(paragraphs)


def _canonical_url(url: str) -> str:
    """Drop an archive prefix so the snapshot names the live source."""
    return _WAYBACK_PREFIX.sub("", url)


class RfsParser(HTMLParser):
    """Read the batch, title, author, and description of each RFS entry.

    The page marks each entry with ``<div id="<slug>">``, an ``<h3>`` title, a
    ``By <a href=".../people/...">`` author, and a ``whitespace-pre-wrap``
    description. Text nodes are concatenated, so the page's ``<!-- -->``
    separators inside a name do not split it.
    """

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.batch = ""
        self.items: list[dict[str, str]] = []
        self._item: dict[str, str] | None = None
        self._capture: str | None = None
        self._capture_depth = 0
        self._buffer: list[str] = []
        self._stack: list[str] = []
        self._pending_slug: str | None = None
        self._pending_depth = 0
        self._item_depth = 0

    def handle_starttag(self, tag: str, attrs) -> None:
        if tag in _VOID_ELEMENTS:
            # A line break inside a description stays a break, not a join.
            if tag == "br" and self._capture is not None:
                self._buffer.append("\n")
            return

        attributes = dict(attrs)
        self._stack.append(tag)
        depth = len(self._stack)
        classes = (attributes.get("class") or "").split()

        if self._pending_slug is not None:
            slug, depth_of_id = self._pending_slug, self._pending_depth
            self._pending_slug = None
            if tag == "div" and "py-10" in classes:
                self._finish_item()
                self._item_depth = depth_of_id
                self._item = {
                    "slug": slug,
                    "title": "",
                    "author": "",
                    "author_url": "",
                    "description": "",
                }
                return

        if tag == "div":
            if (
                self._item is not None
                and "whitespace-pre-wrap" in classes
                and not self._item["description"]
            ):
                self._start("description", depth)
                return
            slug = attributes.get("id") or ""
            # An id alone is not an entry; the entry's wrapper carries py-10.
            # Siblings sit at the same depth, so a nested id cannot start one.
            if _SLUG.fullmatch(slug) and (self._item is None or depth == self._item_depth):
                self._pending_slug = slug
                self._pending_depth = depth
            return

        if self._item is None:
            if tag == "h2" and "Source_Serif_4" in (attributes.get("class") or ""):
                self._start("batch", depth)
            return

        if tag == "h3" and not self._item["title"]:
            self._start("title", depth)
        elif (
            tag == "a"
            and self._capture is None
            and not self._item["author"]
            and not self._item["description"]
            and "/people/" in (attributes.get("href") or "")
        ):
            # Only the byline link names the author: a /people/ link inside the
            # description text would otherwise replace it and eat the prose.
            self._item["author_url"] = _canonical_url(attributes["href"])
            self._start("author", depth)

    def handle_startendtag(self, tag: str, attrs) -> None:
        self.handle_starttag(tag, attrs)
        if tag in _VOID_ELEMENTS:
            return
        self.handle_endtag(tag)

    def handle_endtag(self, tag: str) -> None:
        if self._capture is not None and len(self._stack) == self._capture_depth:
            self._flush()
        if self._stack:
            self._stack.pop()

    def handle_data(self, data: str) -> None:
        if self._capture is not None:
            self._buffer.append(data)

    def close(self) -> None:
        super().close()
        self._finish_item()

    def _start(self, kind: str, depth: int) -> None:
        self._capture = kind
        self._capture_depth = depth
        self._buffer = []

    def _flush(self) -> None:
        text = _clean("".join(self._buffer))
        if self._capture == "batch":
            self.batch = text
        elif self._item is not None:
            self._item[self._capture] = text
        self._capture = None
        self._buffer = []

    def _finish_item(self) -> None:
        item = self._item
        if item is not None and (item["title"] or item["description"]):
            self.items.append(item)
        self._item = None


def parse_page(html: str) -> tuple[str, list[dict[str, str]]]:
    parser = RfsParser()
    parser.feed(html)
    parser.close()
    items = sorted(parser.items, key=lambda item: item["slug"])
    return parser.batch, items


def build_snapshot(html: str, *, source_url: str = SOURCE_URL) -> dict:
    batch, items = parse_page(html)
    if not batch:
        raise ValueError("no batch heading found; the page markup may have changed")
    if not items:
        raise ValueError("no RFS entries found; the page markup may have changed")
    snapshot = {
        "schema_version": SCHEMA_VERSION,
        "source_url": source_url,
        "batch": batch,
        "fetched_at": datetime.now(timezone.utc).isoformat(),
        "items": items,
    }
    # Validate before anyone can write: a partial parse must fail loudly, never
    # replace the committed snapshot with entries the catalog cannot use.
    problems = validate_snapshot(snapshot)
    if problems:
        raise ValueError("parsed snapshot is not valid: " + "; ".join(problems))
    return snapshot


def validate_snapshot(data: object) -> list[str]:
    """Return the reasons ``data`` is not a usable snapshot. Empty means valid."""
    problems: list[str] = []
    if not isinstance(data, dict):
        return ["snapshot must be a JSON object"]

    for key in ("source_url", "batch", "fetched_at"):
        if not isinstance(data.get(key), str) or not data[key].strip():
            problems.append(f"{key} must be a non-empty string")
    if data.get("schema_version") != SCHEMA_VERSION:
        problems.append(f"schema_version must be {SCHEMA_VERSION}")

    fetched_at = data.get("fetched_at")
    if isinstance(fetched_at, str) and fetched_at.strip():
        try:
            datetime.fromisoformat(fetched_at)
        except ValueError:
            problems.append("fetched_at must be an ISO-8601 timestamp")

    items = data.get("items")
    if not isinstance(items, list) or not items:
        problems.append("items must be a non-empty list")
        return problems

    seen: set[str] = set()
    for index, item in enumerate(items):
        if not isinstance(item, dict):
            problems.append(f"items[{index}] must be an object")
            continue
        for key in ("slug", "title", "author", "description"):
            value = item.get(key)
            if not isinstance(value, str) or not value.strip():
                problems.append(f"items[{index}].{key} must be a non-empty string")
        slug = item.get("slug")
        if isinstance(slug, str):
            if not _SLUG.fullmatch(slug):
                problems.append(f"items[{index}].slug is not a slug: {slug!r}")
            if slug in seen:
                problems.append(f"duplicate slug: {slug}")
            seen.add(slug)
    return problems


def fetch_html(url: str, timeout: float) -> str:
    request = Request(
        url,
        headers={
            "User-Agent": ("agentic-odi-rfs-fetcher/1 (+https://github.com/alehar9320/agentic-odi)")
        },
    )
    with urlopen(request, timeout=timeout) as response:  # noqa: S310 - fixed https source
        return response.read().decode("utf-8", errors="replace")


def write_snapshot(path: Path, snapshot: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(snapshot, indent=2, sort_keys=True, ensure_ascii=False)
    path.write_text(text + "\n", encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--from-file", type=Path, help="read HTML from a file instead of the network"
    )
    parser.add_argument("--out", type=Path, default=SNAPSHOT_PATH, help="snapshot path to write")
    parser.add_argument("--source-url", default=SOURCE_URL, help="source recorded in the snapshot")
    parser.add_argument("--timeout", type=float, default=30.0, help="network timeout in seconds")
    parser.add_argument("--check", action="store_true", help="validate --out and write nothing")
    args = parser.parse_args(argv)

    if args.check:
        try:
            data = json.loads(args.out.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as error:
            print(f"{args.out}: {error}", file=sys.stderr)
            return 1
        problems = validate_snapshot(data)
        if problems:
            for problem in problems:
                print(f"{args.out}: {problem}", file=sys.stderr)
            return 1
        print(f"{args.out}: valid ({len(data['items'])} items, batch {data['batch']})")
        return 0

    try:
        if args.from_file is not None:
            html = args.from_file.read_text(encoding="utf-8", errors="replace")
        else:
            html = fetch_html(args.source_url, args.timeout)
        snapshot = build_snapshot(html, source_url=args.source_url)
    except (OSError, ValueError) as error:
        print(f"fetch failed: {error}", file=sys.stderr)
        return 1

    write_snapshot(args.out, snapshot)
    print(f"wrote {args.out} ({len(snapshot['items'])} items, batch {snapshot['batch']})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
