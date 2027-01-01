# Import from WeKan

Bring a board over from [WeKan](https://wekan.fi): its lists, swimlanes, cards, labels, checklists, comments, custom fields and due dates. WeKan exports a board as one JSON file; Kanbun reads that file, shows what it will import, and writes nothing until you confirm.

This is Phase 10 item 4 of the [roadmap](ROADMAP.md).

## Export from WeKan

1. Open the board in WeKan.
2. Open the board menu (the hamburger icon), choose **Export board**, then **JSON**.
3. Save the file.

The file holds the attachments' contents unless you export without them, which makes it large. Kanbun copies the attachments in the file; if it is bigger than the import limit (`IMPORT_MAX_MB`, 20 MB by default), export it again without attachments, or ask your admin to raise the limit.

## Import into Kanbun

1. Go to **Boards**, **Import**, section **Import from WeKan**.
2. Choose the file, and where it goes: **A new board** (anyone but guests), or a board you own (owners and admins of that board).
3. **Preview** shows the board's name, how many cards, columns, checklist items, comments and tags will come in, each list and whether it becomes a new column or goes into one the board has (same name), the custom fields, who joins the new board, how many archived things are left out, how many files come along, how many are too large or not in the file, and the WeKan people with no Kanbun account.
4. **Import** writes it in one go, then stores the files on their cards, and links to the board.

Each import is in the audit log (`import.wekan`), with the counts.

## What comes over

| WeKan | Kanbun |
| --- | --- |
| Lists | Columns, in WeKan's order. A WIP limit that is on is kept (WeKan's soft and hard limits both become Kanbun's warning). |
| Swimlanes | With more than one swimlane, a tag per swimlane ("Swimlane: Name") on its cards. Cards are ordered by swimlane, then by their place in the list. A board with one swimlane gets no such tag. |
| Labels | Tags. WeKan's 25 colors map to the closest Kanbun color; a label with no name is named after its color. |
| Card color | Cover color. |
| Title, description | The same. Descriptions are Markdown in both. |
| Due date | Deadline (the day). Start, end and received dates are not kept. |
| Card members and assignees | Assignees. |
| Checklists | The card's checklist, in order, with what was done. With more than one checklist, each item starts with its checklist's name. |
| Comments | Comments, in order, with their date. When the author has a Kanbun account, it is theirs; otherwise it is yours, with "Originally by" and their name. |
| Custom fields | Number, date, dropdown and checkbox fields keep their type (dropdown options too; a checkbox that is not ticked has no value). Text, currency, multi-select and template fields become text fields ("250 EUR" for a currency, names separated by commas for a multi-select). **Show on card** is kept. A board has at most 20 custom fields: the preview names the ones that do not fit. A field the board already has (same name) is used, not added again. |
| Spent time | One time entry of that length, by you, noted "Time spent, from WeKan". |
| Card creator | The card's creator, when they have a Kanbun account. |
| Attachments | Attachments on the card, by you, without a card history entry, when the export has their contents. Files larger than `ATTACHMENT_MAX_MB` (10 MB by default) are named at the end of the card's description, under "Files left out of the import", instead. |
| Cover image | Kanbun covers are colors, so the cover image is the card's first attachment. |

Left out: archived lists, swimlanes and cards (the preview counts them), attachments of an export without them (counted), the board's background image, the card's start, end and received dates, votes, poker, stickers, subtasks boards, rules and activities. Up to 5,000 cards per import.

## People

WeKan's export has usernames, but never email addresses, so people are matched by **username** (case does not matter). Nobody is created.

- On a new board, the WeKan board's active members with a Kanbun account join it: members who can only comment, or only read, become observers; the others become members. You are the owner. Guests are never added to a new board, and are not assigned there.
- Into a board you own, nobody joins, and only the board's own members (not observers) are assigned.
- People with no account are listed in the preview. Their cards are not assigned to anyone, and their comments keep their name.
