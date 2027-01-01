# Import, export and backup

Kanbun can bring boards in from Trello, Jira ([IMPORT_JIRA.md](IMPORT_JIRA.md)), a PLANKA 2 instance ([IMPORT_PLANKA.md](IMPORT_PLANKA.md)), WeKan ([IMPORT_WEKAN.md](IMPORT_WEKAN.md)), Focalboard ([IMPORT_FOCALBOARD.md](IMPORT_FOCALBOARD.md)), CSV files and its own exports, and can export boards and the whole instance. Admins can also download a full backup, or have the same backup written on a schedule to a folder or the S3 bucket. Every import, export and backup is recorded in the admin audit log.

## Copying a card or a board

To copy something inside the same Kanbun you do not need a file.

**A card:** **Duplicate card** in the card menu, the open card or the command palette (everyone who can edit the board). The copy goes right below the card.

**A board:** board settings, section **Copy board** (board owners and admins, not guests). Choose a name and whether the cards come along.

| | Duplicated card | Copied board |
| --- | --- | --- |
| Copied | Title, description, priority, cover, deadline, estimate, tags, custom field values, assignees, checklist with people and due dates | Description, color, category, columns and WIP limits, tags, custom fields, card templates, automation rules, auto-archive |
| Cards | | Only with **Copy the cards too**: everything in the left column, plus the blockers between the copied cards. Archived cards stay behind |
| Checklist ticks | Every item is open again | Kept as they are |
| People | Assignees who are still on the board | Only you, as owner. Nobody else is assigned, and a rule that only assigned other people is left out |
| Never copied | Comments, history, attachments, logged time, watchers, blockers | Comments, history, attachments, logged time, saved filters, repeating schedules, webhooks, chat notifications, mailboxes, the board's email address, share link, calendar feeds, SCIM group links |

## Importing a board (Trello or Kanbun JSON)

Open **Boards > New board > Import** (or go to `/tasks/import`) and choose a `.json` file. The file becomes a new board owned by you. Kanbun recognizes the format from the content. Files up to 20 MB are accepted (`IMPORT_MAX_MB` changes the limit). The import runs in one database transaction: if anything fails, nothing is created.

### From Trello

In Trello, open the board menu, then **Print, export and share > Export as JSON**, and save the file.

| Trello | Kanbun |
|---|---|
| Open lists | Columns, in Trello's order |
| Closed (archived) lists | Skipped, together with all their cards |
| Cards (name, description, due date, cover color) | Cards. The due date becomes the deadline (calendar date, UTC) |
| Closed (archived) cards | Skipped. The import summary says how many lists and cards were left out |
| Labels | Board tags. Colors map to the closest Kanbun palette hue; an unnamed label is named after its color |
| Checklists | The card checklist (title, done, order). With several checklists, items are prefixed with the checklist name |
| Comments (`commentCard` actions) | Comments posted by you, starting with "Originally by *full name* on *date*", in the original order |
| Card members | Assignees, when a Kanbun user has the same username. They are added to the board as members. Others are listed in the summary and left out |

Attachments, custom fields, power-ups, stickers and votes are not imported.

### From Jira

Jira XML and JSON exports have their own section on the same page, with a preview first, and can also go into an existing board. See [IMPORT_JIRA.md](IMPORT_JIRA.md).

### From PLANKA

PLANKA has no board export, so Kanbun reads the board from the PLANKA instance itself: sign in to PLANKA in the **Import from PLANKA** section of the same page, pick a board, preview, import. Attached files come along within `ATTACHMENT_MAX_MB`. The access is used for that import only and is not stored. See [IMPORT_PLANKA.md](IMPORT_PLANKA.md).

### From WeKan

WeKan's board JSON export (board menu, **Export board**, **JSON**) has its own section on the same page, **Import from WeKan**, with the same preview, and can go into a new board or a board you own. Swimlanes become tags, people are matched by username, and attachments in the file come along within `ATTACHMENT_MAX_MB`. See [IMPORT_WEKAN.md](IMPORT_WEKAN.md).

### From Focalboard

A Focalboard board archive (`.boardarchive`, from **Export board archive** in the board's menu) has its own section, **Import from Focalboard**, with the same preview. Cards are grouped into columns by the board view's select property, the other properties become custom fields or tags, card content becomes the description and checklist, and the archive's images and files become attachments. People are not matched, since the archive has no names or email addresses. See [IMPORT_FOCALBOARD.md](IMPORT_FOCALBOARD.md).

### From a Kanbun export

Any Kanbun JSON export (a single board, or the full admin export) can be imported. Each board in the file becomes a new board. Members, tags, columns, cards, checklists, comments, blockers, card templates and automation rules are recreated. Archived cards come back archived (in the board's archive, not on the board). People are matched by username: comments by users who exist keep their author, others are posted by you with an "Originally by" line. If the file has card history (exported "with card history"), it is restored too; otherwise each card gets a "created" entry. Attachment files are not part of exports (use the backup for those).

## Importing cards from CSV

In a board's **Settings > Import and export**, choose a CSV file. Kanbun detects the separator (comma, semicolon or tab), reads quoted fields with line breaks, and ignores a byte order mark. Before anything is written you see:

- which file column feeds each card field (guessed from the headers, changeable),
- the first rows as they will be imported,
- every problem, by line.

| Field | Accepted values |
|---|---|
| `title` (required) | Any text. Rows without a title are skipped |
| `description` | Markdown text |
| `column` | A column name (any case). Unknown names create a new column at the end; empty means the first column |
| `priority` | `low`, `normal`, `high`, `critical` (also `urgent`, `medium` and the priority names of every UI language, such as `hoch`, `haute` or `crítica`). Anything else becomes `normal` with a warning |
| `deadline` | `YYYY-MM-DD` (a time part is ignored), `DD.MM.YYYY` or `DD/MM/YYYY`. Invalid dates are dropped with a warning |
| `tags` | Names separated by commas or semicolons. Unknown tags are created |
| `assignees` | Usernames separated by commas. Users who are not members of the board are left out with a warning |
| `archived` | Empty, `no` or `false` for a card on the board. A date (archived that day) or any other value, such as `yes` or `x`, imports the card archived |
| `estimate` | Minutes (`90`) or a duration (`1h 30m`, `1:30`), up to 10,000 hours. Guessed from `estimate_minutes`, `time estimate` or `estimated time`. Anything else is left out with a warning |
| `spent` | Time spent, written like `estimate`, imported as one time entry by you ([TIME_TRACKING.md](TIME_TRACKING.md#export-and-import)). Guessed from `spent_minutes`, `time spent` or `time logged` |

Every other column can fill a custom field of the board ([CUSTOM_FIELDS.md](CUSTOM_FIELDS.md#csv-import)): a column headed with a field's name (any case) is read into that field, and any column can be set to a new field named after its header (text, number, date or dropdown). In a file from Kanbun's own CSV export, columns without a matching field become new fields of the type their values suggest. A value that does not fit its field is left out with a warning; the card is still imported.

Cards are added at the end of their columns. A CSV import holds at most 5000 rows.

## Exporting

- **Board JSON**: board settings, **Export > Download JSON**. "JSON with card history" also includes each card's activity. Anyone who can open a board can export it via `GET /api/boards/<id>/export?format=json[&activity=1]`.
- **Board CSV**: **Export > Download CSV** (`?format=csv`). One row per card, archived cards included, with the columns `title, description, column, priority, deadline, tags, assignees, checklist, created, archived, estimate_minutes, spent_minutes` (`archived` is the day a card was archived, empty for cards on the board), then one column per custom field headed by the field's name (dropdowns as the option name; the CSV import reads them back into the fields of the same name). The file starts with a byte order mark so spreadsheets read it as UTF-8, and values that a spreadsheet would run as a formula are prefixed with `'` (the CSV import removes it again).
- **Everything** (admins): **Admin > Backup and export > Export everything** (`GET /api/admin/export[?activity=1]`). Every board including archived ones, users (without passwords) and categories.

### The Kanbun export format (version 1)

```json
{
  "format": "kanbun-export",
  "version": 1,
  "kind": "board",
  "exportedAt": "2026-11-18T10:00:00.000Z",
  "app": { "name": "Kanbun", "version": "1.0.0" },
  "boards": [
    {
      "name": "Website relaunch",
      "description": "New marketing site",
      "color": "#2563eb",
      "archived": false,
      "category": "Product",
      "createdAt": "2026-05-01T09:00:00.000Z",
      "members": [{ "username": "ada", "role": "owner" }],
      "tags": [{ "name": "design", "color": "#7c3aed" }],
      "templates": [
        { "name": "Bug", "title": "Bug: ", "description": null, "priority": "high", "tags": ["design"], "checklist": ["Reproduce"] }
      ],
      "automations": [
        {
          "name": "Done cleanup",
          "enabled": true,
          "trigger": "cardEntersColumn",
          "column": "Done",
          "actions": [{ "type": "completeChecklist" }, { "type": "removeTag", "tag": "design" }, { "type": "assign", "users": ["marta"] }]
        },
        { "name": "Overdue", "enabled": true, "trigger": "deadlinePassed", "column": null, "actions": [{ "type": "moveToColumn", "column": "To do" }] }
      ],
      "fields": [
        { "name": "Client", "type": "text", "options": [] },
        { "name": "Estimate", "type": "number", "options": [] },
        { "name": "Size", "type": "dropdown", "options": ["Small", "Large"] }
      ],
      "columns": [
        {
          "name": "To do",
          "wipLimit": null,
          "cards": [
            {
              "id": "cm3abc",
              "title": "Hero section",
              "description": "Markdown text",
              "priority": "high",
              "coverColor": null,
              "deadline": "2026-12-01",
              "createdAt": "2026-11-01T10:00:00.000Z",
              "createdBy": "ada",
              "tags": ["design"],
              "assignees": ["marta"],
              "checklist": [{ "title": "Sketch", "done": true, "dueDate": null, "assignee": null }],
              "comments": [{ "author": "ada", "body": "Looks good", "createdAt": "2026-11-02T08:00:00.000Z" }],
              "blocks": ["cm3def"],
              "attachments": [{ "fileName": "hero.png", "mimeType": "image/png", "size": 48213, "createdAt": "2026-11-02T08:00:00.000Z" }],
              "activity": [{ "type": "moved", "data": { "from": "Backlog", "to": "To do" }, "actor": "ada", "createdAt": "2026-11-03T08:00:00.000Z" }],
              "archivedAt": null,
              "fields": { "Client": "ACME", "Estimate": 3, "Size": "Large" },
              "estimateMinutes": 240,
              "timeEntries": [{ "user": "marta", "startedAt": "2026-11-02T09:00:00.000Z", "minutes": 90, "note": "Sketches" }]
            }
          ]
        }
      ]
    }
  ]
}
```

Notes:

- `kind` is `board` for a board export and `full` for the admin export, which also has `users` (`username`, `displayName`, `role`, `email`, `deactivated`, `createdAt`) and `categories` (`name`, `color`).
- People are always usernames, never internal ids, so a file can move between instances.
- Card `id`s only link `blocks` (the cards this card blocks) inside the file. Importing creates new ids.
- Dates are ISO 8601 in UTC; `deadline` and checklist `dueDate` are calendar dates (`YYYY-MM-DD`).
- `activity` is only present in exports "with card history". Since v1.4, created and moved entries also carry the column ids of the exporting server (`columnId`, `fromId`, `toId`); an import keeps them, and board insights fall back to the column names when they do not match. `attachments` lists metadata only.
- `automations` (added in Kanbun 1.4, still version 1: files without it import as before) name their column, tags (`tag`) and people (`users`, usernames) instead of ids; the other actions are as in the REST API (docs/API.md). On import, names are matched on the new board (people only if they are members of it); actions that do not resolve, and action types this Kanbun does not know, are left out, and a rule left without its column or any action is skipped.
- `archivedAt` (added in Kanbun 1.5, still version 1) is when a card was archived, or null for a card on the board. Archived cards are exported in their column like any other card, so an export holds the whole board; an import restores them archived. Files without it import every card onto the board, and Kanbun versions before 1.5 ignore it (their import puts archived cards back on the board).
- `fields` (added in Kanbun 1.6, still version 1) are the board's custom fields ([CUSTOM_FIELDS.md](CUSTOM_FIELDS.md)): name, `type` (`text`, `number`, `date` or `dropdown`) and the dropdown's option names. A card's `fields` holds its values by field name: text, a number, a date (`YYYY-MM-DD`) or the option's name. On import the fields are created on the new board and a value that does not fit its field is skipped. Files without them import as before, and older Kanbun versions ignore them.
- `estimateMinutes` and `timeEntries` (added in Kanbun 1.7, still version 1) are a card's estimate and finished time entries ([TIME_TRACKING.md](TIME_TRACKING.md#export-and-import)); `user` is null for a deleted account. Files without them import as before, and older Kanbun versions ignore them.
- A future incompatible change gets a new `version`. Kanbun refuses versions it does not know instead of guessing.

## Backup and restore

The one-click backup (**Admin > Backup and export > Download backup**, `GET /api/admin/backup`) is a `.tar.gz` with a consistent SQLite snapshot (`kanbun.db`), the attachment files (`attachments/`, left out when they are in S3) and `backup.json`. Scheduled backups (`BACKUP_SCHEDULE`, `BACKUP_DIR`, `BACKUP_KEEP`) write the same archive daily or weekly to a folder or, with attachments in S3, to the same bucket under `backups/`, and keep the last N. Both are SQLite only; on PostgreSQL, schedule `pg_dump` instead.

See [README.md, Backup and restore](../README.md#backup-and-restore) for the settings, the `pg_dump` example and the restore steps.
