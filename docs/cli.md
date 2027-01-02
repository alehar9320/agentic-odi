---
title: CLI Reference
blurb: Backends, chat, entities, and scoring.
nav_group: Build
nav_order: 1
slug: cli
---

# CLI Reference

The `agentic-odi` CLI is a [`Typer`](https://github.com/fastapi/typer)-based
command-line interface for working with Agentic ODI without a chat UI. It
provides an interactive chat mode plus version, update, and data commands. Data
commands are **local-first**: they read and write a SQLite store with no server
required, and switch to a remote MCP server with `--backend mcp`.

Install the workspace first if you have not already:

```bash
uv sync --all-packages
```

## Launching

```bash
python -m agentic_odi_cli --version            # print the Agentic ODI version
python -m agentic_odi_cli --version --verbose  # print version with build metadata
python -m agentic_odi_cli --help               # show available options and commands
python -m agentic_odi_cli                      # start interactive chat in a terminal (help when piped)
```

A console script is also installed, so `agentic-odi --version` and
`agentic-odi version --verbose` work the same way.

## Global options

| Option | Environment variable | Default | Meaning |
|---|---|---|---|
| `--backend auto\|local\|mcp` | `AGENTIC_ODI_BACKEND` | `local` | Run in-process against SQLite, call a remote MCP server, or (`auto`) try local first and fall back to MCP only when the local store is unavailable (locked or unopenable). Domain errors and corrupt or newer-schema stores are reported, not answered from another store. |
| `--db PATH` | `AGENTIC_ODI_DB` | `~/.agentic-odi/odi.db` | Store path for the `local` backend. The Studio's conversations and the agent's observations are appended to this same log, so a thread written in the browser is readable here. |
| `--mcp-url URL` | `AGENTIC_ODI_MCP_URL` | `http://localhost:8000/mcp` | Server URL for the `mcp` backend. |

With `--backend auto`, a missing record, validation refusal, corrupt store,
store from a newer build, or failed migration is reported as that store's
answer and does not fall back. A locked, unreadable, or unopenable local store
falls back to the MCP server, prints one notice on stderr, and calls only the
MCP server for that request; it never copies over or deletes the local file.

Two more variables shape *what* is written rather than where.
`AGENTIC_ODI_WORKSPACE` (default `local`) is stamped on every conversation,
turn, observation, and brief, and `AGENTIC_ODI_DEVICE_ID` overrides the id
created once at `~/.agentic-odi/device_id` with mode `0600`, so each event says
which install wrote it. Neither turns on sync: the data is durable and portable
in format, and it still never leaves the machine.

Data commands print readable tables and blocks by default; add `--json` for
machine-readable output. Diagnostics go to stderr and failures exit non-zero
(`0` success, `1` error, `2` usage error).

## MCP connection limits

| Variable | Default | Meaning |
|---|---|---|
| `AGENTIC_ODI_MCP_TIMEOUT` | `30.0` | Seconds allowed for one MCP call and for the connection handshake. A value that is not a number greater than zero fails the command. |
| `AGENTIC_ODI_MCP_KEEPALIVE` | `15.0` | Keepalive interval in seconds for MCP sessions; `0` disables keepalive. |

Both values are parsed by `agentic_odi_core.MCPConnectionConfig.from_env()`.
The CLI hands the timeout to the FastMCP client for every call, so a frozen
server fails with a clear error instead of hanging. FastMCP has no
keepalive-interval setting yet, so the interval is carried for transports that
support session keepalive. A malformed value stops the command with one line
naming the variable and the form it accepts; the full register is
[Configuration](reference/configuration.md).

## Interactive chat

`agentic-odi chat` (or simply `agentic-odi` in a terminal) starts an
offline-first interactive REPL. The session always boots, even when no model or
MCP server is reachable — a yellow warning is shown for any unavailable service,
and free-text messages return a friendly nudge until you connect.

```bash
agentic-odi chat
agentic-odi chat --model local-tools-model --mcp-url http://localhost:8000/mcp
```

Thinking does not need the Studio or its sidecar. While the first token is on
its way, a dim `thinking…` sits on the prompt line and is erased when the reply
starts, so a cold model reads as work rather than a hung session. When the
model exposes its reasoning (`reasoning_content` or `reasoning`, as vLLM,
Ollama, and DeepSeek do), it is printed dimmed on stderr as `thinking › …`:
the answer on stdout stays clean, and the thinking is never replayed as
conversation history.

If the model keeps calling tools, one turn stops after the same tool-round
budget the Studio uses and returns any partial answer plus a note asking you
to continue. The conversation history stays valid, so your next message
continues from there.

### Connection settings

The chat resolves settings in priority order:
**CLI flag → environment variable → persisted profile → built-in default.**

| Variable | Default | CLI flag |
|---|---|---|
| `AGENTIC_ODI_BASE_URL` | `http://localhost:8001/v1` | `--base-url` |
| `AGENTIC_ODI_MODEL` | `local-tools-model` | `--model` |
| `AGENTIC_ODI_API_KEY` | `local` | `--api-key` |
| `AGENTIC_ODI_MCP_URL` | `http://localhost:8000/mcp` | `--mcp-url` |

The **persisted profile** is stored at
`~/.config/agentic-odi/llm_profile.json`. You can create or update it from
within the session using `/connect`.

### Slash commands

| Command | Description |
|---|---|
| `/help` | Show all available commands |
| `/status` | Show current model, base URL, and MCP server with connection status |
| `/connect` | Launch the wizard: provider → URL → API key → model → MCP URL → save |
| `/model <name>` | Hot-swap to a different model mid-session |
| `/mcp <url>` | Reconnect to a different MCP server mid-session |
| `/tools` | List the MCP tools the assistant can call |
| `/clear` | Reset conversation history (keeps connection) |
| `/exit` | Quit the session (also `/quit`) |

### /connect wizard

`/connect` walks you through configuring your LLM provider interactively:

1. **Provider** — choose `openai`, `anthropic`, `local`, or `other`
2. **Base URL** — preset filled for known providers; override freely
3. **API key** — input is hidden via `getpass`
4. **Model** — sensible default per provider
5. **MCP URL** — defaults to the current value
6. **Save to profile?** — writes `~/.config/agentic-odi/llm_profile.json` so settings persist across sessions

The wizard can be cancelled at any step with Ctrl-C.

> [!NOTE]
> Chat is the only CLI mode that needs an LLM endpoint. The `customer-outcomes`
> and `connectors` commands keep working without one.

## Manage Jobs, Steps, and desired Outcomes

Every ODI entity has the same create/read/update/delete surface in the CLI and
the MCP server. Jobs hold Steps (the Job Map) and desired Outcomes; deleting a
Job cascades to both.

```bash
# Jobs
agentic-odi jobs add --name "Onboard a customer" --description "First 30 days"
agentic-odi jobs list
agentic-odi jobs get <job-id>
agentic-odi jobs update <job-id> --name "Onboard a new customer"
agentic-odi jobs delete <job-id> --yes

# Steps (Job Map)
agentic-odi steps add --job-id <job-id> --name "Prepare environment" --order 1
agentic-odi steps add --job-id <job-id> --name "Execute" --order 5 --stage execute
agentic-odi steps list --job-id <job-id>
agentic-odi steps get <step-id>
agentic-odi steps update <step-id> --order 2
agentic-odi steps delete <step-id> --yes

Capture a desired or customer outcome before adding a step. Use `--allow-empty-job-map`
only when you intentionally need to stage a map before capturing outcomes.

# Desired Outcomes
agentic-odi desired-outcomes add --job-id <job-id> --statement "Minimize the time it takes to get a working environment" --importance 8 --satisfaction 4
agentic-odi desired-outcomes add --job-id <job-id> --statement "Minimize the time it takes to onboard" --importance 8 --satisfaction 4 --importance-n 40 --satisfaction-n 40 --method survey
agentic-odi desired-outcomes add --job-id <job-id> --statement "Minimize the time it takes to get a working environment" --importance 8 --satisfaction 4 --claim-check '{"asked": ["How long does setup take?"], "answers": ["About a day"]}'
agentic-odi desired-outcomes list --job-id <job-id>
agentic-odi desired-outcomes get <outcome-id>
agentic-odi desired-outcomes update <outcome-id> --satisfaction 6
agentic-odi desired-outcomes update <outcome-id> --satisfaction 6 --why "after the review"
agentic-odi desired-outcomes history <outcome-id>
agentic-odi desired-outcomes history <outcome-id> --why --since 2026-01-01T00:00:00Z
agentic-odi desired-outcomes delete <outcome-id> --yes
agentic-odi desired-outcomes export --job-id <job-id> --format csv > outcomes.csv
agentic-odi desired-outcomes export --job-id <job-id> --format json | jq '.[].opportunity_score'
agentic-odi desired-outcomes import outcomes.csv --job-id <job-id> --dry-run
agentic-odi desired-outcomes import outcomes.csv --job-id <job-id>
agentic-odi desired-outcomes import workbook.xlsx --job-id <job-id> --sheet Backlog
agentic-odi desired-outcomes evaluate "Minimize the time to ship when onboarding"
agentic-odi desired-outcomes search --job-id <job-id> --text "three days"
agentic-odi desired-outcomes search --theme <theme-id> --stage execute --confidence scored
agentic-odi desired-outcomes search --min-score 10 --limit 20 --offset 20 --json
agentic-odi desired-outcomes value <outcome-id> --estimate 250000 --unit currency --basis market --source "Gartner 2025 plugin market report"
agentic-odi desired-outcomes value <outcome-id>            # omit --estimate to clear the value

Every outcome score carries its sample and method. `--importance-n` and
`--satisfaction-n` record how many people stand behind each score, when known;
`--method` records how the score was obtained (`estimate`, `survey`, or
`import`). Omit all three for a single-person estimate — the default — and the
rendered `sample` line reads `est.`. A count above one with `method=estimate` is
refused, because an estimate cannot have asked people. When the two counts
differ, `get` shows both (`n=40/12 (survey)`) so a thin dimension stays visible.

Every accepted score change is written to an append-only history. Add `--why`
to `add` or `update` to record *why* the number was given, then read the trail
with `history`: one row per accepted change, oldest first, each row carrying the
score and its sample/method companions. Add `--why` to `history` to show the
signed change from a baseline, with `--since <timestamp>` choosing the baseline
(the last snapshot at or before it; the earliest when omitted). A change that
fails validation writes neither a score change nor a row, so the history never
records a rejected edit. The reason is history metadata, not part of the outcome
record.

# Survey import
agentic-odi survey import responses.csv
agentic-odi survey import responses.csv --dry-run
agentic-odi survey import responses.csv --match
agentic-odi survey import responses.csv --json

`survey import` reads a CSV of responses (one row per respondent, columns named
for the outcome) and lands each outcome's accepted mean, sample size (`n`) and a
bootstrap band computed from the real paired responses on the matching outcome.

The import is a plan before it is a write. Every source row is accounted for by
one report entry, so nothing is silently dropped:

* `--dry-run` prints the match table and writes nothing — no score, event,
  snapshot or retained response — so the report the user reads is the report the
  real run would produce.
* A row that matches no outcome is listed by its 1-based CSV line number
  (including the header), and is never fuzzy-matched. When a quoted field spans
  several physical lines, the line named is the record's *starting* line, the one
  a person sees in their editor.
* A row containing `0`, a score outside 1–10, a nonfinite value, a missing field
  or an invalid id is rejected with its line number.
* `--match` proposes one candidate per unmatched reference (a case- and
  whitespace-normalized variant of an exact id or statement) and asks a person to
  confirm each. A suggestion is never applied silently: without an explicit yes
  the import fails safely and writes nothing, and a stale or ambiguous
  confirmation cannot assign a row.

A run writes only when every row is accepted. If any row is unmatched, ambiguous
or invalid, the whole import is refused and the prior store is left unchanged, so
a partial score write is impossible.

# Evidence-aware ranking
agentic-odi top
agentic-odi top --job <job-id> --limit 5
agentic-odi top --include-thin --json
agentic-odi coverage --job <job-id>

`top` lists a Job's measured outcomes, highest low end of the band first. By
default it shows measured outcomes only and names the thin and unscored counts
it excluded; `--include-thin` adds the thin section, while unscored outcomes stay
counted but never listed as zero. Each row shows the score, its band or the
reason it has none, and the per-dimension sample and method. A row whose recorded
sample is below the advisory threshold (`MIN_MEANINGFUL_N = 20`) also gets a
`note:` footer line naming the count, the dimension that triggered it and the
threshold — a warning, not a filter: the outcome still renders and still ranks.
`coverage` reports the measured/thin/unscored split for a Job. The `--json` shape
for `top` is `{"measured": [...], "thin": [...], "excluded": {"thin": n, "none":
n}}`, where each entry shares keys and semantics with the landscape's outcome
entries, including an `advisory` object (`{n, threshold, method, dimension,
message}`) or `null`.

`get` shows the reason from the most recent accepted change as a `note` line, so
the detail view carries the same "why" as the history, and prints an `advisory`
line when the recorded sample is below the threshold. An estimate or an unknown
count has no advisory — an unknown sample is never reported as `n=0`. When no
reason was recorded, or the outcome has no history yet, the line is omitted
rather than shown empty.

`get` also shows the stored band and its provenance as `band` lines: the bounds,
the sample (`band n`), the confidence level, the seed, the method and the
computed-at. A score with no band — an estimate or an unscored outcome — reads
`band  none`, never as a zero-width range. `band stale` is `yes` when a later
snapshot moved the score the band was computed from, so a band is never read as
current when it is not. The same shape is available as a tool
(`get_outcome_interval`) and over HTTP at `GET /api/outcomes/{id}/interval`.

An accepted `survey import` also keeps the exact paired responses its band was
bootstrapped from, de-identified — an opaque per-pair token and the two numbers,
never a name or an email — behind a named provisional retention convention
(`survey-inputs-v1`). The read side is `get_outcome_inputs`, reachable over HTTP
at `GET /api/outcomes/{id}/inputs` and from the CLI local backend. It returns
`null` when no input set is retained (a legacy or aggregate-only outcome) rather
than an empty list, because an empty list would read as "zero responses". A dry
run or a refused import retains nothing, and a score or method edit that clears a
stale band deletes the inputs that described it in the same write, so a later
reader cannot reproduce a band for a score that no longer exists. The
retention/deletion and study-lineage policy itself is still not approved; the
convention is named in one place (`RETAINED_INPUT_REF_VERSION`) and pinned by
tests so it stays swappable.

# One-screen report: job header, phase coverage, biggest opportunities
agentic-odi summary <job-id>
agentic-odi summary <job-id> --top 3 --json

# Onboarding funnel: launch, first message, first outcome, first score, return
agentic-odi stats
agentic-odi stats --json
agentic-odi stats --reset --yes
```

`--importance` and `--satisfaction` (1–10) are now required on `add`. `evaluate`
checks a statement against the ODI format rules before saving.

A score must carry the questions behind it. `--claim-check` takes the JSON you
collected — `asked`, `answers`, and `skips` (each skip needs a reason). Omit it
and the score is recorded as unverified, saying no customer questions were
asked, so a by-hand score is never mistaken for an interrogated one. The MCP
`add_outcome` tool is stricter: it refuses a score with no `claim_check` at all,
and a score with no numbers is always legal. Its description puts the interview
first — three questions to the customer before any number, and their replies as
the answers.

Job names are validated by the core model: 3–64 characters drawn from letters,
digits, spaces, underscores, and hyphens. Before validation, `jobs add` and
`jobs update` apply a conservative cleanup toward the Job-to-be-Done format
(`[Verb] + [Object] + [Contextual Clarifier]`): it strips common first-person
and filler framing (so "I need to reconcile supplier invoices" is stored as
"Reconcile supplier invoices"), tidies punctuation, and fits the 64-character
bound, while leaving already-formatted names unchanged. Because it does not
perform a semantic rewrite or invent a missing verb, object, or clarifier,
sentences outside those framing patterns (such as "I am responsible for
supplier invoices") are stored as-is — review the stored name and rewrite it
with `jobs update` when needed. Descriptions may be up to 500 characters. The
CLI prints the first validation message instead of a traceback, and the Studio
API returns a 422 with the same message.

`summary` shows how many of the eight job-map phases the Job covers, which are
still missing, and the underserved outcomes (score above 10) in descending
order. `--top` caps that list; `--json` returns the same data for a script.

`stats` reports the onboarding funnel: how many times the sidecar was launched,
and whether this store has seen a first message, a first outcome, a first score,
and a return session. Counts come from the same local event log as the records
do, so nothing is uploaded anywhere and a counter that has not happened reads as
zero rather than a guess. Each event carries a session id drawn fresh for the
process, which is not the per-install device id. `--reset` appends a marker that
puts the counters back to zero and leaves the underlying events in place; it asks
first unless you pass `--yes`. With `--backend mcp` the command exits 1: that
backend has no local log to count.

`search` narrows the library without exporting it. `--text` is a
case-insensitive substring of the statement, a theme's name, and the evidence
linked to the outcome; an outcome supported by three matching quotes still
appears once. Filters in different options combine (AND), repeated `--theme`
values are one choice among several (OR), and `--min-score`/`--max-score` bound
the opportunity score inclusively — an unscored outcome has no score to compare,
so a band never returns it. `--confidence` is `scored` or `unscored`, naming
whether a score exists at all. `--sort` takes the same values as `list`:
`opportunity_score` (unscored last) or `insertion`. The JSON body is
`{items, total, facets}`: `total` counts matches before `--limit`/`--offset`,
and each facet row is the query with that row's own filter removed, so the
buckets overlap and are not expected to sum to `total`. `GET
/api/outcomes/search` runs the identical query and returns identical ids, total,
and facet counts; `--tag` is accepted but refused until outcomes actually carry
tags.

`--with-children` lets each `--theme` stand for the themes filed under it too, so one filter
answers for a whole branch. The `theme` facet keeps counting each theme's own memberships while
the list is the branch, and the rows the branch matches are exactly the count `themes rollup`
prints beside it — one rule, read from two commands.

`import` files a spreadsheet of outcomes against one job, which is `export` run
backwards: a library exported, edited in a spreadsheet, and brought back lands on
the same rows it left. The header names the columns; it is read case-insensitively
and with spaces trimmed, and an unknown column is reported as ignored rather than
dropped in silence.

| Column | Reads as |
| --- | --- |
| `statement` | the outcome statement. `outcome` and `need` are accepted for the same column; two of them that disagree refuse that row |
| `importance`, `satisfaction` | the 1–10 scores. A row may carry neither; a value outside the band refuses the row |
| `theme` | a theme's exact name, matched against this job's themes and the workspace-wide ones |
| `stage` | a job-map stage — a row is filed on the job's one step in that stage |
| `step_id` | the step to file the row on, which wins over `stage` |
| `job_id` | compared, never obeyed: the target is `--job-id`. A row naming another job is refused and both ids are named, so a file exported from one job cannot quietly relocate another job's research |
| `id`, `opportunity_score`, `importance_n`, `satisfaction_n` | read and ignored, and said so: a new outcome gets its own id, opportunity is computed from the two scores, and no field on an outcome holds a count |

Rows are written one at a time through the same `add_outcome` path as
`desired-outcomes add`, so a row the CLI would refuse is refused here too — with
its line number in the file and the sentence the single-row command would print —
while the rest still land. A row that carries scores is recorded as a by-hand
score, because a spreadsheet is not an interview. A theme name that matches no
theme, or matches two, leaves its rows created unfiled and says which lines, since
guessing what a research file meant is how a library gets quietly wrong.
`--dry-run` writes nothing and prints the same report a real run would, minus the
ids. An import has no undo token: a write run prints the ids it created, and
`desired-outcomes delete` takes them back one at a time.

A `.xlsx` is that same file by another route — same header, same refusals, same
report — with the line numbers a spreadsheet app shows in the gutter. Which sheet
is read is never guessed: rows in one tab are read, rows in two or more refuse the
whole run and name the tabs, and `--sheet Backlog` picks one. A formula is read as
the value the workbook stored, never computed: an uncached formula in `statement`,
`importance`, or `satisfaction` refuses its row and names the cell, because a score
nobody calculated is not the same thing as no score entered, while the same cell in
`theme` or `stage` reads as empty and the report says how many. Reading a workbook
needs the optional extra (`pip install 'agentic-odi-core[xlsx]'`); a build without
it prints the install path and points at CSV, which it reads anyway.

Add `--json` to any command for machine-readable output. `export` writes to
stdout only — CSV has one row per outcome with the same fields the table shows
plus `job_id` and `step_id`, so it pipes straight into a spreadsheet or `jq`.

## Propose and review outcomes

`candidates` turns a quote into proposed outcomes, then records a person's
decision on each. Extraction **proposes only**; a candidate becomes an Outcome
only when it is accepted, and that write goes through the same outcome validator
as any other. See [Interviews](interviews.md) for the full walkthrough.

```bash
# Propose outcomes from one quote (nothing is accepted).
agentic-odi candidates extract --quote-id <quote-id> \
  --quote "Minimize the time it takes to onboard when a customer signs up." \
  --job-id <job-id>

# Review what was proposed.
agentic-odi candidates list --job-id <job-id>
agentic-odi candidates list --status proposed --json
agentic-odi candidates get <candidate-id>

# Record a person's decision: accept, reject, or merge.
agentic-odi candidates accept <candidate-id> --importance 9 --satisfaction 4
agentic-odi candidates accept <candidate-id> --importance 9 --satisfaction 4 \
  --statement "Minimize the time it takes to onboard a customer when they sign up."
agentic-odi candidates reject <candidate-id> --reason "names a solution, not an outcome"
agentic-odi candidates merge <candidate-id> --merged-into <outcome-id>

# Spot paraphrases, then absorb them in one pass.
agentic-odi candidates duplicates --interview-id <interview-id>
agentic-odi candidates absorb <outcome-id> <candidate-id> [<candidate-id> ...]
```

`accept` creates **exactly one** Outcome and writes the candidate's verbatim
quote as an `Evidence` row (`source_kind="interview"`, `raw={candidate_id,
quote_id}`) tied to it, so the number travels with the sentence that produced
it. If that evidence write fails, the new outcome is rolled back rather than
left without provenance. An already-decided candidate is refused rather than
re-accepted, so a retry cannot double-write, and a candidate that lost its
quote is refused rather than accepted without evidence. `reject` requires a
reason and keeps it. `merge` folds a near-duplicate into an existing Outcome and
creates no outcome.

`duplicates` is the read-only way to spot that: it compares only `proposed`
candidates' statements, groups paraphrases transitively, and prints candidate
ids grouped — nothing is written, so a suggestion can never itself change the
store. `absorb` is the batch form of the same decision: the target is an
**accepted outcome**, each source candidate's verbatim quote is written as an
`Evidence` row on it, and each source is marked `merged` with `merged_into` set.
No second outcome is created and the sources and quotes are retained. A
repeated `absorb` is a no-op, an accepted, rejected, or merged-elsewhere source
is refused before anything moves, and a part-way write failure rolls back the
evidence and candidate updates it made.

Once an outcome exists, render its decision brief:

```bash
agentic-odi brief <outcome-id>          # the case for the outcome, with each basis
agentic-odi brief <outcome-id> --json   # the same, machine-readable
```

Every figure in the brief carries the words that explain where its number came
from, so a figure with no data reads `0 decisions recorded` rather than a
placeholder.

## Propose and review solutions

`solutions` records a proposed answer to one or more underserved outcomes. A
solution must serve at least one underserved outcome (opportunity score above
10); the gate is enforced by the same tool the MCP server uses. Accepting a
solution does not create an Outcome — it records the hypothesis and its links
for Stage 6 strategy work.

```bash
# Propose a solution for underserved outcomes (nothing is accepted yet).
agentic-odi solutions add \
  --title "Automated onboarding wizard" \
  --hypothesis "Guided setup removes manual configuration steps" \
  --outcome-id <outcome-id-1> --outcome-id <outcome-id-2> \
  --strategy-path differentiated

# Review what was proposed.
agentic-odi solutions list --job-id <job-id>
agentic-odi solutions list --status proposed --json

# Record a review decision: accepted | rejected | merged | parked.
agentic-odi solutions update <solution-id> --status accepted
agentic-odi solutions update <solution-id> --status rejected
```

`add` refuses the command when any linked outcome is not underserved (score ≤
10), so a solution for a satisfied need cannot be recorded by mistake.
`update --status accepted` persists the transition; the status values match
`CandidateStatus` (`proposed`, `accepted`, `rejected`, `merged`, `parked`).

Add `--json` to any command for machine-readable output.

## Load the sample workspace

`demo` loads a labelled corpus so you can see a filled canvas before you have
research of your own. Every row it writes carries `origin="demo"`; loading is
additive and a second load is a no-op. Counts report rows inserted by that call,
so a reload reports zero. `clear` removes only the `origin="demo"` rows and
never touches your own data.

```bash
agentic-odi demo load            # 1 job, 8 steps, 40 outcomes, 12 evidence rows
agentic-odi demo load --json     # inserted-row counts, machine-readable
agentic-odi demo clear --yes     # remove only the sample rows
```

## Evidence

Evidence is research captured from connectors (or entered by hand) and linked to
a Job, Step, or desired Outcome. Records can later be promoted into ODI
artifacts — the bridge from research to the model, without hand-copying.

```bash
# Capture a record by hand
agentic-odi evidence add \
  --source-name "interview" --source-kind manual \
  --name "Support lead" \
  --content "Setup takes two days for every new engineer" \
  --job-id <job-id>

# ...or from a text file (or '-' for stdin), on the same cap the Studio uses
agentic-odi evidence add \
  --source-name "interview" --name "Support lead" \
  --file quote.md
cat quote.txt | agentic-odi evidence add \
  --source-name "interview" --name "Support lead" --file -

# Read and delete
agentic-odi evidence list --job-id <job-id>
agentic-odi evidence list --job-id <job-id> --json
agentic-odi evidence get <evidence-id>
agentic-odi evidence delete <evidence-id> --yes

# Promote into the ODI model
agentic-odi evidence promote <evidence-id> --to job
agentic-odi evidence promote <evidence-id> --to outcome --job-id <job-id>

# Promote a quote a second time on purpose
agentic-odi evidence promote <evidence-id> --to outcome --job-id <job-id> --force
```

A quote promotes at most once. Re-importing the same quote, or promoting it
twice, links to the outcome the first promotion created instead of adding a
second opportunity the landscape would count as independent demand. Pass
`--force` to promote it again deliberately.

`--file` reads `.txt`, `.md`, `.markdown`, `.vtt`, and `.srt`, and takes exactly
one of `--content` or `--file`. A file longer than 20,000 characters is truncated
and the kept amount is reported. `.pdf` and `.docx` are refused: attach them in
the Studio, which extracts their text.

`connectors ingest --job-id <job-id>` maps every evidence-bearing record in the
ingested batch into evidence in one step. `connectors list-presets` prints every
preset the catalog offers, with its area, before you `connectors add` one.

## The signal inbox

Writes emit signals — a job added, an outcome re-scored, evidence promoted, a
job map covering all eight stages. Reads never emit, and an empty inbox means the
workspace was genuinely quiet. Deletions are recorded data, not news, so they
emit nothing.

```bash
agentic-odi signals list                 # newest first
agentic-odi signals list --unread --limit 5
agentic-odi signals unread --json
agentic-odi signals read <signal-id>
agentic-odi signals dismiss <signal-id>
```

At most 20 signals per day are surfaced (`AGENTIC_ODI_SIGNAL_BUDGET`); `urgent`
ones — an opportunity score crossing 10 upward — bypass that cap. Suppressed
signals stay in the store and stay reachable by id.
See [The Signal Inbox](architecture/notifications.md).

## Interviews

An interview records who took part, when, and the job it informs. Its quotes
are the verbatim sentences the research is built from — the unit the Listen
pillar works on.

```bash
# Record an interview
agentic-odi interviews add \
  --title "Ana — onboarding" --participant "Ana" \
  --role "Ops lead" --job-id <job-id>

# Read and delete
agentic-odi interviews list --job-id <job-id>
agentic-odi interviews list --json
agentic-odi interviews get <interview-id>
agentic-odi interviews quotes <interview-id>
agentic-odi interviews delete <interview-id> --yes
```

### Import a transcript

`interviews import` turns a transcript file into one interview plus its quotes
in a single step. The format is detected from the extension and the content, or
set with `--format md|txt|vtt|srt`. A malformed transcript is refused before
anything is written, so a failure never leaves a half-imported interview.

```bash
agentic-odi interviews import session.vtt \
  --title "Ana — onboarding" --participant "Ana" --job-id <job-id>
cat session.vtt | agentic-odi interviews import - \
  --title "Ana — onboarding" --participant "Ana"
```

In a cue file (`.vtt`/`.srt`) each cue becomes one quote with its start and end
times; `<v Speaker>` voice tags become the quote's speaker. In markdown, each
`**Speaker:**` block becomes one quote; wrapped lines fold into it. In plain
text, each paragraph becomes one quote with no speaker.

`participant_label` is free text such as `"Ana"` or `"Participant 3"` — never a
real name, email, or company. Quotes are ordered by a service-assigned ordinal;
deleting an interview removes its quotes and nothing else.
## Segments and the strategy (Stages 5 and 6)

Segments are derived from scored outcomes, never from demographics: a segment is
a group of people plus the functional job they are doing. `segments run` clusters
the outcomes by job and job-map step and stores what it found; re-running updates
the same segment instead of adding a second copy.

```bash
agentic-odi segments run                          # every job with scored outcomes
agentic-odi segments run --job <job-id> --people "Finance leads"
agentic-odi segments list
agentic-odi segments list --job <job-id> --json
agentic-odi segments show <segment-id>
agentic-odi segments accept --job <job-id> --fingerprint <fingerprint>
agentic-odi segments profile <segment-id>
agentic-odi segments strategy <segment-id> --kind differentiated --rationale "..." --expected-effect "..." --rejected disruptive=why --rejected new_market=why
agentic-odi segments strategies --segment <segment-id>
```

A segment's verdict is always shown with the confidence behind it — `underserved`
when at least one outcome scores above 10, `overserved` when satisfaction is at or
above importance everywhere, and `not classifiable` when any outcome is unscored.
An outcome that joins no cluster is reported as unclustered, never dropped or
inflated into a market.

`strategy propose` reads the segments and recommends exactly one of the three
paths — differentiated, disruptive, or new-market — recording the two it rejected
and why. A recommendation without its rejected paths would be a conclusion.

```bash
agentic-odi strategy propose
agentic-odi strategy propose --job <job-id>
agentic-odi strategy show
agentic-odi strategy show --json
```

When no path has evidence, `strategy propose` exits non-zero and says what is
missing rather than inventing a bet. Until one exists, `strategy show` prints
"No strategy recorded" and points at `strategy propose`.

## Studies and waves

A study is one named pass over a job — its interviews, its outcomes, its dates.
Opening the same study again is a new **wave**, not a second copy of the first, so
"the market last quarter" and "the market this quarter" stay comparable. A study
opens `planned`; the same `(job, name)` may not repeat a wave, which refuses an
accidental re-run while leaving a deliberate later wave expressible.

```bash
agentic-odi studies open --job <job-id> --name "Invoice sweep" --wave 1
agentic-odi studies open --job <job-id> --name "Invoice sweep" --wave 2 --method-notes "revisit after the price change"
agentic-odi studies list
agentic-odi studies list --job <job-id> --json
```

`studies list` is empty until a study has been opened. Outcomes carry an optional
`study_id` scoping them to a study of their own job; a row that predates studies has
none, and opening studies never invents one for it.

### Extract candidate outcomes

`interviews extract` turns one quote into candidate desired-outcome statements.
It never writes an Outcome: a valid proposal is stored `proposed`, and a
proposal that fails the ODI statement check is stored `rejected` with the
validator's reason, so a bad extractor is visible rather than silent. Running it
again adds nothing and never resets a decision.

```bash
agentic-odi interviews extract <quote-id>
agentic-odi candidates list --status proposed
agentic-odi candidates list --interview-id <interview-id> --json
agentic-odi candidates get <candidate-id>
agentic-odi candidates accept <candidate-id> --importance 8 --satisfaction 3
agentic-odi candidates reject <candidate-id> --reason "not a real need"
agentic-odi candidates duplicates
agentic-odi candidates merge <outcome-id> <candidate-id> [<candidate-id> ...]
agentic-odi candidates delete <candidate-id> --yes
```

Deleting an interview removes its candidates along with its quotes.

### Work the review queue at the keyboard

`interviews review` turns a queue of proposed candidates into a two-minute
pass. Each prompt shows the candidate statement beside the quote it came from,
with a `3/17` progress line, and six keys:

| Key | Action |
| --- | --- |
| `a` | accept — writes one outcome with the quote as evidence |
| `e` | edit the statement, then accept |
| `m` | merge the candidate into an accepted outcome you name |
| `r` | reject with a reason (a blank reason is refused) |
| `s` | skip — nothing changes |
| `q` | quit — every remaining candidate is preserved |

Every key drives the same service the API uses, so a keypress and a click cannot
diverge. `s`, `q`, and end-of-input all preserve the remaining candidates, and
`q` never accepts anything. A refusal (a blank reject reason, an invalid edited
statement, an unknown merge target) is shown inline and re-prompts, so the
candidate stays for correction rather than silently dropping out of the queue.

```bash
agentic-odi interviews review <interview-id>
agentic-odi interviews review <interview-id> --json
```

`--yes` is the only non-interactive path: it accepts every candidate still
`proposed`, needs `--importance` and `--satisfaction` (scores are never
invented), and reports the success and failure counts. It is explicit
human-issued batch consent for scripts, not a confidence-based approval rule.

```bash
agentic-odi interviews review <interview-id> --yes --importance 8 --satisfaction 3
```

### Accept or reject a candidate

`candidates accept` turns one proposed candidate into exactly one Outcome. The
statement is validated before anything is written; the verbatim quote is then
stored as an `Evidence` row with `source_kind="interview"` and
`raw={interview_id, quote_id}`, so the number travels with the sentence that
produced it. Accepting twice returns the first outcome — a retry never
duplicates the outcome or its evidence.

The interview must be linked to a job (`interviews add --job-id`) so the new
outcome has somewhere to live; an unlinked interview is refused rather than
guessed at. Pass `--statement` to edit the wording first, and `--step-id` to
place the outcome on a job-map step.

`candidates reject` keeps the candidate and requires a nonblank `--reason`, so
a decision is defensible later. Rejecting an accepted candidate is refused: it
would orphan the outcome the acceptance produced.

```bash
agentic-odi candidates accept <candidate-id> --importance 8 --satisfaction 3
agentic-odi candidates accept <candidate-id> --statement "Minimize the time to onboard" \
  --importance 8 --satisfaction 3 --json
agentic-odi candidates reject <candidate-id> --reason "covered by another outcome"
```

### Merge duplicate candidate evidence

Two quotes often describe the same need. `candidates duplicates` suggests which
proposed candidates look alike; it is read-only and merges nothing, because a
person decides which candidate becomes the outcome.

```bash
agentic-odi candidates duplicates
agentic-odi candidates duplicates --interview-id <interview-id> --threshold 0.9 --json
```

`candidates merge` takes an accepted **outcome** id and one or more proposed
candidate ids. Each candidate's verbatim quote is added as another `Evidence`
row on that outcome, and the candidate is marked `merged` with `merged_into`
pointing at the outcome. No second outcome is created, and the source candidate
and its quote are kept, so the original idea can still be traced.

```bash
agentic-odi candidates merge <outcome-id> <candidate-id> <candidate-id>
```

A source that is already accepted or rejected is refused — a settled decision
is not merge material. Merging the same candidates twice changes nothing and
duplicates no evidence. The target must be an outcome, not a candidate: pass
the `outcome_id` that `candidates accept` returned.

There is no undo command. A merge is reversible only by deleting the added
evidence and re-extracting from the original quotes, which is why the source
candidate and its quote are kept rather than deleted.

### Score many outcomes at the keyboard

`score` with no numbers opens the scoring pass: one outcome at a time, with the
current score and the customer's sentence in view, and a `3/20` progress line.
Each prompt takes an importance `1-10`, then a satisfaction `1-10`, with four
keys:

| Key | Action |
| --- | --- |
| a number `1-10` | set importance, then satisfaction |
| `s` | skip — nothing changes |
| `u` | undo the last write — replays the previous pair |
| `q` | quit — the remaining outcomes are left untouched |

Every write goes through the same `update_outcome` the API uses, so a keypress
and a click cannot diverge. `s`, `q`, and end-of-input all make no further
writes, and `q` never scores anything. A value outside `1-10` is refused for
that prompt only and re-prompted, so one bad entry cannot abort the pass. `u`
replays the previous `(importance, satisfaction)` pair through the same tool; a
truly unscored outcome has no prior pair, so undo restores it to `unscored`
rather than inventing a zero.

```bash
agentic-odi score                          # every outcome, ranked
agentic-odi score --job JOB-1              # one job's outcomes
agentic-odi score --unscored               # only outcomes with no score yet
agentic-odi score --limit 20               # the first twenty of the ranking
agentic-odi score --json                   # machine-readable summary
```

`--json` emits one summary object with `scored`, `skipped`, `failed`, `undone`,
`total`, and a per-item `results` array. An empty working set prints an honest
completion (`total 0`) rather than a false success.
## Themes

A theme is a named folder over the desired-outcome library: two levels at most,
scoped to one job, or workspace-wide (no `--job`) so outcomes of any job can
join. Deleting a theme moves its children up and leaves every other membership
intact — a theme never owns an outcome.

```bash
agentic-odi themes add --name "Cash timing" --job <job-id>
agentic-odi themes add --name "Payment windows" --job <job-id> --parent <theme-id>
agentic-odi themes list
agentic-odi themes list --job <job-id> --json
agentic-odi themes rename <theme-id> --name "Payment timing"
agentic-odi themes delete <theme-id>
agentic-odi themes rollup <theme-id>
agentic-odi themes rollup --job <job-id>
agentic-odi themes rollup --job <job-id> --json
agentic-odi themes assign --theme <theme-id> --outcome <outcome-id> --outcome <outcome-id>
agentic-odi themes unassign --theme <theme-id> --outcome <outcome-id>
```

`themes assign` files every outcome or none: an unknown outcome, or one from a
different job under a job-scoped theme, refuses the whole call before anything
is written.

`themes rollup` reads the tree with its counts — how many outcomes a theme and the themes filed
under it hold, how many of those carry a score, and the top opportunity in that branch. The count
is one set, so an outcome sitting on a parent *and* on two children is counted once, and nothing
is stored to answer it: the numbers are the library's, read again each time. `--job` prints every
theme in that scope, each parent before the themes under it. A theme nobody has filed anything
under reads `no outcomes yet`, and a branch nobody has scored reads `nothing measured yet` —
neither prints `0.00`, which would read as a measurement that was never taken. Naming neither a
`THEME_ID` nor a `--job` exits non-zero and says which one it wants.

## Studies and waves

A study is one named pass over a job — its interviews, its outcomes, its dates.
Opening the same study again is a new **wave**, not a second copy of the first, so
"the market last quarter" and "the market this quarter" stay comparable. A study
opens `planned`; the same `(job, name)` may not repeat a wave, which refuses an
accidental re-run while leaving a deliberate later wave expressible.

```bash
agentic-odi studies open --job <job-id> --name "Invoice sweep" --wave 1
agentic-odi studies open --job <job-id> --name "Invoice sweep" --wave 2 --method-notes "revisit after the price change"
agentic-odi studies list
agentic-odi studies list --job <job-id> --json
```

`studies list` is empty until a study has been opened. Outcomes carry an optional
`study_id` scoping them to a study of their own job; a row that predates studies has
none, and opening studies never invents one for it.

## Schema, scoring, and guidance

```bash
agentic-odi schema            # canonical JSON schema for every ODI entity
agentic-odi health            # check that the ODI store is reachable
agentic-odi health --json     # {"status": "ok", "store": "accessible"}
agentic-odi score 8 2         # ODI opportunity score → 14.00
agentic-odi evaluate "Minimize the time to ship when onboarding"  # outcome-format check
agentic-odi evaluate --json "Minimize the time to ship when onboarding"
agentic-odi guidelines        # the ODI stage-by-stage guide
agentic-odi capabilities      # what the assistant can do
agentic-odi capabilities --json   # machine-readable manifest
agentic-odi capabilities tools  # tool names only
agentic-odi spine             # which stages of the quote-to-measurement spine exist
agentic-odi spine --json      # the same, machine-readable
```

`evaluate` returns the same verdict the `evaluate_outcome` MCP tool does — including the per-rule `checks` list — so the check works with or without a running server.

`health` runs the `get_health` check against the configured backend and exits
non-zero when the store is degraded, so it can gate a deployment.

`capabilities` groups every tool by effect (read/write/destructive) and by ODI
stage. `capabilities --json` emits the full machine-readable manifest.
`capabilities tools` lists tool names only.

## The factual case for a job

```bash
agentic-odi brief export --job-id JOB-1                # markdown to stdout
agentic-odi brief show <outcome-id>                  # one outcome's decision brief, with each figure's basis
agentic-odi brief export --job-id JOB-1 --format html  # standalone HTML document
agentic-odi brief export --job-id JOB-1 --out case.md  # write a file, print its path
agentic-odi brief export --job-id JOB-1 --narrate      # add a drafted, labelled argument
```

`brief export` renders the same deterministic case the Studio shows: the job,
the decision under consideration, the underserved outcomes with their score,
band, and sources, and the risks. Every numeral comes from a recorded
measurement; a field nobody supplied renders `not measured`, never `0`. The
`--format html` document inlines its own print styles, so it opens and prints
with no app CSS and no network access. `--generated-at` stamps a fixed
timestamp when you need byte-identical output.

`--narrate` asks the configured model to draft the brief's argument and adds it
in a block headed *Drafted — numbers from the table above*. The draft is only a
proposal: every numeral in a surviving sentence is checked to exist in the
brief and to belong to an outcome the sentence links, and a sentence that fails
is dropped with its reason shown in the same block — so a draft that survives
nothing still states why. `--no-narrate` — the default — invokes no model and is
byte-identical to the factual brief. With no provider configured, `--narrate`
still renders the factual brief and records in that block why nothing was
drafted.

## Record a decision

```bash
agentic-odi decide record --job-id JOB-1 \
  --choose OUT-1 --choose OUT-2 \
  --reject OUT-3="Already served by the support team." \
  --rationale "The publishing path blocks every release." \
  --decided-by dana
```

`decide record` persists what was chosen, what was rejected, and why. Each
rejection is a repeated `--reject OUTCOME_ID=REASON` flag, so an id or reason
that contains punctuation cannot be mistaken for the other. `--decided-at`
defaults to now in UTC; `--confidence` is `low`, `medium`, or `high`. Pass
`--supersedes DEC-ID` to replace an earlier decision: the predecessor stays
readable and records the successor that superseded it. The same validation
runs behind `POST /api/decisions`, so the CLI and the Studio cannot disagree
about what a valid decision is.

## Render the outcome roadmap

```bash
agentic-odi roadmap show --job-id JOB-1                # markdown to stdout
agentic-odi roadmap show --job-id JOB-1 --horizon 4    # four quarters back
agentic-odi roadmap show --job-id JOB-1 --today 2026-11-15
agentic-odi roadmap show --job-id JOB-1 --json
```

`roadmap show` derives the roadmap from the job's recorded decisions: one entry
per chosen outcome, grouped by the quarter of its decision date in UTC. It is a
view, not a store — nothing is written. An outcome with no decision is excluded
and counted, and the footer says how many were left out and why; a superseded
decision contributes no rows. `--today` pins the window so the output is
reproducible; `--horizon` sets how many quarters it spans. A baseline or target
nobody measured prints `not measured`, never `0`.

## Review a past decision

```bash
agentic-odi review show --decision-id DEC-1
agentic-odi review show --decision-id DEC-1 --today 2027-01-30
agentic-odi review show --decision-id DEC-1 --json
```

`review show` compares each outcome a decision chose against the latest score
snapshot and prints one line per outcome: `improved`, `degraded`, `no change`,
`no evidence`, or `orphaned`. It writes nothing. A missing measurement stays
`no evidence`, never `no change`; an outcome that no longer exists is `orphaned`,
never a crash. `--today` pins the comparison date so the day count and the
verdicts are reproducible. The same projection backs `POST /api/decisions/review`
and the Studio's decision-review card.

## Assemble the decision memo

```bash
agentic-odi decide memo --decision-id DEC-1
agentic-odi decide memo --decision-id DEC-1 --json
agentic-odi decide memo --decision-id DEC-1 --format html --out memo.html
agentic-odi decide memo --decision-id DEC-1 --narrate
```

`decide memo` assembles the one-page memo a product leader can sign from what is
already recorded: the decision, why now, the evidence with its citations, the
options rejected and why, what the chosen outcome is worth, how we will know it
worked, and what we still do not know. Every number is copied from a record —
the assembler reads no clock, opens no store and invokes no model, so the same
records always render the same bytes. A section with nothing to say is omitted
with a one-line reason (`No value estimate recorded`, `No bet recorded`), never
placeholder prose and never a zero; a value's unit and source travel with the
number. The same projection backs `POST /api/decisions/memo` and the MCP
`render_memo` tool.

The memo can leave the app. `--format html` wraps the same markdown in a
standalone, printable document that inlines its own paper CSS, escapes hostile
text and carries the export time (`--generated-at`, defaulting to now in UTC) and
the store's schema version — the file opens offline and prints as it reads.
`--out` writes it to a path instead of stdout and prints the path; an unwritable
destination exits non-zero and leaves no artifact. `--narrate` adds one labelled
framing paragraph drafted through the same narrator `odi brief export --narrate`
uses: every numeral is checked to exist in the memo, a failing sentence is
dropped and recorded, and `--no-narrate` — the default — is byte-identical to the
factual memo. The memo is generated on read and never stored as a row.

## Draft the stakeholder message

```bash
agentic-odi decide message --decision-id DEC-1
agentic-odi decide message --decision-id DEC-1 --channel email --link "$MEMO_URL"
agentic-odi decide message --decision-id DEC-1 --json
```

`decide message` cuts the memo to a short, pasteable message: what we found,
what we are doing, what it is worth, the largest unknown, and a link. `--channel`
sets a hard word budget (`slack` 120, `email` 200). The largest unknown and a
supplied `--link` are never dropped for length — a budget that cannot fit them
fails loudly rather than sending a message with its caveat removed. The `slack`
variant carries no markdown heading, because a heading renders as a literal `#`
there; the `email` variant adds a `Subject:`. `--copy` copies the body when a
clipboard tool (`pbcopy`, `wl-copy`, `xclip`, `clip`) is present and prints it
otherwise, so it never fails on a machine without one. `--verbose` reports which
optional sentences were dropped to fit. It reads and writes nothing: the same
projection backs `GET /api/decisions/{id}/message` and the MCP
`render_stakeholder_message` tool.

## Track a bet

```bash
agentic-odi bets add --decision-id DEC-1 --outcome-id OUT-1 \
  --hypothesis "Auto-matching halves the weekly reconciliation time" \
  --target 17 --measure-by 2026-04-01
agentic-odi bets list --job-id JOB-1
agentic-odi bets show --bet-id BET-1
agentic-odi bets disprove --bet-id BET-1 --metric opportunity --op at_or_below \
  --threshold 11 --by 2026-06-30 --rationale "no movement means the bet is wrong"
agentic-odi bets disprove --bet-id BET-1 --metric satisfaction --op below \
  --threshold 5 --by 2026-06-30 --rationale "satisfaction dropped"
agentic-odi bets undisprove --bet-id BET-1 --index 1
agentic-odi bets advance --bet-id BET-1 --status running
agentic-odi bets verdict --bet-id BET-1
agentic-odi bets measure --bet-id BET-1
agentic-odi bets advance --bet-id BET-1 --status measured --at 2026-04-02T00:00:00Z
```

`bets add` records an expectation and captures its baseline at creation — the
outcome's current opportunity score, or the explicit `--baseline` — and stores
it. The baseline is never recomputed from the live score, so the starting point
cannot drift. The outcome must be one the decision chose. `bets advance` moves a
bet through `planned → running → measured` (or `abandoned`); an illegal
transition is refused by name. `--at` pins the transition timestamp.

A bet cannot move to `running` without at least one **disproof condition**
committed first: a bet that can run without a falsifier is a wish. A condition
is typed, not prose — `metric` (`opportunity`, `importance` or `satisfaction`),
`operator` (`below`, `above`, `at_or_below`, `at_or_above`), `threshold`, the
`by` date it must be judged by, and a `rationale`. `bets disprove` adds one;
pass `--index N` to replace an existing condition, and `bets undisprove --index N`
to remove one. Conditions may be edited or removed while the bet is `planned` or
`running`, but are locked once it is `measured` — the goalposts cannot move after
the result is in. `bets verdict`
judges each condition against the latest accepted score in the bet's window:
`disproved` when the comparison crosses, `holding` when it does not, and
`no_data` when there is no observation yet. `no_data` is never reported as
`holding`, because conflating the two is how a dead bet looks alive. The same
verdicts are folded into `bets measure` under `disproof`.

## Back up and restore

`backup` writes a verified snapshot of the local SQLite store using SQLite's
online backup, then re-opens the copy and runs `integrity_check` before it
counts. A snapshot that fails the check is deleted and the command exits
non-zero, so a corrupt file is never presented as a backup.

```bash
agentic-odi backup                     # ~/.agentic-odi/backups/odi-<UTC>.db
agentic-odi backup --db ~/.agentic-odi/odi.db
```

`restore` verifies the snapshot before it touches anything. A snapshot that
fails `integrity_check` changes nothing and says why. A good one keeps the
current database as `<name>.pre-restore` and only then replaces it, so a
restore can never silently destroy the file it is replacing.

```bash
agentic-odi restore ~/.agentic-odi/backups/odi-20260101T000000Z.db
agentic-odi restore <file> --db ~/.agentic-odi/odi.db
```

Backups live beside the store by default (`~/.agentic-odi/backups`); set
`AGENTIC_ODI_BACKUP_DIR` to keep them somewhere else.

## Export
## Back up and export

```bash
agentic-odi data-export                        # ./odi-export-<timestamp>.json
agentic-odi data-export --output backup.json   # explicit path
agentic-odi data-export --job-id JOB-1         # one job and its children
```

`data-export` writes jobs, steps, desired outcomes, customer outcomes, and
evidence to one JSON file (`format: agentic-odi-export`, `version: 1`). Every
record is the same `model_dump()` shape the MCP tools return, so each entry can
be re-validated with the corresponding core Pydantic model. The default
filename carries a UTC ISO 8601 timestamp (`YYYYMMDDTHHMMSSZ`).

```bash
agentic-odi data export --store odi --out odi.db.snapshot    # snapshot the ODI store
agentic-odi data export --store studio --out studio.bak      # snapshot the Studio store
```

`data export` writes a consistent SQLite snapshot of one sidecar store through
SQLite's online backup API, so the live database stays usable while the copy is
taken. `--store` is `odi` or `studio`; `--out` is the destination file and is
refused (left untouched) when it already exists. The snapshot opens as an
ordinary SQLite database. Restore, encryption, and cross-device transfer are
out of scope for this command.

## Inspect the data files

```bash
agentic-odi data path                 # both resolved paths
agentic-odi data path --json          # machine-readable JSON
agentic-odi --db ./odi.db data path   # a --db override wins over the environment
```

`data path` prints the exact files the *current* configuration uses — the
global `--db` option plus the `AGENTIC_ODI_DB` and `AGENTIC_ODI_STUDIO_DB`
environment overrides included — so a person can find the two local SQLite
files without guessing platform-specific defaults. Each line ends with the
option that decided it (`--db`, the variable name, or `default`), so a
surprising path explains itself; `--json` reports the same two facts as
`odi_source` and `studio_source`. `--db` names the file the local backend
opens, so it takes the same precedence here that it takes everywhere else: the
flag, then the environment, then the platform default. The command never opens
a database, prints credentials, or creates files: a missing parent directory
shows up as a resolved path, nothing more.

## Inspect settings and feature flags

```bash
agentic-odi settings flags list
agentic-odi settings flags get experimental_connectors
agentic-odi settings flags set experimental_connectors true
agentic-odi settings flags reset
```

`experimental_connectors` gates the `connectors` group (`add`, `health`,
`ingest`). `auto_update` gates startup auto-update checks. `advanced_metrics`
gates detailed metrics output in `desired-outcomes evaluate`. `developer_mode`
gates raw MCP trace debugging.

## Manage your profile and run setup

```bash
agentic-odi profile show
agentic-odi profile show --json
agentic-odi profile set --product-name "My Product" --domain "acme.test"
agentic-odi profile set --clear core_problem --clear current_focus
agentic-odi profile path
agentic-odi setup       # interactive baseline wizard
```

`profile show` prints the baseline fields; add `--json` to emit the raw JSON.
Unset fields render as `—` and explicitly empty strings as `(empty)`.
`profile set` updates any subset of baseline fields with explicit options.
Use `--clear <field>` (repeatable) to unset `product_name`, `domain`,
`primary_user`, `business_model`, `core_problem`, or `current_focus`; an
unknown name exits 2, and clear is applied after set options in the same call.
`profile path` prints the baseline file path. `setup` runs the interactive
baseline wizard. Before `setup` overwrites an existing baseline it writes a
dated `baseline.json.bak-<UTC>` copy beside it and keeps only the newest five,
so the config directory does not grow without bound.

When a profile file cannot be read, parsed, or validated, `profile show`,
`profile set` and `setup` print one sentence naming the file and the reason,
then exit 1. A permissions problem says `Could not read <path>: permission
denied`; malformed JSON says `<path> is not valid JSON: <reason> (line N,
column M)`.

Unknown keys in `baseline.json` or `llm_profile.json` are ignored when at least
one known key is present. A DEBUG line names the dropped keys; set
`AGENTIC_ODI_LOG_LEVEL=DEBUG` to see it. A file whose JSON root is not an
object, or that has no known keys, exits 1 as an invalid profile. `profile set`
and `setup` save the known fields only, so unknown keys are dropped from the
file on the next save.

## Manage Customer Outcomes

Customer Outcomes link customer value to business value. The `local` backend
writes to the shared SQLite store with no server required; add `--backend mcp`
to route through a running MCP server (`python -m agentic_odi_mcp_server`). The group is also
available under its historical name `outcomes`.

```bash
# Add a Customer Outcome
agentic-odi customer-outcomes add --job-id <job-id> \
  --direction minimize --unit "time" --object "to resolve setup errors" \
  --statement "Minimize the time to resolve environment setup errors when onboarding" \
  --importance 8.8 --satisfaction 3.2 \
  --category cost_reduction \
  --business-statement "Saves engineering hours and reduces early churn"

# Attach value metrics: repeatable JSON objects
agentic-odi customer-outcomes add --job-id <job-id> \
  --direction minimize --unit "time" --object "to resolve setup errors" \
  --statement "Minimize the time to resolve environment setup errors when onboarding" \
  --importance 8.8 --satisfaction 3.2 --category cost_reduction \
  --business-statement "Saves engineering hours" \
  --value-metric '{"name":"first response","direction":"minimize","unit_of_measure":"minutes","importance":7,"satisfaction":3}'

# List outcomes (optionally filtered, or as JSON)
agentic-odi customer-outcomes list
agentic-odi customer-outcomes list --job-id <job-id>
agentic-odi customer-outcomes list --json

# Get, update, delete
agentic-odi customer-outcomes get <outcome-id>
agentic-odi customer-outcomes update <outcome-id> --importance 9.0
agentic-odi customer-outcomes delete <outcome-id> --yes

# Compute an ODI Opportunity Score (top-level, also under the group)
agentic-odi score 8 2
agentic-odi outcomes score 8 2
agentic-odi customer-outcomes score 8 2
```

`score` applies the ODI opportunity formula,
`importance + max(importance - satisfaction, 0)`.

Set `AGENTIC_ODI_MCP_URL` (or `--mcp-url`) to point to a non-default server when
using `--backend mcp` (default: `http://localhost:8000/mcp`).

## Record what customers use today

An opportunity score says a need is unmet; it does not say whether a solution
exists and is merely disliked. The `alternatives` group records the alternatives
in play for each Job — a product, a service, a workaround, a manual process, or
`nothing` — and rates each one against an outcome with the customer's own
`adequacy` (1–10). `nothing` is a real row and the most informative one, because
it is the evidence for a new-market bet.

```bash
# Record what the customer uses today for a Job
agentic-odi alternatives add --job-id <job-id> --name "Spreadsheet" --kind manual
agentic-odi alternatives add --job-id <job-id> --name "Nothing today" --kind nothing

# List the inventory for a Job
agentic-odi alternatives list --job-id <job-id>
agentic-odi alternatives links --job-id <job-id>   # every alternative with its outcome and adequacy

# Rate an alternative against an outcome with the customer's own adequacy
agentic-odi alternatives link <outcome-id> <alternative-id> --adequacy 7 --usage-n 12

# Show one outcome's inventory and its solution state
agentic-odi alternatives show <outcome-id>
```

`alternatives show` prints the explicit three-state result: `yes` when a
solution is recorded, `no — the customer uses nothing today` when the only link
is a `nothing` row, and `not yet inventoried — we have not asked` when there is
no link at all. Only `yes` means a solution exists; an empty inventory is never
rendered as "no solution".

## Schedule Work

Schedule, inspect, cancel, and trigger background cloud agent work tasks:

```bash
# Schedule a task
agentic-odi schedule create --name "Nightly ODI Audit" --expression "0 0 * * *" --trigger-type cron

# List, inspect, trigger, and cancel
agentic-odi schedule list
agentic-odi schedule list --json
agentic-odi schedule show <work-id>
agentic-odi schedule trigger <work-id>
agentic-odi schedule cancel <work-id>
```

## Typed links between entities

`links` records typed relationships between ODI entities (jobs, outcomes, evidence, and more). Links are stored in the local SQLite store and can be filtered by source, target, or relationship type.

```bash
# Create a typed link between two entities
agentic-odi links add --source-type job --source-id <id> --target-type job --target-id <id> --relationship-type relates_to

# List links (optionally filtered by source, target, or relationship type)
agentic-odi links list
agentic-odi links list --source-id <id> --json
agentic-odi links list --relationship-type relates_to --limit 10 --offset 0

# Remove a link by ID
agentic-odi links remove --link-id <link-id>
```

## Connectors

The `connectors` group manages external MCP integrations. See
[External Connectors](connectors.md) for presets, the connector registry, and
ingest behavior.

```bash
python -m agentic_odi_cli connectors catalog
python -m agentic_odi_cli connectors add mcp --preset github
python -m agentic_odi_cli connectors list
python -m agentic_odi_cli connectors list --json   # name, kind, url, enabled per connector
python -m agentic_odi_cli connectors health --name github
python -m agentic_odi_cli connectors ingest --name github
python -m agentic_odi_cli connectors ingest --name github --dry-run   # preview only
```

## Diagnosing a failed start

`odi doctor` aggregates the local checks that explain why the Studio will not
start: the CLI and package versions, Python and uv, the workspace root, the SPA
build, the database path and its integrity, both ports, the model, the connector
registry, and directory permissions. Every check is read-only; doctor never
creates the database and never starts a server.

```bash
odi doctor                 # PASS/WARN/FAIL/SKIP per check, plus what to try
odi doctor --json          # one machine-readable object on stdout
odi doctor --offline       # skip the network checks
odi doctor --timeout 5     # seconds per network check (default 2)
```

Exit code `0` means every check passed or warned, `1` means at least one failed,
and `2` means doctor could not run. Failed HTTP probes report `HTTP <code>: <detail>`,
using the response's error message or a short excerpt of the body. Credentials
are never printed: the values of `AGENTIC_ODI_API_KEY` and the studio token are
redacted, and URL userinfo is stripped. Doctor reads the shared sidecar token
(load-only) and sends it only to loopback `/api` probes.

## Updates

`odi update` checks for and installs a new binary release. Auto-update is on by
default; disable it with `--no-update` for one run or
`AGENTIC_ODI_NO_UPDATE=1` globally. Release metadata and checksums are capped at
1 MB. The archive streams into a temporary file beside the destination under a
256 MiB cap and replaces it only after the checksum verifies; temporary files are
removed on failure or interruption. See [Installation](installation.md).

