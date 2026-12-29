#!/usr/bin/env python3
"""Refresh the committed YC Requests for Startups snapshot.

The Studio never fetches ycombinator.com at runtime. A maintainer runs this
script on demand, commits the JSON it writes, and the typed catalog in
``apps/studio/src/lib/starterReferences.ts`` reads that snapshot.

Stdlib only: ``urllib.request``, ``html.parser``, ``json``, ``argparse``,
``datetime``, ``pathlib``.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path

RFS_URL = "https://www.ycombinator.com/rfs"
DEFAULT_OUT = Path("apps/studio/src/data/yc-rfs.snapshot.json")
USER_AGENT = "agentic-odi-rfs-refresh/1.0 (+https://github.com/alehar9320/agentic-odi)"

AUTHOR_CLASS = "font-sans font-light text-[#16140f]"
DESCRIPTION_CLASS = "whitespace-pre-wrap"


def _clean(value: str) -> str:
    return re.sub(r"\s+", " ", value).strip()


class RfsParser(HTMLParser):
    """Read the batch, title, author, and description of every RFS entry."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.batch: str | None = None
        self.items: list[dict[str, str]] = []
        self._stack: list[str] = []
        self._current: dict[str, str] | None = None
        self._entry_depth = 0
        self._in_batch = False
        self._batch_depth = 0
        self._in_title = False
        self._title_depth = 0
        self._in_author = False
        self._author_depth = 0
        self._in_description = False
        self._description_depth = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attributes = dict(attrs)
        self._stack.append(tag)
        depth = len(self._stack)

        if tag == "h2" and self.batch is None and not self._in_batch:
            self._in_batch = True
            self._batch_depth = depth
            return

        entry_id = attributes.get("id")
        if tag == "div" and entry_id and "/" not in entry_id:
            self._finish_entry()
            self._current = {"slug": entry_id, "title": "", "author": "", "description": ""}
            self._entry_depth = depth
            return

        if self._current is None:
            return

        if self._in_title and tag != "h3":
            self._in_title = False

        if tag == "h3" and not self._current["title"] and not self._in_title:
            self._in_title = True
            self._title_depth = depth
        elif (
            tag == "span"
            and not self._in_author
            and AUTHOR_CLASS in (attributes.get("class") or "")
        ):
            self._in_author = True
            self._author_depth = depth
        elif (
            tag == "div"
            and not self._in_description
            and DESCRIPTION_CLASS in (attributes.get("class") or "")
        ):
            self._in_description = True
            self._description_depth = depth

    def handle_endtag(self, tag: str) -> None:
        depth = len(self._stack)
        if self._in_batch and tag == "h2" and depth == self._batch_depth:
            self._in_batch = False
        if self._in_title and tag == "h3" and depth == self._title_depth:
            self._in_title = False
        if self._in_author and tag == "span" and depth == self._author_depth:
            self._in_author = False
        if self._in_description and tag == "div" and depth == self._description_depth:
            self._in_description = False
        if self._current is not None and tag == "div" and depth == self._entry_depth:
            self._finish_entry()
        if self._stack:
            self._stack.pop()

    def handle_data(self, data: str) -> None:
        if self._in_batch:
            self.batch = _clean((self.batch or "") + " " + data)
        if self._current is None:
            return
        if self._in_title:
            self._current["title"] = _clean(self._current["title"] + " " + data)
        elif self._in_author:
            self._current["author"] = _clean(self._current["author"] + " " + data)
        elif self._in_description:
            self._current["description"] = _clean(self._current["description"] + " " + data)

    def _finish_entry(self) -> None:
        entry = self._current
        self._current = None
        if entry is None:
            return
        entry["author"] = re.sub(r"^By\s+", "", entry["author"]).strip()
        if entry["slug"] and entry["title"]:
            self.items.append(entry)


def parse(html: str) -> tuple[str | None, list[dict[str, str]]]:
    parser = RfsParser()
    parser.feed(html)
    parser.close()
    return parser.batch, parser.items


def build_snapshot(
    html: str, fetched_at: str | None = None
) -> dict[str, str | list[dict[str, str]]]:
    batch, items = parse(html)
    if not batch:
        raise ValueError("no batch heading found in the RFS page")
    if not items:
        raise ValueError("no RFS entries found in the RFS page")
    return {
        "source_url": RFS_URL,
        "batch": batch,
        "fetched_at": fetched_at or datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "items": sorted(items, key=lambda item: item["slug"]),
    }


def validate(snapshot: object) -> list[str]:
    errors: list[str] = []
    if not isinstance(snapshot, dict):
        return ["snapshot must be a JSON object"]
    for key in ("source_url", "batch", "fetched_at", "items"):
        if not snapshot.get(key):
            errors.append(f"missing or empty {key!r}")
    items = snapshot.get("items")
    if not isinstance(items, list) or not items:
        return errors + ["'items' must be a non-empty list"]
    slugs: list[str] = []
    for index, item in enumerate(items):
        if not isinstance(item, dict):
            errors.append(f"items[{index}] must be an object")
            continue
        for key in ("slug", "title", "author", "description"):
            if not isinstance(item.get(key), str) or not item[key].strip():
                errors.append(f"items[{index}].{key} must be a non-empty string")
        slugs.append(str(item.get("slug", "")))
    if slugs != sorted(slugs):
        errors.append("items must be sorted by slug")
    return errors


def read_html(from_file: str | None) -> str:
    if from_file:
        return Path(from_file).read_text(encoding="utf-8")
    if urllib.parse.urlsplit(RFS_URL).scheme != "https":
        raise ValueError(f"refusing a non-https URL: {RFS_URL}")
    request = urllib.request.Request(RFS_URL, headers={"User-Agent": USER_AGENT})
    # Fixed https URL (RFS_URL); scheme is verified immediately above.
    with urllib.request.urlopen(request, timeout=30) as response:  # noqa: S310  # nosec B310
        return response.read().decode("utf-8")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--from-file", help="read saved RFS HTML instead of fetching the live page")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT, help="snapshot output path")
    parser.add_argument("--check", action="store_true", help="validate the committed snapshot only")
    args = parser.parse_args(argv)

    if args.check:
        try:
            snapshot = json.loads(args.out.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            print(f"{args.out}: {exc}", file=sys.stderr)
            return 1
        errors = validate(snapshot)
        if errors:
            for error in errors:
                print(f"{args.out}: {error}", file=sys.stderr)
            return 1
        print(f"{args.out}: ok ({len(snapshot['items'])} items)")
        return 0

    try:
        snapshot = build_snapshot(read_html(args.from_file))
    except (OSError, ValueError) as exc:
        print(f"failed to build snapshot: {exc}", file=sys.stderr)
        return 1
    errors = validate(snapshot)
    if errors:
        for error in errors:
            print(error, file=sys.stderr)
        return 1
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(snapshot, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {args.out} ({len(snapshot['items'])} items, batch {snapshot['batch']})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
