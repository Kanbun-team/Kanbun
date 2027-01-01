# Kanbun roadmap

Goal: the best self-hosted board for small teams. Fast enough that it never gets in the way, calm enough to leave open all day, and safe enough that nobody loses work. Visual and interaction rules are in [DESIGN.md](DESIGN.md); every item below follows them.

Status as of v0.5.0 (November 2026): Next.js 16, React 19, SQLite, live updates over SSE, 4 languages, trash and undo, design tokens, keyboard and touch drag and drop, a card side panel, global search, list and calendar views, card history, and lint, unit, end-to-end and accessibility tests in CI. The items below come from a hands-on review of the running app (demo workspace, desktop and phone, light and dark, Lighthouse) plus a code review.

## Where we stand

### What already works well

- Clean, legible board with live updates for everyone on it.
- Inline card editing (priority, deadline, assignees, tags, cover) without save buttons.
- Lighthouse: Best Practices 100, SEO 100, Accessibility 95.
- Simple deployment: one container, one SQLite file, no external services.

### What holds it back

| # | Finding | Impact |
|---|---|---|
| F1 | Drag and drop uses native HTML5 events: no touch support, no keyboard support. | Cards cannot be moved on a phone at all. Fails WCAG 2.2 (2.5.7 Dragging Movements, 2.1.1 Keyboard). |
| F2 | Deleting a user cascades to every card they created, including cards assigned to others. | Silent loss of team data when someone leaves. |
| F3 | No undo, no trash, no error boundaries. Failed actions throw to a generic error page. | One mistake loses work; errors give no direction. Confirmations were added in v0.2.3 as a stopgap. |
| F4 | Opening a card navigates away from the board to a full page. | Loses board context, scroll and filters; slow triage. |
| F5 | 25 contrast failures: tag chips (as low as 2.8:1) and avatar initials (3.5:1). | Hard to read; fails WCAG AA. |
| F6 | Card face is noisy and cryptic: "Normal" badge on every card, "2c" for comments, a lone "!" for blocked, absolute dates only. | Slower to scan; meaning has to be learned. |
| F7 | All-caps section titles and tags, ad hoc radii and shadows, hard-coded Tailwind grays next to CSS variables, 10px text. | Inconsistent look, harder to maintain, reads as a template. |
| F8 | Boards list: a large empty "Create board" tile for uncategorized boards and another per category; board tiles show no progress. | Wasted space, little information. |
| F9 | Blocking picker is a native select listing every card on the board; no search anywhere in the app. | Unusable on large boards. |
| F10 | No keyboard shortcuts, no command palette, no global search. | Power users slow down as boards grow. |
| F11 | Single process only (in-memory event bus and rate limiter), SQLite only. | Fine for most self-hosters; blocks larger teams and HA setups. |

## Phase 1: Foundations and trust (v0.3): done

Shipped in v0.3.0. What landed, and what moved:

1. **Design tokens and fonts.** Done. Semantic tokens in `globals.css` exposed as Tailwind keys (`paper`, `surface`, `raised`, `ink`, `line`, `accent`, `danger`, `warning`, `success`); IBM Plex Sans bundled; every screen migrated, no palette classes left.
2. **Validated color palette.** Done (`src/lib/palette.ts`, unit-tested). Text colors are derived per color and theme, so custom hex colors are safe too. *Fixes F5.*
3. **UI primitives.** Partly done: button styles, confirm dialog (React Aria), toast with action, tag chip, avatar, `ActionForm`; `window.confirm` is gone. Menu, Combobox, Popover, Sheet, Tooltip and DatePicker move to Phase 2 and 3, built together with the features that need them (card menu, card panel, pickers).
4. **Trash and undo.** Done. Snapshots in `TrashItem` instead of `deletedAt` columns, so live queries never need a soft-delete filter. *Fixes F3 for deletes.*
5. **Deactivate instead of delete users.** Done; hard delete keeps content (`SET NULL`). *Fixes F2.*
6. **Typed action results and error boundaries.** Done. *Fixes F3 for errors.*
7. **End-to-end tests.** Done: 12 Playwright tests, axe on 10 pages in both themes, zero violations, in CI.

## Phase 2: A board that feels instant (v0.4): done

Shipped in v0.4.0. What landed, and what moved:

1. **New drag and drop.** Done with `@dnd-kit`: mouse, touch long-press, keyboard (Left/Right jump between columns, Up/Down reorder), translated screen-reader announcements, column reordering, and "Move to" in the card menu. *Fixes F1.*
2. **Optimistic everything.** Done for moves and card-menu edits (rollback by re-fetching, with an error toast). Animating teammates' live changes into place moves to Phase 4 (presence).
3. **Card panel.** Done with a parallel `@panel` slot and an intercepting route; reloading a card URL still gives the full page. *Fixes F4.*
4. **Card face redesign.** Done per DESIGN.md 4.1. *Fixes F6.*
5. **Column menu.** Done: rename, WIP limit, add card, move left/right, collapse, delete. WIP count turns amber at the limit and red above it.
6. **Quick add and quick edit.** Done: `n`, `e`, multi-line paste.
7. **Mobile board.** Partly done: one column per screen with snap scrolling and a column switcher. The bottom "Add card" bar moves to Phase 3.
8. **Keyboard shortcuts.** Done with a `?` sheet. `d` (set deadline) moves to Phase 3 with the shared date picker. *Part of F10.*

## Phase 3: Find and focus (v0.5): done

Shipped in v0.5.0.

1. **Command palette and search.** Done: Cmd/Ctrl+K palette, SQLite FTS5 over titles, descriptions and comments with triggers, accent-insensitive including Polish ł, access-filtered, with card actions for the card on screen or a search result (Right arrow): open, move, assign to me and set priority shipped in v1.0.0, and the rest (deadline, tags, assignees, watch, copy link, move to trash) in Phase 7. *Fixes F9, F10.*
2. **My work.** Done: Overdue, Today, Upcoming, Later, Done this week, with the shared card face.
3. **Saved filters and views.** Done: board, list and calendar views (`?view=`), saved filters shared per board.
4. **Better pickers.** Done: searchable comboboxes for assignees, tags and blocking cards, @mention autocomplete and highlighting.
5. **Boards home redesign.** Done: one primary action, tiles with open/overdue counts, members and progress, pins, recently opened. *Fixes F8.*
6. **Card activity log.** Done, merged with comments in one timeline.
7. **Moved from Phase 2.** Done: phone "Add card" bar, `d` shortcut with a shared date picker.

## Phase 4: Team and collaboration (v0.6): done

Shipped in v0.6.0.

1. **Presence.** Done: viewer avatars in the board header, "also viewing this card" in the card panel, a marker on cards others have open, and a soft highlight for teammates' new cards, moves and renames (moved from Phase 2).
2. **Watchers and notification settings.** Done: watch cards and boards (automatic for cards you create, comment on or are assigned to), In-app, In-app + email or Off per type, optional SMTP, daily digest, deadline reminders.
3. **Attachments.** Done: stored next to the database, size limit, image thumbnails resized on the server, only safe image types shown inline, kept through trash and restore.
4. **Checklists 2.0.** Done: assignee and due date per item, drag and keyboard reorder, convert to card, items in My tasks, a notification when someone gives you an item.
5. **Card templates and recurring cards.** Done: templates per board, daily, weekly and monthly schedules.
6. **Onboarding.** Done: browser setup for the first admin and first board, board templates in "New board", teaching empty states.

## Phase 5: Platform (v1.0): done

Shipped in v1.0.0, together with a security review, a performance and Lighthouse pass, and the leftovers from earlier phases.

1. **REST API with personal access tokens** and outgoing **webhooks**; OpenAPI spec. Done: `/api/v1` with read or read-and-write tokens, signed webhooks with SSRF protection, `docs/openapi.json` and `docs/API.md`.
2. **Import and export.** Done: Trello, Kanbun JSON and CSV import, board JSON and CSV export, full admin export and one-click backup (SQLite).
3. **Single sign-on.** Done: OIDC alongside passwords, TOTP 2FA with recovery codes. Linking by email is opt-in (`OIDC_MATCH_EMAIL`).
4. **Scale-out option.** Done: PostgreSQL from a generated schema, Redis for live updates, presence, rate limits and job locks, a SQLite to PostgreSQL copy script, and a CI job on two instances. *Fixes F11.*
5. **Offline-tolerant PWA.** Done: boards readable offline, queued board edits sync on reconnect.
6. **Admin audit log.** Done, with filters, CSV download and retention.

Closed in v1.1.0: card details readable offline, a durable webhook queue, S3-compatible attachment storage, nodemailer 10, faster drag start and filter clear on large boards, consistent German, Italian and Polish copy.

Closed in v1.2.0: S3 temporary credentials and IAM roles, MinIO in CI, idempotent comments, offline board counts, and clearing a filter on a 500-card board in 64ms at 2x CPU throttling. Nothing from the earlier lists is still open.

Closed in v1.3.0: French, Spanish, Brazilian Portuguese, Dutch, Czech and Ukrainian, only the current language sent to the browser, and server-side image thumbnails.

## Phase 6: Flow (v1.4): done

Goal: help a team see how work moves and spend less time on bookkeeping, without turning the board into a project-management suite.

1. **Board insights.** Done: `/tasks/<id>/insights`, linked from the board header and the command palette. Cycle time, throughput per week, a cumulative flow chart and aging work in progress, computed from the card history the board already keeps. Readable as tables too, in both themes and at 390px.
2. **Card age on the board.** Done: an hourglass with the days on cards that have been in a work column longer than 85% of the cards that left it in the last 90 days (at least 3 days, with 5 or more of them), said in the card's accessible name.
3. **Swimlanes.** Group the board by assignee, priority or tag, with drag and drop and keyboard moves across lanes. Done: a "Lanes" menu and `?group=` in the URL, collapsible lanes with counts, "No assignee" and "No tag" lanes, moves that change the grouped field (optimistic, queued offline), Shift+Up/Down while moving, WIP limits across lanes. A card with several assignees or tags is moved from its first lane and shown as a read-only copy in the others (rules in `src/lib/swimlanes.ts`).
4. **Simple automations.** Done: per-board rules in board settings, listed in plain language. "When a card enters a column" (from any move, a new card, a template or a schedule) assigns or unassigns, adds or removes a tag, sets the priority, sets or clears the deadline and completes the checklist, inside the same transaction as the move; "when the deadline passes" (a background job, once per card and deadline) moves or tags. Every rule run is in the card history under the rule's name and can be undone from the toast or the history; a depth guard keeps rules from looping. Read-only in the REST API, part of board exports and the board trash.

## Phase 7: Reach (v1.5): done

Shipped in v1.5.0 (1 December 2026). What landed: the rest of the command palette card actions, GitHub release notes from the changelog, GitHub Discussions, good-first issues and Vietnamese, the project website at https://kanbun.io, the monetization decision with the docs aligned, card archive with auto-archive, scheduled backups and REST API coverage, plus calmer cards (priority and cover color as tag pills).

Status as of v1.4.0 (19 November 2026), when this phase was planned: Phases 1 to 6 were done, `[Unreleased]` in the changelog was empty, and there were no open issues or pull requests. The product was in good shape; what held it back was mostly around it: release notes nobody could read on GitHub, no way in for new contributors, no homepage, and docs that still promised Pro plugins. Phase 7 records the monetization decision (enterprise licensing and managed hosting; no Pro plugins for now), follows up by aligning those docs, and adds a few product items found while reading the code.

1. [x] **Command palette card actions, the rest.** Done. Open, "Move to <column>", "Assign to me", set priority and "New card on <board>" shipped in v1.0.0 (`src/components/CommandPalette.tsx`, CHANGELOG 1.0.0). Added: set, change or clear the deadline (the shared date picker behind `d`, shown inside the palette), add or remove a tag and assign or unassign anyone on the board (filterable lists), watch or unwatch, copy the card link and move to the trash (with the usual undo toast). The Phase 3 note is corrected.
   - *Why now:* the palette is the fastest way to work with the keyboard only, one of the "how we will know" goals, and these are the card-menu actions it cannot reach yet.
   - *Size:* S.

2. [x] **GitHub release notes from the changelog.** Done. The `Release` workflow (`.github/workflows/release.yml`) takes the tag's `## [X.Y.Z]` section of `CHANGELOG.md` (`scripts/release-notes.mjs`, tested in `npm test`) as the "Changes" body under the Docker pull command and self-host note, and fails before pushing an image when the section is missing. The list of merged pull requests (`.github/release.yml`) is only a "Pull requests" appendix. `RELEASING.md` says so. The bodies of v1.1.0 to v1.4.0, which showed only the Docker pull command, are backfilled from the changelog separately.
   - *Why now:* the releases page is where self-hosters look before upgrading, and today it says nothing.
   - *Size:* S.

3. [x] **Community and contributors.** Done, in three parts:
   - GitHub Discussions were turned on, with the default categories (Announcements, General, Ideas, Polls, Q&A, Show and tell). `.github/ISSUE_TEMPLATE/config.yml` now sends questions to Q&A and ideas to Ideas, and blank issues are off, so issues stay for bugs and planned work through the bug, feature and translation templates.
   - A good-first-issue pipeline was started with five small, well-described tickets for the REST API gaps in item 8: checklist items ([#18](https://github.com/Kanbun-team/Kanbun/issues/18)), creating tags ([#19](https://github.com/Kanbun-team/Kanbun/issues/19)), attachments ([#20](https://github.com/Kanbun-team/Kanbun/issues/20)), `GET /search` ([#21](https://github.com/Kanbun-team/Kanbun/issues/21)) and automation rule writes ([#22](https://github.com/Kanbun-team/Kanbun/issues/22)). The aim is to keep 3 to 5 such issues open at all times.
   - Vietnamese (`vi`, Tiếng Việt) was added as a fresh locale, written from scratch against the current setup (`vi.json` plus `LOCALES`, `LOCALE_INFO` and `OTHER_DICTS`), with the informal "bạn", the terms thẻ, bảng and cột, and Vietnamese CSV import headers and priority names. Closed PR #10 was not reused, because its CLA was never signed.
   - *Why now:* every contribution so far came through translations; with ten languages shipped, that door needs a successor.
   - *Size:* S (setup), ongoing upkeep.

4. [x] **Project website and repo homepage.** Done. The static [Astro](https://astro.build) site in `website/` (its own npm package and CI job) is live at **https://kanbun.io**, served by Cloudflare Workers Static Assets (Worker `kanbun-site`): a landing page with the screenshot, features and Docker quick start, a pricing page (community edition free under the AGPL; enterprise license and managed hosting on request, no prices), and the repository's docs, rendered from the Markdown files at build time. `www.kanbun.io` redirects to the apex, the OVH mail records moved with the zone to Cloudflare, and the repository homepage is https://kanbun.io. No new runtime dependencies for the app.
   - *Why now:* the product is stable since v1.0 and has ten languages; a link people can share is the cheapest way to reach more self-hosters.
   - *Size:* M.

5. [x] **Monetization: enterprise licensing and managed hosting; no Pro plugins planned for now.** Decision recorded: Kanbun will not ship `@kanbun/pro-*` plugins for the time being. Revenue comes from enterprise licenses and managed hosting; the community edition stays AGPL. `README.md` (the "Pro modules (optional)" section is gone; the License section states the model), `LICENSING.md` (section 3) and the feature request template no longer promise Pro modules or a `KANBUN_LICENSE_KEY` unlock. The unused loader in `src/lib/plugins.ts` and the footer edition badge (which shows `Community` unless a plugin and key are present, and none exist) stay as they are. Not in scope: building a plugin.
   - *Why now:* the README currently offers something people cannot get, and the product direction is now explicit.
   - *Size:* S.

6. [x] **Card archive.** Done. Cards can now be archived like boards: "Archive card" in the card menu, the card panel and the command palette (with Undo), and a per-board "Auto-archive" setting (1 to 365 days, owners and admins) that the `auto-archive` job (`src/server/jobs/auto-archive.ts`, hourly, under the job lock) uses to archive cards that have been in the board's current last column that long, counted from when they last entered it (card history) or were restored. An archived card stays a live `TaskCard` row with `archivedAt` set, in its column, so it left the board and every count (views, swimlanes, WIP limits, board tiles, My work) but stayed in search (marked), insights, exports (`archivedAt`, format version 1 extended) and the REST API (`archived` filter, `PATCH archived`, `card.archived` and `card.unarchived` webhooks). Each board has an "Archived cards" list with Restore, which puts a card back in its column; the archive never expires and the trash keeps a card's archive state.
   - *Why now:* done columns only grow, and the performance budget is set at 500 cards per board (`docs/PERFORMANCE.md`); insights read the card history, so archiving loses nothing.
   - *Size:* M.

7. [x] **Scheduled backups.** Done. The `scheduled-backup` job (`src/server/jobs/scheduled-backup.ts`, hourly, under the job lock) writes the same `.tar.gz` as the one-click backup (`createBackupStream` in `src/server/backup.ts`, `backup.json` format unchanged) when `BACKUP_SCHEDULE` is `daily` or `weekly`: to `BACKUP_DIR` (temporary name, then renamed, mode 600), or, without it, to the attachments S3 bucket under `BACKUP_S3_PREFIX` (default `backups/`, never inside the attachments prefix; the S3 client gained ListObjectsV2). A run is due when the newest archive at the destination is older than the schedule, so restarts do not add more. After a successful write the archives beyond `BACKUP_KEEP` (1 to 365, default 7) were pruned, only `kanbun-backup-*.tar.gz`; a failed run prunes nothing. Each run was recorded in the audit log (`backup.scheduled`, `backup.scheduledFailure`). Admin > Backup and export got a Scheduled backups section (settings, destination, last backup, last failure, Run backup now). It stays off by default and on PostgreSQL, where the page, the README and `docs/SCALING.md` show a `pg_dump` schedule instead.
   - *Why now:* "zero data-loss paths" is a stated goal, and today a server lost between manual backups loses everything since the last one.
   - *Size:* M.

8. [x] **REST API coverage.** Done, closing the five good-first issues [#18](https://github.com/Kanbun-team/Kanbun/issues/18) to [#22](https://github.com/Kanbun-team/Kanbun/issues/22). `/api/v1` now also has checklist items (`GET`/`POST /cards/{cardId}/checklist`, `PATCH`/`DELETE /checklist/{itemId}`: add, tick, untick, rename, assign, due date, reorder, delete), tag creation for owners and admins (`POST /boards/{boardId}/tags`, `409 tag_exists` with the existing id for a duplicate name), attachments (list, `multipart/form-data` upload up to `ATTACHMENT_MAX_MB`, details, download with `?thumb=1`, delete by the uploader or a manager; local disk or S3, same WebP thumbnails), `GET /search` (the palette's FTS5 or PostgreSQL search and access filter, paginated, plain-text snippets with highlight offsets) and automation rule writes for owners and admins (`POST /boards/{boardId}/automations`, `PATCH`/`DELETE /automations/{ruleId}`, audited as `automation.*` with `via: "api"`). The UI and the API share the writes (`src/server/checklist.ts`, `board-tags.ts`, `attachment-files.ts`, `search.ts`, `automation-rules.ts`), so checklist and attachment changes from either now send `card.updated` with `checklist` or `attachments` in `changes`. `docs/openapi.json` and `docs/API.md` describe it all; `src/server/__tests__/api-coverage.test.ts` calls the routes with real tokens.
   - *Why now:* integrations (CI bots, forms, scripts) hit these gaps first, and everything needed already exists behind the server actions.
   - *Size:* M.

## Phase 8: Connect (v1.6): done

Shipped in v1.6.0 (7 December 2026). What landed: iCal subscription feeds, read-only share links, chat notifications for Slack, Discord and Mattermost, observer and guest roles, board-scoped custom fields, Jira import from XML and JSON exports, and email to card over IMAP.

Phase 7 finished the product around the board: a website, a way in for contributors, the last palette actions, card archive, scheduled backups and full REST API coverage. A team that works inside Kanbun already has what it needs. What 2026 comparison guides still treat as table stakes, and what people in r/selfhosted name when they leave Trello, Jira or a tool that gates features in its self-hosted edition, is how the board meets the rest of their world: a calendar they can subscribe to, a link they can share without an account, a channel they already read, a guest who should only see one board, a field the board does not have a name for yet, and a way in from Jira. Phase 8 adds those, all in the community edition. There are still no Pro plugins; enterprise licensing and managed hosting stay the business model.

1. [x] **iCal subscription feeds.** Done. Read-only iCal feeds that Apple Calendar, Google Calendar and Outlook subscribe to ([docs/CALENDAR.md](CALENDAR.md)): a personal feed in Settings (the user's assigned cards with a deadline, on every board they can open) and a board feed from the board header (every card with a deadline on that board, for anyone on it). Each feed sits behind its own random token at `/api/calendar/<token>.ics`, offered as `webcal://` and `https://` with copy buttons; only the token's hash is stored (`CalendarFeed`), "New address" and "Turn off" kill the old URL at once, and creating or turning off a feed is in the audit log. Access is re-checked on every fetch as the feed's owner, so archived and trashed cards and boards the user left drop out, and unknown or no-longer-allowed feeds all get the same rate-limited `404`. Output is RFC 5545 (`src/lib/ical.ts`): all-day events on the deadline date, a stable UID per card, escaping and line folding, no email addresses. Feed tokens are managed in the app only, not through the REST API, like API tokens and webhook secrets. Writing cards from a calendar and CalDAV stay out of scope.
   - *Why now:* Kanboard documents project and user iCal feeds as the way to get tasks into Apple Calendar, Google Calendar and Outlook, and a March 2026 self-hosted comparison still lists CalDAV and calendar sync as a reason to pick Vikunja over a plain board.
   - *Size:* S.

2. [x] **Read-only share links.** Done. Board owners and admins turn on a secret link from **Share link** in the board header ([docs/SHARING.md](SHARING.md)): a random token at `/share/<token>` (only its hash is stored, `BoardShareLink`), shown once with a copy button, with an optional expiry of 7, 30 or 90 days. "New link" replaces the token and "Turn off" deletes it, killing the old URL at once; all three are in the audit log. Anyone with the link sees the columns and live cards with the board's own card faces and opens each card read only (description, checklist, attachment names, blockers), refreshed every minute; never comments, history, usernames, email addresses, downloads or edit controls. Unknown, replaced and expired links get the same rate-limited `404`, and share pages carry `noindex, nofollow` and `no-referrer`.
   - *Why now:* this is how Trello and Kanboard share a board with someone outside the team or pin it to a wall; Vikunja calls the same idea "link shares". It is the cheapest way for a small team to show progress without creating a user.
   - *Size:* M.

3. [x] **Chat notifications for Slack, Discord and Mattermost.** Done. Board owners and admins add a channel's incoming webhook in board settings, section **Chat notifications** ([docs/CHAT_NOTIFICATIONS.md](CHAT_NOTIFICATIONS.md)): the service (Slack, Discord or Mattermost), an optional label, the URL and the events to post (new card, move to another column, assignment, comment, approaching deadline). Off by default; up to 5 per board. Each service gets its own format (Slack Block Kit, a Discord embed, a Mattermost attachment) with the card linked, the board and column, and the person who acted, in the language of whoever saved it; text is escaped and mentions disarmed. The URL is a credential: it is stored encrypted (`ChatWebhook`) and only its host and last four characters are shown again. Messages go through the webhook outbox's machinery: stored first, sent in the background with retries, the same SSRF guard and `WEBHOOK_ALLOW_PRIVATE` switch, a delivery log, switched off after 10 failures in a row. **Send test**, edit, turn off and delete are in the audit log. Out of scope: a chat bot, slash commands, or creating cards from chat.
   - *Why now:* WeKan users have asked for Mattermost and Slack posts on new cards, moves and comments for years (and were still discussing webhook noise in 2026); r/selfhosted threads about replacing Trello keep asking where the notification lands, not only whether the board has an API.
   - *Size:* S.

4. [x] **Observer and guest roles.** Done. Two roles next to owners, members and the instance admin ([docs/ROLES.md](ROLES.md)). An **observer** (a board role) opens the board and comments, and nothing else: no drag and drop, no adding or editing, a read-only card panel with the comments, and only open, watch and copy link in the palette. A **guest** (an instance role that admins set in Admin → Users, or when creating a user with a board invite) only ever sees the boards they were invited to, as a member or an observer and never an owner: no other boards in lists, search, the palette, My work or calendar feeds, no notifications from other boards, no profiles of people outside their boards, no new boards, categories, imports or admin pages. Board owners pick each person's role in board settings. Every server action and REST API route goes through one access helper (`src/server/board-access.ts`), so an observer's token gets `403` for every write but comments and a guest's token sees only the guest's boards. Role changes (`user.role`, `board.memberRole`) and guest invites (`board.guestInvite`) are in the audit log. The roles are values of the existing role columns, so existing members stay members without a migration. Custom permission matrices and SCIM stay out of scope (OIDC already covers sign-in).
   - *Why now:* Vikunja's late-2026 roadmap puts "guest users for clients and freelancers" on its Pro tier. Kanbun's model is the opposite: the community edition stays complete, and this is exactly what an enterprise license or a hosted instance needs in order to work with people outside the core team.
   - *Size:* M.

5. [x] **Custom fields.** Done. Board owners and admins add up to 20 typed fields per board in board settings, section **Custom fields** ([docs/CUSTOM_FIELDS.md](CUSTOM_FIELDS.md)): text, number, date or dropdown (with options), renamed, reordered and deleted there; deleting a field (or a dropdown option) deletes its values. Values (`CardFieldValue`, one canonical text form per type, validated on the server) are set on the card panel by everyone who can edit the board; observers see them read only. The list view has a sortable column per field and the board filter matches a field's value, has a value or no value, also in saved filters. The REST API lists the definitions (`GET /boards/{id}/fields`) and reads and writes values as `customFields` on cards, with `422` for values that do not fit; changes are in the card history and `card.updated` webhooks. The Kanbun JSON export round-trips fields and values, the CSV export has a column per field, the trash keeps them, and adding, changing and deleting fields is in the audit log. Board-scoped and typed; no Jira-style global schemes, no workflows, no computed fields. Tags, priority, deadline and cover are unchanged.
   - *Why now:* in r/selfhosted (March 2026) custom fields were the requirement people used to reject tools that limit the self-hosted edition (Plane and Leantime came up by name). Planka's custom-fields issue (#762) was still getting requests in 2026 to filter and search by those fields. 2026 comparison write-ups still point Trello migrants who need swimlanes *and* custom fields at Wekan; Kanbun already has the swimlanes.
   - *Size:* M.

6. [x] **Jira import.** Done. Import the official Jira XML export or REST API search JSON (format detected from the content) into a new board or a board you own, after a preview with the counts of columns, cards, checklist items, comments and unmatched people ([docs/IMPORT_JIRA.md](IMPORT_JIRA.md)). Statuses become columns in workflow order by status category (done statuses last), labels become tags, priorities map onto Kanbun's four, due and created dates carry over, descriptions and comments are converted from wiki markup, Atlassian Document Format or HTML to Markdown, comments keep their time and author, subtasks become checklist items, "blocks" links become blockers, and the Jira key is kept in a **Jira key** custom field and in the description. People are matched by email only and never created; the rest are named in the card. The XML parser refuses any DOCTYPE (no XXE, no entity expansion), both formats are validated with zod, the import is one transaction, rate limited per user and audited as `import.jira`. Attachments are not in either export and stay out, as do issue types, sprints, epics and other custom fields. Out of scope: a live two-way Jira or Linear sync.
   - *Why now:* people leaving Atlassian are the other half of the 2025 to 2026 self-hosted search, and the tools they compare (Plane and similar) advertise a Jira importer as the way in. CSV is not enough for a real Jira project.
   - *Size:* M.

7. [x] **Email to a card.** Done (IMAP). Board owners and admins give a board an IMAP mailbox in board settings, section **Email to card** ([docs/EMAIL_TO_CARD.md](EMAIL_TO_CARD.md)): server, TLS or STARTTLS (no cleartext), port, username, password, folder (default `INBOX`) and the column new cards go to. Off until turned on, one mailbox per board; **Test connection** signs in and counts unread messages without changing anything. A background job (`email-to-card`, every two minutes per mailbox, one instance at a time with Redis) turns each unread message into a card: subject as title ("(no subject)" without one), the sender and the text part as the description (HTML-only mail converted to plain text, so no markup reaches the card), attachments kept within `ATTACHMENT_MAX_MB` (up to 20, the rest named in the description). The card history says "Created in *column* from an email sent by *sender*"; column rules, board watchers, webhooks and chat notifications see it like any new card. Each message is recorded by Message-ID (or a hash of the message) in the same transaction as its card and then marked as read, so a message never becomes two cards; nothing is ever sent back, moved or deleted. The password is encrypted with its own key and never shown again; the IMAP host follows the webhook SSRF rules (`WEBHOOK_ALLOW_PRIVATE`), resolved and checked before each connection. Failures (connection, sign-in, folder, unreadable or oversized messages) are in the audit log and shown as the last error with the last check; failed checks back off and after 10 in a row the mailbox is switched off. Saving, testing, turning on and off and deleting are audited; not part of the REST API. Built on imapflow and mailparser. Follow-up: an inbound address (Kanbun receiving mail, or a mail service webhook) for instances that can not offer an IMAP mailbox. Out of scope: a full helpdesk, and replying on the card by email.
   - *Why now:* Trello's email-to-board is how a lot of intake still arrives, and newer self-hosted tools advertise the same path. Kanbun can already send email; it cannot yet receive the work.
   - *Size:* M.

## Phase 9: Settle (v1.7): done

Shipped in v1.7.0 (17 December 2026). What landed: custom fields on the card face, in CSV import and in the REST API, time tracking, an email address per board, OAuth2 sign-in for Gmail and Microsoft 365 mailboxes, a Jira import that keeps epics, sprints and story points, and SCIM provisioning of users and groups.

Phase 8 connected Kanbun to the outside world: calendars, share links, chat channels, guests, custom fields, a way in from Jira and email to card. Each of those shipped as a first version with a follow-up named in its pull request. Phase 9 makes those connections part of daily work: custom fields you can see on the card and reach from the API and CSV, email that does not need a mailbox of your own, a Jira import that keeps more of the project, time spent on a card, and users that the identity provider keeps in step. Everything stays in the AGPL community edition; there are still no Pro plugins. Not in this phase: LDAP (use OIDC through Authentik or Keycloak), CalDAV (the iCal subscription feeds already exist), a Gantt or timeline view, a Microsoft Teams webhook and more custom field types.

1. [x] **Custom fields on the card face.** Today custom field values only show on the card panel and in the list view. Board owners choose which fields show on cards, as pills in the tag row like priority and cover color (no colored borders, [DESIGN.md](DESIGN.md) §4.1). The same values show on share links, in card templates and in the offline view.
   - *Why now:* a field you have to open the card to see does not help when scanning a board; this is the follow-up of [#35](https://github.com/Kanbun-team/Kanbun/pull/35).
   - *Size:* M.

2. [x] **Custom fields in CSV import and the REST API.** CSV import reads a column per field, matched by name. The REST API manages field definitions (create, rename, reorder, delete, dropdown options) and filters cards by field values on `GET /boards/{id}/cards`.
   - *Why now:* [#35](https://github.com/Kanbun-team/Kanbun/pull/35) exports fields to CSV and reads and writes values through the API, but cannot import them or set up a board's fields from a script.
   - *Size:* M, may be split into 2 PRs.

3. [x] **Inbound email address per board.** Send mail to a board without an IMAP mailbox of your own: an address per board, received by Kanbun itself or through a Postmark, Mailgun or Amazon SES inbound webhook. A message becomes the same card as with IMAP (subject, body, attachments). Out of scope: replies by email and a helpdesk.
   - *Why now:* named as the follow-up in [#37](https://github.com/Kanbun-team/Kanbun/pull/37); many self-hosted instances cannot give each board an IMAP mailbox.
   - *Size:* M.

4. [x] **OAuth2 for IMAP.** Gmail and Microsoft 365 mailboxes connect with OAuth instead of app passwords. Password sign-in stays for other IMAP servers.
   - *Why now:* Microsoft 365 no longer accepts passwords for IMAP and Gmail only takes app passwords with two-step verification on, so [#37](https://github.com/Kanbun-team/Kanbun/pull/37) cannot reach the two most common mail providers without a workaround.
   - *Size:* M.

5. [x] **Jira import: more of the project.** Issue types, components, versions, sprints, epics and story points come along, mapped to new or existing custom fields in the import preview. Out of scope: a separate sprint or epic layer, a live sync, attachments and fetching from the Jira API directly.
   - *Why now:* [#36](https://github.com/Kanbun-team/Kanbun/pull/36) left these out until custom fields existed; now they have somewhere to go.
   - *Size:* M.

6. [x] **Time tracking.** An estimate and the time spent per card, a simple timer, and totals in the card meta, the list view and the board summary. Out of scope: invoicing and billing.
   - *Why now:* small teams that bill or plan by the hour keep a second tool open just for this.
   - *Size:* M.

7. [x] **SCIM provisioning.** Done. The identity provider (Okta, Entra ID, Authentik) creates, updates and deactivates users, guests included, and sends groups, which an admin links to boards so that their members join and leave with the group ([SCIM.md](SCIM.md)).
   - *Why now:* deferred in [#34](https://github.com/Kanbun-team/Kanbun/pull/34); with guests in place, an enterprise license needs people to come and go without an admin doing it by hand.
   - *Size:* L, likely 2 PRs.

## Phase 10: Move in (v1.8): done

Shipped in v1.8.0 (28 December 2026). What landed: copying a card and a board, imports from PLANKA 2 and WeKan, changing several cards at once on the board and in the list view, and an MCP endpoint for assistants that signs in with a personal access token.

Phase 9 finished the connections Phase 8 started. What is left between a team and Kanbun is the move itself: the boards they already have elsewhere, and setting up the tenth board as quickly as the first. Phase 10 is about arriving: copy what already works, bring a board over from PLANKA or WeKan, tidy up many cards at once, and let an assistant do the repetitive part through the API's own permissions. Everything stays in the AGPL community edition, single sign-on included. Not in this phase: attachments larger than `ATTACHMENT_MAX_MB`, a live sync with another tool, a Gantt view, boards linked to each other, card numbers and a Git integration (no demand found in the trackers read for this plan).

1. [x] **Copy a card and a board.** Done ([IMPORT-EXPORT.md](IMPORT-EXPORT.md#copying-a-card-or-a-board)). "Duplicate" on a card puts a copy below it, with its description, tags, checklist (unticked), custom fields, estimate and assignees. "Copy board" makes a new board with the same columns, tags, custom fields, card templates and rules, with or without the cards. Never copied: comments, history, time entries, attachments, secrets (webhooks, mailboxes, share links) and, for a board, its people.
   - *Why now:* PLANKA users have asked for it since 2021 ([#149](https://github.com/plankanban/planka/issues/149), [#1422](https://github.com/plankanban/planka/issues/1422) for a board's skeleton), and Vikunja added task duplication in 2.2. In Kanbun the only way is a JSON export and import.
   - *Size:* M.

2. [x] **Import from PLANKA.** Done ([IMPORT_PLANKA.md](IMPORT_PLANKA.md)). Boards from a PLANKA 2 instance, after a preview like the Jira import's: lists, cards, labels, task lists (with their assignees), comments, due dates, custom fields (as text fields), link attachments and members, matched by email where PLANKA shows it and by username otherwise. Sign in with a password (and the two-factor code PLANKA 2.2 added) or a PLANKA API key; the access is sealed into a 30-minute pass held by the browser, never stored, and Kanbun signs out of PLANKA after the import. Same address rules as webhooks. Not imported: cards in PLANKA's archive and trash, and attached files.
   - *Why now:* PLANKA 2.2 (August 2026) removed OIDC from its Community edition and deactivates accounts that signed in with it ([#1754](https://github.com/plankanban/planka/issues/1754)); people in that thread say they are looking for another tool. Kanbun has OIDC in the community edition. Vikunja already imports from PLANKA.
   - *Size:* L, may be split into 2 PRs.

3. [x] **Several cards at once.** Select cards on the board and in the list view, with the mouse, the keyboard or a long press, then move, assign, tag, set the priority or deadline, archive or delete them in one step that can be undone.
   - *Why now:* an imported board needs tidying, and doing that card by card is the slowest thing left in the app. Bulk edit is among the most wanted open requests in Vikunja ([#114](https://github.com/go-vikunja/vikunja/issues/114), open since 2022).
   - *Size:* L, likely 2 PRs (board, then list view).
   - *Done* ([docs/BULK_EDIT.md](BULK_EDIT.md)): on the board Ctrl/Cmd/Shift and a click, `x`, **Select** in the card menu and **Select all cards** in the column menu; in the list view a checkbox per row, with Shift for a range and one in the header for all. A long press became the card menu's **Select**, because holding a card already starts a drag on phones.

4. [x] **Import from WeKan.** WeKan's board JSON export into a new board: lists, swimlanes (as tags), cards, labels, checklists, comments, custom fields and due dates, with the same preview.
   - *Why now:* WeKan is the other long-standing self-hosted board, its export is a plain file, and most of the work is shared with item 2.
   - *Size:* M.

5. [x] **MCP server.** Done ([MCP.md](MCP.md)). An endpoint for the Model Context Protocol over the existing REST API, so an assistant can find, create, move and comment on cards. It signs in with a personal access token, so it can do what that token can and nothing more: read-only tokens only read. Off until an admin turns it on. Out of scope: an AI feature inside Kanbun, or sending board data anywhere by itself.
   - *Why now:* asked for in PLANKA ([#1247](https://github.com/plankanban/planka/issues/1247)); Vikunja shipped one in 2026 and gets steady requests for it.
   - *Size:* M.

## Phase 11: Open up (v1.9): done

Shipped in v1.9.0 (1 January 2027). What landed: OAuth sign-in for the MCP endpoint, Microsoft Teams notifications, checkbox, link and person custom fields, the Focalboard import, and files in the PLANKA and WeKan imports.

Phase 10 made moving in easy: copy, import from PLANKA and WeKan, bulk edit and an MCP endpoint. Each of those shipped with a gap named in its pull request or its documentation: assistants that only sign in with OAuth cannot reach the MCP endpoint, imports leave files behind, and custom fields stop at four types. Phase 11 closes those gaps and opens two more doors: Microsoft Teams, the one chat tool the notifications do not reach, and Focalboard, the self-hosted board whose users have nowhere to go. Everything stays in the AGPL community edition. Not in this phase: an AI feature inside Kanbun, a Gantt view, a live sync with another tool, computed or formula fields, and a Teams bot.

1. [x] **OAuth sign-in for MCP.** Done ([MCP.md](MCP.md#connecting-with-oauth)). Kanbun becomes an OAuth 2.1 authorization server for its own MCP endpoint, so assistants that only connect with OAuth (claude.ai and ChatGPT connectors, and other hosted clients) can sign in as a user. Authorization code with PKCE, protected resource and authorization server metadata, clients identified by a Client ID Metadata Document or by dynamic client registration, a consent screen that names the client and asks for read or read and write, short-lived access tokens with rotating refresh tokens, and every connected app listed in Settings next to the access tokens with a button to disconnect it. Off unless MCP is on. Personal access tokens keep working.
   - *Why now:* the named limitation of [#58](https://github.com/Kanbun-team/Kanbun/pull/58) ([MCP.md](MCP.md)). Hosted assistants add custom connectors only through OAuth, and their documentation now points self-hosted servers at Client ID Metadata Documents.
   - *Size:* L, shipped as one PR: the consent screen and the connected apps list belong with the authorization server, since an app you can not disconnect should not be connectable.

2. [x] **Microsoft Teams notifications.** Done ([CHAT_NOTIFICATIONS.md](CHAT_NOTIFICATIONS.md)). Teams as a fourth service in **Chat notifications**, through a Teams Workflows webhook with an Adaptive Card: the same events, language, escaping, outbox, retries, delivery log and test button as Slack, Discord and Mattermost.
   - *Why now:* deferred in Phase 9. Microsoft retired the old Office 365 connector webhooks in 2026 and points everyone at Workflows, which take Adaptive Cards; teams on Microsoft 365 are the ones a self-hosted board most often has to fit into.
   - *Size:* S.

3. [x] **More custom field types.** Done ([CUSTOM_FIELDS.md](CUSTOM_FIELDS.md#types)). Checkbox, link (URL) and person (a member of the board) next to text, number, date and dropdown, everywhere fields already go: the card panel, the card face, the list view column and sort, the filter, saved filters, CSV and JSON import and export, the REST API, the MCP tools and the imports that create fields.
   - *Why now:* deferred in Phase 9. PLANKA and WeKan both have checkbox and member fields, which the imports in Phase 10 turn into text.
   - *Size:* M.

4. [x] **Import from Focalboard.** A Focalboard `.boardarchive` file into a new board, with the same preview as the other imports: the board's cards grouped by its first select property as columns, the other properties as custom fields of the matching type, card content (text, checkboxes, dividers) as the description and checklist, comments, and images and files from the archive as attachments within `ATTACHMENT_MAX_MB`. People are matched by email where the archive has one. Archive contents are validated and size-limited before anything is written; one transaction, audited as `import.focalboard`.
   - *Why now:* Mattermost stopped maintaining standalone Focalboard and split off its plugin in 2024, and 2026 comparison write-ups still send its users to other self-hosted boards. Its export is a single file, and most of the work is shared with the WeKan import.
   - *As built:* the grouping follows the board view's property when it has one, multi-select options become tags, and card templates come along. Focalboard's archive names people only by id, with no email address, so nobody is matched: person properties are left out and comments are posted by the importer ([IMPORT_FOCALBOARD.md](IMPORT_FOCALBOARD.md)).
   - *Size:* M.

5. [x] **Files in the PLANKA and WeKan imports.** Done ([IMPORT_PLANKA.md](IMPORT_PLANKA.md#what-is-imported), [IMPORT_WEKAN.md](IMPORT_WEKAN.md#what-comes-over)). Attached files come along: downloaded from PLANKA with the same sealed pass during the import, and read from the WeKan export where it includes them, within `ATTACHMENT_MAX_MB`, with the files that do not fit named on the card. Card covers follow their image.
   - *Why now:* the one thing both imports in Phase 10 leave behind ([IMPORT_PLANKA.md](IMPORT_PLANKA.md), [IMPORT_WEKAN.md](IMPORT_WEKAN.md)); a board that arrives without its files is not fully moved.
   - *As built:* Kanbun covers are colors, not images, so the cover image becomes the card's first attachment. A file PLANKA can no longer serve is counted as left out in the summary.
   - *Size:* M.

## Quality bar for every release

- Lint, typecheck, unit tests, Playwright e2e with `axe`, and i18n completeness pass in CI.
- Lighthouse accessibility 100 on the board, boards list and card panel.
- Board with 500 cards: interaction response under 100ms, first load under 1.5s on a mid-range laptop.
- Light, dark and 390px screenshots for every UI change.
- Every user-visible change in `CHANGELOG.md` and `src/lib/changelog.ts`.

## How we will know it is the best

- **Time to first card** for a new admin under 60 seconds from `docker compose up`.
- **Full parity:** every action possible with keyboard only and on a phone.
- **Zero data-loss paths:** every destructive action is undoable or explicitly confirmed with its consequences.
- **Accessibility:** zero `axe` violations, WCAG 2.2 AA in both themes.
