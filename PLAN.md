# Slice E0 — Visual Revamp, Compact Lists, Swipe Actions, Bulk Management & Song/Chart View (`v1.1.0`)

**Status:** Approved (Rev 4 — unanimous Plan Council PASS: Grok 4.7 9/10, Gemini 4 Neon 10/10, Claude Opus 5.5 9/10)
**Branch:** `feat/e0-visual-revamp` (from `main` @ `6223323`)
**Target Version:** `1.1.0` (`package.json`, Settings → About `v1.1.0-preview.<sha>` on preview)
**D1 / Sync Schema Migrations:** None (client-only slice; reuses existing D1 sync API and Dexie v1 tables + indexes including `setlistEntries.arrangementId`)
**New npm Dependencies:** None (uses already-installed `reka-ui@2.12.0` + `@floating-ui/*`, `@lucide/vue`, Tailwind CSS v4)

---

## 1. Acceptance Criteria & Detailed Design

### E0-01 — Hybrid Integrated Accent Bridge Theme & Performance Mode Parity (`main.css`, `index.html`, `vite.config.ts`)

1. **Strict Literal 3-Number `oklch(L C H)` App & Performance Tokens:** Every base color token inside the single `:root { ... }` (Light) and single `@media (prefers-color-scheme: dark) { :root { ... } }` (Dark) blocks BEFORE the single `@theme inline { ... }` block (consolidating the default `--perf-chord-*` literals there and removing duplicate lines 285–296), PLUS all 5 Performance Mode override blocks, is authored as an explicit literal 3-number `oklch(L C H)` value (no hex, no alpha slash syntax, no `var(...)` aliases on tested base tokens). All tinted pill/badge backgrounds in Light/Dark (`--key-pill`, `--section-chorus-bg`, `--section-bridge-bg`) use **`color-mix(in oklab, ...)`** (Cartesian OKLab interpolation — never polar `in oklch` with `oklch(1 0 0)` which shifts warm light tints toward pink!) and are modeled identically in OKLab inside `tests/unit/build/styles.test.ts`, while the 3 high-contrast Performance blocks use literal monochrome `oklch(L C H)` values for `--raised`, `--key-pill`, and `--section-*-bg`.
2. **Exact Verified OKLCH Token Specification (WCAG 2.2 AA `>= 4.5:1` Text, `>= 3:1` Non-Text):**
   - **Light Mode (Option 2 Base + Warm Gold Bridge):**
     - `--background`: `oklch(0.9808 0.0079 73.75)` (`#FCF8F3`)
     - `--foreground`, `--card-foreground`, `--popover-foreground`, `--secondary-foreground`, `--accent-foreground`: `oklch(0.2198 0.0104 39.29)` (`#1F1917`, 16.42:1 on `background`, 14.85:1 on `raised`)
     - `--card`, `--popover`: `oklch(1 0 0)` (`#FFFFFF`)
     - `--raised`, `--secondary`, `--muted`, `--accent`: `oklch(0.9471 0.0138 67.66)` (`#F4ECE4`)
     - `--muted-foreground`: `oklch(0.4748 0.0196 46.34)` (`#665953`, 6.73:1 on `card`)
     - `--primary`: `oklch(0.5371 0.1434 40.3)` (`#B04A22` Terracotta), `--primary-foreground`: `oklch(1 0 0)` (`#FFFFFF`, 5.46:1)
     - `--chord`: `oklch(0.5023 0.1226 48.14)` (`#9A4A18`, 6.24:1 on `card`)
     - `--key-pill`: `color-mix(in oklab, var(--chord) 10%, var(--card))`; `--key-pill-fg`: `oklch(0.4512 0.1125 47.41)` (`#863E12`, 6.68:1 on `card` tint, 5.77:1 on `raised` tint)
     - `--bridge`: `oklch(0.7507 0.1295 79.85)` (`#D9A441` Warm Gold — decorative Bridge rail, active star fill, status dot)
     - `--bridge-text`, `--section-bridge-fg`: `oklch(0.4937 0.102 71.26)` (`#85560B` — 6.30:1 on `#FFFFFF`, ≥ 5.6:1 on 14% OKLab gold tint over `card`, ≥ 5.1:1 on `raised`; also used as the active light-mode Favorite star outline stroke alongside `#D9A441` fill so non-text star contrast exceeds WCAG 1.4.11's 3:1 requirement)
     - `--section-chorus-fg`: `oklch(0.4823 0.1336 40.11)` (`#9A3D18`, ≥ 5.9:1 on 10% OKLab primary tint over `card`)
     - `--section-chorus-rail`: `oklch(0.5371 0.1434 40.3)` (`#B04A22`)
     - `--section-bridge-rail`: `oklch(0.7507 0.1295 79.85)` (`#D9A441`)
     - `--section-verse-fg`: `oklch(0.4071 0.018 50.46)` (`#524741`, ≥ 7.6:1 on `raised`)
     - `--section-verse-rail`: `oklch(0.6636 0.0186 61.82)` (`#9C9188`)
     - `--destructive`: `oklch(0.5003 0.1821 29.51)` (`#B42318`), `--destructive-foreground`: `oklch(1 0 0)` (`#FFFFFF`, 6.58:1)
     - `--border`, `--input`: `oklch(0.8941 0.0192 67.58)` (`#E5DACF`), `--ring`: `oklch(0.5023 0.1226 48.14)` (`#9A4A18`)
   - **Dark Mode (Option 1 Base + Terracotta Bridge):**
     - `--background`: `oklch(0.1838 0.0052 67.5)` (`#141210`)
     - `--foreground`, `--card-foreground`, `--popover-foreground`, `--secondary-foreground`, `--accent-foreground`: `oklch(0.9596 0.0091 78.28)` (`#F5F1EB`, 16.61:1 on `background`)
     - `--card`, `--popover`: `oklch(0.2158 0.0075 67.42)` (`#1C1916`)
     - `--raised`, `--secondary`, `--muted`, `--accent`: `oklch(0.255 0.0095 67.38)` (`#26221E`)
     - `--muted-foreground`: `oklch(0.7514 0.0168 73.63)` (`#B5ADA3`, 7.89:1 on `card`)
     - `--primary`: `oklch(0.7507 0.1295 79.85)` (`#D9A441` Warm Gold — also used for Dark active star stroke + fill, 7.78:1 on `card`), `--primary-foreground`: `oklch(0.1838 0.0052 67.5)` (`#141210`, 8.31:1)
     - `--chord`, `--key-pill-fg`, `--section-bridge-fg`: `oklch(0.7995 0.1284 78.73)` (`#EAB354`, 9.23:1 on `card`, ~7.0:1 on 14%–16% OKLab gold tint)
     - `--key-pill`: `color-mix(in oklab, var(--chord) 16%, var(--card))`
     - `--bridge`, `--bridge-text`, `--section-chorus-rail`: `oklch(0.7143 0.1208 47.24)` (`#E08A5E`, 6.64:1 on `card`)
     - `--section-chorus-fg`: `oklch(0.7799 0.1076 47.82)` (`#F0A27A`, 6.74:1 on 16% OKLab bridge tint over `card`)
     - `--section-bridge-rail`: `oklch(0.7507 0.1295 79.85)` (`#D9A441`)
     - `--section-verse-fg`: `oklch(0.8571 0.0128 75.35)` (`#D5CFC7`, ≥ 8.7:1 on 14% OKLab muted tint)
     - `--section-verse-rail`: `oklch(0.5669 0.0168 70.74)` (`#7D756C`)
     - `--destructive`: `oklch(0.6975 0.1586 26.5)` (`#F07167`), `--destructive-foreground`: `oklch(0.1838 0.0052 67.5)` (`#141210`, 6.46:1)
     - `--border`: `oklch(0.2927 0.0115 67.35)` (`#302B26`), `--input`: `oklch(0.328 0.012 67.35)`, `--ring`: `oklch(0.7507 0.1295 79.85)` (`#D9A441`)
   - **`@theme inline` Mappings:** Map `--color-raised`, `--color-chord`, `--color-key-pill`, `--color-key-pill-fg`, `--color-bridge`, `--color-bridge-text`, `--color-section-chorus-fg`, `--color-section-chorus-rail`, `--color-section-bridge-fg`, `--color-section-bridge-rail`, `--color-section-verse-fg`, `--color-section-verse-rail` alongside all existing `--color-*` tokens, and assert these mappings in `styles.test.ts`.
3. **Complete Performance Mode Token & Chord-Color Parity (All 7 Contexts):**
   - Apply one truthful chord-color mapping matching the UI labels in `en.ts:807-808` (`Neutral`, `Warm`, `High contrast`) across **all 7 blocks** (`:root` default light, `@media (prefers-color-scheme: dark)` default dark, `html[data-perf-theme='light']`, `html[data-perf-theme='dark']`, and the 3 `html[data-perf-contrast='high']` blocks):
     - **`--perf-chord-default` ("Neutral"):** literal `oklch(L C H)` matching `--foreground` (chroma `<= 0.02`: light `oklch(0.2198 0.0104 39.29)`, dark `oklch(0.9596 0.0091 78.28)`, high-contrast light `oklch(0 0 0)` with high-contrast light `--foreground: oklch(0 0 0)` aligned, high-contrast dark `oklch(1 0 0)`).
     - **`--perf-chord-accent` ("Warm"):** literal `oklch(L C H)` warm amber/terracotta (light `oklch(0.5023 0.1226 48.14)` `#9A4A18`, dark `oklch(0.7995 0.1284 78.73)` `#EAB354`, high-contrast light `oklch(0.42 0.14 45)`, high-contrast dark `oklch(0.86 0.14 75)`).
     - **`--perf-chord-contrast` ("High contrast"):** keep the distinct high-contrast blue/cyan literals across all 7 blocks (light `oklch(0.38 0.18 255)`, dark `oklch(0.82 0.15 225)`, high-contrast light `oklch(0.32 0.19 255)`, high-contrast dark `oklch(0.86 0.15 220)`).
   - `html[data-perf-theme='light']` and `html[data-perf-theme='dark']` replace ALL base stone tokens (`--background`, `--foreground`, `--primary`, `--muted-foreground`, `--border`, `--input`, etc. — removing alpha-slash syntax) with the Light/Dark Hybrid triplets verbatim and the same OKLab `--key-pill` / `--section-*-bg` tints, AND the 3 high-contrast Performance override blocks declare every semantic token (`--raised`, `--chord`, `--key-pill`, `--key-pill-fg`, `--bridge`, `--bridge-text`, `--section-*-bg`, `--section-*-fg`, `--section-*-rail`) as literal monochrome `oklch(L C H)` while the 3 `--perf-chord-*` options remain distinct. `styles.test.ts` asserts base-token equality between `:root`/dark `@media` and `data-perf-theme='light'`/`'dark'`.
   - Performance Mode keeps unified full-border tinted section cards (with tighter horizontal padding `px-3 py-3 sm:px-4` when `props.performance === true` so 24–32 px stage fonts preserve line width on 390 px iPhones). Visual Editor `.ce-chord-label` adopts `var(--chord)` and renders matching tonal section cards for both explicit and `{comment}` section headings.
4. **Reduced Motion, Focus Suppression, HTML & Manifest:**
   - Add `[data-slot='popover-content']` to `@media (prefers-reduced-motion: reduce)` alongside dialog/alert-dialog/dropdown-menu and assert it in `styles.test.ts`.
   - Suppress programmatic focus outlines strictly on `:focus` (`:is(h1, h2, h3, main, [data-programmatic-focus])[tabindex='-1']:focus { outline: none; outline-offset: 0; box-shadow: none; }`, dropping the `:focus-visible` rule), and add `data-programmatic-focus` on `ImportView.vue:1378` and `song-count`.
   - Update `index.html` `<meta name="theme-color">` (`#FCF8F3` light, `#141210` dark) and `vite.config.ts` single manifest values (`theme_color: '#141210'`, `background_color: '#FCF8F3'`).
   - Hide duplicate native WebKit search cancel button (`input[type='search']::-webkit-search-cancel-button { -webkit-appearance: none; }`).

### E0-02 — Slim 2-Row Library / Drafts Header, Portaled Filters Popover & Favorites Control

1. **Row 1 (View Header, outside `<LibraryGate>` preserving existing `listSongs.length > 0` / `hasDrafts` guards so empty-library CTAs never duplicate link names):**
   - `LibraryView.vue`: `<h1 id="library-heading" tabindex="-1" class="text-xl font-semibold tracking-tight">Library</h1>` + compact action links (`v-if="library.session !== null && library.listSongs.length > 0"`):
     - `New Song`: `<RouterLink :to="{ name: 'song-new' }" :aria-label="t('action.newSong')"><Plus aria-hidden="true" /><span class="sm:hidden">{{ t('action.newShort') }}</span><span class="hidden sm:inline">{{ t('action.newSong') }}</span></RouterLink>` (`"New"` is a substring of `"New Song"` — WCAG 2.5.3 compliant, preserves `link` named `t('action.newSong')`).
     - `Import Charts`: icon-only `<Download>` on `<sm` with `:aria-label="t('action.importCharts')"` and `<span class="hidden sm:inline">{{ t('action.importCharts') }}</span>` on `sm+` (`min-h-11 min-w-11`).
   - `DraftsView.vue`: compact `<h1 id="drafts-heading" tabindex="-1" class="text-xl font-semibold tracking-tight">Drafts</h1>` + `Start a Draft` (`v-if="library.session !== null && hasDrafts"`).
2. **Row 2 (Inside `SongList.vue`):**
   - Inline search bar: `<label for="library-search" class="sr-only">{{ t('library.search.label') }}</label>`, `<Input id="library-search" type="search" data-testid="library-search" :placeholder="t('library.search.placeholder')" ...>`, leading `<Search>` icon, and custom clear `<Button size="icon">` (`min-h-11 min-w-11`) when `search !== ''`.
   - Quick **Favorites** `<Toggle>` (`data-testid="filter-favorites"`, `size="icon"`, `min-h-11 min-w-11`, `:model-value="query.favorites"`, `:aria-label="t('library.filter.favorites')"` — sole Favorites filter control, avoiding duplicate accessible names when the Filters popover is open!).
   - **Filters & Sort Popover (`src/client/components/ui/popover/`):**
     - Portaled via Reka UI `PopoverPortal` (`z-50`, `collisionPadding={12}`, `data-slot="popover-content"`, explicit `w-80 max-w-[calc(100vw-1.5rem)]` so Reka's `min-width: max-content` wrapper never overflows 390 px, `:inert="readiness.resuming"`, Escape & outside-click close returning focus to trigger, no focus trap).
     - Trigger `<Button data-testid="filters-trigger" class="min-h-11 ...">` whose accessible name includes active filter count when `activeFilterCount > 0` (`sort !== 'title'`, `props.locked === undefined && status !== 'active'`, `language !== null`, `tags.length > 0`).
     - Inside popover: Sort (`#library-sort`), Show/Status (`#library-status`, `data-testid="filter-status"`, omitted when `props.locked === 'drafts'`), Language (`#library-language`, when `languages.length > 0`), and Tags `<ToggleGroup>` (`[data-testid="tag-check"]`, every `ToggleGroupItem` uses `wrap-anywhere break-words whitespace-normal text-left`).
3. **Active Filter Chips & Slim Meta Bar:**
   - Removable `min-h-11` active chips below Row 2 when `favorites`, non-default `status`, `language`, or `tags` are active (each wrapping safely with `wrap-anywhere`).
   - Slim meta row directly above the list card:
     - `<p data-testid="song-count" tabindex="-1" data-programmatic-focus aria-live="polite" aria-atomic="true">{{ countLine }}</p>` (**STRICTLY `countLine` only**, preserving all ~18 exact `toHaveText('N songs')` assertions!).
     - Sibling `<span class="text-xs text-muted-foreground">{{ sortLabel }}</span>`.
     - Right-aligned `Select` (`t('library.select')`) when not selecting; when `selecting === true`, ALWAYS render `Select all ({count})` (`format('library.selectAll', { count: results.value.length })`) and `Done` (`t('library.selectDone')`, keeping existing key used!) even when `selected.size === 0` (preserving `B2-2` & `B2-3`!).

### E0-03 — Compact `@container` Song & Setlist Rows (44×44 Compliant, Zero Clipping)

1. **Valid List Structure (`<ul> > <li>`):** `SongRow.vue` keeps `<li data-testid="song-row" :data-song="song.id" class="border-b last:border-b-0">` as the direct child of `<ul>`; `<SwipeRow>` renders **inside** the `<li>`.
2. **Row Geometry (~60–66 px on 390 px iPhone — cutting height nearly in half from ~120 px while guaranteeing `>= 44×44 px` bounding boxes and zero text clipping):**
   - Inside `SwipeRow`'s foreground (`@container flex items-center gap-2 px-3 py-1`):
     - Selection Checkbox (`v-if="selecting"`): `<label class="relative z-10 flex size-11 shrink-0 items-center justify-center"><Checkbox ... /></label>` (MR-5 `(2,2)` corner click passes cleanly).
     - Middle content column (`relative flex min-w-0 flex-1 flex-col justify-center`):
       - Line 1 (`flex items-center gap-2`): optional subtle 7 px Draft/Archived status dot (`aria-hidden="true"`) + `<RouterLink :to="{ name: 'song', params: { songId: song.id } }" class="inline-flex min-h-11 min-w-11 flex-1 items-center font-medium leading-snug wrap-anywhere break-words after:absolute after:inset-0 hover:underline">{{ song.title }}</RouterLink>` — own `<a>` bounding box is strictly `>= 44×44 px`, `textContent` is strictly `song.title` (`MR-1`, `MR-8`, `/^headerless-hymn$/` intact!), `after:absolute after:inset-0` extends tap hit area over Line 2, and `wrap-anywhere break-words` prevents clipping (`MR-10`).
       - Line 2 (`-mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 pb-1 text-xs text-muted-foreground`): optional `alternateTitle` (`wrap-anywhere`), `artist`, Draft/Archived `<Badge>`, tag `<Badge>`s (`wrap-anywhere`, zero `truncate`), and compact `Last edited {date}` shown when `sort === 'recent'` or when no artist/tags/badges exist.
     - Right side (`relative z-10 flex shrink-0 items-center gap-1`):
       - Monospace **Key pill** (`v-if="summary?.key"`, `<span class="rounded-md bg-key-pill px-2 py-0.5 font-mono text-xs font-semibold text-key-pill-fg" data-testid="song-key-pill">{{ summary.key }}</span>`).
       - Favorite `<Toggle size="icon">` (`size-11`, **sole `[aria-pressed]` control in the row**; active star uses explicit SVG stroke `--bridge-text` `#85560B` + fill `--bridge` `#D9A441` in Light mode, and stroke + fill `--primary` `#D9A441` in Dark mode — never relying solely on `currentColor` for light Warm Gold!).
3. **`SetlistsView.vue` Rows:** Valid `<ul> > <li data-testid="setlist-row">` with `<SwipeRow>` inside `<li>`, compact 2-line layout keeping the setlist title `<RouterLink>` **first in DOM order** inside `setlist-row` (`setlists-performance.spec.ts:86`, `milestone-d.spec.ts:289,859`, `milestone-d-webkit.spec.ts:73` select `locator('a').first()`), `date · N songs` + Archived badge, visible quick-Perform `<RouterLink data-testid="setlist-quick-perform">` (`v-if="item.entryCount > 0"`), plus `<ConfirmDialog>` (reusing `setlist.confirmDelete.*`) and `<LiveRegion role="alert">` + polite status `<LiveRegion>`.

### E0-04 — Edge-Safe Touch `SwipeRow.vue` & Full Non-Swipe Parity

1. **Gesture Mechanics (`src/client/components/ui/SwipeRow.vue`):**
   - Renders inside `<li>`; outer container uses `relative overflow-x-clip`.
   - Foreground uses `touch-action: pan-y` and CSSOM object `:style="{ transform: offset === 0 ? undefined : \`translate3d(${offset}px, 0, 0)\` }"` (CSP `style-src 'self'` safe).
   - **Touch/pen pointer policy (`e.pointerType !== 'mouse'`):** avoids breaking desktop mouse selection/link drag; E2E swipe tests dispatch synthetic touch `PointerEvent`s (`pointerType: 'touch'`, compatible across both Chromium and WebKit). Wrap `setPointerCapture` and `releasePointerCapture` in `try { ... } catch {}` so synthetic `PointerEvent`s without an active browser pointer never throw `NotFoundError`.
   - **Viewport edge deadzones:** Ignore starts within `28 px` of either viewport edge (`e.clientX < 28 || e.clientX > window.innerWidth - 28`).
   - **Target & direction guard:** Ignore starts on `input, select, textarea, [role="dialog"]` or horizontally scrollable `<pre>` elements. Acquire capture only **after** locking horizontal direction (`|dx| > 12` and `|dx| > |dy| * 1.5`). Reset cleanly to `0` on `pointercancel` or `window` `blur`.
   - **Click suppression:** Capture-phase `@click.capture` cancels synthetic clicks after drag release AND cancels foreground clicks on an already-open row (closing the drawer instead of navigating).
   - **Single open row & focus safety:** Coordinated via `openSwipeId`; auto-closes on scroll, outside pointerdown, `Escape`, or `disabled === true` (`selecting`). Move focus back to the row's primary link before unmounting an open drawer if focus is inside that drawer.
   - **Lazy `min-h-11` drawers:** Rendered strictly via `v-if="revealed === 'left'"` / `v-if="revealed === 'right'"`; every button is `min-h-11 min-w-11` with explicit `aria-label`; swipe Favorite is a plain `<button type="button">` (not `aria-pressed`). Instant snap under `prefers-reduced-motion: reduce`.
2. **Exact Swipe Actions & Non-Swipe Parity:**
   - **Songs:** Swipe Right → Favorite + Add to Setlist; Swipe Left → Archive (opens `ConfirmDialog`) / Restore (immediate) + Delete (opens destructive `ConfirmDialog`). Non-swipe parity: Favorite toggle on row; Add to Setlist / Archive / Restore / Delete in Select bulk bar and `SongView` menu.
   - **Setlists:** Swipe Right (`rightEnabled = item.entryCount > 0`) → Perform; Swipe Left → Archive (opens `ConfirmDialog`) / Restore (immediate) + Delete (opens destructive `ConfirmDialog`). Non-swipe parity: quick-Perform link on row (`entryCount > 0`), Archive/Restore and Delete in `SetlistDetailView`.

### E0-05 — Atomic Bulk Dexie Writes, `BulkActionBar.vue`, `AddToSetlistDialog.vue` & `BulkTagDialog.vue`

1. **Atomic Single-Transaction Dexie Operations (`runWrite`):**
   - **Shared `SET-04` snapshot helper (`snapshotEntryNames` in `operations.ts`):** Given a live `song` and its live `arrangements`, queries `context.liveBy('setlistEntry', 'arrangementId', arr.id)` (existing Dexie v1 `arrangementId` index) and `context.put('setlistEntry', ...)` whenever `entry.arrangementName !== arr.name || entry.songTitle !== song.title` (or either is empty) so setlists always show current missing names after deletion (`SET-04`). Reused by both single `deleteSong` and bulk `deleteSongs`. **Never removes `setlistEntry` rows.**
   - `deleteSongs(deps, songIds: readonly string[]): Promise<WriteResult<{ deletedCount: number; skippedCount: number }>>` (`operations.ts`):
     - Deduplicates `songIds`, skips missing/foreign/deleted IDs via `context.get('song', id)`, snapshots `setlistEntry` names via `snapshotEntryNames`, removes children (`arrangement`, `songTag`) **before** parent `song` (FIFO outbox order), returns `{ deletedCount, skippedCount }`.
   - `setSongsFlag(deps, songIds: readonly string[], flag: 'isFavorite' | 'isArchived', value: boolean): Promise<WriteResult<{ updatedCount: number; skippedCount: number }>>` (`operations.ts`):
     - Strictly `'isFavorite' | 'isArchived'` (no bulk `isDraft`). Deduplicates IDs, skips missing/foreign/deleted songs, AND skips no-op rows where `(song[flag] === 1) === value` (proper `Flag` `0 | 1` comparison — zero wasted outbox ops or false conflicts!).
   - `addTagToSongs(deps, songIds: readonly string[], rawLabel: string): Promise<WriteResult<{ taggedCount: number; skippedCount: number }>>` (`operations.ts`):
     - Trims `rawLabel`; if `trimmed.length === 0 || trimmed.length > LIMITS.tag` (`60`), returns `context.invalid()`. Deduplicates IDs, resolves live in-library songs via `context.get('song', id)` BEFORE creating any `TagRecord` (if 0 live songs remain, returns `{ taggedCount: 0, skippedCount }` with zero orphan tag). Uses one local `created = new Map<string, TagRecord>()` inside `runWrite`, skips already-linked songs, and calls `context.touch(song)` **only** when a new `songTag` row is written.
   - `addSongsToSetlist(deps, input: { target: { kind: 'existing'; setlistId: string } | { kind: 'new'; name: string; date?: string | null; notes?: string | null }; items: readonly { songId: string; arrangementId?: string }[] }): Promise<WriteResult<AddSongsToSetlistOutcome>>` (`setlist-operations.ts`), where `AddSongsToSetlistOutcome` is `{ kind: 'added'; setlistId: string; addedCount: number; skippedCount: number } | { kind: 'empty'; skippedCount: number } | { kind: 'limit-exceeded'; max: number }`:
     - Runs in **one atomic `runWrite`**. For `target.kind === 'new'`, validates `name` (`1..LIMITS.setlistName`), `date`, and `notes` identically to `createSetlist` (`context.invalid()` on bad input).
     - Resolves each item in list order (`arrangementId` verified live for `songId` when provided, else primary live arrangement via `byCreation` from `live.ts:120`; deliberate duplicates allowed per `SET-02`).
     - If `resolved.length === 0`, returns `{ kind: 'empty', skippedCount }` immediately WITHOUT creating a `'new'` setlist.
     - Checks `existingLiveEntries.length + resolved.length > MAX_SETLIST_ENTRIES` (`MAX_ZIP_ENTRIES - 1 = 249`, keeping setlist bundle file counts within `MAX_ZIP_ENTRIES = 250`; bundle byte limits still apply at export time) BEFORE writing anything and returns `{ kind: 'limit-exceeded', max: 249 }` cleanly.
     - Queues `context.put('setlist', ...)` (if `'new'`) **before** appending entries at `position = maxPos + 1 + i` with `arrangementName` and `songTitle` snapshotted identically to `addSetlistEntry`.
2. **`BulkActionBar.vue`, `ExportPanel` & Dialog UX (`SongList.vue`):**
   - In-tree `[data-testid="batch-export"]` with both `<ExportPanel>` buttons stays rendered inside the selection region when `selecting && selected.size > 0` (`B2-2`, `B2-3`, `MR-6`, `library-ui.test.ts:709-711`).
   - In-tree sticky `BulkActionBar.vue` (`data-testid="bulk-action-bar"`, `fixed inset-x-0 bottom-[calc(3.5rem+1px+env(safe-area-inset-bottom))] z-20 md:sticky md:bottom-4`, `flex flex-wrap items-center gap-2`, zero horizontal overflow). Because `html` is the document scrollport (`main` has no overflow), set `html:has([data-testid='bulk-action-bar']) { scroll-padding-bottom: calc(16rem + env(safe-area-inset-bottom)); }` (and `md:` `scroll-padding-bottom: 7.5rem`) in `main.css` alongside matching bottom padding on the song list while `selecting` so Tab-focusing a row near the bottom is never obscured by a wrapped 2–3-row bar + the 56 px + 1 px tab bar (WCAG 2.4.11; verified in E2E).
   - Actions disabled at `selected.size === 0`: **Add to Setlist**, **Add Tag**, **Favorite** (sets all selected `true`; switches to **Unfavorite** if all selected are already favorites), **Archive** (`ConfirmDialog`) / **Restore** (immediate), **Delete** (destructive `ConfirmDialog` naming snapshotted count, noting setlists will show missing entries per `SET-04`, and suggesting exporting a backup first when count ≥ 25).
   - Both new dialogs (`AddToSetlistDialog.vue`, `BulkTagDialog.vue`) include the `readiness.resuming` guard (matching `ConfirmDialog.vue:42`), capture a snapshot of `[...selected.value]` on open, and validate inline (`aria-invalid` + error focus).
   - Polite `<LiveRegion>` announces truthful post-write counts ONLY after `result.kind === 'ok'`; failed writes preserve `selecting` & `selected` and announce via `role="alert"`; after successful bulk delete/archive emptying the selection or list, focus moves to `song-count` (`tabindex="-1" data-programmatic-focus`) or `#library-heading`.
   - `SongView.vue` gates **Add to Setlist** in `song-menu` on `arrangement !== null` and passes `[{ songId: song.id, arrangementId: arrangement.id }]` to `AddToSetlistDialog` (`SET-03`).

### E0-06, E0-07 & E0-08 — `SongView.vue`, `SongMapRibbon.vue` & `ChartView.vue` (No Bottom Playback Bar)

1. **`SongView.vue` Responsive Musical Header & Reliable Back Navigation (`E0-06`):**
   - **Top 44 px utility row:** `<Button type="button" variant="ghost" class="min-h-11 ...">` with `<ArrowLeft aria-hidden="true" />` and `{{ t('action.back') }}` (`'Back'`, no literal `←` for VoiceOver, never matching `MR-8`'s `getByRole('link', { name: t('nav.library') })`!).
   - **List-origin Back tracking (`src/client/router/index.ts`):** Record the last visited list screen (`library` or `drafts`, with its `fullPath` & `query`) in `router.afterEach` (in a small exported reactive/module helper `getSongListOrigin()` / `resetSongListOrigin()` for tests). Clicking **Back** calls `router.back()` **only** when `typeof window.history.state?.back === 'string' && window.history.state.back === origin.fullPath`; otherwise calls `router.push(origin ?? { name: 'library' })`. This guarantees 1-click return in BOTH browser tabs (even after `Song → Edit Chart → Done` `replace` chains!) AND installed iOS Home Screen PWAs under `createStandaloneWebHistory` (where `history.state.back` is always `null`), and falls back cleanly to Library on deep links. Covered by dedicated unit/component tests (Library → Song → Edit Chart → Done → Back; Drafts → Song → Back; both under `createStandaloneWebHistory`; deep-link fallback).
   - Right-side action group (`Perform`, `Edit Chart`, Favorite `<Toggle>`, `More` menu `song-more` → `song-menu` with `Add to Setlist`).
   - **Full-width title block below:** `<h1 id="song-heading" ref="headingElement" tabindex="-1">` + optional `alternateTitle` + Artist subtitle (`wrap-anywhere`).
   - **Inline Metadata Pill Strip:** Key pill (`--key-pill-fg` on `--key-pill`), Capo hint pill (`v-if="layout?.capoHint != null && layout.capoHint > 0"`), BPM pill, Time pill, `<Badge data-testid="song-status">`, Arrangement `<NativeSelect>` (`v-if="arrangements.length > 1"`), and `toggle-details` button (`v-if="hasExtraDetails"`). Headerless songs retain `Last edited` with zero `toggle-details` (`milestone-d.spec.ts:795-796`).
   - **Zero bottom playback bar.**
2. **Shared Pure Section Helper & `SongMapRibbon.vue` Mounted in `SongView.vue` (`E0-07`):**
   - Extract `HEADINGS`, `sectionHeading({ kind, label })` (preserving `Object.hasOwn(HEADINGS, ...)` prototype safety!), and EN/ES abbreviation helper `buildSongMap(blocks)` into pure `src/client/library/section-map.ts` (zero `@/music` value import — shared by both `ChartView.vue` and `SongView.vue` so cards and chips can never drift!).
   - `SongMapRibbon.vue` mounts directly in `SongView.vue` inside `<nav :aria-label="t('song.sectionMap')">` only when `entries.length >= 2` (never inside `ChartView`, Editor Preview, or Performance Mode).
   - Uses `flex flex-nowrap overflow-x-auto whitespace-nowrap gap-1` with `shrink-0` chip buttons (`min-h-11 min-w-11` outer hit box wrapping a sleek inner color-coded pill). Abbreviations: `intro` → `I`, `verse`/`estrofa` → `V` (`V1`, `V2` when numbered or repeated), `pre-chorus`/`prechorus`/`pre-coro` → `PC`, `chorus`/`coro` → `C`, `bridge`/`puente` → `B`, `instrumental`/`interlude`/`solo` → `Inst`, `outro`/`ending`/`final` → `O`, custom labels → trimmed short code (≤ 5 chars). Each chip has a Label-in-Name `aria-label` (`"V1, Verse 1"`, `"C, Chorus (2)"`) and `aria-current="location"` driven by clicking a chip and an `IntersectionObserver` tracking the visible section heading.
   - Clicking a chip looks up target via `document.getElementById(\`${sectionIdPrefix}-${blockIndex}\`)`, calls `el.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' })`, and moves focus to its `<h3>` via `h3.focus({ preventScroll: true })` so smooth scrolling is never cancelled!
3. **`ChartView.vue` & Visual Editor Unified Full-Border Tinted Section Cards (`E0-08`):**
   - `ChartView.vue` accepts optional `sectionIdPrefix?: string` prop (generated via Vue `useId()` in `SongView.vue` only) and expands EN/ES `{comment: Intro}` / `{comment: Verse 1}` headings via presentation-only `expandDisplaySections()`.
   - **Strict gating on `sectionHeading(block) !== null`:** Named/typed sections render as uniform 1 px `rounded-xl border` cards (`px-3.5 py-3` standard, `px-3 py-3 sm:px-4` when `props.performance === true`) with `scroll-mt-[calc(1rem+env(safe-area-inset-top))]` and `:id="sectionIdPrefix ? \`${sectionIdPrefix}-${blockIndex}\` : undefined"`. Unknown kinds (`{start_of_part}`, `{start_of_constructor}`) and headerless blocks stay borderless and unbadged (`chart-view.test.ts:13-23`).
   - Single `<h3>` badge pill styled uppercase via CSS `uppercase` ONLY (preserving exact DOM text like `'Verse 1'` for `chart-view.test.ts:17`), with `tabindex="-1" data-programmatic-focus`:
     - `chorus` → `--section-chorus-surface` + `--section-chorus-border` + `--section-chorus-fg` on `--section-chorus-bg`.
     - `bridge` → `--section-bridge-surface` + `--section-bridge-border` + `--section-bridge-fg` on `--section-bridge-bg`.
     - `verse` → `bg-card` + `border-border` + `--section-verse-fg` on `--section-verse-bg`.
     - `intro` / `outro` / `instrumental` / `tab` / `grid` / custom labeled → `bg-card` + `border-border` + muted pill.
   - Visual Editor renders matching tonal `.ce-card` ProseMirror decorations (`section-cards.ts`) for both `{start_of_...}` and body-bearing `{comment}` sections, keeps common worship metadata (`ccli`, `flow`, `bpm`, etc.) locked as `meta` (`hasCustom = false`), and `SectionsPanel` supports managing comment-style sections alongside explicit blocks.
   - Chords (`[data-testid="chart-chord"]`) use `font-semibold text-chord` (`[data-perf-chart]` overrides via `--perf-chord-color`), preserving `min-h-lh` (`B2-6`) and all existing `data-testid`s.

---

## 2. File Inventory & Verification Matrix

| File | Action | Purpose |
| --- | --- | --- |
| `PRD.md` & `PLAN.md` | Edit | P1 roadmap v1.4 (`E0`–`G1`), Hybrid theme spec, Rev 4 E0 plan |
| `package.json`, `index.html`, `vite.config.ts` | Edit | Bump `1.0.0` → `1.1.0`; theme-color meta tags & manifest `#141210` / `#FCF8F3` |
| `src/client/styles/main.css` | Edit | Strict literal 3-number OKLCH Hybrid tokens (Light, Dark, + all 7 Performance Mode chord/theme/high-contrast blocks), `@theme inline` mappings, `--bridge-text`, `--section-bridge-fg`, `--section-chorus-fg`, `--section-verse-fg`, `--key-pill-fg`, `[data-slot='popover-content']` reduced motion, `:focus`-only `[data-programmatic-focus]`, search cancel reset, `.ce-chord-label` `var(--chord)` |
| `src/client/components/ui/popover/` | Create | Portaled Reka UI `Popover` (`z-50`, `collisionPadding`, `data-slot="popover-content"`, `:inert`, Escape/outside close) |
| `src/client/components/ui/SwipeRow.vue` | Create | Inside-`<li>` `overflow-x-clip` touch swipe wrapper (`touch-action: pan-y`, 28 px L/R deadzones, post-lock `try/catch` capture, click suppression, lazy `min-h-11` drawers, focus restoration) |
| `src/client/db/library/operations.ts` | Edit | Shared `snapshotEntryNames` (`SET-04`, used by `deleteSong` + `deleteSongs`), atomic `deleteSongs`, `setSongsFlag` (`Flag` `0 \| 1` no-op skip), `addTagToSongs` |
| `src/client/db/library/setlist-operations.ts` | Edit | Atomic `addSongsToSetlist` (`existing` or `new` target, explicit union outcome, `byCreation` primary arrangement or explicit `arrangementId`, `MAX_SETLIST_ENTRIES = 249` cap, setlist queued before entries) |
| `src/client/components/library/AddToSetlistDialog.vue`, `BulkTagDialog.vue`, `BulkActionBar.vue` | Create | Multi-song Setlist picker/inline creator (`readiness.resuming` guard), validated bulk tag dialog, sticky in-tree bulk action bar |
| `src/client/components/library/SongList.vue` & `SongRow.vue` | Edit | Compact 2-row header, Row 2 sole Favorites toggle + Filters Popover (`w-80`) + active chips, preserved `song-count` (`tabindex="-1" data-programmatic-focus`), `Select all`, `library.selectDone`, in-tree `batch-export`, compact `min-h-11` stretched-link rows inside `SwipeRow` with explicit light/dark star stroke+fill |
| `src/client/views/LibraryView.vue`, `DraftsView.vue`, `SetlistsView.vue`, `ImportView.vue` | Edit | Slimmer headers preserving existing empty-state guards & link accessible names; `SetlistsView` compact rows + `SwipeRow` (Perform gated on `entryCount > 0`) + `ConfirmDialog` + `LiveRegion`; `data-programmatic-focus` on `ImportView` |
| `src/client/library/section-map.ts` & `src/client/components/music/SongMapRibbon.vue` | Create | Shared `sectionHeading()` + EN/ES abbreviation helper + `<nav>` Song Map ribbon with `IntersectionObserver` `aria-current` and `focus({ preventScroll: true })` (zero `@/music` value import) |
| `src/client/router/index.ts` & `src/client/views/SongView.vue` & `src/client/components/music/ChartView.vue` | Edit | `router.afterEach` list-origin tracker (`library`/`drafts` + query) for 1-click `Back` across browser tabs & `createStandaloneWebHistory`; `SongView` mobile-safe 2-row header with `<ArrowLeft />` `Back` button + metadata/capo pills + `SongMapRibbon` + `Add to Setlist` (`arrangement.id`); `ChartView` left-accented section cards (`sectionHeading(block) !== null`), CSS-only `uppercase` `<h3>`, `sectionIdPrefix`, `text-chord`, `min-h-lh` |
| `src/client/layouts/AppShell.vue` & `src/client/copy/en.ts` | Edit | Hybrid surface/active-nav polish; new `proposed` copy keys (`action.back`, `action.newShort`, `song.sectionMap`, etc., reusing `library.filter.favorites` and `library.selectDone`) |
| `tests/unit/build/styles.test.ts` | Edit | Assert OKLCH AA contrast (`>= 4.5:1`) for Light, Dark, all 7 Performance Mode contexts (including all 3 `--perf-chord-*` colors + Neutral chroma `<= 0.02`, base-token equality with `data-perf-theme='light'/'dark'`), `color-mix(in oklab, ...)` blended badges, light star outline (`>= 3:1`), `@theme inline` mappings, and `[data-slot='popover-content']` reduced motion |
| `tests/unit/db/bulk-operations.test.ts` & `tests/unit/library/section-map.test.ts` | Create | Atomic bulk Dexie/outbox tests (`SET-04` snapshots, stale/foreign IDs, no-op skip, open conflicts, 249-entry cap, ≥250-song scale) & EN/ES section-map tests |
| `tests/component/library-ui.test.ts`, `mr-fixes.test.ts`, `editor-ui.test.ts`, `tests/component/music/chart-view.test.ts`, `setlists-performance-ui.test.ts` | Edit | Retarget affected assertions cleanly (popover `#library-sort` / tags, Favorites toggle, split metadata pills at `library-ui.test.ts:62` and `editor-ui.test.ts:2449`) with equal/stricter assertions + new SwipeRow, BulkActionBar, SetlistsView swipe & SongMapRibbon component tests |
| `tests/e2e/mr-a11y.spec.ts` & `tests/e2e/e0-visual-revamp.spec.ts` | Edit / Create | Update `MR-10` to open Filters popover and scan `'main *, [data-slot="popover-content"] *'` keeping count 2 & `scrollWidth <= 390`; add `e0-visual-revamp.spec.ts` testing compact header/row heights, touch `PointerEvent` swipe actions (Chromium + WebKit compatible), bulk bar non-obscuration of last row, bulk delete/tag/setlist, Song Map jump, and Light + Dark axe + 44×44 sweeps |
| **Must-pass-unchanged E2E suites** | Verify | `layout-a11y.spec.ts`, `library.spec.ts` (`B2-1`–`B2-6`), `mr-a11y.spec.ts` (`MR-1`–`MR-9`), `milestone-d.spec.ts` (`MD-1`–`MD-3`), `milestone-d-webkit.spec.ts` (`MD-4`), `sync.spec.ts`, `backup-restore.spec.ts`, `setlists-performance.spec.ts`, `editor.spec.ts`, `enrollment.spec.ts` |
| `docs/device-verification.md` & `README.md` | Edit | Add Section J (`[Human Gate] E0` physical iPhone/iPad swipe, edge-back, Hybrid Light/Dark visual, Song Map & VoiceOver checklist) and `v1.1.0` README notes |

---

## 3. Verification & Delivery Gates

1. **Plan Council Gate (Rev 4):** Unanimous PASS (`>= 9/10`, zero blocking findings) from Claude Opus 5.5, Gemini 4 Neon, and Grok 4.7 (`xhigh`).
2. **Local Verification (on final SHA):** `pnpm format:check`, `pnpm typecheck`, `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint`, `pnpm test`, `pnpm build`, `pnpm check:deploy-config`, `pnpm check:migrations`, and full `pnpm test:e2e`.
3. **CI & PR Council Gate:** Push `feat/e0-visual-revamp`, open PR (zero AI attribution), confirm 100% green GitHub Actions CI (Chromium + WebKit), and achieve unanimous PR Council PASS bound to the exact final SHA.
4. **Preview Deploy & `[Human Gate] E0` Handback:** Deploy preview (`DEPLOY_CHANNEL=preview`, `--env=preview`), verify unauthenticated `curl -i` Access `302` redirects on all 8 paths, and hand off for physical iPhone/iPad verification before any merge to `main` or production deploy.
