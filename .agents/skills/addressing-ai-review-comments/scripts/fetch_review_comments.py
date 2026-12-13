"""Fetch and deterministically compact inline PR review comments (0 LLM tokens).

Strips HTML badges, comments, and embedded AI prompt blocks from bot review
comments so planning agents receive only concise findings and locations.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

_HTML_COMMENT_RE = re.compile(r"<!--.*?-->", re.DOTALL)
_DETAILS_BLOCK_RE = re.compile(r"<details\b[^>]*>.*?</details>", re.DOTALL | re.IGNORECASE)
_PICTURE_BLOCK_RE = re.compile(r"<picture\b[^>]*>.*?</picture>", re.DOTALL | re.IGNORECASE)
_IMG_TAG_RE = re.compile(r"<img\b[^>]*>", re.IGNORECASE)
_MULTI_NEWLINE_RE = re.compile(r"\n{3,}")


def clean_comment_body(body: str) -> str:
    """Strip HTML badges, comments, and embedded prompt-to-fix blocks."""
    text = _DETAILS_BLOCK_RE.sub("", body)
    text = _PICTURE_BLOCK_RE.sub("", text)
    text = _HTML_COMMENT_RE.sub("", text)
    text = _IMG_TAG_RE.sub("", text)
    lines = [line.rstrip() for line in text.splitlines()]
    cleaned = "\n".join(lines).strip()
    return _MULTI_NEWLINE_RE.sub("\n\n", cleaned)


def _compact_diff_hunk(diff_hunk: str, max_lines: int = 12) -> str:
    lines = diff_hunk.splitlines()
    if len(lines) <= max_lines:
        return diff_hunk
    return "\n".join(lines[-max_lines:])


def is_bot_author(login: str) -> bool:
    return login.endswith("[bot]") or login.lower() in {"coderabbitai", "copilot"}


def compact_comments(
    raw_comments: list[dict[str, Any]],
    *,
    all_reviewers: bool = False,
) -> list[dict[str, Any]]:
    """Filter and compact raw GitHub pull-request inline review comments."""
    compacted: list[dict[str, Any]] = []
    for item in raw_comments:
        author = str((item.get("user") or {}).get("login", ""))
        if not all_reviewers and not is_bot_author(author):
            continue
        body = clean_comment_body(str(item.get("body", "")))
        if not body:
            continue
        line = item.get("line") or item.get("original_line")
        compacted.append(
            {
                "id": item.get("id"),
                "author": author,
                "path": item.get("path"),
                "line": line,
                "body": body,
                "diff_hunk": _compact_diff_hunk(str(item.get("diff_hunk", ""))),
            }
        )
    return compacted


def _flatten_pages(payload: object) -> list[dict[str, Any]]:
    """Flatten ``gh api --paginate --slurp`` page arrays into one list."""
    if not isinstance(payload, list):
        return []
    if payload and all(isinstance(page, list) for page in payload):
        return [item for page in payload for item in page]
    return payload


def _detect_repo() -> str:
    proc = subprocess.run(
        ["gh", "repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"],
        capture_output=True,
        text=True,
        check=True,
    )
    return proc.stdout.strip()


def _fetch_from_github(repo: str, pr: int) -> list[dict[str, Any]]:
    proc = subprocess.run(
        ["gh", "api", "--paginate", "--slurp", f"repos/{repo}/pulls/{pr}/comments"],
        capture_output=True,
        text=True,
        check=True,
    )
    return _flatten_pages(json.loads(proc.stdout))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Fetch and compact inline AI code-review comments for a PR."
    )
    parser.add_argument("--pr", type=int, help="Pull request number")
    parser.add_argument("--repo", default="", help="owner/repo (defaults to current gh repo)")
    parser.add_argument(
        "--all-reviewers",
        action="store_true",
        help="Include human reviewers in addition to [bot] accounts",
    )
    parser.add_argument(
        "--input-json",
        type=Path,
        help="Read raw GitHub comments JSON from a local file instead of calling gh api",
    )
    args = parser.parse_args(argv)

    if args.input_json is not None:
        raw = json.loads(args.input_json.read_text(encoding="utf-8"))
    else:
        if args.pr is None:
            parser.error("--pr is required unless --input-json is provided")
        repo = args.repo or _detect_repo()
        raw = _fetch_from_github(repo, args.pr)

    result = compact_comments(raw, all_reviewers=args.all_reviewers)
    json.dump(result, sys.stdout, indent=2)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
