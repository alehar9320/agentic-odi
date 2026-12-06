## Maintainer TL;DR
> Users exploring a starter reference now see a provenance strip naming the reference (e.g., YC RFS · Winter 2027) with one-click actions to switch references or transition cleanly to their own context. The strip reuses existing cleanup logic to remove only deterministic REF-* and SAMPLE-* records, never touching user-created data.

## Summary of Changes
- **Core Logic:** Extended `sampleCleanup.ts` with `isStarterRecordId()` and `starterRecordsIn()` to detect and plan removal of deterministic `REF-<slug>-*` starter reference IDs alongside existing `SAMPLE-*` IDs. Added a compact reference-mode strip in `ChatStage.tsx` that appears only when `brief?.starter_reference` is set, showing the reference title, external source link, and two action buttons.
- **Targeted Scope:**
  - `apps/studio/src/onboarding/sampleCleanup.ts` — added `isStarterRecordId()` and `starterRecordsIn()`
  - `apps/studio/src/onboarding/sampleCleanup.test.ts` — unit tests for REF-* detection, mixed cleanup, and user-record preservation
  - `apps/studio/src/components/chat/ChatStage.tsx` — reference strip UI with "Try another reference" and "Start with my own context" handlers
  - `apps/studio/src/components/chat/ChatStage.test.tsx` — component tests for strip visibility, accessibility, and both action flows
  - `apps/studio/src/styles/mainstage.css` — styles for the reference strip (badge, title, source link, action buttons)

## Linked Issues & Context
- Closes #1394

## Verification & Scoped Tests Executed
- [x] Ran targeted test: `npm --prefix apps/studio test -- src/onboarding/sampleCleanup.test.ts src/components/chat/ChatStage.test.tsx` (Pass - 41 tests)
- [x] Verified zero regressions in immediate module scope
- [x] Typecheck: `npm --prefix apps/studio run typecheck` (Pass)
- [x] Lint: `npm --prefix apps/studio run lint` (Pass - 0 errors, only pre-existing warnings)

## Safety & Risk Self-Assessment
- **Assigned Risk:** risk:low
- **Breaking Changes:** None
- The change adds new UI and cleanup logic without modifying existing behavior for users not in starter reference mode. Cleanup is idempotent and resilient to sidecar-offline errors (matching FirstRunWizard.tsx's startOwn pattern). The reference strip only renders when `brief?.starter_reference` is present, which is set by the dependent issues #1391/#1393.