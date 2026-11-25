# Canvas-primary stage with a peek drawer — plan

**Date:** 2026-11-23  
**Status:** implemented, except drill (see "Deferred")  
**Scope:** `apps/studio` shell only. No sidecar, MCP, or ODI model changes.  
**Reuses:** existing `WorkspacePanel` (the lens), existing `ThreadComposer`, `ChatStage`, `OutcomeCard`. No new dependencies.

## Reuses ladder

- Reuse what exists: `WorkspacePanel`, `ChatStage`, `ThreadComposer`, `OutcomeCard`, `StudioContext` (activePanel/openPanel/closePanel/ask/focusComposer via composerFocus), theme.css classes.
- Use what is declared: nothing new to declare; no new packages.
- Copy with ledger: none.
- Write new: the stage mode state, the canvas-stage shell layout, the peek drawer overlay, drill state.

## Atomic changes (each reviewable, later depends on earlier)

1. **Mode flag.** Add `stageMode: "thread" | "canvas"` to `StudioContext`. It is **derived** from the right region's detail (`activePanel && activePanel !== "settings" ? "canvas" : "thread"`, #735), not stored beside it: a second copy of the same fact is the drift the region contract exists to prevent. Closing the lens therefore returns to the thread with no extra setter. Settings is the one panel that keeps the split: it is a form that wants the conversation beside it, not a lens on what the conversation produced, and putting it on the stage hid the transcript and docked the composer underneath the form.
2. **Canvas stage shell (`App.tsx`).** In canvas mode render the active lens in the stage and the composer as a dock (~64% width, centered, same `ThreadComposer`). Keep `ChatStage` mounted and hidden; preserve transcript scroll. Thread mode renders today's `stage__split` only when no lens is open.
3. **Peek drawer.** Card selection sets a peek target. Render the existing detail inside an overlay (320px, right side, radius aligned with cards) that does not shrink the canvas width. Escape and the close control clear peek and restore focus to the card.
4. **Drill — deferred.** The plan called for a drill control that replaces the grid with one metric full-stage. No control in the shipped canvas names a metric, so there is nothing to drill into yet and the state would be written by no one. The `drill` slot was removed rather than shipped dead; when a lens offers drillable metrics, drill lands with the control that sets it.
5. **Return to thread.** Composer focus and "Talk about this" set `stageMode` to `thread`. `peek`/`drill` stay stored so reopening the lens restores them. Escape in thread mode focuses the composer (today's behavior).
6. **Tests.** `App.test.tsx` covers the mode switch (lens is the stage, composer docks, transcript stays mounted and hidden), Escape returning to the thread with the composer focused, and the peek drawer opening over an unchanged canvas. Escape order is pinned: the drawer closes first, the lens on the second press. The 1023px sheet path is unchanged (`WorkspacePanel` keeps its sheet branch and its own tests); reduced motion is the existing `lens-in` animation, which the drawer does not add to.

## Experience mapping (from design doc)

- Thread mode (no lens): rail + transcript + composer. Unchanged.
- Canvas mode (lens open): lens is the stage; composer is a dock along the bottom of the stage; transcript hidden, still mounted, returns with scroll position. Settings keeps thread mode.
- From a card: Peek = overlay drawer over canvas, canvas width unchanged; Drill = lens body replaces grid, drawer closes, Back restores grid; Talk about this = thread mode, composer focused, selection named in next turn.
- Escape order: dialog, then streaming stop, then close peek or drill, then focus the composer.

## Non-goals (explicitly out of scope)

- No new lenses, card designs, or ODI scoring.
- No new dependency.
- No change to the rail's chip rule.
- Mobile sheet at max-width: 1023px stays a modal sheet.

## Verification

Default tier: `npm --prefix apps/studio test -- --run` (studio units, jsdom), `npm --prefix apps/studio run lint`, `npm --prefix apps/studio run typecheck`.
