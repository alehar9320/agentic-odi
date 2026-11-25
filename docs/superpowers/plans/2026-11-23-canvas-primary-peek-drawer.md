# Canvas-primary stage with a peek drawer — plan

**Date:** 2026-11-23  
**Status:** in progress  
**Scope:** `apps/studio` shell only. No sidecar, MCP, or ODI model changes.  
**Reuses:** existing `WorkspacePanel` (the lens), existing `ThreadComposer`, `ChatStage`, `OutcomeCard`. No new dependencies.

## Reuses ladder

- Reuse what exists: `WorkspacePanel`, `ChatStage`, `ThreadComposer`, `OutcomeCard`, `StudioContext` (activePanel/openPanel/closePanel/ask/focusComposer via composerFocus), theme.css classes.
- Use what is declared: nothing new to declare; no new packages.
- Copy with ledger: none.
- Write new: the stage mode state, the canvas-stage shell layout, the peek drawer overlay, drill state.

## Atomic changes (each reviewable, later depends on earlier)

1. **Mode flag.** Add `stageMode: "thread" | "canvas"` beside `activePanel` in `StudioContext`. Opening a lens sets `canvas`; closing the lens or focusing the composer sets `thread`. Add `setStageMode`, `openLens` (sets canvas), `closeLens` (sets thread). `activePanel == null` implies thread.
2. **Canvas stage shell (`App.tsx`).** In canvas mode render the active lens in the stage and the composer as a dock (~64% width, centered, same `ThreadComposer`). Keep `ChatStage` mounted and hidden; preserve transcript scroll. Thread mode renders today's `stage__split` only when no lens is open.
3. **Peek drawer.** Card selection sets a peek target. Render the existing detail inside an overlay (320px, right side, radius aligned with cards) that does not shrink the canvas width. Escape and the close control clear peek and restore focus to the card.
4. **Drill.** A drill control sets `drill` to that metric and clears peek. The lens shows that metric full-stage. Back clears drill and restores grid scroll.
5. **Return to thread.** Composer focus and "Talk about this" set `stageMode` to `thread`. `peek`/`drill` stay stored so reopening the lens restores them. Escape in thread mode focuses the composer (today's behavior).
6. **Tests.** Mode switch, overlay does not shrink canvas, drill back restores scroll, Escape order, focus return, reduced motion, 1023px sheet unchanged.

## Experience mapping (from design doc)

- Thread mode (no lens): rail + transcript + composer. Unchanged.
- Canvas mode (lens open): lens is the stage; composer is a dock along the bottom; transcript hidden, still mounted, returns with scroll position.
- From a card: Peek = overlay drawer over canvas, canvas width unchanged; Drill = lens body replaces grid, drawer closes, Back restores grid; Talk about this = thread mode, composer focused, selection named in next turn.
- Escape order: dialog, then streaming stop, then close peek or drill, then focus the composer.

## Non-goals (explicitly out of scope)

- No new lenses, card designs, or ODI scoring.
- No new dependency.
- No change to the rail's chip rule.
- Mobile sheet at max-width: 1023px stays a modal sheet.

## Verification

Default tier: `npm --prefix apps/studio test -- --run` (studio units, jsdom), `npm --prefix apps/studio run lint`, `npm --prefix apps/studio run typecheck`.
