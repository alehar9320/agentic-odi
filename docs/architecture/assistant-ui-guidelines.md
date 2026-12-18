# assistant-ui guidelines

The Studio builds its conversational interface on `@assistant-ui/react`,
`@assistant-ui/core`, and `@assistant-ui/react-markdown`. These guidelines
define how upstream assistant-ui patterns and copy-in registry Elements are
adapted into Living Studio without introducing a second runtime store, bypassing
ODI server-side validation, or colliding with Studio styling.

For capability-by-capability tracking, see
[The assistant-ui ledger](../assistant-ui-ledger.md).

## 1. Visual design boundary

Visual design tokens, color roles, typography scales, layout spacing, and
surface themes are owned separately by the Studio's
[design.md](../../apps/studio/design.md) specification
and `apps/studio/src/styles/theme.css`. This document governs runtime integration,
primitives, component boundaries, and privacy rules only — do not rewrite global
theme variables as part of adopting upstream primitives or Elements.

## 2. Single external-store bridge

- `useExternalStoreRuntime` in `apps/studio/src/assistant/StudioRuntime.tsx` is
  the single bridge between `StudioContext` and `AssistantRuntimeProvider`.
- Every message and part enters the runtime through `toThreadMessageLike`
  (`apps/studio/src/assistant/convert.ts`).
- Optional capabilities switch on by adding one handler or adapter on that
  bridge (`attachments`, `dictation`, `speech`, `queue`, `onEdit`, `onReload`,
  `onCancel`, `onRespondToToolApproval`), keeping browser-only BFF parity (`IndexedDB`
  and local SQLite sidecar stores) intact.
- **Never add a second message store or cloud sync runtime:** `useLocalRuntime`,
  `useAssistantTransportRuntime`, `ThreadHistoryAdapter` double-writes, and
  cloud-only adapters (`AssistantCloud`, `useRemoteThreadListRuntime`) stay out
  of the Studio.

## 3. Depend on behaviour, vendor only presentation

Per [Reuse first](reuse.md) and [Vendor alley](vendor.md):

1. **Behaviour comes from npm packages.** Stream handling, runtime state,
   keyboard navigation resources, approval gates, attachment primitives, and
   trigger detection stay in `@assistant-ui/react`, `@assistant-ui/core`, and
   `@assistant-ui/react-markdown` rather than being copied into the repo.
2. **Copied registry Elements live under `apps/studio/src/vendor/`.** Each copy
   must carry a provenance header (`// vendored: <source> — <SPDX> — retrieved
   <date> — local edits: <what>`), a sorted entry in
   `apps/studio/vendor.lock.json`, an allowlisted SPDX licence (`MIT`,
   `Apache-2.0`, `BSD-2-Clause`, `ISC`, or `0BSD`), and `<= 400` changed vendored
   lines per pull request.
3. **Strip unrequested kit wrappers.** Upstream registry Elements typically
   arrive with Tailwind classes, shadcn helpers, and `lucide-react` icons. Map
   presentation markup onto Studio classes (such as `.source-chip`,
   `.aui-composer-trigger-popover`, or `.aui-badge`) and Studio icon components
   when an additional wrapper adds bundle weight without product behaviour, and
   record every declared dependency in [Vendor alley](vendor.md).
4. **Never import product state inside `src/vendor/`.** Vendored components
   accept plain props only and cannot import from `state/`, `api/`,
   `assistant/`, or `bff/`. Wrap them in `apps/studio/src/components/` where
   product hooks belong.

## 4. Transcript, composer, and tool conventions

- **Conditional rendering:** Use `AuiIf` (`ThreadPrimitive.Messages` / `Conversation.tsx`
  / `ThreadComposer.tsx`) consistently rather than mixing `ThreadPrimitive.If`
  and `ComposerPrimitive.If` in the same tree.
- **Turn and part composition:** Keep `MessagePrimitive.Root` +
  `MessagePrimitive.Parts` (`parts.tsx`) as the transcript rendering spine. Work
  grouping (`workGrouping.ts`) must never fold a pending write approval inside a
  collapsed disclosure (`ChainOfThoughtPrimitive` is rejected for that reason).
- **Action bars:** Compose turn actions via `ActionBarPrimitive` and move
  secondary controls into `ActionBarMorePrimitive` when an action row grows
  beyond core turn operations.
- **Composer triggers and lazy mounting:** Wrap trigger inputs in
  `ComposerPrimitive.TriggerPopoverRoot`, coordinate ARIA attributes via
  `unstable_useTriggerPopoverAriaProps`, and respect IME composition
  (`event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229`) before
  handling `Enter`, `Tab`, `ArrowUp`, `ArrowDown`, or `Escape`. Mount stateful
  `TriggerPopover` behaviour children lazily when draft text is non-empty
  (`text !== ""`) so empty-composer initial mounts incur zero extra `setBehavior`
  state flushes on boot.
- **Markdown and code blocks:** Wire `MarkdownTextPrimitive` code-block chrome
  through `memoizeMarkdownComponents` and `useIsMarkdownCodeBlock`, never load
  `rehype-raw`, and mark tool traces, approval cards, and generated UI surfaces
  with `data-aui-quote-selectable="false"` so quotes stay anchored to prose.
- **Tool UI and generative surfaces:** The sidecar and MCP server own tool
  execution, consent approvals, and catalog validation (see
  [The generative UI protocol](ui-protocol.md)). Do not introduce client-side
  tool execution (`makeAssistantTool`, `defineToolkit`) or unvalidated arbitrary
  model HTML/UI rendering (`GenerativeUIRender`).

## 5. Privacy and protocol safety

- **Zero external beacons or third-party requests:** When adapting upstream
  registry components, remove any implicit remote network fetches (for example,
  external favicon services on citation badges). Render local UI glyphs or
  metadata from the verified store instead.
- **Allowlist link protocols:** Always parse and validate href strings against an
  explicit protocol allowlist (`http:` and `https:` only) before rendering
  clickable anchors; fall back to inert non-navigating chips when an href is
  absent or uses an unsafe scheme.
- **Local-first user signals:** Ratings, drafts, attachments, and conversation
  trees remain local to the device (`studio.db` / browser storage) and are never
  uploaded to third-party telemetry endpoints.
