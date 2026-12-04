# Importing from Jira

Kanbun imports Jira issues from the two exports Jira offers, into a new board or into a board you already own. You see a preview with the counts before anything is written. The other imports (Trello, Kanbun JSON, CSV) are described in [IMPORT-EXPORT.md](IMPORT-EXPORT.md).

## Getting the file

Either of these works; Kanbun tells them apart by content.

- **XML** (Jira Cloud and Jira Server / Data Center): open the issue navigator (**Filters > View all issues**, or any filter), search for the issues you want (for example `project = KAN ORDER BY rank`), then **Export > Export XML**. This is the "RSS" export Jira has always had.
- **JSON** from the REST API: the response of a search, `GET /rest/api/3/search?jql=project=KAN&fields=*all` (Cloud, rich text as Atlassian Document Format) or `/rest/api/2/search` (Server, and Cloud with wiki markup). Save the response body as a `.json` file. Kanbun reads the usual `{"issues": [...]}` object and a plain array of issues too. To get several pages, either merge the `issues` arrays into one file or import each page into the same board.

Include comments in the JSON export (`fields=*all`, or name `comment` in `fields`). Jira Cloud only includes `emailAddress` for people whose email is visible to the account that runs the search; without it, people can not be matched (see below).

The file limit is the same as for the other imports: 20 MB by default (`IMPORT_MAX_MB`). A file holds at most 10,000 issues.

## Importing

Open **Boards > New board > Import** (`/tasks/import`) and go to **Import from Jira**, or use **Import from Jira** in a board's **Settings > Import and export**, which picks that board.

1. Choose the file.
2. Choose where it goes: **A new board** (you own it), or one of your boards. The list shows the boards you own; admins see every open board.
3. **Preview** shows the board name, how many cards, new columns, checklist items, comments and tags the import creates, every column with its card count and whether it is new or already on the board, and the people who have no Kanbun account.
4. **Import** writes everything in one database transaction: if anything fails, nothing is created.

Who can import: anyone but guests can import into a new board. Importing into an existing board needs owner rights on it, or an admin; members, observers and guests get `403`. Each user can send 30 previews or imports per 15 minutes; after that the server answers `429` with `Retry-After`.

## What is imported

| Jira | Kanbun |
|---|---|
| Issue | Card. Summary becomes the title (up to 200 characters) |
| Description | Card description, converted to Markdown: wiki markup (REST v2, Server), Atlassian Document Format (REST v3) or the HTML of the XML export. Headings, bold, italic, strike-through, inline code, code blocks, links, mentions, lists, quotes, tables and rules carry over; anything else stays as plain text |
| Status | Column, one per status, in the order statuses first appear in the file, grouped by status category: to do first, then in progress, then done. Done statuses (Done, Won't Do, ...) come last, because Kanbun treats the last column as done (auto-archive, insights). When importing into a board, a status with the name of an existing column (ignoring case) fills that column; the others are added at the end |
| Labels | Tags. Names are cut to 40 characters; labels that differ only in case become one tag |
| Priority | Highest, Blocker, Critical: critical. High, Major: high. Medium and unknown names: normal. Low, Lowest, Minor, Trivial: low |
| Due date | Deadline (the calendar day as written in Jira) |
| Created | The card's creation time. The last-updated time is not kept (Kanbun sets it when the card is written) |
| Assignee | Card assignee, when a Kanbun user has the same email address (see below) |
| Reporter | The card's creator, when a Kanbun user has the same email address |
| Comments | Comments with their original time. When the author has a Kanbun account (same email) the comment is theirs; otherwise you post it, starting with "Originally by *name* on *date*" |
| Subtasks | Checklist items on the parent card, titled "*key* *summary*", done when the subtask's status category is done. Subtasks whose parent is not in the file become ordinary cards. The subtask's own description and comments are not kept |
| Issue links of type "blocks" | Blockers between the cards, when both issues are in the file |
| Issue key | A text custom field **Jira key** on the board ([CUSTOM_FIELDS.md](CUSTOM_FIELDS.md)), created when missing, and a "Jira issue: *key*" line at the end of the description, linked to the issue when the file has its address |

Not imported: attachments (neither export contains the files), issue types, components, versions, sprints, epics (other than as parent of subtasks), story points and other custom fields, watchers, votes, work logs, resolution, and the Jira workflow itself.

## People

People are matched by **email address only** (ignoring case), never by name or username, and users are never created.

- An assignee is assigned when a Kanbun user has their email. For a new board, that user is added to it as a member; guests are never assigned or added (they would get a board they were not invited to). For an existing board, only its current owners and members can be assigned; nobody is added to the board.
- A reporter or comment author with a matching account (deactivated ones too) is shown as the author.
- Everyone else is named in the card instead ("Assignee in Jira: Ada Lovelace", "Reporter in Jira: ...", or "Originally by ..." on comments), and listed in the preview and the result.

Two Kanbun accounts with the same email match nobody. The XML export usually has no email addresses at all (only names and account ids): people are matched there only when Jira Server uses email addresses as usernames. Use the JSON export when matching matters.

## Safety

- The XML is read by Kanbun's own small parser (`src/lib/transfer/safe-xml.ts`). A file with a `DOCTYPE` is refused, so there are no DTDs, entity declarations or external entities, and no way to read local files or expand entities (XXE, "billion laughs"). Only the five predefined XML entities and numeric character references are decoded; nesting depth and node count are capped.
- Both formats are validated with zod schemas before anything is mapped, and the mapped board is validated again with the Kanbun export schema, like the other imports.
- Imported Markdown is rendered by the same renderer as every other card, which escapes HTML.
- Every import (not the previews) is in the admin audit log as `import.jira`, with the format, whether it went into an existing board, and the number of cards, columns, comments and unmatched people.

## API

`POST /api/import/jira` with the file as the raw request body, from a signed-in browser session (same origin), like the other imports. `?preview=1` only parses and returns the counts; `?boardId=<id>` imports into that board. Imports are not part of the REST API (`/api/v1`), like the Trello and CSV imports.
