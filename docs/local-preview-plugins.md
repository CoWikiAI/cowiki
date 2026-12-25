# Local preview plugins · API 0

This is a proposed contract for read-only reports on desktop. One example
shows completed tasks grouped by day. Another collects open work across notes,
including items that have no dates. Both require three host operations.

| Operation | Package supplies | Host controls |
| --- | --- | --- |
| Register a command | Package identity, version, requested permission, command ID and label | Validate, scope grants to this device and Space, register and remove the sidebar entry |
| Query tasks | Status, optional date filter and grouping | Check access, read current Tasks, resolve dates and keep a reference to each source line |
| Preview | Title and ordered task and heading blocks | Render plain text, open an actual source only on click, discard stale results |

The format deliberately covers only that subset of a plugin API. Adding
editor commands, events or writes would need separate proposals and grants.

## Write and install a package

A plugin is one UTF-8 JSON file (up to 64 KiB). Write it anywhere, outside
CoWiki. The file is both the source and the installable package. No build,
SDK, account, network access or edits to CoWiki are needed.

Save this as `finished.json`. Open a local Space in the desktop client.
Choose **Settings → Local plugins → Add plugin**. Choose the file and check the ID,
version and permission. **Try with sample data** uses synthetic tasks without
reading the Space or opening notes. Go back and choose **Install without enabling**.
Turn on **Daily wrap-up** and confirm **Allow task reading and enable**
in that Space. Click **Finished today** in the sidebar to run
`example.finished:show`. Click the plugin name or **…** in Settings to
review its ID, version, sidebar command and access, or to uninstall it.
The same details dialog offers **Try with sample data** before you grant
access and **Open preview** once the plugin is enabled. With five or more
plugins you can search by title, command label or package ID.

```json
{
  "id": "example.finished",
  "version": "1.0.0",
  "api": 0,
  "permissions": ["tasks.read"],
  "entry": {
    "id": "show",
    "label": "Finished today",
    "title": "Daily wrap-up",
    "blocks": [
      { "type": "tasks", "status": "done", "completed": "today", "groupBy": "source" },
      { "type": "heading", "text": "Takeaway", "hint": "What did I learn?" }
    ]
  }
}
```

## Contract

| Field | Accepted values |
| --- | --- |
| `id` | Unique package ID up to 80 characters. At least two dot-separated segments, each starting with a lower-case ASCII letter followed by lower-case letters, digits or hyphens. |
| `version`, `api` | Three numeric components of 1–6 digits each. Host API must be the number `0`. |
| `permissions` | Exactly `["tasks.read"]`. A request in the file never grants access. |
| `entry` | One command. Its `id` is one segment up to 40 characters. `label` names the command and `title` names the preview. |
| `blocks` | 1–12 blocks in display order. At least one task block. |
| `heading` | `type`, `text` and an optional `hint` underneath. Labels, titles, headings and hints are plain text, 1–100 UTF-16 units, without control or bidirectional control characters. |
| `tasks` | `type` and required `status` (`todo`, `doing`, `done`, `cancelled`). Optional `groupBy: "source"` groups by note. Omit for a flat list. For `done`, `groupBy: "date"` groups by completion day, and optional `completed` filters to `today` or `this-week`. For `todo` and `doing`, optional `bucket` selects `today` or `overdue`. |

Unknown fields, unsupported permissions, incompatible APIs and invalid blocks
are rejected before replacement. To try another report, change the title,
set `completed` to `this-week`, and reinstall the same ID with a new version.
For a cross-note list, give the package its own ID and label and use these
blocks. Leaving out the date filter keeps undated tasks visible.

```json
[
  { "type": "heading", "text": "In progress" },
  { "type": "tasks", "status": "doing", "groupBy": "source" },
  { "type": "heading", "text": "To do" },
  { "type": "tasks", "status": "todo", "groupBy": "source" }
]
```

For a list of overdue to-dos, use the following block. The host uses the same
date rules as Tasks, including journal days and past due dates. Undated tasks
are excluded from both buckets. Earlier API 0 clients reject the new field.

```json
{ "type": "tasks", "status": "todo", "bucket": "overdue" }
```

## Data and lifetime

- Opening an enabled plugin queries the active local Space once, with Tasks enabled and
  settings loaded. All blocks use that snapshot. A row shows task text, its
  completion date when known, and a source button. Click it to open the note
  at the line seen during the query. Rerun after editing the note.
- **By note** and **Search** use only the rows in that report. They count
  each source line once, even if multiple blocks include it. Search matches
  task text and note paths. Escape returns to the previous layout.
- Dates use the local calendar. Weeks run Monday through Sunday. As in Tasks,
  completed Logseq items can fall back to their task or journal day. An undated
  checked Markdown box does not match a completion window.
- Only the host interprets these fields. It keeps the note contents and source
  locations. There is no script execution, HTML rendering, expression language,
  arbitrary path, URL, raw IPC, model or write operation available to a package.
  The trust boundary assumes the application and its own device storage are intact.
- The desktop webview stores packages and grants locally, outside Space files.
  Grants are keyed by Space ID and local folder. Nothing scans a cloned or
  synced Space for plugins. Switching Spaces invalidates the previous request,
  even on a quick return. No plugin listeners run in the background.
- Switching off a plugin revokes access here. Replacing the same ID or uninstalling it
  removes all its grants on this device. The sidebar and preview follow the
  remaining grants immediately. Clearing local app storage removes installations.
