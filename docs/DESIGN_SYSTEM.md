# PeopleOS design system

Tokens live in `apps/web/src/styles.css` as CSS variables, which swap for dark mode, and are exposed to Tailwind via `@theme inline`.

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `primary` | `#2350D8` | `#7A9CFF` | Primary actions, active tabs, links, focus accents |
| `primary-soft` | `#EAF0FE` | `#1A2853` | Selected rows, info badges, empty-state icons |
| `navy` / `sidebar` | `#0B1B36` → `#12274B` | `#070D1A` → `#0D1830` | Sidebar gradient, dashboard hero, sign-in panel |
| `sidebar-accent` | `#7EA0FF` | `#7A9CFF` | Active navigation marker |
| `bg` | `#F4F6FB` | `#0A1020` | App background |
| `surface` | `#FFFFFF` | `#111A2C` | Cards, dialogs, inputs |
| `ink` | `#0F1A2E` | `#E7EDF7` | Primary text |
| `muted` | `#5A667A` | `#9BA8BF` | Secondary text |
| `success` | `#12785F` | `#3FB89E` | Positive status |
| `danger` | `#C4364A` | `#EC6F7D` | Errors, destructive actions |
| `warning` | `#94570A` | `#E2A24A` | Demo banner, notice period |
| `violet` | `#6A45D1` | `#A78BFA` | Secondary stat accent |
| `series-1` / `series-2` | `#257DE0` / `#F47230` | `#338CED` / `#E76624` | Chart series (validated for colour-vision deficiency; the chart has a table view because orange is below 3:1 on white) |

- **Type:** Inter Variable (self-hosted), 14px base, tabular numerals for figures.
- **Radii:** cards 12px, controls 8px. **Shadows:** `shadow-card` (subtle), `shadow-card-hover` (clickable stat cards), `shadow-pop` (menus, dialogs), `shadow-button` (filled buttons).
- **Brand surfaces:** `.sidebar-surface`, `.brand-tile` (logo mark and avatars) and `.hero-surface` (dashboard welcome band, sign-in panel) live in `styles.css`.
- **Components** (`apps/web/src/components/ui`): Button/IconButton, Field/Input/Select/Textarea/Checkbox, Card, Badge, Alert, Skeleton, EmptyState, Dialog/ConfirmDialog (native `<dialog>`), Table/Th/Td/Pagination, PageHeader with breadcrumbs, Toast.
- **Accessibility:** visible focus ring on every interactive element, skip link, labelled landmarks, `aria-sort` on sortable headers, combobox semantics for search pickers, roving tabindex for tabs, `aria-live` toasts and pagination, `prefers-reduced-motion` respected.
