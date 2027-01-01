# Import from Focalboard

Bring a board over from [Focalboard](https://github.com/mattermost-community/focalboard): its cards, properties, card content, comments, card templates, and images and files. Focalboard exports boards as one `.boardarchive` file; Kanbun reads that file, shows what it will import, and writes nothing until you confirm.

This is Phase 11 item 4 of the [roadmap](ROADMAP.md).

## Export from Focalboard

1. In Focalboard's sidebar, open the board's menu (the three dots next to its name).
2. Choose **Export board archive** and save the file.

Focalboard's **Export archive** in the settings menu writes every board of the team into one file; Kanbun imports one board at a time from it, so you pick the board in the preview. Archives from the Focalboard plugin for Mattermost (Mattermost Boards) have the same format. The file must fit the import limit (`IMPORT_MAX_MB`, 20 MB by default).

## Import into Kanbun

1. Go to **Boards**, **Import**, section **Import from Focalboard**.
2. Choose the file, and where it goes: **A new board** (anyone but guests), or a board you own (owners and admins of that board).
3. **Preview** shows the board's name (and, when the archive holds several boards, a choice of board), how many cards, columns, checklist items, comments and tags will come in, each column and whether it is new or one the board has (same name), the custom fields, the properties that are left out, the card templates, and how many images and files will be attached and how many are left out.
4. **Import** writes the board in one go, then stores the files, and links to the board.

Each import is in the audit log (`import.focalboard`), with the counts.

## What comes over

| Focalboard | Kanbun |
| --- | --- |
| Board title and description | Board name and description. |
| The property the board view groups by (else the first select property) | Columns, one per option in Focalboard's order. Cards with no value go to a "No *property*" column first, the way Focalboard shows them. Within a column, cards keep the board view's order. |
| Other select properties | Dropdown fields with the same options. |
| Multi-select properties | Tags, with the option's color mapped to the closest Kanbun color. |
| Text, email and phone | Text fields. |
| Number, date, checkbox | Number, date and checkbox fields. A date keeps its start day. |
| URL | Link fields. A value without `https://` gets it; anything but an `http` or `https` address is dropped. |
| Card title | The same. Card icons are not kept. |
| Card content: text, headings, list items, quotes, dividers | The description, in the card's content order. Text blocks are Markdown in both. |
| Card content: checkboxes | The card's checklist, with what was ticked. |
| Card content: images and attachments | Attachments on the card. A file larger than `ATTACHMENT_MAX_MB` (10 MB by default), or missing from the archive, is left out and counted. |
| Comments | Comments, in order, with their date, posted by you with "Originally by Focalboard". |
| Card templates | The board's card templates (title, description and checklist). |
| Created time | The card's creation date. |

A board has at most 20 custom fields: the preview names the ones that do not fit. A field the board already has (same name) is used, not added again. Up to 5,000 cards per import.

Left out, and named in the preview: person and multi-person properties, created by, updated by, updated time and file properties. Also left out: other views (table, gallery, calendar) and their filters, deleted cards and blocks, and board members.

## People

A Focalboard archive names people only by their Focalboard id, with no name, username or email address. So nobody can be matched: cards are not assigned, person properties are left out, comments are posted by you with "Originally by Focalboard", and on a new board you are the only member. Add people and assign cards in Kanbun afterwards.

## Limits and safety

The archive is a ZIP file, read in memory and checked before anything is written: at most 20,000 entries, at most five times `IMPORT_MAX_MB` once unpacked (checked against the sizes the archive declares, and enforced while unpacking), no encrypted or ZIP64 entries, and only Focalboard's archive version 2 (and the older single JSON lines file). File names in the archive are only used to find a card's files; nothing is unpacked to disk. The board is written in one transaction; the files are stored after it, each like an upload (images get a preview), without card history entries, and a file that fails is counted, not fatal.
