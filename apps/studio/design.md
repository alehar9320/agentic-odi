# Living Studio Design System

> **Authoritative Visual Contract.** `apps/studio/src/styles/theme.css` implements these tokens; `apps/studio/src/vendor/index.css` bridges them to Tailwind v4 (`@theme inline`) for vendored `assistant-ui` / `shadcn` (`new-york`, `neutral`) components.

---

## 1. Canonical Token Contract

All color, typography, spacing, radius, and motion values live in `apps/studio/src/styles/theme.css` (`:root` for dark, `html.theme-light` for light, and `@media (prefers-contrast: more)` for high-contrast).

| Token | Dark (`:root`) | Light (`html.theme-light`) | Role |
|---|---|---|---|
| `--background` | `#0a0a0a` | `#ffffff` | App canvas |
| `--foreground` | `#fafafa` | `#0a0a0a` | Primary ink (≥ 18.9:1 on bg) |
| `--card` | `#141414` | `#ffffff` | Raised panels, cards, dialogs |
| `--card-foreground` | `#fafafa` | `#0a0a0a` | Ink on cards |
| `--popover` | `#171717` | `#ffffff` | Menus, popovers, tooltips |
| `--popover-foreground` | `#fafafa` | `#0a0a0a` | Ink on popovers |
| `--primary` | `#8b8cf8` | `#4a4ac0` | ODI brand accent & interactive primary (≥ 5.19:1 on all surfaces) |
| `--primary-strong` | `#6366f1` | `#4f46e5` | Pressed/gradient primary |
| `--primary-foreground` | `#05060a` | `#ffffff` | Ink on `--primary` / `--primary-strong` (≥ 4.53:1) |
| `--secondary` | `#262626` | `#f5f5f5` | Secondary button / pill surface |
| `--secondary-foreground` | `#fafafa` | `#0a0a0a` | Ink on `--secondary` |
| `--muted` | `#1f1f1f` | `#f5f5f5` | Subtle surface / well |
| `--muted-foreground` | `#a3a3a3` | `#5c5c5c` | Secondary / helper ink (≥ 5.6:1 on all surfaces) |
| `--accent` | `#262626` | `#ebebeb` | Hover / active item surface |
| `--accent-foreground` | `#fafafa` | `#0a0a0a` | Ink on `--accent` |
| `--destructive` | `#ff6467` | `#c10007` | Error / destructive ink & fill (≥ 5.24:1) |
| `--destructive-foreground` | `#0a0a0a` | `#ffffff` | Ink on `--destructive` fill (≥ 6.42:1) |
| `--success` | `#4ade80` | `#137a3a` | Positive status / opportunity (≥ 4.55:1 on all surfaces) |
| `--warning` | `#f0b34a` | `#9a4a06` | Caution / estimate status (≥ 5.34:1 on all surfaces) |
| `--border` | `rgba(255, 255, 255, 0.12)` | `rgba(10, 10, 10, 0.12)` | Default hairline border |
| `--border-strong` | `rgba(255, 255, 255, 0.22)` | `rgba(10, 10, 10, 0.22)` | Emphasized border |
| `--input` | `#737373` | `#828282` | Form control borders (≥ 3.22:1 on all surfaces) |
| `--ring` | `#8b8cf8` | `#4a4ac0` | Focus-visible ring (≥ 5.19:1) |
| `--scrim` | `rgba(0, 0, 0, 0.72)` | `rgba(10, 10, 10, 0.45)` | Modal backdrop |
| `--shadow-color` | `#000000` | `#0a0a0a` | Base color for `color-mix()` shadows |
| `--shadow-dialog` | `0 24px 48px rgba(0, 0, 0, 0.6)` | `0 24px 48px rgba(10, 10, 10, 0.18)` | Dialog elevation shadow |
| `--font-sans` | `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif` | *(inherited)* | UI body font |
| `--font-mono` | `ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace` | *(inherited)* | Code / numeric font |
| `--font-display` | `"Source Serif 4", Georgia, "Times New Roman", Times, serif` | *(inherited)* | Editorial display headings |

---

## 2. Rules for Contributors & Agents

1. **No raw color literals in rules:** Never write `#hex`, `rgb()`, or `rgba()` outside `:root`, `html.theme-light`, or `@media (prefers-contrast: more)` custom-property definitions in `src/styles/theme.css`. (`src/styles/colors.test.ts` enforces this at build time.)
2. **Translucent tints & shadows:** Use `color-mix(in srgb, var(--<token>) <pct>%, transparent)` instead of hardcoded `rgba()`.
3. **Vendored `assistant-ui` / `shadcn` components:** Components under `src/vendor/` use Tailwind v4 utilities (`bg-background`, `text-foreground`, `text-muted-foreground`, `bg-primary`, `text-primary-foreground`, `bg-card`, `bg-muted`, `bg-accent`, `border-border`, `border-input`, `ring-ring`) bridged via `@theme inline` in `src/vendor/index.css`.
4. **No legacy token names:** `--bg`, `--bg-raised`, `--text`, `--faint`, `--line`, `--line-strong`, `--surface`, `--surface-hover`, `--green`, `--amber`, `--red`, `--font`, `--mono`, and `--studio-*` are retired and must not be reintroduced.

---

## 3. Scales (Type, Spacing, Radius, Leading, Motion)

- **Type scale:** `--text-2xs: 0.64rem`, `--text-xs: 0.72rem`, `--text-sm: 0.78rem`, `--text-base: 0.875rem`, `--text-lg: 1rem`, `--text-xl: 1.15rem`, `--text-2xl: 1.4rem`, `--text-3xl: 1.8rem`, `--text-4xl: 2.25rem`.
- **Spacing scale (4px grid):** `--space-1: 4px`, `--space-2: 8px`, `--space-3: 12px`, `--space-4: 16px`, `--space-5: 24px`, `--space-6: 32px`, `--space-7: 48px`, `--space-8: 64px`.
- **Corner radii:** `--radius-sm: 6px`, `--radius-md: 12px`, `--radius-lg: 18px`, `--radius-pill: 999px`.
- **Leading:** `--leading-tight: 1.15`, `--leading-snug: 1.3`, `--leading-normal: 1.5`, `--leading-relaxed: 1.65`.
- **Motion:** `--motion-instant: 0ms`, `--motion-fast: 120ms`, `--motion-base: 180ms`, `--motion-slow: 280ms`, `--motion-loop: 1600ms`; `--ease-out: cubic-bezier(0.16, 1, 0.3, 1)`, `--ease-in-out: cubic-bezier(0.2, 0.8, 0.2, 1)`, `--ease-spring: cubic-bezier(0.175, 0.885, 0.32, 1.22)`.

---

## 4. Accessibility Floor

- **WCAG 2.1 AA:** Every text token against every surface token ≥ **4.5:1**; every filled-control ink pair ≥ **4.5:1**; every interactive boundary / focus ring (`--input`, `--ring`) ≥ **3.0:1**.
- **`@media (prefers-contrast: more)`:** Promotes `--muted-foreground` to ≥ **7.0:1** (AAA) on `--background` in both themes (`#c6cad3` dark, `#3a4050` light) and thickens borders to `1.5px`.
- **`@media (prefers-reduced-motion: reduce)`:** Collapses `--motion-fast`, `--motion-base`, `--motion-slow`, and `--motion-loop` to `0ms`.
- **`@media (prefers-reduced-transparency: reduce)`:** Drops `backdrop-filter` and forces opaque `--card` surfaces.
