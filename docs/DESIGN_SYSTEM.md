# PeopleOS design system

Tokens live in `apps/web/src/styles.css` as CSS variables, which swap for dark mode, and are exposed to Tailwind via `@theme inline`.

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `primary` / navy | `#111F38` | `#D8E1ED` | Primary actions, sidebar, avatar |
| `silver` | `#D8E1ED` | — | Brand accent, selection |
| `bg` | `#F2F5F9` | `#0B1220` | App background |
| `surface` | `#FFFFFF` | `#121B2D` | Cards, dialogs, inputs |
| `ink` | `#172033` | `#E6ECF5` | Primary text |
| `muted` | `#556178` | `#9AA7BD` | Secondary text |
| `success` | `#167D69` | `#3FB89E` | Positive status |
| `danger` | `#C83D4D` | `#EC6F7D` | Errors, destructive actions |
| `warning` | `#9A5B0B` | `#E2A24A` | Demo banner, notice period |
| `series-1` / `series-2` | `#257DE0` / `#F47230` | `#338CED` / `#E76624` | Chart series (validated for colour-vision deficiency; the chart has a table view because orange is below 3:1 on white) |

- **Type:** Inter Variable (self-hosted), 14px base, tabular numerals for figures.
- **Radii:** cards 10px, controls 7px. **Shadows:** `shadow-card` (subtle), `shadow-pop` (menus, dialogs).
- **Components** (`apps/web/src/components/ui`): Button/IconButton, Field/Input/Select/Textarea/Checkbox, Card, Badge, Alert, Skeleton, EmptyState, Dialog/ConfirmDialog (native `<dialog>`), Table/Th/Td/Pagination, PageHeader with breadcrumbs, Toast.
- **Accessibility:** visible focus ring on every interactive element, skip link, labelled landmarks, `aria-sort` on sortable headers, combobox semantics for search pickers, roving tabindex for tabs, `aria-live` toasts and pagination, `prefers-reduced-motion` respected.
