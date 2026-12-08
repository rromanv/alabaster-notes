/**
 * Calls and constructs that only one module may use (PLAN.md §3 ESLint, §17 A5/A8).
 * Shared by eslint.config.ts and tests/unit/build/lint-restrictions.test.ts, which
 * lints fixture snippets with exactly these selectors.
 *
 * Member selectors match both `a.name` and computed `a['name']` (PR Council Round 1).
 */
export interface Restriction {
  readonly selector: string
  readonly message: string
}

/** `MemberExpression` whose property is `name`, written as `.name` or `['name']`. */
function member(name: string | RegExp): string {
  const value = typeof name === 'string' ? `'${name}'` : String(name)
  return `MemberExpression[computed=false][property.name=${value}], MemberExpression[computed=true][property.value=${value}]`
}

/** A call whose callee is a member named `name` (dot or computed). */
function memberCall(name: string | RegExp, extra = ''): string {
  const value = typeof name === 'string' ? `'${name}'` : String(name)
  return [
    `CallExpression${extra}[callee.computed=false][callee.property.name=${value}]`,
    `CallExpression${extra}[callee.computed=true][callee.property.value=${value}]`,
  ].join(', ')
}

const WORKBOX_LIFECYCLE =
  /^(precache|precacheAndRoute|cleanupOutdatedCaches|registerRoute|addRoute|addPlugins|createHandlerBoundToURL|matchPrecache|PrecacheRoute|PrecacheStrategy|PrecacheFallbackPlugin|NavigationRoute)$/

export const ban = {
  newDexie: {
    selector: "NewExpression[callee.name='Dexie']",
    message: 'Create Dexie instances only through src/client/db/factory.ts.',
  },
  dexieDelete: {
    selector: memberCall('delete', '[arguments.length=0]'),
    message: 'Deleting a database is forbidden (PLAN.md §5.3).',
  },
  dexieStaticDelete: {
    selector: memberCall('delete', "[callee.object.name='Dexie']"),
    message: 'Deleting a database is forbidden (PLAN.md §5.3).',
  },
  deleteDatabase: {
    selector: memberCall('deleteDatabase'),
    message:
      'Deleting a database is allowed only in src/client/db/delete-library.ts for explicit user-confirmed local removal (C2 AUTH-06).',
  },
  swRegister: {
    selector: `${memberCall('register', "[callee.object.property.name='serviceWorker']")}, CallExpression[callee.property.name='register'][arguments.0.value=/sw\\.js$/]`,
    message: 'Register the service worker only through src/client/pwa/register.ts.',
  },
  reload: {
    selector: `${memberCall('reload', "[callee.object.name='location']")}, ${memberCall('reload', "[callee.object.property.name='location']")}`,
    message: 'Reload only through src/client/lib/reload.ts, from an explicit user action.',
  },
  skipWaiting: {
    selector: `Identifier[name='skipWaiting'], ${member('skipWaiting')}, Literal[value='skipWaiting']`,
    message:
      'skipWaiting() is allowed only in src/client/sw/sw.ts for explicit user-triggered updates (C1).',
  },
  workboxLifecycle: {
    selector: `Identifier[name=${String(WORKBOX_LIFECYCLE)}], ${member(WORKBOX_LIFECYCLE)}`,
    message:
      'Workbox lifecycle and routing APIs are banned; the worker owns install, activate and routing.',
  },
  controllerLifecycle: {
    selector: memberCall(/^(install|activate)$/),
    message: 'PrecacheController#install/#activate are banned; use sw/install.ts.',
  },
  createMode: {
    selector: "Literal[value='create-or-open']",
    message:
      'Create mode is reserved for the device registry and the enrollment commit (db/bootstrap-commit.ts).',
  },
  testCreationCapability: {
    selector: "Identifier[name='TEST_LIBRARY_CREATION']",
    message: 'The library creation capability is test-only (PLAN.md §17 A5).',
  },
  bootstrapCreationCapability: {
    selector: "Identifier[name='BOOTSTRAP_LIBRARY_CREATION']",
    message:
      'Only the enrollment commit (db/bootstrap-commit.ts) creates a library database (A3 PLAN.md §4.2).',
  },
  identityHeader: {
    selector:
      'Literal[value=/x-test-identity|cf-access-jwt-assertion|cf-access-authenticated-user-email/i], TemplateElement[value.raw=/x-test-identity|cf-access-jwt-assertion|cf-access-authenticated-user-email/i]',
    message:
      'The app never sends or names identity headers; the server alone reads them (A3 PLAN.md §7).',
  },
  fetchCall: {
    selector: `CallExpression[callee.name='fetch'], ${memberCall('fetch')}`,
    message: 'Network calls go through src/client/api/http.ts only (A3 PLAN.md §4.1).',
  },
  editorContent: {
    selector: `${memberCall(/^(setContent|insertContent|insertContentAt)$/)}, NewExpression[callee.name='Editor']`,
    message:
      'Tiptap reads a string as HTML: build the editor and its content only in src/client/editor/visual/create.ts, from projections (B3 PLAN.md §2.4).',
  },
} satisfies Record<string, Restriction>

export type BanName = keyof typeof ban

const allBans = Object.keys(ban) as BanName[]

/** The `no-restricted-syntax` entry with every ban except the ones a module may use. */
export function restrictedSyntax(...allowed: BanName[]): ['error', ...Restriction[]] {
  return ['error', ...allBans.filter((name) => !allowed.includes(name)).map((name) => ban[name])]
}
