# Time tracking

Each card can have an estimate and the time people spent on it, logged by hand or with a simple timer. The card panel shows both, the card face shows a small pill with the time spent against the estimate, and the REST API reads and writes both. Time tracking is for planning and for knowing where the hours went; invoicing and billing are out of scope.

Roadmap: Phase 9 item 6 ([ROADMAP.md](ROADMAP.md)).

## In the card panel

The **Time** section sits in the card panel's side column, under the custom fields.

- **Summary**: "1h 30m spent of 4h", or only the time spent when there is no estimate. Once the time spent passes the estimate the line turns amber (and says so for screen readers).
- **Estimate**: type a duration and press Enter or leave the field; the **×** button clears it. At most 10,000 hours.
- **Start timer** / **Stop timer**: the timer counts in the panel while it runs. Stopping it logs the time on the card, rounded to the nearest minute (at least 1 minute, at most 24 hours: a timer left running over a weekend logs one day, not three).
- **Log time**: a duration (at most 24 hours per entry), the day the work was done (today when left empty, never in the future) and an optional note of up to 200 characters.
- **Time entries**: newest first (the latest 100), with who logged them, the day and the note. A running timer is listed as "Running".

Durations can be typed as `90` (minutes), `1:30`, `1h 30m`, `1h30`, `2h`, `45m`, `45 min`, `1.5h` or `1,5h`.

### One timer per person

Everyone has at most one running timer, across all boards. Starting the timer on a card while it runs on another one stops the other one first and logs its time there; the panel says where your timer is running, with a link to that card. Starting the timer on the card where it already runs changes nothing. The time of a running timer is not in any total until it is stopped.

## Who can do what

| | Owner, admin | Member, member guest | Observer, observer guest | Share link |
| --- | --- | --- | --- | --- |
| See the estimate, time spent and entries | yes | yes | yes | totals only, on the card face |
| Set or clear the estimate | yes | yes | no | no |
| Log time, start and stop the timer | yes | yes | no (can stop a timer they started before becoming an observer) | no |
| Delete their own entries | yes | yes | no | no |
| Delete anyone's entries | yes | no | no | no |

Guests follow the usual guest rules ([ROLES.md](ROLES.md)): a guest is never a board owner, so a guest deletes only their own entries. The server checks all of this; hiding the controls is only for convenience. A share link shows the pill on the card face (time spent and estimate) but never who logged time or their notes.

## History, live updates and webhooks

Every change is in the card history like other card changes: "set the estimate to 4h", "cleared the estimate", "logged 1h 30m" (with "with the timer" when a timer was stopped) and "removed 30m logged by Ana". Deleting a running timer leaves no history entry, since it had logged nothing yet. Changes show up live on open boards and send `card.updated` webhooks with `estimateMinutes` or `timeEntries` in `changes`.

Deleting a card to the trash keeps its estimate and entries in the trash copy, and restoring the card brings them back. When a user account is deleted, their entries stay and count, shown as "Deleted user".

## On the card face

Cards with time logged or an estimate show a neutral pill with a timer icon at the end of the tag row: `1h 30m / 4h`, or only the time spent without an estimate. The value turns amber once the estimate is passed. Card edges stay neutral ([DESIGN.md](DESIGN.md) §4.1). Cards with neither show nothing.

## Totals

- **List view**: on a board with any estimate or logged time, the table has a **Time** column (time spent against the estimate, amber once passed) that sorts by time spent; cards without time stay last. The row under the table totals the cards shown, so it follows the filters.
- **Insights page** (board header, **Insights**): the **Time** section has the time spent and estimated across the board, how many cards are over their estimate, and tables by column and by person. Every card of the board counts, archived ones too; cards in the trash do not. Time of deleted accounts is listed as "Deleted user". Guests and observers of the board see it, like the card panel; share links do not have this page.

A running timer is not in any total until it is stopped.

## Export and import

- **Kanbun JSON**: cards carry `estimateMinutes` and `timeEntries` (`user`, `startedAt`, `minutes`, `note`; finished entries only). On import, entries keep their person when the username exists here. Otherwise they are logged by whoever imports, with "Originally by *name*" in the note. Entries of deleted accounts stay without a person. See [IMPORT-EXPORT.md](IMPORT-EXPORT.md).
- **CSV**: the columns `estimate_minutes` and `spent_minutes`. The import reads them back, and also accepts written durations (`1h 30m`, `1:30`). A CSV file only has a total, so the time spent comes in as one entry by whoever imports, dated at the import and noted "Imported from CSV".

## REST API

See [API.md](API.md#time-tracking).

- Cards have `estimateMinutes` (null when none is set). `POST /boards/{boardId}/cards` and `PATCH /cards/{cardId}` accept it (1 to 600,000, or null to clear).
- `GET /cards/{cardId}/time-entries` lists the entries newest first, with `spentMinutes` and `estimateMinutes`.
- `POST /cards/{cardId}/time-entries` logs time for the token's user: `minutes` (1 to 1440), optionally `startedAt` (ISO date-time with offset; the entry may not end in the future) and `note`.
- `DELETE /time-entries/{entryId}` deletes an entry, with the same rules as the panel.

The timer is only in the card panel.

## Data

`TaskCard.estimateMinutes` (integer, null when none) and `TaskTimeEntry` (`cardId`, `userId`, `startedAt`, `endedAt` null while a timer runs, `minutes`, `note`). Migrations for SQLite and PostgreSQL: `20261209090000_time_tracking`.
