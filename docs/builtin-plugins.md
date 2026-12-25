# Trusted built-in plugins

Daily Notes, Tasks, Flashcards and Screen time contribute sidebar views
through the same registry. Daily Notes also supplies the Today command.
Excalidraw remains a reader for drawing files.

## The boundary

`web/src/plugins/builtins.ts` is the only production list. Its entries are
reviewed TypeScript shipped with CoWiki, **not installable third-party plugins**.
CoWiki does not discover, import or evaluate JavaScript from a Space. There is
no marketplace, external-code loading, permission UI or sandbox promise here.
This is an internal application boundary, not an isolation boundary against
malicious code bundled into the application.

The host rejects duplicate plugin IDs, namespaced action IDs and view tabs.
Views and actions become available after the local Space settings load.
Commands check availability again at dispatch. Disabling the current view
returns to Home. Back and Forward skip disabled views.

An action receives only the current Space's page adapter: read a Markdown page,
create a page **only if it does not exist**, refresh the tree, and open through
ordinary page navigation. No overwrite, deletion, arbitrary filesystem access
or cross-Space parameter is exposed. The adapter rejects absolute, traversal,
hidden and reserved document paths. Compatible colon-bearing filenames/date
formats remain usable. Native missing-file and already-exists errors are
recognized narrowly; other read/write errors surface to the user. Switching
Spaces or changing settings invalidates pending actions before their next
operation or navigation. Operations also retain their activation epoch: leaving
and returning to the same cached Space cannot revive an old action, while
ordinary rerenders do not cancel it. The same guard protects the asynchronous
read inside ordinary page opening. An already issued create-only operation cannot be
undone, but cannot overwrite an existing note or navigate the new Space.

## Screen time (desktop only)

The built-in's switch uses the host's device preference path. It is independent
of Space settings, whether a local folder syncs or not. The view is visible by
default but tracking is **off**. Click **Start tracking** on a Mac to opt in;
the choice survives a restart. A dot on the sidebar marks tracking. Pause or
hide the module to stop. Quitting CoWiki stops the sampler. No launch agent.
Alternatively choose **… → Track for 24 hours** on macOS for a single session
that ends at the displayed deadline or when the app exits, whichever is first.
This does not opt the device into tracking on subsequent launches. Windows
can display and import history, but does not have a native sampler.

The native sampler checks the foreground application every five seconds while
a local Space is available. It uses the system idle counter, not keyboard
contents. It skips lock, missing samples, gaps over ten seconds and idle time
after two minutes. Switches are approximate; reading without input may count
as idle. Times are not productivity scores. A day follows the current local
calendar; an empty period means unknown, not zero activity.

Under the desktop metadata directory (not a Space), `screen-time/usage.sqlite3`
holds app labels, start/end seconds, and optionally imported hostnames. This
is local SQLite, not encrypted storage. Entries older than 90 days are pruned on
access. Settings → Clear history stops tracking and deletes all records after
confirmation. Copy Markdown includes daily app totals only. Open journal uses
the Space's standard date page and may create it, but never inserts usage data.

For history, choose an ActivityWatch JSON export (one device, up to 64 MiB)
in Screen time settings. Only intersections of `currentwindow` and
`afkstatus` (not-afk) events fill missing spans. Opting in **before import**
also admits domains from the matching Chrome/Firefox watcher with an explicit
non-incognito flag. Unknown, private and mismatched tabs do not supply sites.
No raw URLs, tab titles or timestamps leave the app automatically. This
does not change what ActivityWatch itself records. No Apple Screen Time
database access, live browser scraping or background website requests.

## Contributing a view

A built-in can declare a `view` with a tab, display label and icon. The host
uses the same enablement rule for the sidebar, Home counts and navigation.
The layout still renders the React screens and manages history, including
the current flashcard deck. Registering a view grants no page access.

For example, Tasks shows the existing task screen using the `tasks` tab and
the `features.modules.tasks` flag. It needs no command to open a page.
Changing a label or icon only requires a change to the definition and any
translations. A new kind of screen still needs a typed route and renderer.

## Adding another built-in

Create a trusted definition and append it to `BUILTIN_PLUGINS`. For example:

```ts
import type { BuiltinPlugin } from './host';

export const examplePlugin: BuiltinPlugin = {
  id: 'example',
  label: 'Example',
  description: 'Open an ordinary example note.',
  enabled: (features) => features.modules.example !== false,
  setEnabled: (features, enabled) => ({
    ...features,
    modules: { ...features.modules, example: enabled },
  }),
  actions: [{
    id: 'open',
    label: 'Example note',
    icon: 'file',
    run: async ({ pages }) => {
      if (await pages.read('Example.md') === null) {
        await pages.createOnly('Example.md', '# Example\n');
        await pages.refresh();
      }
      await pages.open('Example.md');
    },
  }],
};
```

The resulting `example:open` sidebar action needs no `MainLayout` switch case,
sidebar branch or dialog branch. Boolean `features.modules.example` settings
round-trip without adding the ID to the legacy `ModuleId` union. The example is
only used in documentation and tests.

Optional `settings` supply text fields, a preview, help text and device-only
preferences. See `daily-notes.ts` for a working example of text fields.
Add a parser, defaults and storage tests for any new persisted setting.

## Existing Spaces and notes

No migration or setting rename is required. Daily Notes continues using
`features.modules.journal` and `features.journal.{folder,format,template}` in
`.cowiki/space.json`, with the existing defaults and Obsidian-compatible date
and template conventions. It opens the same Markdown path each day. Creating
a missing date page is create-only, including a concurrent-create race; an
existing page is never rewritten by Today.

Disabling Daily Notes hides Journals and today's entry on Home. Existing
notes remain editable in the tree. Adding a task to today still uses the
shared date-page helper. Disabling Tasks or Flashcards preserves Markdown
checkboxes, `#card` lines and device-local review progress. Re-enabling a
plugin restores its view.

Saving settings rereads the current Space config and applies only fields
edited against the dialog's base. Fresh unrelated values (including
other plugin flags), unknown keys and omitted defaults stay as they are. A
competing edit to the same field requires reloading, and a device-only preference
change does not rewrite the Space file.

Missing settings use defaults; malformed JSON, a nonobject JSON root or an
unreadable file is an error, not a new Space. That failure disables plugin
actions/settings writes without locking ordinary Wiki access or changing the
file's bytes. After repairing the file externally, use **Reload settings** in
the dialog to reread it. Turning a local plugin on/off adds no Cloud/team
feature behavior.

## Verification

From `web`, run the focused tests and then the existing gates:

```sh
node --experimental-strip-types --test tests/daily-plugin.test.ts tests/journal.test.ts tests/space-features.test.ts
npm test
npm run lint
npm run build
npx playwright test daily-notes.spec.ts tasks-view.spec.ts flashcards.spec.ts back-navigation.spec.ts
```

The Daily Notes suite uses disposable real filesystem stores, native-IPC error
shapes, held reads, atomic create-only races, public config saving and actual
rendered sidebar/settings components. Desktop-shell browser acceptance and
the independent native draft-read performance fix are separate checks.
