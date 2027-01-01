# Import from PLANKA

Kanbun reads a board straight from a running [PLANKA](https://github.com/plankanban/planka) 2 instance and turns it into a Kanbun board, or adds its cards to a board you already have. There is no file to export: you sign in to PLANKA on the import page, pick a board, see a preview, and import.

Open **Boards, Import**, section **Import from PLANKA**. Everyone except guests can import into a new board; to add the cards to an existing board you need to be its owner or an admin, like for the [Jira import](IMPORT_JIRA.md).

## Signing in to PLANKA

1. **PLANKA address**: the address you open PLANKA at, such as `https://planka.example.com`. A link to a board or any other PLANKA page works too, and so does a PLANKA installed under a path (`https://example.com/planka`).
2. **Sign in with** one of:
   - **Email or username and password** of your PLANKA account. When the account uses two-factor sign-in (PLANKA 2.2 and later), Kanbun asks for the code from your authenticator app next.
   - **API key**. In PLANKA only an admin can create one, for any user (`POST /api/users/{id}/api-key`). Use this for accounts that have no password.
3. **Connect**. Kanbun lists the boards that account can see, by project.

PLANKA 1 is not supported: update PLANKA to 2 first. Kanbun checks the version with PLANKA's `/api/bootstrap` before it signs in.

Some PLANKA answers need a step in PLANKA itself:

- **Accept the terms.** When PLANKA wants the account to accept its terms first, Kanbun does not accept them for you. Sign in to PLANKA in your browser once, accept them there, then connect again.
- **Single sign-on accounts.** PLANKA 2.2 removed single sign-on (OIDC) from its Community edition and deactivated the accounts that used it, because they have no password. Ask a PLANKA admin to give the account a password or an API key. Kanbun has single sign-on in the community edition ([SSO.md](SSO.md)).

### What happens to the access

The access is used for this import only and is never stored on the Kanbun server, in the database or in the audit log.

- After signing in, Kanbun seals PLANKA's token (or the API key) with AES-256-GCM, using a key derived from `AUTH_SECRET`, into a pass. The browser keeps the pass in memory and sends it with the next step. The pass names the Kanbun user who signed in and expires after 30 minutes; nobody else can use it.
- When the import is done, or when you choose **Disconnect**, Kanbun deletes its PLANKA token in PLANKA (`DELETE /api/access-tokens/me`). An API key stays valid, since it is the PLANKA admin's to revoke.
- The password and the two-factor code are sent to PLANKA once and not kept.

### Which addresses Kanbun connects to

The same rules as for [webhooks](API.md#allowed-addresses): only `http` and `https`, no redirects, and the PLANKA host must resolve to public addresses only. A PLANKA on your own network (a private, loopback or link-local address) needs `WEBHOOK_ALLOW_PRIVATE=1` on the Kanbun server; with it, everyone who can import can make the Kanbun server send requests into that network, so only set it when you trust them. Every request has a timeout, and each answer is read up to `IMPORT_MAX_MB`.

## Preview and import

Choose the **PLANKA board** and **Import into** (a new board, or one you manage), then **Preview**. The preview reads the whole board and writes nothing. It shows:

- the number of cards, new columns, checklist items, comments and tags;
- each PLANKA list, its cards, and whether it becomes a new column or goes into a column of the same name;
- the custom fields that will be created, and the ones that do not fit;
- how many people join a new board, how many attached files come along and how many are larger than `ATTACHMENT_MAX_MB`, and the PLANKA people who have no Kanbun account.

**Import** reads the board again and writes it in one transaction, so a failed import leaves nothing behind. Then it downloads the attached files onto their cards, one at a time, and signs out of PLANKA. The summary says how many files were attached and how many were left out.

## What is imported

| PLANKA | Kanbun |
|---|---|
| Board name | Board name (a new board) |
| Lists (active and closed) | Columns, in the same order. Cards go into an existing column of the same name, ignoring case |
| Cards in the archive and the trash | Not imported |
| Card name, description | Title and description (Markdown in both) |
| Due date | Deadline (the date only) |
| Labels | Tags; the 42 PLANKA colors map to the closest of Kanbun's 10. An unnamed label is named after its color |
| Card members | Assignees |
| Task lists and tasks | The card's checklist, ticked as in PLANKA, with the task's assignee. With more than one task list, items start with the list's name |
| Comments | Comments, oldest first, with their date. The author when matched, else "Originally by *name*" |
| Mentions (`@[Name](id)`) | `@username` |
| Custom fields (board and card groups) | Text fields, one per field name, shown on cards when PLANKA shows them on the card's front. Two groups with a field of the same name get the group name in front: `Client: Contact` |
| Board editors and viewers | Members and observers of a new board. A viewer who is assigned to a card becomes a member, since observers can not be assigned |
| Link attachments | Added to the end of the card's description, under "Links from PLANKA" |
| File attachments | Attachments on the card, downloaded from PLANKA with the same access, by you, without a card history entry. Files larger than `ATTACHMENT_MAX_MB` are not downloaded; they are named at the end of the card's description, under "Files left out of the import". A file PLANKA can no longer serve is left out and counted |
| Cover image | Kanbun covers are colors, so the cover image is the card's first attachment |
| Stopwatch | One time entry by you for its total, noted "Stopwatch in PLANKA" ([TIME_TRACKING.md](TIME_TRACKING.md)) |
| Card creator | Creator of the card when matched |

A board has at most 20 custom fields ([CUSTOM_FIELDS.md](CUSTOM_FIELDS.md)): fields past that are left out and named in the preview. Fields the target board already has, by name, take no room.

### People

People are matched, never created:

- **By email** when PLANKA shows it. PLANKA shows other people's email addresses only to its admins, so this works when you sign in as a PLANKA admin. An email that two Kanbun accounts share matches nobody.
- **Otherwise by username**: the PLANKA username equals the Kanbun username, ignoring case.

A matched person is assigned and, on a new board, becomes a member or observer; deactivated accounts and, on a new board, guests are not (add them by hand afterwards). Into an existing board, only its current members are assigned, and who is on the board does not change. People without a match are listed in the preview; their comments keep their name.

## Limits

- At most 5,000 cards per board, and `IMPORT_MAX_MB` (default 20) for the board's answer and for all its comments together. Each file up to `ATTACHMENT_MAX_MB` (default 10), with a minute to download it.
- 10 sign-ins per person per 15 minutes, and 30 previews and imports. PLANKA itself limits sign-ins too (by default 10 per account and 30 per address a minute), and all imports reach PLANKA from the Kanbun server's address.
- Each import is in the audit log as `import.planka`, with the PLANKA host, how Kanbun signed in (`token` or `apiKey`), the counts, the files attached and left out, and the number of people not matched. Never the token or the key.

## For developers

- Route: `POST /api/import/planka` with JSON, `action` one of `connect`, `totp`, `preview`, `import` and `cancel` (see the comment at the top of `src/app/api/import/planka/route.ts`). It is part of the web app, not of the [REST API](API.md).
- PLANKA requests: `src/server/transfer/planka-client.ts`, through `requestJson` and (files) `requestBytes` in `src/server/outbound-http.ts`. PLANKA serves files outside `/api` at `/attachments/{id}/download/{name}` and reads the token from its `accessToken` cookie there, so that is how Kanbun sends it; an API key goes in `X-API-Key` as everywhere else. Files are stored with `storeImportedFiles` (`src/server/transfer/import-files.ts`), shared with the WeKan and Focalboard imports.
- Mapping: `src/lib/transfer/planka.ts`, tested in `src/lib/__tests__/planka-import.test.ts`. The route test and the e2e test use a small fake PLANKA server (`src/server/__tests__/fake-planka.ts`).
