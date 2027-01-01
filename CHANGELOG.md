# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.9.0] - 2027-01-01

Phase 11 of the [roadmap](docs/ROADMAP.md): Open up. Assistants that only connect with OAuth reach the MCP endpoint, chat notifications go to Microsoft Teams, custom fields gain checkbox, link and person types, boards come over from Focalboard, and the PLANKA and WeKan imports bring attached files along. One database migration (OAuth tables).

### Added

- OAuth sign-in for MCP, Phase 11 item 1 of the [roadmap](docs/ROADMAP.md) ([docs/MCP.md](docs/MCP.md#connecting-with-oauth)):
  - Apps that only connect with OAuth, such as claude.ai and ChatGPT connectors, now reach the MCP endpoint with just its address. Kanbun opens in the browser, you sign in as usual and see the app's name, its address or that it registered itself, where it sends you back and a warning when that is a program on your computer, then pick read only or read and write and allow it.
  - **Settings, Connected apps** lists every app you allowed, with its access and when it was last used; **Disconnect** ends its access at once. Connecting and disconnecting are in the audit log (`oauth.connect`, `oauth.disconnect`).
  - Kanbun is an OAuth 2.1 authorization server for its own MCP endpoint only: authorization code with PKCE (S256), Client ID Metadata Documents and dynamic client registration, protected resource and server metadata, access tokens for an hour and refresh tokens that are replaced on every use. Only hashes are stored; OAuth tokens do not work on the REST API. Personal access tokens keep working. Off unless `MCP_ENABLED` is set; `NEXTAUTH_URL` is the issuer.
  - Database migration: three new tables (`OAuthClient`, `OAuthGrant`, `OAuthToken`).
- Microsoft Teams chat notifications, Phase 11 item 2 of the [roadmap](docs/ROADMAP.md) ([docs/CHAT_NOTIFICATIONS.md](docs/CHAT_NOTIFICATIONS.md)): **Microsoft Teams** is a fourth service in a board's **Chat notifications**. Paste the URL of a Teams Workflows webhook (template **Send webhook alerts to a channel**) and Kanbun posts the same events as for Slack, Discord and Mattermost as an Adaptive Card, with the same language, outbox, retries, test button and delivery log. Kanbun text goes in plain text runs, so it can not add formatting, links or mentions. No database migration.
- More custom field types, Phase 11 item 3 of the [roadmap](docs/ROADMAP.md) ([docs/CUSTOM_FIELDS.md](docs/CUSTOM_FIELDS.md#types)):
  - **Checkbox** (ticked or not), **Link** (an `http` or `https` address; a bare host gets `https://`, other schemes are refused) and **Person** (someone on the board, chosen by name; its choices are always the board's current members, so it has no options to keep up to date).
  - They work everywhere fields already go: the card panel (a checkbox, a link field with a button to open it, a member picker), the card face, the list view and its sorting, the board filter and saved filters, the card history ("Marta ticked Approved"), the REST API (`true`, the URL, the user id; a person is also written by user name, and `field[Approved]=false` finds unticked cards), JSON and CSV export and import (a person by user name), share links (a person field names only the people its cards show) and the trash.
  - The WeKan import keeps checkbox fields as checkboxes instead of turning them into "Yes" or "No" text.
  - No database migration. Files exported with these field types need Kanbun 1.9 to import.
- Import from Focalboard, Phase 11 item 4 of the [roadmap](docs/ROADMAP.md) ([docs/IMPORT_FOCALBOARD.md](docs/IMPORT_FOCALBOARD.md)):
  - **Boards, Import**, section **Import from Focalboard**: upload a `.boardarchive` (the board's menu, Export board archive), pick the board when the archive holds several, see a preview, and import it into a new board or a board you manage. In the audit log as `import.focalboard`.
  - Cards are grouped into columns by the board view's select property, with a "No *property*" column for cards without a value. Other select properties become dropdown fields, multi-select options tags, and text, email, phone, number, date, checkbox and URL properties fields of the matching type. Card content becomes the description (Markdown text, headings, list items, quotes, dividers) and the checklist (checkboxes); comments and card templates come along.
  - The archive's images and attachments are stored as attachments on their cards, within `ATTACHMENT_MAX_MB`; larger or missing files are counted in the preview and left out.
  - People are not matched: the archive names them only by Focalboard id. Person properties are left out and named in the preview, and comments are posted by the importer with "Originally by Focalboard".
  - The archive is checked before anything is written: entry count, unpacked size (at most five times `IMPORT_MAX_MB`), no encryption or ZIP64, archive version 2 or the older JSON lines file. No database migration.
- Files in the PLANKA and WeKan imports, Phase 11 item 5 of the [roadmap](docs/ROADMAP.md) ([docs/IMPORT_PLANKA.md](docs/IMPORT_PLANKA.md), [docs/IMPORT_WEKAN.md](docs/IMPORT_WEKAN.md)):
  - The PLANKA import downloads each card's attached files after writing the board, with the same sealed access and the same address rules, before it signs out of PLANKA. The WeKan import stores the attachments whose contents are in the export file.
  - Files up to `ATTACHMENT_MAX_MB` become attachments on their card, by the importer and without a card history entry. Larger files are named at the end of the card's description under "Files left out of the import". The preview counts the files to attach and the ones left out, and the summary says how many were attached.
  - Kanbun covers are colors, so a card's cover image becomes its first attachment.
  - The audit entries (`import.planka`, `import.wekan`) count the files attached and left out. No database migration.

## [1.8.0] - 2026-12-28

Phase 10 of the [roadmap](docs/ROADMAP.md): Move in. Copy a card or a whole board, bring boards over from PLANKA 2 and WeKan, change many cards at once on the board and in the list view, and let assistants work with cards over MCP through a personal access token. No database migrations.

### Added

- Copy a card and a board, Phase 10 item 1 of the [roadmap](docs/ROADMAP.md) ([docs/IMPORT-EXPORT.md](docs/IMPORT-EXPORT.md#copying-a-card-or-a-board)):
  - **Duplicate card** in the card menu, the card panel and the command palette, for everyone who can edit the board. The copy goes right below the card, with its description, priority, cover, deadline, estimate, tags, custom fields, assignees and checklist, every item open again. Comments, history, attachments, logged time and blockers stay with the original. The column's automation rules run on the copy, like on any new card, and its assignees are notified.
  - **Copy board** in board settings, for board owners and admins: a new board with the same columns and WIP limits, tags, custom fields, card templates, automation rules and auto-archive setting. **Copy the cards too** brings the cards that are not archived, with their checklists and the blockers between them. Only the person copying is on the new board, so other people are no longer assigned and rules that only assigned others are left out.
  - Webhooks, chat notifications, mailboxes, email addresses, share links, SCIM group links and repeating schedules are never copied.
  - The card history says which card a copy was made from; copying a board is in the audit log (`board.copy`).
- Import from PLANKA, Phase 10 item 2 of the [roadmap](docs/ROADMAP.md) ([docs/IMPORT_PLANKA.md](docs/IMPORT_PLANKA.md)):
  - **Boards, Import**, section **Import from PLANKA**: sign in to a PLANKA 2 instance with an email or username and password (and the two-factor code, when the account has one) or a PLANKA API key, pick a board, see a preview, and import it into a new board or a board you manage. PLANKA 1 is refused with a hint to update it.
  - Active and closed lists become columns; labels become tags in the closest palette color; task lists become the checklist, with their assignees; comments keep their author when matched, else "Originally by"; due dates, card creators and mentions are kept. Custom fields become text fields (shown on cards when PLANKA shows them on the card front), link attachments go to the end of the description, a stopwatch's total becomes one time entry.
  - People are matched by email where PLANKA shows it (to PLANKA admins), otherwise by username; never created. On a new board, PLANKA editors become members and viewers observers. Not imported: cards in PLANKA's archive and trash, and attached files (the preview counts them).
  - The access is never stored: PLANKA's token is sealed into a pass that the browser holds for 30 minutes and that only the same Kanbun user can use, and Kanbun deletes its PLANKA token after the import or on **Disconnect**. PLANKA's terms are left for you to accept in PLANKA.
  - Requests to PLANKA follow the webhook address rules (`WEBHOOK_ALLOW_PRIVATE` for a PLANKA on your own network), with a timeout, no redirects and `IMPORT_MAX_MB` per board. Up to 5,000 cards. Each import is in the audit log (`import.planka`), with the host but never the token.

- Several cards at once, on the board and in the list view, Phase 10 item 3 of the [roadmap](docs/ROADMAP.md) ([docs/BULK_EDIT.md](docs/BULK_EDIT.md)):
  - Select cards with Ctrl, Cmd or Shift and a click, with `x` on the focused card, with **Select** in the card menu (also on phones) or with **Select all cards** in the column menu. While cards are selected, a click selects instead of opening; `Esc` clears the selection.
  - The list view has a checkbox per row: Shift and a checkbox selects the range from the last one, the header checkbox all rows on show. The selection stays when you switch between the board and the list.
  - A bar at the bottom moves the selected cards to a column, assigns or unassigns a member, adds or removes a tag, sets the priority or the deadline, archives or deletes them (after one confirmation), up to 200 cards at a time.
  - One **Undo** in the toast takes the whole step back for 15 minutes, including the rules a move set off, and like an automation's Undo leaves alone what someone changed since.
  - Each card gets its history entry, webhooks, chat posts and notifications, the same as one card at a time. Observers cannot select; not available offline.
- Import from WeKan, Phase 10 item 4 of the [roadmap](docs/ROADMAP.md) ([docs/IMPORT_WEKAN.md](docs/IMPORT_WEKAN.md)):
  - **Boards, Import**, section **Import from WeKan**: upload WeKan's board JSON export (board menu, Export board, JSON), see a preview, and import it into a new board or a board you manage.
  - Lists become columns with their WIP limit; with more than one swimlane, each becomes a tag on its cards. Labels become tags in the closest palette color, card colors covers, checklists the card checklist, spent time one time entry. Comments keep their author when matched, else "Originally by"; due dates and card creators are kept.
  - Custom fields keep their type where Kanbun has it (number, date, dropdown with its options); text, currency, checkbox, multi-select and template fields become text fields.
  - People are matched by username, since WeKan's export has no email addresses; never created. On a new board, WeKan members who can only comment or read become observers. Not imported: archived lists, swimlanes and cards, and attachments (the preview counts them). Up to 5,000 cards; each import is in the audit log (`import.wekan`).
- Assistants over MCP, Phase 10 item 5 of the [roadmap](docs/ROADMAP.md) ([docs/MCP.md](docs/MCP.md)):
  - An MCP (Model Context Protocol) endpoint at `/api/mcp`, off until an admin sets `MCP_ENABLED=1`. Settings, API tokens then shows its address.
  - An assistant signs in with a personal access token and can do what the token can and nothing more: list boards, read a board with its columns, tags and members, search and list cards, read a card with its latest comments, and with a read and write token create, move and change cards and comment. A read-only token only gets the reading tools; an observer's token can read and comment. No tool deletes.
  - Changes go through the REST API's code, so they land in the card history under the token's owner, notify watchers, fire webhooks and run column rules like the same change in the UI. Requests share the token's REST API rate limit; pages on other sites are refused.
  - Stateless Streamable HTTP, for clients on MCP revision 2026-07-28 and on the initialize-based revisions 2025-03-26 to 2025-11-25. Kanbun sends nothing anywhere by itself.

## [1.7.0] - 2026-12-17

Phase 9 of the [roadmap](docs/ROADMAP.md): Settle. Custom fields on the card face, in CSV import and in the REST API, time tracking, an email address per board, OAuth2 sign-in for Gmail and Microsoft 365 mailboxes, a Jira import that keeps epics, sprints and story points, and SCIM provisioning of users and groups.

### Added

- Custom fields on the card face, Phase 9 item 1 of the [roadmap](docs/ROADMAP.md) ([docs/CUSTOM_FIELDS.md](docs/CUSTOM_FIELDS.md#on-the-card-face)):
  - Board settings, section **Custom fields**: a **Show on card** checkbox per field, for board owners and admins (the server refuses everyone else). Off for every existing field and for new ones. Turning it on or off is in the audit log (`customField.update` with `showOnCard`).
  - Cards on the board show the values of those fields as small neutral pills in the tag row, after the priority, cover color and tags, in the board's field order: the field name, then the value formatted like the card panel (numbers and dates in the viewer's language, the option name for a dropdown). Empty values show nothing. At most 3 pills per card, then a **+N** pill whose tooltip lists the rest; values longer than 24 characters are clipped with the whole value in the tooltip and for screen readers. Card edges stay neutral ([DESIGN.md](docs/DESIGN.md) §4.1).
  - Share links show the same pills, and the card details on a share link list those fields. Fields that are not marked **Show on card** are never loaded for a share link, so their names and values do not reach it.
  - The offline copy of a board keeps the field definitions with its cards, so the pills show offline as they did when the board was last loaded.
  - `showOnCard` is part of the field definitions in the REST API (`GET /boards/{boardId}/fields`, read only) and of the Kanbun JSON export and import, and is kept by the trash. Older exports import with every field hidden.
  - Database migration for SQLite and PostgreSQL: `BoardCustomField.showOnCard` (boolean, default false).
- Custom fields in the CSV import, Phase 9 item 2 of the [roadmap](docs/ROADMAP.md), part 1 ([docs/CUSTOM_FIELDS.md](docs/CUSTOM_FIELDS.md#csv-import)):
  - The CSV import preview has a **Custom fields** section: every column that is not a card detail can fill a field of the board (picked for you when the header is the field's name, ignoring case), a new text, number, date or dropdown field named after the header, or nothing. The preview table shows the field values.
  - A file from Kanbun's own CSV export reads its field columns back: into the fields of the same name, or into new fields of the type the values suggest. Exporting a board as CSV and importing it again gives the same values.
  - Values are checked per type: numbers also with a decimal comma or grouped digits (`7,5`, `1 234,5`, `1,234.5`), dates as `YYYY-MM-DD`, `DD.MM.YYYY` or `DD/MM/YYYY`, dropdowns by option name. A value that does not fit, or that is not an option of an existing dropdown, is left out with a warning for its line; the card is still imported. A new dropdown gets the column's values as options.
  - Only board owners and admins import CSV files, so only they add fields this way. New fields are in the audit log (`customField.create` with `via: "csv"`), and `import.csv` records `newFields`.
- Custom fields in the REST API, Phase 9 item 2 of the [roadmap](docs/ROADMAP.md), part 2 ([docs/API.md](docs/API.md#custom-fields)):
  - `POST /boards/{boardId}/fields` adds a field; `GET`, `PATCH` and `DELETE /fields/{fieldId}` read, change and delete one. `PATCH` renames, moves (`position`), shows or hides on cards (`showOnCard`) and replaces a dropdown's `options` (an `id` renames an option in place, no `id` adds one, options left out are removed with their values). The type never changes. A taken name answers `409 field_exists`, a full board `409 limit_reached`.
  - Board owners and admins only, with a write token, like board settings: members, observers and guests get `403`, and share links never reach the API. Every change is in the audit log with `via: "api"`.
  - `GET /boards/{boardId}/cards` filters by field values: `field[<id or name>]=<value>` for every type, `field[…][gte]` and `[lte]` for number and date fields.
  - Moving a field up or down in board settings is now in the audit log too (`customField.update` with `position`).
- Time tracking, Phase 9 item 6 of the [roadmap](docs/ROADMAP.md), part 1 ([docs/TIME_TRACKING.md](docs/TIME_TRACKING.md)):
  - The card panel has a **Time** section: an estimate, the time spent against it, a **Start timer** / **Stop timer** button, **Log time** (a duration such as `1h 30m`, `1:30` or `45m`, the day and an optional note) and the list of time entries.
  - One running timer per person: starting the timer on a card stops the one running on another card and logs its time there. A stopped timer logs whole minutes, at least 1 and at most 24 hours.
  - Board owners, members, admins and member guests set the estimate, log time and run the timer; observers and share links only read. Everyone deletes their own entries; board owners and admins delete any entry. Every change is in the card history and sends `card.updated` (`estimateMinutes` or `timeEntries` in `changes`).
  - Cards with time logged or an estimate show a neutral pill in the tag row, `1h 30m / 4h`, amber once the estimate is passed; share links show the same pill, without names or notes. Card edges stay neutral ([DESIGN.md](docs/DESIGN.md) §4.1).
  - REST API: `estimateMinutes` on cards (read, and write on create and `PATCH /cards/{cardId}`), `GET` and `POST /cards/{cardId}/time-entries`, `DELETE /time-entries/{entryId}` ([docs/API.md](docs/API.md#time-tracking)).
  - The trash keeps a deleted card's estimate and time entries and restores them with the card.
  - Database migration for SQLite and PostgreSQL: `TaskCard.estimateMinutes` and the `TaskTimeEntry` table.
- Time tracking totals and exports, Phase 9 item 6 of the [roadmap](docs/ROADMAP.md), part 2 ([docs/TIME_TRACKING.md](docs/TIME_TRACKING.md#totals)):
  - The list view has a sortable **Time** column (time spent against the estimate) and a total under it for the cards shown, on boards that use time.
  - The **Insights** page has a **Time** section: time spent and estimated across the board, how many cards are over their estimate, and totals by column and by person. Archived cards count.
  - The Kanbun JSON export and import carry `estimateMinutes` and `timeEntries` (finished entries, by username). The CSV export has `estimate_minutes` and `spent_minutes` columns after `archived`, and the CSV import reads them back; imported time spent is one entry by the person importing, noted "Imported from CSV". Custom field columns now start after these two.
- An email address per board, Phase 9 item 3 of the [roadmap](docs/ROADMAP.md) ([docs/EMAIL_TO_CARD.md](docs/EMAIL_TO_CARD.md#an-address-per-board)), so a board needs no IMAP mailbox of its own:
  - Off until the instance sets `INBOUND_EMAIL_DOMAIN` and `INBOUND_EMAIL_SECRET` (24 characters or more).
  - New endpoint `POST /api/inbound/email/<format>` for Postmark (`postmark`), Mailgun (`mailgun-mime`), Amazon SES through SNS (`ses`, which confirms the subscription itself) and raw messages from your own mail server (`raw`). It needs the secret as an HTTP Basic password or bearer token; Mailgun's signature works too with `INBOUND_EMAIL_MAILGUN_SIGNING_KEY`.
  - Board settings, section **Email address**, for owners and admins: create the address, choose the column, replace it, turn it off or delete it. All of it is in the audit log.
  - A message becomes the same card as from a mailbox, with attachments, column rules and notifications; the same message delivered again makes no second card. A deleted column sends cards to the first one. Up to 100 messages an hour per address.
  - Database migration for SQLite and PostgreSQL: `BoardInboundAddress` and `BoardInboundMessage`.
- OAuth2 for IMAP, Phase 9 item 4 of the [roadmap](docs/ROADMAP.md) ([docs/EMAIL_TO_CARD.md](docs/EMAIL_TO_CARD.md#gmail-and-microsoft-365-oauth2)), so email to card works with Gmail and Microsoft 365 without an app password:
  - Off until the instance registers an app with the provider and sets `IMAP_GOOGLE_CLIENT_ID` and `IMAP_GOOGLE_CLIENT_SECRET`, or `IMAP_MICROSOFT_CLIENT_ID` and `IMAP_MICROSOFT_CLIENT_SECRET` (with an optional `IMAP_MICROSOFT_TENANT`). The redirect URI is `<NEXTAUTH_URL>/api/mail-oauth/callback`.
  - Board settings, section **Email to card**, then gets a **Sign-in** choice. A Google or Microsoft 365 mailbox is signed in at the provider, shared Microsoft 365 mailboxes included; password mailboxes work as before.
  - The refresh token is stored encrypted and never shown. A sign-in that expired or was revoked switches the mailbox off at once, with the reason.
  - Database migration for SQLite and PostgreSQL: `BoardMailbox.authType` and `BoardMailbox.oauthTokenEnc`.
- Jira import keeps more of the project, Phase 9 item 5 of the [roadmap](docs/ROADMAP.md) ([docs/IMPORT_JIRA.md](docs/IMPORT_JIRA.md#custom-fields)):
  - Issue type, epic, sprint, story points, components and fix versions are read from both exports. The preview has a **Custom fields** section that lists the ones the file has, with the number of cards, and for each one where it goes: a new field (a dropdown when every card has at most one value and there are at most 50, text otherwise, a number for story points), a field of the board with a fitting type, or nowhere. A board field of the same name is picked for you when its type fits; otherwise a new field, while the board has room for one.
  - Epics stay cards; the cards under an epic get the epic's summary in the Epic field. The sprint is the one the issue is in now (active, else the next, else the last closed one). Several components or versions go into a text field, separated by commas.
  - Story points and the Epic Link field are found by their names, which the JSON only has with `expand=names` in the search; sprints are also recognized without it.
  - `POST /api/import/jira` takes the choice as `?fields={"sprint":"new","epic":"<field id>","components":"skip"}`; kinds left out get the suggestion. A choice that does not fit answers `400 invalidFieldMap`, too many new fields `400 tooManyFields`. `import.jira` in the audit log records which field each kind went into.
- SCIM 2.0 provisioning, Phase 9 item 7 of the [roadmap](docs/ROADMAP.md), part 1: users ([docs/SCIM.md](docs/SCIM.md)):
  - Off until the instance sets `SCIM_TOKEN` (32 characters or more). Okta, Microsoft Entra ID, Authentik or another SCIM client then manages users at `<NEXTAUTH_URL>/api/scim/v2`: create, read, filter, replace, patch, deactivate and delete, with `ServiceProviderConfig`, `ResourceTypes` and `Schemas`. Groups are part 2, below.
  - The instance role comes from `roles` (`admin`, `member`, `guest`) or from `userType` (`Guest`, `Member`). Without either, Kanbun keeps the role it has. The last active admin can not be deactivated or demoted.
  - A deactivated or deleted user is signed out and deactivated; cards, comments and history stay, and the same account comes back when the identity provider creates it again.
  - Existing accounts are taken over instead of duplicated: by username, by the email of their linked single sign-on and, with `SCIM_MATCH_EMAIL`, by the email in Settings.
  - The first single sign-on of a provisioned user links by `externalId` or verified email, without `OIDC_ALLOW_SIGNUP`. `SCIM_TRUST_EMAIL` is for providers that do not say whether an email is verified (Microsoft Entra ID).
  - Admin, Users shows a **SCIM** badge and the `userName` of accounts the identity provider manages. Changes are in the audit log with `via: scim`; taking over an account is `scim.link`.
  - Database migration for SQLite and PostgreSQL: the `ScimUser` table.
- SCIM groups and board membership, Phase 9 item 7 of the [roadmap](docs/ROADMAP.md), part 2 ([docs/SCIM.md](docs/SCIM.md#groups-and-boards)):
  - `/Groups` in the SCIM endpoint: create, read, filter, replace, patch and delete, in the forms Okta, Microsoft Entra ID and Authentik send.
  - New page **Admin, Groups** (shown when SCIM is on): link a group to boards as owner, member or observer. Its members are added to those boards, get the highest role of their groups, and are removed when they leave the group. Guests never become owners.
  - People added to a board by hand keep their place and role. Board settings show who is there through which group; board owners can not change or remove those people.
  - Links survive the trash: a restored board gets the people who are in its groups by then.
  - Changes are in the audit log: `scimGroup.*`, and the usual board member entries with `via: group`.
  - Database migration for SQLite and PostgreSQL: the `ScimGroup`, `ScimGroupMember` and `ScimGroupBoard` tables and `BoardMember.viaGroup`.

### Fixed

- Jira import: in Jira Cloud JSON, a story or task whose parent is its epic was taken for a subtask, so it became a checklist item of the epic when the epic was in the file. It is now a card of its own.

## [1.6.0] - 2026-12-07

Phase 8 of the [roadmap](docs/ROADMAP.md): Connect. Calendar feeds, read-only share links, chat notifications for Slack, Discord and Mattermost, observer and guest roles, custom fields, Jira import and email to card.

### Added

- Calendar feeds (iCal), Phase 8 item 1 of the [roadmap](docs/ROADMAP.md). Read-only feeds that Apple Calendar, Google Calendar and Outlook can subscribe to ([docs/CALENDAR.md](docs/CALENDAR.md)):
  - **Personal feed** in Settings, section **Calendar feed**: the cards assigned to you that have a deadline, on every board you can open (archived boards left out, like My work).
  - **Board feed** from the new **Calendar feed** button in the board header, for anyone on the board: every card with a deadline on that board.
  - Each feed has its own address with a random token (`/api/calendar/kcal_….ics`), shown once as a `webcal://` and an `https://` address with copy buttons and **Open in calendar app**. Kanbun stores only the token's SHA-256 hash and compares it in constant time. **New address** replaces the token and **Turn off** deletes the feed; either way the old address stops working at once. An admin password reset turns off all of the user's feeds.
  - Access is checked on every fetch, as the feed's owner: archived and trashed cards never appear, a board the user left drops out of the personal feed and its board feed stops answering, and a deactivated user's feeds stop. Unknown, revoked and no-longer-allowed feeds all answer the same `404`; failed lookups are rate limited per client address (30 per 15 minutes) and each feed answers at most 60 requests per 15 minutes.
  - RFC 5545 output: one all-day event per card on its deadline date, with a stable UID per card, DTSTAMP and LAST-MODIFIED from the card, the board and column in the notes, a link back to the card, tags as categories, escaped text and folded lines. No descriptions, comments, assignees or email addresses. Sent as `text/calendar; charset=utf-8` with `Cache-Control: private, max-age=300` and an `ETag` (`304` when unchanged).
  - Creating, replacing and turning off a feed is in the audit log (`calendarFeed.create`, with `replaced: true` for a new address, and `calendarFeed.revoke`). Feeds are managed in the app only, not through the REST API, like API tokens and webhook secrets.
- Read-only share links, Phase 8 item 2 of the [roadmap](docs/ROADMAP.md). A secret link that shows a board, and its cards, to anyone without an account ([docs/SHARING.md](docs/SHARING.md)):
  - **Share link** in the board header, for board owners and admins: **Turn on link** with an optional expiry (never, 7, 30 or 90 days), shown once with a copy button and **Open link**. **New link** replaces the token (same expiry, counted from now) and **Turn off** deletes the link; either way the old URL stops working at once. The link is a random token (`/share/ksh_…`); Kanbun stores only its SHA-256 hash and compares it in constant time.
  - The share view shows the columns and every live card with the same calm card faces as the board (neutral edges, priority and cover color as pills in the tag row), and opens each card read only: description, checklist, attachment names and sizes, blockers on the same board. No comments, history, usernames, email addresses, avatar images, downloads or edit controls. It updates on its own every minute, for a TV on the wall.
  - Unknown, replaced, turned-off and expired links all get the same `404` page; an address with 30 misses in 15 minutes gets `404` for every share link until the window ends. Share pages send `X-Robots-Tag: noindex, nofollow`, a robots meta tag, `Referrer-Policy: no-referrer` and `Cache-Control: private, no-store`, and the service worker never caches them.
  - Turning a link on, replacing it and turning it off is in the audit log (`shareLink.enable`, `shareLink.rotate`, `shareLink.disable`). Links are managed in the app only, not through the REST API.
- Chat notifications for Slack, Discord and Mattermost, Phase 8 item 3 of the [roadmap](docs/ROADMAP.md). A board posts its activity to a chat channel through the channel's incoming webhook ([docs/CHAT_NOTIFICATIONS.md](docs/CHAT_NOTIFICATIONS.md)):
  - Board settings, section **Chat notifications**, for board owners and admins: pick the service, an optional label, the webhook URL and the events (card created, card moved to another column, card assigned, new comment, deadline approaching). Up to 5 per board, off until added. **Send test**, **Edit** (an empty URL keeps the current one), **Turn off** / **Turn on**, **Delete**, and **Recent deliveries** with result, status, duration and attempts.
  - Messages in each service's own format: Slack Block Kit with a plain-text fallback, a Discord embed, a Mattermost attachment. Each names the person who acted and links the card title to the card and the board to the board, with the column; comments are quoted (first 300 characters). Written in the language of whoever saved the destination. Text is escaped for each service's markup, and mentions can not fire (`allowed_mentions` is empty on Discord, `@` is made inert on Mattermost, `<!channel>` can not be formed on Slack).
  - The webhook URL is stored encrypted (AES-256-GCM, key derived from `AUTH_SECRET`); only its host and last four characters are shown or logged again, and it is not part of the REST API, exports or the audit log.
  - Delivery reuses the webhook machinery: the message is stored first and sent in the background (never delaying the change), with the same SSRF guard (public addresses only unless `WEBHOOK_ALLOW_PRIVATE=1`, checked at connection time, no redirects), 3 attempts with backoff, and switched off after 10 failures in a row. Board webhooks and chat notifications now share one HTTP client (`src/server/outbound-http.ts`).
  - Adding, editing (including turning on or off), testing and deleting is in the audit log (`chatWebhook.create`, `chatWebhook.update`, `chatWebhook.test`, `chatWebhook.delete`). Deleting a board and restoring it from the trash keeps its chat notifications.
- Observer and guest roles, Phase 8 item 4 of the [roadmap](docs/ROADMAP.md) ([docs/ROLES.md](docs/ROLES.md)):
  - **Observer**, a new board role next to owner and member: opens the board and its cards and comments, but can not move, create, edit, archive or delete cards, columns, checklists, attachments, tags or board settings. The board turns read only for them (no drag and drop, no Add card, no card or column menus, no editing shortcuts), the card panel shows the card read only with downloadable attachments plus the comments, and the command palette offers only open, watch and copy link.
  - **Guest**, a new instance role next to admin and member: sees only the boards they were invited to, as a member or an observer, never an owner. Guests get no other boards in the boards page, board switcher, search, palette, My work or calendar feeds, no notifications from other boards, no profile pages or activity of people outside their boards, and can not create boards or categories, import or open admin pages.
  - Board settings, section **Members**: pick each person's role (owner, member, observer) and add people as members or observers. Admin → Users: mark or unmark a guest, and create a guest invited to a board. A user marked as guest stops being owner on every board.
  - Enforced on the server in every server action and REST API route through one access helper (`src/server/board-access.ts`); an observer's API token gets `403 forbidden` for every write but comments, and a guest's token sees only the guest's boards. Board exports and imports keep observers.
  - Audited: instance role changes (`user.role`), board role changes (`board.memberRole`), and guest invites (the new `board.guestInvite`). Existing board members stay members; no database migration is needed (both roles are values of the existing role columns).
- Custom fields, Phase 8 item 5 of the [roadmap](docs/ROADMAP.md). A board's own typed fields for what its cards need to record ([docs/CUSTOM_FIELDS.md](docs/CUSTOM_FIELDS.md)):
  - Board settings, section **Custom fields**, for board owners and admins: add a field with a name and a type (text, number, date, or dropdown with its options, one per line), rename it, rename, add or remove dropdown options, move it up or down, delete it. Up to 20 fields per board and 50 options per dropdown; names are unique per board. Deleting a field deletes every card's value for it, and removing an option deletes the values that used it (both ask first).
  - The card panel shows the board's fields at the top of the side column. Owners, members and admins set values there (text and numbers on blur or Enter, dates and dropdowns on change, **×** clears); observers see the values read only. Values are validated on the server per type and stored in one canonical form (numbers like `7.5`, dates as `YYYY-MM-DD`, dropdowns as the option id, so renaming an option keeps the values). Each change is in the card history ("set Size to Large", "cleared Client").
  - The list view has a column per field, sortable (numbers by value, dropdowns in option order, empty values last). The board filter has a **Custom field** picker: has a value, no value, a dropdown option, text that contains a value, or an exact number or date; it can be part of a saved filter.
  - REST API: `GET /api/v1/boards/{boardId}/fields` lists the definitions; cards have `customFields` (values by field id), and `POST /boards/{boardId}/cards` and `PATCH /cards/{cardId}` set or clear values the same way, with `422 validation_failed` for an unknown field or a value that does not fit (nothing is changed then). Observers' tokens get `403`. `card.updated` webhooks list `customFields` in `changes`. Definitions are managed in the app only.
  - The Kanbun JSON export has the board's `fields` and each card's values by field name (still format version 1; older files import as before), and importing it recreates them, skipping values that do not fit. The CSV export adds one column per field. Deleting and restoring cards, columns and boards keeps fields and values.
  - Adding, changing and deleting fields is in the audit log (`customField.create`, `customField.update`, `customField.delete`). New tables `BoardCustomField` and `CardFieldValue`, with SQLite and PostgreSQL migrations. Tags, priority, deadline and cover are unchanged; there are no instance-wide field schemes, workflows or computed fields.
- Jira import, Phase 8 item 6 of the [roadmap](docs/ROADMAP.md). Bring a Jira project into Kanbun from the XML export of the issue navigator or a REST API search saved as JSON (v2 or v3, or a plain array of issues), detected from the content ([docs/IMPORT_JIRA.md](docs/IMPORT_JIRA.md)):
  - **Import from Jira** on the import page (`/tasks/import`), and a link to it from a board's **Settings > Import and export**: choose the file and either a new board or one of your boards, **Preview** the board name, the counts of cards, new columns, checklist items, comments and tags, every column with its card count, and the people without a Kanbun account, then **Import**. Everything is written in one transaction.
  - Statuses become columns in the order they appear, grouped by status category (to do, in progress, then done statuses last, since Kanbun's last column is the done column); into an existing board, statuses fill columns of the same name and the rest are added at the end. Labels become tags, priorities map onto critical / high / normal / low (Highest and Blocker are critical, Lowest is low), due and created dates carry over, and descriptions and comments are converted to Markdown from wiki markup, Atlassian Document Format or the export's HTML.
  - Subtasks become checklist items on their parent (done with the subtask), "blocks" links become blockers, and the issue key goes into a **Jira key** text custom field (created when missing) and a linked line in the description.
  - People are matched by email address only and never created: matching assignees are assigned (for a new board they join it, guests excepted; into an existing board only its owners and members), matching reporters and comment authors are shown as authors, and everyone else is named in the card or in an "Originally by" line on the comment.
  - The XML is read by a small built-in parser that refuses any `DOCTYPE`, so no DTD, entity declaration or external entity is ever processed (no XXE, no entity expansion); both formats are validated with zod. Same size limit as the other imports (`IMPORT_MAX_MB`, 20 MB), at most 10,000 issues, 30 previews or imports per user per 15 minutes (`429` with `Retry-After`). Importing into an existing board needs owner rights on it or an admin; guests can not create boards. Each import is in the audit log as `import.jira`.
  - A Jira JSON file uploaded to the Trello / Kanbun import now points to the Jira import instead of failing as "not a Trello export".
- Email to card, Phase 8 item 7 of the [roadmap](docs/ROADMAP.md). A board can read an IMAP mailbox and turn every unread message into a card ([docs/EMAIL_TO_CARD.md](docs/EMAIL_TO_CARD.md)):
  - Board settings, section **Email to card**, for board owners and admins: IMAP server, TLS or STARTTLS (no unencrypted option), port, username, password, folder (default `INBOX`) and the column new cards go to. One mailbox per board, off until turned on. **Test connection** signs in and reports how many unread messages wait, without changing anything; **Turn on** / **Turn off** and **Delete**. The settings show the last check, the last successful check and the last error.
  - The `email-to-card` background job checks each enabled mailbox every two minutes (up to 25 messages per check, oldest first). Subject becomes the title ("(no subject)" without one); the sender and the plain text part become the description, and HTML-only mail is converted to plain text first, so no markup from the mail reaches the card. Attachments are kept within `ATTACHMENT_MAX_MB` (up to 20 per message; larger ones are named in the description). The card history reads "Created in *column* from an email sent by *sender*", and column automation rules, board watchers, webhooks and chat notifications treat it as a new card.
  - Never two cards from one message: each message is recorded by its Message-ID (or a hash of the whole message) in the same transaction that creates the card, then marked as read on the server. Kanbun never replies, bounces, moves or deletes mail.
  - The password is stored encrypted (AES-256-GCM, its own key derived from `AUTH_SECRET`), never shown again and masked in errors. The IMAP host follows the webhook address rules (public addresses only unless `WEBHOOK_ALLOW_PRIVATE=1`), checked again at every connection, with the TLS certificate verified against the host name.
  - Failed checks (connection, sign-in, folder) are in the audit log (`emailToCard.failure`), back off (2 minutes doubling to an hour) and switch the mailbox off after 10 in a row (`emailToCard.disable`). Messages that can not become a card (too large, unreadable) are skipped, audited and shown, without counting as a failed check. Saving, testing, turning on and off and deleting are audited (`emailToCard.create`, `emailToCard.update`, `emailToCard.test`, `emailToCard.enable`, `emailToCard.disable`, `emailToCard.delete`). Not part of the REST API. Deleting a board and restoring it from the trash keeps the mailbox, switched off.
  - New dependencies: `imapflow` (IMAP client) and `mailparser` (MIME parsing), both maintained by the Nodemailer project, which Kanbun already uses for outgoing mail. An inbound address (receiving mail directly, or a mail service webhook) is planned as a follow-up.

## [1.5.0] - 2026-12-01

Phase 7 of the [roadmap](docs/ROADMAP.md): Reach. Command palette card actions, card archive, scheduled backups, REST API coverage, the project website, and calmer cards.

### Added

- Project website for https://kanbun.io in `website/`: a static Astro site with a landing page, a pricing page (community edition free under the AGPL, enterprise license and managed hosting on request) and the repository's docs, rendered from the Markdown files at build time. Live at https://kanbun.io (Cloudflare Workers Static Assets, `www` redirects to the apex) and set as the repository homepage; `website/README.md` has the deploy steps. A new `Website` CI job type-checks and builds it. The app itself is unchanged.
- Phase 7 of the [roadmap](docs/ROADMAP.md): release notes from the changelog, contributors and Discussions, a project website, monetization through enterprise licensing and managed hosting (no Pro plugins), and the remaining command palette card actions, card archive, scheduled backups and REST API coverage.
- REST API coverage ([docs/API.md](docs/API.md), [openapi.json](docs/openapi.json)); closes #18, #19, #20, #21 and #22:
  - **Checklists:** `GET` and `POST /api/v1/cards/{cardId}/checklist` list items in order and add one (title, optional assignee, due date and position); `PATCH /api/v1/checklist/{itemId}` ticks or unticks, renames, assigns, sets the due date or moves an item, and `DELETE` removes it. Same rules as the card panel: anyone on the board, assignees must be active members and are notified, ticking is in the card history.
  - **Tags:** `POST /api/v1/boards/{boardId}/tags` creates a tag (board owners and admins, like board settings). A name already on the board, ignoring case, answers `409 tag_exists` with the existing tag's id.
  - **Attachments:** `GET` and `POST /api/v1/cards/{cardId}/attachments` list a card's files and upload one as `multipart/form-data` (up to `ATTACHMENT_MAX_MB`, not the 1 MB JSON limit); `GET /api/v1/attachments/{attachmentId}` reads its details, `/content` downloads it (`?thumb=1` for the WebP thumbnail), and `DELETE` removes it (the uploader or a board owner or admin). Files go to the same storage as the app (disk or S3) with the same thumbnails; a storage failure answers `503 storage_unavailable`.
  - **Search:** `GET /api/v1/search?q=` searches card titles, descriptions and comments like the command palette (same full-text index, accent-insensitive, only boards the user can open), paginated, with a plain-text `snippet` and `highlights` offsets.
  - **Automation rules:** `POST /api/v1/boards/{boardId}/automations`, `PATCH` and `DELETE /api/v1/automations/{ruleId}` add, change (including `enabled`) and delete rules, for board owners and admins with a read-and-write token. Invalid triggers, actions or references answer `422` with the details; the 51st rule `409 limit_reached`. Writes are in the audit log as `automation.create`, `automation.update` and `automation.delete`, marked `via: "api"`.

- More card actions in the command palette (Cmd/Ctrl+K), for the card on screen and for a search result after Right arrow:
  - **Set deadline** or **Change deadline** opens the shared date picker (Today, Tomorrow, Next week, any date) inside the palette; **Clear deadline** removes it in one step.
  - **Add or remove tags** and **Change assignees** open a filterable list of the board's tags or people (found by name or username), with the ones already on the card first. Anyone on the board can be assigned, not only you.
  - **Watch card** or **Stop watching card**.
  - **Copy card link** copies the card's address and confirms it in a toast.
  - **Move card to trash**, with Undo in the toast, like the card menu. Trashing the card on screen shows its board.
  - In a sub-view, Escape, Backspace (in an empty filter) or the back button returns to where it was opened from: the search, or the card's actions.
- Card archive. Finished cards no longer have to stay in the last column or go to the trash:
  - **Archive card** in the card menu (right-click or "..."), the card panel and the command palette (Cmd/Ctrl+K, for the card on screen or a search result after Right arrow), with Undo in the toast. Archived cards leave the board and every count (board, list and calendar views, swimlanes, WIP limits, the boards home tiles, My work and profiles), and get no deadline reminders or deadline rules.
  - **Archived cards** on each board (linked from the board header, with a count, and from the command palette) lists them newest first, with **Restore**, which puts a card back in its column, in the place it had. An archived card's panel says when it was archived and has Restore too, and so does the palette.
  - **Auto-archive** in board settings (owners and admins): archive the cards that have been in the last column for 1 to 365 days. A background job checks once an hour (one instance at a time with Redis), starts each card's clock when it last entered that column (or was restored), and records "Archived automatically after N days" in the card history.
  - Archived cards are still found by search (marked "Archived"), count in insights (cycle time, throughput, cumulative flow; not in aging work in progress), are exported (`archivedAt` in the JSON format, still version 1, and an `archived` column in the CSV) and come back archived from an import. Archiving is not the trash: archived cards never expire. A trashed archived card comes back archived when restored from the trash.
  - REST API: cards have `archived` and `archivedAt`; `GET /boards/{id}/cards` leaves archived cards out unless `archived=true` (only archived) or `archived=all`; `PATCH /cards/{id}` with `archived: true` or `false` archives or restores; boards have `autoArchiveAfterDays`. New webhook events `card.archived` (with `reason: "autoArchive"` from the job) and `card.unarchived`.
- Scheduled backups (SQLite). The one-click backup no longer has to be remembered:
  - Set `BACKUP_SCHEDULE` to `daily` or `weekly` and `BACKUP_DIR` to a folder (for example `/data/backups`, next to the database). With attachments in S3 and no `BACKUP_DIR`, the archives go to the same bucket under `backups/` (`BACKUP_S3_PREFIX`). Off until configured; a `BACKUP_DIR` inside the attachments folder, or at the database file, is refused.
  - Each run writes the same `.tar.gz` as **Download backup** (same `backup.json` format, restored the same way), under a temporary name first. A background job checks every hour (one instance at a time with Redis) and writes one when the newest archive at the destination is older than the schedule, so a restart does not add another; the first one is written right after start.
  - After a successful backup the oldest archives beyond `BACKUP_KEEP` (1 to 365, default 7) are deleted. Only `kanbun-backup-*.tar.gz` files are touched, and a failed run deletes nothing.
  - Every run is in the audit log, as "Scheduled backup written" (file, size, destination, how many old ones were deleted) or "Scheduled backup failed" (with the error). **Admin > Backup and export** has a Scheduled backups section with the settings, the last backup, the last failure and **Run backup now**.
  - On PostgreSQL the job does nothing and the page shows a `pg_dump` example instead; the README and `docs/SCALING.md` have a nightly `pg_dump` schedule and the restore command.
- Vietnamese (Tiếng Việt) as a UI language, picked in Settings or detected from the browser. It uses the informal "bạn" and the terms thẻ, bảng and cột for card, board and column. CSV import also recognizes Vietnamese column headers and priority names, whether the accents are typed precomposed or combining.
- GitHub Discussions for questions (Q&A) and ideas (Ideas). The "New issue" page links to them, and blank issues are off, so issues go through the bug, feature or translation templates.

### Changed

- Calmer cards: the colored left edge (High and Critical priority) and the colored top band (cover color) are gone. Priority now shows as a pill beside the tags, with a flag and the priority name, still only for High (amber) and Critical (vermilion), and the cover color is a small swatch pill at the start of the tag row. On the board, while dragging, and in My work. `docs/DESIGN.md` section 4.1 is updated.
- GitHub release notes are now taken from this changelog: the `Release` workflow uses the tag's `## [X.Y.Z]` section as the "Changes" body and fails when it is missing; the list of merged pull requests is only an appendix. The release notes of v1.1.0 to v1.4.0 were backfilled from their sections here.
- Webhooks: adding, changing, ticking, moving or deleting a checklist item, and attaching or removing a file, now send `card.updated` with `checklist` or `attachments` in `changes`, from the app as well as the API. Checklist changes also update open boards live (the card face's checklist count). The card panel and the API share these writes, and tag creation, attachment upload, search and saving automation rules, so both behave the same.
- Docs no longer promise Pro modules: the "Pro modules (optional)" section is gone from the README, and `LICENSING.md` section 3 and the feature request template now say that monetization is enterprise licensing and managed hosting, with no Pro plugins planned and the community edition staying AGPL.

### Fixed

- Docker pull commands use the lowercase image path `ghcr.io/kanbun-team/kanbun`. The release and nightly workflows printed `ghcr.io/Kanbun-team/Kanbun` in their notes, which Docker rejects because image names must be lowercase.

## [1.4.0] - 2026-11-19

Phase 6, Flow: board insights, swimlanes and automations.

### Added

- Board insights (`/tasks/<id>/insights`, from the board header or the command palette): cycle time as median and 85th percentile with a distribution, throughput per week over 12 weeks, a cumulative flow chart over 30 or 90 days, aging work in progress and the usual time per column. Computed from the card history; the page says where the history starts and how many cards lack the start of theirs. Charts are hand-written SVG with a table and an accessible summary each, in both themes and at 390px. Same access as the board.
- Cards that have been in a work column longer than usual for that board (longer than 85% of the cards that left it in the last 90 days, and at least 3 days) show a quiet hourglass with the number of days; the card's accessible name and tooltip say it in words.
- Simple automations per board (board settings, **Automations**, for board owners and admins). A rule reads as one sentence, "When a card enters Done: mark the checklist done, remove tag Blocked":
  - **When a card enters a column**, by any move (drag, keyboard, Move to, command palette, REST API, an edit made offline) or because it was created there (also from a template, a schedule or a checklist item): assign people, remove all assignees, add or remove a tag, set the priority, set the deadline to today + N days or clear it, mark the checklist done. The rule runs on the server in the same transaction as the move.
  - **When a card's deadline passes** (checked every five minutes): move the card to a column, add a tag. Each rule runs once per card and deadline, also with several instances; cards in the last column and cards that were overdue before the rule existed are left alone.
  - Every change appears in the card history under the rule's name ("Rule “Done cleanup” added the tag Blocked") and can be undone: from the toast after your move, or from the card history. Undo leaves alone what someone changed by hand since.
  - Rules can not loop: a rule's own move sets off the next column's rules once, and no rule runs twice in a chain.
  - Live updates, notifications and webhooks (`card.updated`, `card.moved`, with an `automation` field) work as for a person's change. Adding, changing and deleting rules is in the audit log.
  - `GET /api/v1/boards/{boardId}/automations` lists a board's rules. Board JSON exports include them (by column, tag and user name, still format version 1), and importing a board recreates them. Deleting a board keeps its rules in the trash snapshot.
- Swimlanes: the "Lanes" menu on the board groups it into rows by assignee, priority or tag, kept in the URL (`?group=assignee|priority|tag`) like the view. Each lane has a header with its name and card count and can be collapsed (remembered per board in this browser); assignee and tag lanes end with "No assignee" or "No tag".
- Dragging a card into another lane changes the grouped field: a priority lane sets the priority, an assignee or tag lane replaces the lane's person or tag and keeps the others, "No assignee" and "No tag" clear them. Applied right away, rolled back if the server refuses, and queued like other edits while offline. A card with several assignees or tags is moved from the first of its lanes (in lane order) and shows a dashed, read-only copy in the others.
- Keyboard moves across lanes: while a card is picked up, Up and Down continue into the lane above or below at the edge of a cell, and Shift+Up or Shift+Down jumps there directly (listed in the `?` sheet). j and k move focus on into the next lane. Screen readers hear both the column and the lane.
- "Add card" in a lane's cell adds the card with that lane's assignee, priority or tag.
- `PERF_GROUP=assignee|priority|tag` makes `scripts/perf-board.ts` measure the board with swimlanes.

### Changed

- Card history entries for creations and moves record the column ids next to the names, so insights follow a column through renames. Older entries are matched by name.
- `npm run seed:large` gives the 500 cards a few months of history (created and moved entries).
- With the card panel open, the board underneath keeps its view (list, calendar) and lanes instead of switching back to the plain board until the panel closes.

## [1.3.0] - 2026-11-19

Six new languages and image thumbnails.

### Added

- French, Spanish, Brazilian Portuguese, Dutch, Czech and Ukrainian UI, complete with plural forms and informal address (tu, tú, você, je, ty) ([#2](https://github.com/Kanbun-team/Kanbun/issues/2), [#3](https://github.com/Kanbun-team/Kanbun/issues/3), [#7](https://github.com/Kanbun-team/Kanbun/issues/7), [#8](https://github.com/Kanbun-team/Kanbun/issues/8), [#6](https://github.com/Kanbun-team/Kanbun/issues/6), [#5](https://github.com/Kanbun-team/Kanbun/issues/5)). Browsers set to any variant of these languages get the login screen in that language.
- CSV import recognizes column headers and priority names in all ten languages.
- Image attachments get a small WebP thumbnail (480px wide, without EXIF or location data) made on the server when they are uploaded and stored next to the original, on disk or in S3. The card panel loads the thumbnail and opens the original on click. Images uploaded before get theirs the first time they are shown; GIFs and images already small enough are shown as they are.

### Changed

- The browser downloads only English and the user's language instead of every translation, so more languages do not make pages heavier.
- The language picker in Settings names each language in that language (Deutsch, Français, ...).
- Languages are listed in one place (`LOCALES` and `LOCALE_INFO` in `src/lib/i18n.ts`); the settings validation, the picker and browser language detection follow it. In-app release notes need English only, other languages fall back to it.
- Monthly repeat summaries write the day as "5." only in German, Polish and Czech.
- `sharp` is a direct dependency (it was installed as an optional dependency of Next.js). Without it, images are shown at full size as before.
- `npm run attachments:to-s3` copies thumbnails along with the original files.

## [1.2.0] - 2026-11-19

Closes the last gaps listed after v1.1.

### Added

- S3 attachment storage accepts temporary credentials: `ATTACHMENTS_S3_SESSION_TOKEN`, or without static keys the AWS credential chain (`AWS_*` variables, EKS web identity, ECS container credentials, EC2 instance role), cached and refreshed before they expire.
- The REST API accepts an optional `Idempotency-Key` header when adding a comment, so a retried request returns the first comment instead of adding another ([docs/API.md](docs/API.md)).

### Changed

- Clearing a filter on a 500-card board takes 64ms at 2x CPU throttling (was 136ms): cards off screen skip style, layout and paint ([docs/PERFORMANCE.md](docs/PERFORMANCE.md)).
- CI runs the PostgreSQL and Redis end-to-end job with attachments stored in MinIO.

### Fixed

- A comment sent again after the connection dropped (from the comment box or the offline queue) is no longer posted twice.
- Checklist ticks and comments made offline in the card panel update the board card's checklist badge and comment count right away, not only after syncing.
- The "could not reach the server" message no longer claims nothing was saved, since the change may have reached the server before the connection dropped.

## [1.1.0] - 2026-11-18

Closes the gaps listed after v1.0.

### Added

- Card details are readable offline: cards you opened, and a compact copy of every card on boards you opened, are kept in the browser. Title, priority, deadline, assignees, tags, checklist ticks and new comments made offline are queued and sync on reconnect ([docs/OFFLINE.md](docs/OFFLINE.md)).
- S3-compatible storage for attachments (AWS S3, MinIO, Cloudflare R2, Backblaze B2) with `ATTACHMENTS_S3_*` settings and `npm run attachments:to-s3` to copy existing files.

### Changed

- Webhook deliveries are stored in the database and sent by a background job, so a restart or another instance picks up pending ones. Delivery is at least once; use the `X-Kanbun-Delivery` id to skip duplicates.
- Picking up a card and clearing a filter on large boards are about twice as fast ([docs/PERFORMANCE.md](docs/PERFORMANCE.md)).
- German uses informal "du" throughout, Italian says "card" everywhere, and Polish pronouns are lowercase mid-sentence.

### Fixed

- nodemailer is upgraded to version 10; `npm audit` reports no vulnerabilities.
- The board's page title comes back after closing the card panel.
- Focus stays on a saved filter after renaming it.
- `npm run db:pg:migration` names new PostgreSQL migrations so they always sort after existing ones.

### Upgrade notes

- New webhook columns are added automatically on start; existing deliveries are kept as history.

## [1.0.0] - 2026-11-18

Phase 5 of the [roadmap](docs/ROADMAP.md): the platform release. Kanbun is now considered stable.

### Added

- REST API under `/api/v1` with personal access tokens (read-only or read and write, optional expiry, revocable in Settings), cursor pagination, per-token rate limits and an OpenAPI 3.1 description ([docs/API.md](docs/API.md)).
- Webhooks per board, signed with HMAC-SHA256, retried, switched off after repeated failures, with a test button and recent deliveries. Private network addresses are blocked unless `WEBHOOK_ALLOW_PRIVATE=1`.
- Import from Trello or Kanbun JSON as a new board, CSV import into a board with a preview, board export as JSON or CSV, a full export for admins and a one-click backup (database snapshot plus attachments) on SQLite ([docs/IMPORT-EXPORT.md](docs/IMPORT-EXPORT.md)).
- Admin audit log of sign-ins, user and role changes, deletions, membership changes, tokens, imports, exports and backups, with filters and CSV download. Kept for 365 days (`AUDIT_RETENTION_DAYS`).
- Single sign-on with OpenID Connect (Authentik, Keycloak, Google Workspace and others) alongside passwords, with account linking in Settings and optional admin group mapping ([docs/SSO.md](docs/SSO.md)).
- Two-factor authentication with an authenticator app for password accounts, with recovery codes; admins can reset it.
- PostgreSQL support and Redis for live updates, presence, rate limits and background jobs, so several instances can run behind a load balancer. SQLite stays the default. Includes a SQLite to PostgreSQL copy script ([docs/SCALING.md](docs/SCALING.md)).
- Works offline: boards you opened before stay readable, and moves, renames and other board edits made offline sync when the connection returns ([docs/OFFLINE.md](docs/OFFLINE.md)).
- Card actions in the command palette (move, assign to me, set priority) and "New card" on the current board.
- Rename saved filters.
- Notifications when you are given a checklist item; pasting several cards sends one notification; move notifications name the column.
- Teammates' new cards are highlighted on the board too.
- Page titles name the board, card or page.
- The login and setup screens follow the browser language.
- A security policy with an operator checklist ([SECURITY.md](SECURITY.md)).

### Changed

- A 500-card board loads in about half a second and drag and drop responds much faster ([docs/PERFORMANCE.md](docs/PERFORMANCE.md)).
- Security headers on every page, including a nonce-based Content Security Policy.
- Avatar URLs must use https.
- Pinned boards appear only under Pinned on the boards page.
- Counts use proper plural forms in every language.
- The `card.moved` webhook fires only when a card changes column; reordering within a column sends `card.updated`. Deleting a column sends `card.deleted` for each of its cards.
- Admin password resets also revoke the user's API tokens.
- Expired trash is purged daily, with the history of purged cards.

### Fixed

- Sign-in rate limits could be bypassed by sending a forged `X-Forwarded-For` header. The client address is now read from the right, counting `TRUSTED_PROXIES` (default 1), and there is also a per-username limit.
- Login no longer answers faster for usernames that do not exist.
- The offline cache no longer stores the settings and admin pages.
- Rounded corners on the calendar view.

### Upgrade notes

- New tables and columns are created automatically on start.
- Behind more than one reverse proxy (for example a CDN plus nginx), set `TRUSTED_PROXIES` to the number of proxies. Run Kanbun behind a reverse proxy that appends to `X-Forwarded-For`, see [SECURITY.md](SECURITY.md).
- SSO linking by email is off unless `OIDC_MATCH_EMAIL=true`, because users can set their own email.
- Webhook receivers that used `card.moved` for reordering within a column should listen for `card.updated`.

## [0.6.0] - 2026-11-18

Phase 4 of the [roadmap](docs/ROADMAP.md): team and collaboration.

### Added

- Presence: avatars of the people viewing a board in its header, "also viewing this card" in the card panel, a small marker on cards someone else has open, and a soft highlight when a teammate moves or renames a card (no motion with reduced motion turned on).
- Watchers: follow a card or a board with the Watch button. You watch cards you create, comment on or are assigned to automatically. Watchers hear about new comments, moves, approaching deadlines and new cards on watched boards.
- Notification settings: each kind of notification can be In-app, In-app + email or Off, plus an optional daily digest email. Email uses optional SMTP (`SMTP_URL`, `SMTP_FROM`) and is sent in the background.
- Attachments: drag files onto a card or pick them with a button. Images get thumbnails, other files a download row. Files live next to the database (`/data/attachments` in Docker); `ATTACHMENTS_DIR` and `ATTACHMENT_MAX_MB` change the folder and the per-file limit (default 10 MB). A paperclip count shows on the card face.
- Checklists 2.0: each item can have an assignee and a due date, items reorder by drag or keyboard, and an item can be turned into its own card. Items assigned to you appear under "Subtasks" in My tasks.
- Card templates per board (title, description, priority, tags, checklist), managed in board settings or saved from a card's menu, and used from a column's "New card from template".
- Recurring cards: create a card from a template every day, every week on a weekday or every month on a day, at an optional time (server time zone, `TZ`).
- First-run setup in the browser: a new install opens a setup screen to create the admin account and the first board from a template (Simple, Software, Personal or Blank). `npm run create-admin` still works.
- Board templates are also offered in the "New board" dialog.
- Empty states that explain what to do next on an empty board, the boards page, My tasks, the trash and a card without comments.

### Fixed

- Opening a card from My tasks no longer shows "Page not found".
- The notification bell's accessible name includes the unread count.

### Upgrade notes

- New tables for watchers, attachments, templates and schedules, and new columns on users and checklist items, are created automatically on start. Back up the whole `/data` folder from now on, since it holds attachments as well as the database.

## [0.5.0] - 2026-11-18

Phase 3 of the [roadmap](docs/ROADMAP.md): find and focus.

### Added

- Command palette (Cmd/Ctrl+K or the Search button): find boards and cards by title, description or comment text, with prefix matching and accent-insensitive search (including Polish ł), and jump to My tasks, Trash, Settings or the shortcut list. Results only include boards you can access.
- List view (sortable table) and calendar view (month grid, agenda on phones) for every board, linkable with `?view=list` or `?view=calendar`.
- Saved filters: name the current filter and share it with everyone on the board.
- Card activity: moves, renames, priority, deadline, assignee, tag, dependency and subtask changes are recorded and shown in one timeline with the comments.
- @mention suggestions while typing a comment; mentions are highlighted in comments.
- Searchable pickers for assignees, tags and blocking cards (the blocking picker no longer lists every card in a long select).
- Deadline picker with Today, Tomorrow, Next week and Clear, from the card menu or the `d` shortcut.
- Pinned boards and a "Recently opened" row on the boards page.
- An "Add card" bar at the bottom of the board on phones.

### Changed

- Boards page: one "New board" button (and one per category) instead of large empty tiles; board tiles show open and overdue cards, members and progress; archived boards sit in their own collapsed section.
- My tasks is grouped into Overdue, Today, Upcoming, Later and Done this week, using the same card design as the board.

### Fixed

- The board no longer scrolls sideways on phones because of hidden screen-reader text.
- The logo link in the top bar has an accessible name on small screens.

### Upgrade notes

- Three new tables and a search index are created automatically on start. The search index is filled from existing cards and comments during the migration.

## [0.4.0] - 2026-11-17

Phase 2 of the [roadmap](docs/ROADMAP.md): a board that feels instant.

### Added

- New drag and drop for cards and columns: mouse, touch (long-press) and keyboard (Space to pick up, arrows to move, Space to drop, Escape to cancel), with screen-reader announcements in every UI language. Cards can now be moved on phones.
- Columns can be reordered by dragging their handle or from the column menu.
- "Move to" in every card's menu moves a card to another column without dragging.
- Cards open in a side panel over the board (a full-height sheet on phones). The board keeps its scroll position and filters; the card URL still works on its own.
- A "..." menu on every card (also on right-click) and on every column: assign to me, assignees, tags, priority, cover, move, rename, WIP limit, collapse, delete.
- Collapsible columns, remembered per browser.
- Keyboard shortcuts on the board: `/` search, `n` new card, `e` rename, `a` assign to me, `j`/`k`/`h`/`l` or arrows to move between cards, `?` for the list.
- Pasting several lines into "Add card" creates one card per line.
- Phones show one column per screen with a column switcher at the top.

### Changed

- Redesigned card face: priority shows as a colored edge only for High and Critical, deadlines are relative ("Tomorrow", "In 3 days") and turn amber when due within a day and red when late, icons replace abbreviations like "2c", blocked cards show a "Blocked" label, and assignees are an overlapping avatar stack.
- Edits from the card menu apply instantly and roll back with a message if the server rejects them.
- The WIP count turns amber when a column reaches its limit and red when it goes over.

## [0.3.0] - 2026-11-17

Phase 1 of the [roadmap](docs/ROADMAP.md): foundations and trust.

### Added

- Trash: deleted cards, columns and boards stay restorable for 30 days from the new Trash page (user menu).
- Undo: deleting a card, column or board shows an "Undo" toast instead of asking for confirmation first.
- Admins can deactivate and reactivate users. Deactivated users are signed out, cannot log in and are hidden from pickers and mentions; their cards, comments and history stay.
- Error and not-found pages with a way back, instead of the framework's default error screen.
- End-to-end tests (Playwright) and accessibility checks (axe, WCAG 2.2 AA, light and dark) run in CI, plus a translation completeness test.

### Changed

- New visual foundation from [docs/DESIGN.md](docs/DESIGN.md): indigo brand color, semantic color tokens, IBM Plex Sans bundled with the app, sentence case instead of all-caps labels, 12px minimum text size.
- Tag chips and avatar initials use contrast-checked colors in both themes.
- Confirmations that remain (removing a member, deleting a tag, comment or user) use an accessible dialog that names what will happen, instead of the browser's confirm box.
- Failed actions show a short, translated message saying what went wrong, instead of an error page.

### Fixed

- Deleting a user no longer deletes the boards, cards, comments and dependencies they created. Their comments now show "Deleted user".
- 25 color contrast failures on tag chips, avatars and secondary text.

### Upgrade notes

- A database migration runs automatically on start (`prisma migrate deploy`). It rebuilds four tables to change foreign keys; back up the SQLite file first, as for any upgrade.

## [0.2.3] - 2026-11-17

### Changed

- Upgraded to Next.js 16 and React 19. No configuration changes are needed; the Docker image already runs Node 22.
- The board view uses the full window width, so all columns are visible instead of being clipped by the page container.

### Fixed

- Deleting a column, card, board, tag, comment, member or user now asks for confirmation and says what will be lost. Previously a single click on the small "x" in a column header deleted the column and every card in it.
- The "System" theme follows the operating system setting instead of always showing the dark theme.
- The page language attribute matches the selected UI language, which helps screen readers and hyphenation.

### Added

- `npm run seed:demo` fills an empty database with a demo workspace.
- A screenshot in the README, plus [docs/ROADMAP.md](docs/ROADMAP.md) and [docs/DESIGN.md](docs/DESIGN.md) describing where Kanbun is heading and the design standards it follows.

## [0.2.2] - 2026-11-17

### Fixed

- @mentions followed by punctuation now notify the user ("Thanks @bob." mentions `bob`), and email addresses are no longer treated as mentions.
- Markdown: formatting no longer applies inside `code` spans or link URLs, and links stay intact when an underscore appears later in the line.
- The Polish UI now uses proper Polish characters throughout.

### Added

- Complete German, Italian and Polish translations (previously missing strings fell back to English).
- ESLint, a Vitest test suite and both wired into CI (`npm run lint`, `npm test`).

## [0.2.1] - 2026-11-17

### Security

- Sessions are re-validated against the database on every request. Deleting a user, changing their role, or resetting their password now takes effect immediately instead of when the 30-day token expires. An admin password reset signs the user out everywhere (new `User.sessionVersion` column, applied automatically by `prisma migrate deploy`).
- Failed logins are rate limited per IP and username (10 per 15 minutes per account, 50 per IP).
- Only board members can be assigned to a card. Previously any member could assign, and notify, any user of the instance.
- Upgraded `next` to 15.5.29 and `next-auth` to 5.0.0-beta.32 to pick up upstream security fixes, and moved to `zod` 4. Removed the unused `@auth/prisma-adapter` dependency.

### Fixed

- `npm run create-admin` lowercases the username, so the account it creates can actually log in.
- Pages no longer throw when the session disappears mid-request; they redirect to the login screen.
- Expected failed-login errors are no longer logged in production builds.

### Changed

- Board filters collapsed into a single Filter dropdown.
- The add-card button flows as the last item in a column.
- Richer card context menu with submenus.

## [0.2.0] - 2026-06-17

### Added

- Live updates over Server-Sent Events. Card and column changes propagate to everyone viewing the same board, and board/category changes (reorder, create, rename, archive) propagate to everyone on the boards list, all without a manual refresh. Backed by an in-process event bus, so it works in a single Node process without an external broker.
- Filter and search bar on the board: by title, assignee, tag, priority, deadline state, and assigned-to-me. Drag is disabled while a filter is active.
- Markdown rendering for card descriptions and comments (bold, italic, code, lists, links, strikethrough), with a safe escape-first renderer.
- WIP limits per column, set inline in the column header, with an over-limit indicator.
- Card cover colors, shown as a strip on the board and picked from the card sidebar.
- In-app notifications with a live unread badge in the nav: triggered by being assigned to a card, being @mentioned in a comment, or having your card blocked.
- Enter saves a new card and immediately starts another (Shift+Enter for a newline).

### Changed

- Reworked the card detail sidebar into a single cohesive panel with direct, inline controls. Priority is a one-click segmented selector, the deadline saves inline with an overdue marker and quick-clear, and assignees and tags are removable chips with a `+` button to add. No more "Edit" buttons or save round-trips.

## [0.1.0] - 2026-05-04

### Added

- Boards, columns, and cards with native HTML5 drag-and-drop.
- Subtasks, tags, comments, blocking dependencies, priorities, deadlines.
- Per-board membership with owner/member roles, with admin override.
- User profiles with year-long activity heatmap, latest moves, latest comments.
- Active and recent sessions per user, with web/mobile/desktop detection.
- Online indicator driven by 60-second heartbeat, 5-minute online window.
- Light/dark theme + English/Polish UI. Login screen stays English.
- Mobile responsive with hamburger drawer. PWA manifest with safe-area insets.
- Loading skeletons on every data-fetching page.
- Admin panel for user CRUD, role + tasks-access toggle.
- Plugin system (`@kanbun/pro-*`) gated on `KANBUN_LICENSE_KEY`.
- Dual licensing: AGPL-3.0 with commercial option, CLA in place.
- Resilient session handling: stale/invalid JWT cookies are cleared via `/api/auth/clear` instead of crashing.

[Unreleased]: https://github.com/Kanbun-team/Kanbun/compare/v1.9.0...HEAD
[1.9.0]: https://github.com/Kanbun-team/Kanbun/compare/v1.8.0...v1.9.0
[1.8.0]: https://github.com/Kanbun-team/Kanbun/compare/v1.7.0...v1.8.0
[1.7.0]: https://github.com/Kanbun-team/Kanbun/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/Kanbun-team/Kanbun/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/Kanbun-team/Kanbun/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/Kanbun-team/Kanbun/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/Kanbun-team/Kanbun/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/Kanbun-team/Kanbun/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/Kanbun-team/Kanbun/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/Kanbun-team/Kanbun/compare/v0.6.0...v1.0.0
[0.6.0]: https://github.com/Kanbun-team/Kanbun/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/Kanbun-team/Kanbun/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/Kanbun-team/Kanbun/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/Kanbun-team/Kanbun/compare/v0.2.3...v0.3.0
[0.2.3]: https://github.com/Kanbun-team/Kanbun/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/Kanbun-team/Kanbun/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/Kanbun-team/Kanbun/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/Kanbun-team/Kanbun/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/Kanbun-team/Kanbun/releases/tag/v0.1.0
