# Studio User Profile — Design Spec

**Date:** 2026-12-06
**Status:** Implemented

## Intent

Give Agentic ODI Studio a cohesive, local-first **User Profile** experience — display name, profile photo or monogram accent, appearance (`System` / `Light` / `Dark`), and interface density (`Comfortable` / `Compact`) — while remaining radically honest that authentication, accounts, and cloud sync are deferred.

## Key Design Decisions

1. **Left-hand drawer anchor (`LeftDrawer`):** The profile chip and Radix `Popover` live in the left-hand navigation drawer rather than the top `ShellBar`, keeping the center-stage canvas and conversation 100% distraction-free when the drawer is collapsed.
2. **Single source of truth:** Reuses `studio.displayName`, `LocalAnonymousSession` (`src/bff/auth/session.ts`), `StudioBrief`, and `theme.ts` OS fallback. `Your name` lives in **Settings → Profile** rather than being duplicated in **Settings → Data**.
3. **Radical honesty:** No fake email, fake plan badge, or dead sign-out button. Account status reads directly from `LocalAnonymousSession` and labels sign-in & cloud sync as **Coming soon**.
4. **Client-side avatar safety:** Uploaded photos are validated (`image/png`, `image/jpeg`, `image/webp`, `image/gif`, ≤ 5 MB; SVG explicitly rejected) and center-cropped + downscaled to `128×128` JPEG before saving to `studio.profile` in `localStorage`.
5. **Token-only styling:** All 6 avatar accent tones (`neutral`, `indigo`, `emerald`, `amber`, `rose`, `sky`) and `data-density="compact"` rules live in `apps/studio/src/styles/theme.css`.
