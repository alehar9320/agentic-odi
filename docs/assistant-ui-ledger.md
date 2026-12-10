---
title: The assistant-ui ledger
blurb: Every assistant-ui capability, and the one honest state it is in.
nav_group: Operate
nav_order: 2
slug: assistant-ui-ledger
---

# The assistant-ui ledger

The Studio runs on assistant-ui, and "we use assistant-ui" is not a coverage
claim. This is. Every relevant capability from `@assistant-ui/react@0.15.37`,
`@assistant-ui/core@0.3.37`, and `@assistant-ui/react-markdown@0.14.26` (read
from the published type definitions, not from docs prose) lives as its own
JSON record under `docs/assistant-ui-ledger/`, each in exactly one state, each
Adopted row citing the issue or PR that put it in a person's hands. The surface
areas `@assistant-ui/vue`, `/ink`, `/native`, `cli`, and `cloud` are out of
scope by platform, not by judgement: this is a React app with a local sidecar.
Architectural rules for adopting primitives and copy-in Elements live
in [assistant-ui guidelines](architecture/assistant-ui-guidelines.md).

**Counting rule.** A row is *Adopted* only when all four hold: a person can use
the capability in the Studio today; the `file` field names a file that exists;
the `delivered` field cites an issue that closed or a PR that merged into `main`
(the check in `scripts/doc_check.py` proves the citation is in the repository's
own history); and a test names it. A row missing any of the four is *Partial*,
and `notes` says what is missing. A row is never Adopted because the dependency
is installed. Deciding against something is a result: *Rejected* rows carry the
reason so it is not re-litigated every quarter; *Decision* rows name the
question that must be answered first.

**Keeping this ledger true.** Each capability is stored in its own file under
`docs/assistant-ui-ledger/` so concurrent pull requests never conflict on a
shared table or count block. Closing a capability issue means editing **only**
its own `docs/assistant-ui-ledger/<slug>.json` file in the same pull request:
*Planned* → *Adopted*, with the file that now owns it and this PR's number in
`delivered`. Finding a capability we missed means adding a new JSON file before
writing code — with a status; a row with no status is a wish.

The grouped tables, the live score (`## The count`), and the projection in
`docs/living-studio.md` are never committed in git — they are generated from
`docs/assistant-ui-ledger/` at site build time and on demand via:

```bash
uv run python scripts/assistant_ui_ledger.py --score
uv run python scripts/assistant_ui_ledger.py --render
uv run python scripts/assistant_ui_ledger.py --check
```

Verified against the installed types; source of truth: `docs/assistant-ui-ledger/`.
