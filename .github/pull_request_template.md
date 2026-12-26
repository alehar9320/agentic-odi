## Summary

<!-- What changed, and why. One or two sentences is enough.
     For non-trivial design rationale, summarize it here (or in a collapsible
     <details> block / linked issue) instead of committing spec or plan files. -->

## What a person experiences

<!-- The user-visible change, in user terms. Not a list of files. -->

## What changed

<!-- Registers touched: none | generated (<script>) -->

<!-- The behavior, files, or commands a reviewer should look at. -->

- Registers touched: none | generated (<script>)

## How this was verified

<!-- The exact commands you ran and what they printed. "Tests pass" alone does
     not tell a reviewer what was covered. -->

- [ ] Tests pass and docs are updated for behavior, command, or link changes.
- [ ] Product screenshots posted to this PR by the `pr-screenshots` CI job.
- [ ] If this changes the Studio or Worker, I checked `/` on the Cloudflare preview.
- [ ] If this changes `/api/*` or Worker behavior, I checked the expected response with and without `SIDECAR_URL`.

## What this does NOT do

<!-- The explicit scope boundary. Name the adjacent work this PR leaves out. -->

## Diff summary (for machine-generated work)

<!-- Machine-generated PRs must state the true numbers, not the planned ones. -->

- Files changed:
- Tests added:
- Net line delta:

<!-- Verification tiers: say which tier was the highest one the author ran,
     and which were skipped and why. The tiers are named in
     .agents/workflows/test.md: fast (`--changed`, the bar for opening a PR),
     default (before merge review), and
     full (CI's job). A PR that ran only the fast tier must not read as if it
     ran the default tier, and a PR that ran nothing must say so. -->
- Highest tier run:
- Tiers skipped:

## Mock/stub disclosure

<!-- List anything simulated, stubbed, or faked. Write "none" when nothing is. -->

## Machine-readable diff summary

<!-- Replace the values with the true numbers. The `PR guardrails` check fails
     when this block disagrees with the cumulative diff by more than 20%
     (`changed_files`, `tests_added`) or by more than 10 lines (`net_lines`).
     Leave the block out only when it cannot be filled in. -->

```json
{"changed_files": 0, "tests_added": 0, "net_lines": 0, "simulated": [], "breaking": []}
```

## Deployment

The `Deploy Worker` workflow (GitHub Actions) posts the Cloudflare preview URL on this PR. When Netlify secrets are configured, the `Studio fallback preview` workflow also posts a static Netlify preview URL. If a preview is missing, paste it here:

- Preview URL:
- [ ] No Worker-input changes (`apps/studio/**`, `infra/cloudflare/**`, `wrangler.jsonc`, `.github/workflows/deploy-worker.yml`), fork PR, or Cloudflare secrets not configured, so no preview is expected.
- [ ] Merging Worker-input changes to `main` will update the hosted Studio at https://agentic-odi.alehar.workers.dev/.

## Related issue

<!-- Closes #123, refs #456, or "none". -->

## Agent metadata

<!-- Coding agents: fill in the block below. It is read by the labeler
     workflow to tag this PR. Humans may leave it as-is; the defaults claim
     nothing. Keep the HTML comment markers exactly as they are, and keep the
     JSON on one line or pretty-printed — both parse. A block that cannot be
     parsed gets the "telemetry invalid" label.

     has_breaking_changes: true only if this changes behavior callers depend on.
     agent_confidence:     high | medium | low. "low" requests a deep dive. -->

<!-- AGENT_METADATA {"has_breaking_changes": false, "agent_confidence": "high"} -->
