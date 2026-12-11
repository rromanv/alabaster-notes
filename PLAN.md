# Implementation Plan — Slice E6: Spanish UI (`PRD §5.2`)

**Status:** Approved (Plan Gate Round 2 passed on frozen hash `1cc9a89a3153`: Claude Opus 5.5 `9/10`, Gemini 4 Neon `9/10`, zero blockers; Round 2 minor notes folded into implementation)
**Slice ID:** `E6` — Spanish UI (`PRD §5.2`, `§9` Milestone E)
**Target Branch:** `feat/e6-spanish-ui` (from `main` @ `e64ec74` / `v1.6.0`)
**Target Version:** `1.7.0` (`MINOR` SemVer bump in `package.json`; preview builds display `v1.7.0-preview.<short-sha>`, production tag `v1.7.0` after `[Human Gate] E6` and merge)
**Schema & Dependency Impact:** Zero D1 migrations, zero Dexie schema version bumps, zero sync protocol changes, zero backup schema version bumps, zero new npm dependencies, zero external CDN/font assets, zero inline `<style>` tags (`style-src 'self'` preserved).

---

## 1. Scope, Requirements & Exclusions

### Applicable PRD Requirements (`PRD §5.2`, `§5.3`, `§7`, `§9` Milestone E, `COPY.md`, `AUTH-10`, `OFF-03`)
1. **Complete Spanish UI catalog (`src/client/copy/es.ts`):**
   - Full, natural, warm, plainspoken Spanish translation of every key in `src/client/copy/en.ts` (all `approved` and `proposed` keys), strictly type-checked 1:1 at compile time (`Record<keyof typeof enApproved, string>`, `Record<keyof typeof enProposed, string>`, `Record<CopyKey, string>`) and verified for exact key and placeholder-set parity at test time.
   - Brand name stays **Alabaster Notes** (short name **Alabaster**).
   - Proposed Spanish tagline (*Cada nota, una ofrenda fragante.*) and informal respectful **`tú`** register (neutral international Spanish) follow `COPY.md`’s calm, sincere, plainspoken voice and are submitted explicitly for owner sign-off at **`[Human Gate] E6`** (`Q.2`), leaving `COPY.md`’s authoritative English sections unchanged.
   - Shared Spanish musical glossary applied consistently across all screens: `cancionero` (*songbook*), `cifrado` (*chart*), `arreglo` (*arrangement*), `tonalidad` / `tono` (*key* — `Tono` in compact headers), `capo` (*capo*), `semitono` (*half step*), `borrador` (*draft*), `Modo escenario` (*Performance Mode*), `Biblioteca` (*Library*), `Herramientas` (*Tools*), `Listas` (*Setlists*), `Ajustes` (*Settings*), `Fuente` (*Source* editor mode, avoiding programmer-jargon `Código`), and `Tocar` (*Perform*).
   - Zero developer jargon (`IndexedDB`, `Dexie`, `service worker`, `cache`, `caché`, `database`, `base de datos`, HTTP status codes), zero exclamation marks (`!` / `¡`), opening `¿` paired with every `?`, curly typography (`’`, `“…”`, `…`).
2. **Settings Language switch (local non-synced preference, zero duplicates):**
   - Add a **Language** row (`English` | `Español`) inside **Settings → Preferences** (`SettingsView.vue`), grouped immediately below **Appearance** and available both signed-out and enrolled.
   - Render autonym labels (`English` with `lang="en"`, `Español` with `lang="es"`) inside a `ToggleGroup` (`min-h-11` buttons, guarded with `isAppLocale(value)` so re-tapping the active choice is a safe no-op) so any musician can always identify and switch back regardless of active UI language (WCAG 3.1.2).
   - Store `'app.language': 'en' | 'es'` (default `'en'`) locally in Dexie `preferences` per library with **no cloud sync** (no outbox entry, zero D1 changes) and a `localStorage` cache (`alabaster:locale`), using the same hybrid pattern as `app.theme` (`src/client/lib/theme.ts`) with strict per-account isolation (`AUTH-10`). Include `'app.language'` in `BACKUP_PREFERENCE_KEYS` as a portable preference alongside `'app.theme'`, `'instrument'`, and `'notation'` so restoring a backup on a new device restores the chosen UI language without bumping backup schema version.
   - Never add a duplicate language switcher to main navigation (`AppShell.vue` sidebar or mobile bottom tab bar) or Performance Mode (`PerformanceView.vue`).
   - Switching UI language preserves canonical ChordPro source, chord tokens, lyrics, song titles, song `language` metadata (`en` / `es`), and the musician’s independent **Chord notation** preference (`MUS-07`, `MUS-10`).
3. **Reactive runtime localization, dates, numbers, collation & pluralization:**
   - Centralize reactive copy lookup and locale formatting in `src/client/copy/index.ts`, migrating all runtime `src/client/**` callers from `@/copy/en` to `@/copy` (enforced via ESLint `no-restricted-imports`). Switching language in Settings updates the entire mounted UI, `document.documentElement.lang`, and `document.title` live with zero page reload, and boots synchronously in the cached locale offline (`OFF-03`) before `app.mount('#app')`.
   - Localize dates and timestamps (`formatDate`, `formatDateTime`, `formatCalendarDate` with UTC calendar-date safety and semantic `<time :datetime="date">` elements), numbers and decimals (`formatNumber`, including `Intl.NumberFormat` in `format()` and `TunerPanel.vue` Hz frequency), collation (`compareStrings` via `Intl.Collator` so Spanish `ñ` sorts after `n`), and singular/plural agreement (`formatPlural` via `Intl.PluralRules`, splitting `action.filtersActive` into `.one`/`.other` and using gender-neutral `Selección: {count}` for `library.selectedCount` which renders in both Songs and Drafts).
   - Close remaining hardcoded English display gaps: localize foot-pedal key labels at the UI display layer while keeping `pedals.ts` Vue-free, localize conflict-comparison `language`/`date` fields (`src/client/sync/conflict-display.ts`), localize the `'This device'` fallback purely at display time in `SyncSection.vue` (leaving `device-label.ts` API payload untouched), add `'inglés'` to `LANGUAGE_TERMS` in `src/client/library/search.ts`, and fix `sync-operations.ts:1894` to honor `input.fallbackSetlistName`.
   - Set `:lang` on song chart content (`ChartView.vue` / `SongView.vue` when `song.language` is present) so screen readers pronounce English lyrics in English and Spanish lyrics in Spanish regardless of UI locale (WCAG 3.1.2).
4. **Responsive layout fit across viewports (`PRD §5.2`):**
   - Split a concise swipe-only label `library.swipe.unfavoriteLabel` (`'Unfavorite'` / `'Quitar'`) for `SongRow.vue`’s 72 px `SwipeRow` action (paired with filled `<Star />` and full `aria-label`), keeping `action.unfavorite` (`'Unfavorite'` / `'Quitar de favoritas'`) in `BulkActionBar.vue`.
   - Ensure longer Spanish strings fit cleanly with zero horizontal overflow (`scrollWidth <= innerWidth`), zero clipped swipe/tab labels, and `>= 44×44 px` touch targets on mobile (`390×844`) and wider viewports.

### Explicit Exclusions & Accepted Static-Asset Boundaries
- **No additional UI languages beyond English and Spanish.**
- **No automatic translation of user song lyrics, titles, notes, or section labels**, and no mutation of canonical ChordPro or `{meta: language ...}` metadata.
- **No automatic linking of UI language to Chord notation** (`MUS-07`, `MUS-10`).
- **No duplicate language switcher in main navigation or Performance Mode.**
- **Accepted static English pre-mount/install assets:** `index.html` keeps static `<html lang="en" dir="ltr">` (required by `scripts/html-checks.ts`), pre-hydration boot splash text (`Loading Alabaster Notes` / English tagline), pre-rendered `public/splash/` PNGs (`generate-brand-assets.ts`), and static `manifest.webmanifest` `description` remain English by design. Once JS executes, `initAppLocale()` sets `currentLocale` and `document.documentElement.lang` synchronously before `app.mount('#app')`, so mounted Vue UI renders immediately in the chosen language.
- **Accepted low-probability editor limitation:** `SourceEditor` (CodeMirror) and `VisualEditor` (Tiptap/ProseMirror) capture `aria-label`/NodeView strings on mount. Switching language in Settings always unmounts/remounts editors; if another browser tab changes language or a backup restore changes `'app.language'` while an editor is already open, editor labels refresh the next time the editor opens.
- **No Song Map short-code churn:** compact shorthand badges (`I`, `V1`, `C`, `PC`, `B`, `Inst`, `O`, `Voc`, `Tab`, `Grid`) remain stable across locales while full headings and ARIA labels localize via `sectionHeading(block)` (`Estrofa`, `Coro`, `Puente`, etc.).
- **No D1, Drizzle, Worker API, sync, Dexie schema, or backup schema migrations; no Slice E7/F1/F2/G1 features.**

---

## 2. Architecture & Module Boundaries

### Clean Acyclic Layering (`NodeNext`-Compatible `.ts` Extensions)
```
src/client/copy/locale.ts         (zero deps: APP_LOCALES, AppLocale, isAppLocale)
src/client/copy/format-string.ts  (zero deps: PLACEHOLDER, extractPlaceholders, formatTemplate)
src/client/copy/en.ts             (pure static EN catalog + Node-safe t/format; explicit .ts relative imports; zero Vue/DOM imports)
src/client/copy/es.ts             (pure static ES catalog strictly typed 1:1 against en.ts; explicit .ts relative imports; zero Vue/DOM imports)
src/client/copy/index.ts          (Vue ref currentLocale + reactive t/format/formatPlural/documentTitle + cached Intl helpers + type CopyKey/CopyParams re-exports)
src/client/lib/locale.ts          (localStorage + per-library Dexie 'app.language' persistence, mirroring src/client/lib/theme.ts)
```

- **`NodeNext` compatibility:** `tsconfig.node.json` and `tsconfig.e2e.json` include `src/client/copy/en.ts` under `NodeNext` with `"type": "module"`, and `node scripts/generate-brand-assets.ts` executes directly under Node. Every relative import inside `src/client/copy/{en,es,format-string,locale}.ts` MUST use an explicit `.ts` extension (e.g., `./format-string.ts`, `./en.ts`), which `@vue/tsconfig` (`allowImportingTsExtensions`), Vite, `tsc`, and Node 26 all accept cleanly.
- **Why keep `en.ts` and `es.ts` Vue-free and DOM-free?**
  - `vite.config.ts`, `scripts/generate-brand-assets.ts`, and all 15 existing Playwright E2E specs import `src/client/copy/en.ts` in Node and continue working untouched; the Spanish E2E spec imports `src/client/copy/es.ts` directly.
  - Both catalogs bundle cleanly into the precached client app (~15 KB gzipped for `es.ts`), guaranteeing instant synchronous `t()` on airplane-mode cold launch in Spanish (`OFF-03`).
- **Boundary preservation & ESLint enforcement:**
  - `src/client/music/**`, `src/client/sw/**`, `src/shared/**`, and `src/server/**` remain decoupled from `@/copy`.
  - `src/client/db/library/preferences.ts` imports only zero-dep `APP_LOCALES`/`AppLocale` from `@/copy/locale`.
  - `src/client/performance/pedals.ts` stays 100% Vue-free (imported by `db/library/preferences.ts`): it exports `PEDAL_KEY_COPY_KEYS` / `pedalKeyCopyKey(key): CopyKey | null` using a type-only import, and UI callers (`SettingsView.vue`, `PedalBindingsPanel.vue`) translate via `t(...)`.
  - `eslint.config.ts` adds a `no-restricted-imports` guard (outside `src/client/copy/**`) blocking runtime imports of `@/copy/en`, `@/copy/es`, or relative `copy/en` / `copy/es`, ensuring every runtime client module uses reactive `@/copy`.
  - `scripts/bundle-checks.ts` and `scripts/verify-build.ts` (`checkIndexHtml`, `notices`) remain 100% green.

### File Inventory

| Area | New Files | Modified Files |
| --- | --- | --- |
| Docs & Release | — | `PLAN.md`, `package.json` (`1.6.0` → `1.7.0`), `README.md`, `docs/device-verification.md` |
| Copy & Locale Engine | `src/client/copy/locale.ts`, `src/client/copy/format-string.ts`, `src/client/copy/es.ts`, `src/client/copy/index.ts`, `src/client/lib/locale.ts` | `src/client/copy/en.ts`, `eslint.config.ts` |
| Preferences, Boot & Shell | — | `src/client/db/library/preferences.ts`, `src/client/main.ts`, `src/client/router/index.ts`, `src/client/layouts/AppShell.vue`, `src/client/views/SettingsView.vue` |
| Runtime `@/copy` & Formatting | — | Runtime `src/client/**/*.{vue,ts}` files migrating `@/copy/en` → `@/copy`; localized dates/numbers/collation/fallbacks/labels in `SongRow.vue`, `SongView.vue`, `ChartView.vue`, `BackupSection.vue`, `BackupRestoreDialog.vue`, `SetlistsView.vue`, `SetlistDetailView.vue`, `StageFloorSheet.vue`, `SetlistBookletSheet.vue`, `PrintView.vue`, `TunerPanel.vue`, `ToolsView.vue`, `SongList.vue`, `SongPickerDialog.vue`, `ImportView.vue`, `SyncSection.vue`, `PedalBindingsPanel.vue`, `conflict-display.ts`, `pedals.ts`, `filters.ts`, `search.ts`, `sync-operations.ts` |
| Lean Tests | `tests/component/e6-spanish-ui.test.ts`, `tests/e2e/e6-spanish-ui.spec.ts` | `tests/unit/copy/catalog.test.ts`, `tests/e2e/milestone-d.spec.ts`, `tests/e2e/setlists-performance.spec.ts` |

---

## 3. Detailed Technical Design

### 3.1 Copy Catalogs & Strict 1:1 Type Parity (`src/client/copy/`)
- **`src/client/copy/locale.ts`:**
  ```ts
  export const APP_LOCALES = ['en', 'es'] as const
  export type AppLocale = (typeof APP_LOCALES)[number]

  export function isAppLocale(value: unknown): value is AppLocale {
    return typeof value === 'string' && (APP_LOCALES as readonly string[]).includes(value)
  }
  ```
- **`src/client/copy/format-string.ts`:**
  - Exports `PLACEHOLDER = /\{([a-zA-Z]+)\}/g`, `extractPlaceholders(template: string): string[]`, and `formatTemplate(key, template, params, formatNumber)`.
  - Both `en.ts` (using `Intl.NumberFormat('en')`) and `es.ts` (using `Intl.NumberFormat('es')`) pass a number formatter to `formatTemplate` so Node-side E2E string comparisons always match browser output (note: `Intl.NumberFormat` groups integers `>= 1,000` in English and limits default decimals to 3 places; explicit decimal options such as `TunerPanel` Hz pass pre-formatted strings via `formatNumber`).
- **`src/client/copy/es.ts`:**
  - `import type { CopyKey, CopyParams, approved as enApproved, proposed as enProposed } from './en.ts'`
  - `export const approved: Record<keyof typeof enApproved, string> = { ... }`
  - `export const proposed: Record<keyof typeof enProposed, string> = { ... }`
  - `export const catalog: Record<CopyKey, string> = { ...approved, ...proposed }`
  - TypeScript enforces both completeness (any missing key fails `vue-tsc`) and exactness (any extra key triggers excess property checking on object literals).
- **`src/client/copy/en.ts` additions (translated 1:1 in `es.ts`):**
  - Settings Language keys:
    - `'settings.language'`: `'Language'` / `'Idioma'`
    - `'settings.languageHelp'`: `'Changes menus and controls on this device. Your songs and their language tags stay untouched.'` / `'Cambia los menús y controles en este dispositivo. Tus canciones y sus etiquetas de idioma quedan intactas.'`
    - `'settings.language.en'`: `'English'` / `'English'` (autonym)
    - `'settings.language.es'`: `'Español'` / `'Español'` (autonym)
  - Narrow swipe unfavorite label: `'library.swipe.unfavoriteLabel'`: `'Unfavorite'` / `'Quitar'` (keeping `'action.unfavorite'`: `'Unfavorite'` / `'Quitar de favoritas'` in `BulkActionBar.vue`).
  - Foot-pedal key labels (12 keys under `pedal.key.*`): `pageDown`, `pageUp`, `arrowDown`, `arrowUp`, `arrowRight`, `arrowLeft`, `space`, `enter`, `home`, `end`, `backspace`, `delete`.
  - Standalone fallback device label: `'sync.thisDevice'`: `'This device'` / `'Este dispositivo'` (rendered directly without `sync.device` prefix when `account.deviceLabel === 'This device'`).
  - Filter count singular/plural split:
    - `'action.filtersActive.one'` / `'action.filtersActive.other'` (`'Filters (1 active)'` / `'Filters ({count} active)'` → `'Filtros (1 activo)'` / `'Filtros ({count} activos)'`).
  - Gender-neutral selection count in `es.ts`: `'library.selectedCount'` keeps its single key (`'{count} selected'` → `'Selección: {count}'`) so it reads naturally across both Songs (*canciones*) and Drafts (*borradores*) with zero churn in `mr-fixes.test.ts`.

### 3.2 Reactive Lookup & Cached `Intl` Formatters (`src/client/copy/index.ts`)
- `currentLocale = ref<AppLocale>('en')`; `setActiveLocale(next: AppLocale): void` sets `currentLocale.value = next`.
- Re-exports `type CopyKey`, `type CopyParams`, `APP_LOCALES`, `type AppLocale`, `isAppLocale`.
- `resolveIntlLocale(locale: AppLocale = currentLocale.value): string`:
  - Reads `typeof navigator !== 'undefined' ? navigator.language : ''`.
  - If `navigator.language` shares the active primary language tag (`/^en(?:-|$)/i` for `'en'`, `/^es(?:-|$)/i` for `'es'`), returns `navigator.language`; otherwise returns `locale` (`'en'` or `'es'`). Switching to Spanish on an English OS always resolves to `'es'`, never `'en-US'`.
- Cached `Intl` helpers (module-level `Map` caches keyed by resolved locale + options):
  - `formatNumber(value: number, options?: Intl.NumberFormatOptions, locale?: AppLocale): string`
  - `formatDate(value: Date | number, locale?: AppLocale): string` (`{ dateStyle: 'medium' }`)
  - `formatDateTime(value: Date | number, locale?: AppLocale): string` (`{ dateStyle: 'medium', timeStyle: 'short' }`)
  - `formatCalendarDate(isoDate: string, locale?: AppLocale): string` — validates `YYYY-MM-DD`, constructs `new Date(Date.UTC(y, m - 1, d))`, formats with `{ dateStyle: 'medium', timeZone: 'UTC' }` (zero timezone off-by-one shift); returns raw `isoDate` if invalid.
  - `formatPlural(count: number, keys: { readonly one: CopyKey; readonly other: CopyKey; readonly zero?: CopyKey }, extraParams?: CopyParams): string`:
    - Resolves `chosenKey`: if `count === 0 && keys.zero !== undefined` → `keys.zero`; else uses cached `Intl.PluralRules(resolveIntlLocale())` mapping `'one'` → `keys.one` and all other categories (`'other'`, Spanish `'many'`, etc.) → `keys.other`.
    - Inspects `extractPlaceholders(activeCatalog[chosenKey])`: calls `t(chosenKey)` directly when the template has zero placeholders, and includes `count` in the params object **only** when `'count'` is among the template’s placeholders (never triggering `format()`’s strict extra-parameter throw on `.one` / `.zero` keys).
  - `compareStrings(a: string, b: string, locale?: AppLocale): number` — cached `Intl.Collator(resolveIntlLocale(), { sensitivity: 'base', numeric: true })`.
- Reactive `t(key)` and `format(key, params)` read `currentLocale.value`, automatically re-rendering every Vue template and `computed()` when language changes.

### 3.3 Persistence, Boot & Live Document Sync (`src/client/lib/locale.ts`, `main.ts`, `AppShell.vue`, `router/index.ts`)
- **Preference schema (`src/client/db/library/preferences.ts`):**
  - Add `'app.language': AppLocale` to `PreferenceValues`, `PREFERENCE_SCHEMAS` (`z.enum(APP_LOCALES)`), `PREFERENCE_DEFAULTS` (`'en'`), and `BACKUP_PREFERENCE_KEYS` (portable preference alongside `'app.theme'`, `'instrument'`, and `'notation'`; never synced via outbox/D1).
- **Hybrid `localStorage` + per-library Dexie persistence (`src/client/lib/locale.ts`):**
  - `APP_LOCALE_STORAGE_KEY = 'alabaster:locale'`.
  - `writeCachedAppLocale(locale)` removes the key for `'en'` and stores `'es'` for Spanish (wrapped in `try/catch`).
  - `applyAppLocale(locale)` calls `setActiveLocale(locale)` and updates `document.documentElement.lang = locale`.
  - `initAppLocale()` runs synchronously in `src/client/main.ts` immediately beside `initAppTheme()` before `app.mount('#app')`.
  - `useAppLocaleSync()` mounts once in `AppShell.vue` beside `useAppThemeSync()`, tracking `prevLibraryId: string | null`:
    - Observes `readStoredPreference(db, libraryId, 'app.language')` per active `libraryId` with `inFlightByLibrary` protection.
    - When `stored !== null`, applies and caches `stored`.
    - When `stored === null`:
      - If transitioning from signed-out (`prevLibraryId === null` or same library re-observed), preserves `readCachedAppLocale()` (first-enrollment continuity).
      - If switching directly between two different enrolled libraries (`prevLibraryId !== null && prevLibraryId !== libraryId`), resolves to `PREFERENCE_DEFAULTS['app.language']` (`'en'`) so Account A’s cached Spanish never leaks into Account B (`AUTH-10`).
  - `useAppLocale()` exposes `{ value, set }` for `SettingsView.vue`, serializing Dexie writes per library via `writeChains` under `ACCOUNT_LOCK` + `checkIdentity()` (respecting `readiness.resuming`).
- **Live `document.title` sync (`router/index.ts` & `AppShell.vue`):**
  - Mark routes whose views manage their own `useTitle(computed(...))` with `meta.dynamicTitle = true` (`song-new`, `song`, `song-chart`, `song-edit`, `song-print`, `setlist`, `setlist-print`, `perform-song`, `perform-setlist`).
  - In `AppShell.vue`, watch `currentLocale` and update `document.title = documentTitle(route.meta.titleKey ?? 'app.name')` whenever `!route.meta.dynamicTitle` so switching language in Settings immediately updates the document title (`Settings · Alabaster Notes` → `Ajustes · Alabaster Notes`). Dynamic-title views react automatically via `useTitle(computed(...))`.

### 3.4 Settings UI, Localized Formatters & Responsive Ergonomics
- **`SettingsView.vue`:**
  - Place the **Language** row directly below **Appearance** inside the Preferences card (`data-testid="settings-preferences"`), rendered whether signed out or enrolled:
    - `<ToggleGroup type="single" variant="filter" :spacing="1" :disabled="readiness.resuming" :model-value="appLocale.value.value" aria-labelledby="settings-language-label" data-testid="settings-language" @update:model-value="onLanguageChange">`
    - `onLanguageChange(value: unknown)` checks `!readiness.resuming && isAppLocale(value)` before calling `appLocale.set(value)`.
    - `<ToggleGroupItem value="en" lang="en" class="min-h-11" data-testid="settings-language-en">{{ t('settings.language.en') }}</ToggleGroupItem>`
    - `<ToggleGroupItem value="es" lang="es" class="min-h-11" data-testid="settings-language-es">{{ t('settings.language.es') }}</ToggleGroupItem>`
- **Calendar date, timestamp & number display updates:**
  - `SongRow.vue` & `SongView.vue`: replace setup-time `Intl.DateTimeFormat(undefined, ...)` with reactive `formatDate(...)`.
  - `BackupSection.vue`, `BackupRestoreDialog.vue`, `conflict-display.ts`: replace `Intl.DateTimeFormat(undefined, ...)` with reactive `formatDateTime(...)`.
  - `SetlistsView.vue`, `SetlistDetailView.vue`, `StageFloorSheet.vue`, `SetlistBookletSheet.vue`, `conflict-display.ts`: format `YYYY-MM-DD` setlist dates via `formatCalendarDate(...)` (using `<time :datetime="date">` in `SetlistDetailView.vue`, `StageFloorSheet.vue`, and `SetlistBookletSheet.vue`, while keeping `<input type="date">` and Dexie/D1 storage canonical ISO `YYYY-MM-DD`).
  - `TunerPanel.vue`: format frequency via `formatNumber(ev.frequencyHz, { minimumFractionDigits: 1, maximumFractionDigits: 1 })` (`440.0 Hz` in EN, `440,0 Hz` in ES).
  - `SongList.vue` (`activeFilterCount`, `selectedCount`), `ToolsView.vue` (`bpm`): render numbers via `formatNumber` / `formatPlural`.
- **Collation, search, pedal labels, song `:lang` & fallbacks:**
  - `filters.ts`, `SongList.vue:107`, `SongPickerDialog.vue:90`, `ImportView.vue:797`: sort via reactive `compareStrings`.
  - `search.ts`: `LANGUAGE_TERMS = { en: 'english inglés', es: 'spanish español' }` (accent-folding already handled by `foldKey`).
  - `pedals.ts`: stays Vue-free; exports `pedalKeyCopyKey(key): CopyKey | null` (alongside existing `formatPedalKey` for non-UI fallback). UI display sites (`SettingsView.vue`, `PedalBindingsPanel.vue`) translate known keys through `t(copyKey)` and fall back to `formatPedalKey(key)`.
  - `conflict-display.ts`: format `language` via `languageName(val)` and `date` via `formatCalendarDate(val)`.
  - `SyncSection.vue`: when `account.deviceLabel === 'This device'`, render `t('sync.thisDevice')` directly without `sync.device` prefix (avoiding `"Este dispositivo: Este dispositivo"`); otherwise render `format('sync.device', { label: account.deviceLabel })`. Leave `src/client/bootstrap/device-label.ts` returning `'This device'` unchanged for API device registration.
  - `sync-operations.ts:1894`: use `${input.fallbackSetlistName ?? 'Setlist'} ${suffix}`.
  - `ChartView.vue` / `SongView.vue`: pass optional `:lang="songLanguage || undefined"` on rendered song lyrics/chart regions so assistive technologies read English and Spanish lyrics in their own language (WCAG 3.1.2).
- **Spanish layout fit guardrails:**
  - `SongRow.vue:106-108`: use `t('library.swipe.unfavoriteLabel')` (`Quitar` next to filled `<Star />`, full `aria-label` preserved) so the 72 px swipe button never clips on favorited songs.
  - `AppShell.vue:429`: add `truncate max-w-full px-1` on mobile bottom tab labels (`Biblioteca`, `Herramientas`, `Listas`, `Ajustes`).
  - `ChartEditorView.vue`: use `Fuente` for `editor.mode.source`; verify `Vista previa` fits cleanly in the mobile toolbar at 390 px (falling back to `Previa` only if single-row fit benefits).

---

## 4. Lean Test Plan

Following the Lean Testing Rule, keep coverage tight, fast, non-redundant, and consolidated:

1. **Unit tests (`tests/unit/copy/catalog.test.ts` — extend existing file):**
   - **Restore dead-key guard:** exclude the `src/client/copy/` directory (both `en.ts`, `es.ts`, `index.ts`, etc.) from the unused-key scan so unused keys can never hide inside `es.ts`.
   - Exact 1:1 key parity (`en` ↔ `es` across `approved`, `proposed`, `catalog`) and exact placeholder-set parity for every key.
   - Spanish typography & calm brand voice checks: no straight `'`, no `...`, no jargon (`IndexedDB|Dexie|service worker|\bcach[eé]\b|database|base de datos`), no HTTP status codes (`\b[1-5]\d\d\b`), no `!` or `¡`, opening `¿` present whenever `?` appears, trimmed, non-empty.
   - Formatting & collation assertions: reactive `t`/`format`/`formatPlural` (including `.one` without `{count}` and Spanish `'many'` fallback to `'other'`), localized `formatNumber` (including Spanish decimal `440,0` and `>= 1000` grouping parity between `en.format` and reactive `format`), `formatDate`, `formatDateTime`, UTC-safe `formatCalendarDate`, Spanish `ñ` collation in `compareStrings`, `pedalKeyCopyKey` localization, and `PREFERENCE_SCHEMAS['app.language']` + `BACKUP_PREFERENCE_KEYS` round-trip.
2. **Component tests (`tests/component/e6-spanish-ui.test.ts` — 1 focused file):**
   - Settings **Language** switch (`settings-language-en` / `settings-language-es`) in both signed-out and enrolled states (including no-op on re-tapping active language): updates UI copy, navigation labels, `document.documentElement.lang`, `document.title`, `localStorage` `'alabaster:locale'`, and Dexie `'app.language'`.
   - Preserves pre-existing signed-out cached Spanish preference on first enrollment when a library has no stored `'app.language'` row, and prevents Account A’s cached Spanish from leaking into Account B on direct account switch (`AUTH-10`).
   - Verifies Spanish singular/plural counts (`action.filtersActive`, gender-neutral `library.selectedCount`), `SyncSection` `'This device'` display without duplication, `SongRow` unclipped `Quitar` swipe label, and zero mutation of canonical ChordPro or song `language` metadata.
3. **Playwright E2E smoke test (`tests/e2e/e6-spanish-ui.spec.ts` — 1 focused spec):**
   - Switch to **Español** in **Settings → Preferences**; verify live Spanish UI, `<html lang="es">`, localized `document.title`, reload persistence (including offline reload in Spanish), and switching back to **English**.
   - Walk core screens in Spanish (**Library**, **Song View** + chord popover, **Chart Editor**, **Setlists** with localized `<time>` date, **Tools**, **Performance Mode**, **Print Preview**, **Settings**) at **390×844** verifying zero horizontal overflow (`scrollWidth <= innerWidth`), unclipped favorited `SongRow` swipe action (`Quitar`), `>= 44×44 px` touch targets on key controls, and one axe-core accessibility check per key screen (avoiding redundant 3-viewport axe repeats covered by `layout-a11y.spec.ts`).
4. **Minimal existing test updates:**
   - `tests/e2e/milestone-d.spec.ts:292` and `tests/e2e/setlists-performance.spec.ts:99` for localized `setlist-date` display (`formatCalendarDate(..., 'en')` + `datetime` attribute).
   - Full verification baseline: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm build`, `pnpm check:deploy-config`, and `pnpm test:e2e`.

---

## 5. Risks & Mitigations

| Risk | Mitigation |
| --- | --- |
| Missing, extra, or mismatched placeholder keys in `es.ts` | Compile-time `Record<keyof typeof enApproved, string>` / `Record<keyof typeof enProposed, string>` checks + automated parity & placeholder-set tests in `catalog.test.ts`. |
| `es.ts` accidentally silencing the unused-key check in `catalog.test.ts` | Exclude the `src/client/copy/` directory from the unused-key scan. |
| `NodeNext` extensionless import errors in `tsconfig.node.json` / `tsconfig.e2e.json` / Node scripts | Use explicit `.ts` extensions on all relative imports inside `src/client/copy/{en,es,format-string,locale}.ts`. |
| Stale English strings on components importing `@/copy/en` directly | Migrate all runtime `src/client/**` files to `@/copy` and enforce via ESLint `no-restricted-imports` (outside `src/client/copy/**`). |
| `pedals.ts` pulling Vue into `src/client/db/library/preferences.ts` | Keep `pedals.ts` Vue-free by exporting `CopyKey` mappings (`pedalKeyCopyKey`) resolved at UI call sites. |
| Longer Spanish labels clipping in 72 px `SwipeRow` or overflowing 390 px iPhone | Dedicated short `library.swipe.unfavoriteLabel` (`Quitar`), crisp labels (`Biblioteca`, `Herramientas`, `Listas`, `Ajustes`, `Fuente`, `Tocar`), defensive tab truncation, and 390 px Playwright overflow + touch-target checks. |
| Account A’s cached `'es'` leaking into Account B on switch (`AUTH-10`) | Track `prevLibraryId` in `useAppLocaleSync()` and default to `'en'` on enrolled-to-enrolled switches when the target library has no stored `'app.language'` row. |
| Timezone off-by-one shift when formatting `YYYY-MM-DD` setlist dates | Parse calendar dates explicitly to UTC (`Date.UTC`) and format with `{ timeZone: 'UTC' }` in `formatCalendarDate`. |
| `formatPlural` throwing on `.one` / `.zero` templates lacking `{count}` | Only pass `{ count }` when `extractPlaceholders` for the chosen template includes `'count'`, and map Spanish `'many'` to `'other'`. |

---

## 6. Pending `[Human Gate] E6`

After Mini Council approval (`>= 9/10` from both Claude Opus 5.5 and Gemini 4 Neon, zero blockers) and green CI:
- Mark PR ready (`gh pr ready`), document Section Q (`[Human Gate] E6`) in `docs/device-verification.md` and the PR description, deploy the PR branch directly to `preview` (pre-authorized by owner), report the preview URL and bindings, and **stop before merging or deploying to production**.
- **Manual verification items on `preview` (`v1.7.0-preview.<sha>`):**
  - [ ] **Q.1 Settings Language Switch & Persistence (`PRD §5.2`):** Open **Settings → Preferences**, verify **Language** (`English` | `Español`) appears grouped with **Appearance** (and is absent from main navigation and Performance Mode). Switch to **Español**, reload (including offline / airplane mode), and confirm mounted app screens render immediately in Spanish with `<html lang="es">` and localized titles (acknowledging static pre-mount boot splash / iOS splash PNGs / web manifest description remain English by design), then switch back to **English**.
  - [ ] **Q.2 Spanish Copy Tone, Tagline & Naturalness (`COPY.md`):** Review and confirm owner approval of the Spanish tagline (*Cada nota, una ofrenda fragante.*), informal **`tú`** register, and musical terminology (`cancionero`, `cifrado`, `arreglo`, `Listas`, `Fuente`, `Modo escenario`, `Tocar`) across Library, Song View, Chart Editor, Import, Setlists, Tools, Performance Mode, Print Preview, Backup/Restore, Sync, and Settings.
  - [ ] **Q.3 Localized Dates, Numbers & Canonical Preservation:** Verify Spanish dates (song last-edited, setlist date, backup/sync timestamps), Spanish decimal Hz in the Tuner (`440,0 Hz`), Spanish `ñ` title sorting, and confirm canonical ChordPro source, chord tokens, song lyrics, song language tags (`en` / `es`), and Chord notation preference remain untouched.
  - [ ] **Q.4 Mobile, Tablet & Desktop Layout Fit (`PRD §5.2`):** Inspect the Spanish UI on iPhone (`390 px`), iPad, and desktop across both Light and Dark themes—confirm zero horizontal overflow, unclipped bottom tabs, unclipped `SwipeRow` actions (including `Quitar` on favorited songs), clean Chord Diagram Popover and Editor controls, and comfortable `44×44 px` touch targets.
