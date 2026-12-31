# Custom fields

A board can have a few fields of its own, for what its cards need to record and Kanbun has no name for: a client, an estimate, a go-live date, a size. Each field has a type, every card on the board can fill it in, and the values show on the card panel and in the list view (and, for the fields a board owner picks, on the card face), work as a filter, and are part of the REST API and of exports.

Custom fields are board-scoped and typed on purpose. There are no instance-wide field schemes, no per-column or per-workflow rules and no computed fields. Tags, priority, deadline and cover stay as they are.

## Types

| Type | A value is | Stored as |
| --- | --- | --- |
| **Text** | Up to 500 characters, trimmed | The text |
| **Number** | A decimal number, like `8`, `-3` or `7.5` | One canonical form (`007.50` becomes `7.5`) |
| **Date** | A calendar date | `YYYY-MM-DD` |
| **Dropdown** | One of the field's options | The option's id, so renaming an option keeps every card's value |
| **Checkbox** | Ticked or not (v1.9) | `true` when ticked; a box that is not ticked has no value |
| **Link** | An `http` or `https` address, up to 2000 characters (v1.9). A bare host like `example.com/page` gets `https://`; other schemes (`javascript:`, `ftp:`, `mailto:`) and addresses with a user name or password are refused | The address as the browser's URL parser writes it (`HTTPS://Example.com` becomes `https://example.com/`) |
| **Person** | Someone on the board (v1.9): an owner, member or observer who is not deactivated | The user's id, so a new display name shows everywhere |

A board has at most 20 fields; a dropdown has 1 to 50 options. A person field has no options of its own: its choices are always the board's current members, by name. When someone leaves the board (or is deactivated), cards that named them show no value for the field; the value comes back if they are added again, and is dropped when such a card is restored from the trash. Field names are unique per board, ignoring case. A field's type can not be changed once it exists (its values would not survive): add a new field instead.

## Managing fields

Board owners and admins manage the fields in **Board settings**, section **Custom fields** (or with the [REST API](#rest-api)):

- **Add field**: a name and a type, and for a dropdown its options, one per line. Checkbox, link and person fields need nothing else.
- **Edit**: rename the field; for a dropdown, rename options in place, add new ones, or clear an option's name to remove it. Cards that had a removed option lose that value.
- **Show on card** puts the field's value on the card face of every card that has one (see [On the card face](#on-the-card-face)). It is off for new fields and for fields made before v1.7, and is saved as soon as you tick or clear it.
- The arrows move a field up or down. The order is the order on the card panel, on the card face, in the list view and in exports.
- **Delete** asks first and then deletes the field together with every card's value for it. This can not be undone (the field is not in the trash).

Adding, changing, moving and deleting fields is in the audit log (`customField.create`, `customField.update`, `customField.delete`; an update records what changed: the old name in `from`, `removedOptions` and `addedOptions`, `showOnCard`, the new `position`; a delete records how many values went with it). Changes made with the REST API add `via: "api"` and the token's id.

## On cards

The card panel shows every field of the board at the top of the side column. Owners, members and admins set a value there: text, numbers and links are saved when the input loses focus or on Enter (Escape puts the old value back), dates, dropdowns, people and checkboxes as soon as they change, and **×** clears a value. A link has an **↗** button that opens it in a new tab (without passing on Kanbun as the referrer). Each change is in the card's history ("Marta set Size to Large", "Marta cleared Client", "Marta ticked Approved", "Marta unticked Approved") and sends a `card.updated` webhook with `customFields` in `changes`.

Observers and guests who are observers see the values as text (a link as a link) and can not change them; the server refuses the change too ([ROLES.md](ROLES.md)).

## On the card face

The fields marked **Show on card** appear on the board's card faces as small pills in the tag row, after the priority, the cover color and the tags ([DESIGN.md](DESIGN.md) §4.1):

- Each pill has the field's name in muted text and then the value, formatted as on the card panel: numbers and dates in the viewer's language (`1,234.5` and `31 Dec 2026` in English, `1.234,5` in German), a dropdown as its option's name, a person by name, a ticked checkbox as "Yes" (in the viewer's language), a link without `https://` and `www.`, text as written.
- A card without a value for a field shows no pill for it. A dropdown value whose option was removed shows nothing either.
- At most 3 pills per card, in the board's field order; the rest collapse into a **+N** pill whose tooltip lists them.
- A value longer than 24 characters is clipped with "…"; the pill's tooltip has the field name and the whole value, and screen readers read the whole value.
- The pills are neutral, like the other chips in the tag row: no field has a color of its own, and the card's edges stay neutral (no colored left or top border).

Only board owners and admins can show or hide a field, because it also decides what a share link shows. Board members, observers and guests see the same pills on the board.

The same pills show:

- on [share links](SHARING.md), and the card details opened from a share link list the same fields with their values. Fields that are not marked **Show on card** are left out when a share link loads the board, so neither their names nor their values reach it. A person field shown on a share link names only the people its cards show, never the rest of the board;
- in the [offline](OFFLINE.md) copy of a board: the field definitions are stored with the board's cards, so the pills show offline as they did when the board was last loaded;
- on cards created from a card template, once their fields have values. Templates do not store custom field values themselves.

The "My tasks" page and the calendar view do not show custom fields.

## List view and filter

The list view has one column per field after the built-in ones, sortable like the others: numbers by value, dates by date, dropdowns in the order of their options, people by name, ticked checkboxes first, text and links alphabetically, and cards without a value last.

The board filter has a **Custom field** picker. Pick a field and then:

- **Has a value** or **No value**, for any type;
- an option, for a dropdown, or a person, for a person field;
- or type a value: text and links match when the card's value contains it (ignoring case), numbers and dates when they are equal.

For a checkbox, **Has a value** finds the ticked cards and **No value** the others.

A filter on a custom field can be saved with the board's saved filters like any other. A saved filter whose field has been deleted filters nothing on that field.

## REST API

- **Definitions:** `GET /api/v1/boards/{boardId}/fields` lists them (with `showOnCard`) and `POST` adds one; `GET`, `PATCH` and `DELETE /api/v1/fields/{fieldId}` read, change (rename, `position`, `showOnCard`, a dropdown's `options`) and delete one. Managing definitions is for board owners and admins with a write token, like board settings: members, observers and guests get `403`, and share links never reach the API. The type of a field can not change.
- **Values:** cards have `customFields`, an object of values by field id (a ticked checkbox as `true`, a person as the user id), and `POST /boards/{boardId}/cards` and `PATCH /cards/{cardId}` take the same object to set or clear values. A checkbox takes `true` or `false`, a person a user id or user name.
- **Filters:** `GET /boards/{boardId}/cards?field[Size]=Large` lists cards whose field (by id or name) equals a value, for every type (`field[Approved]=false` finds the cards whose box is not ticked); `field[Estimate][gte]=3` and `[lte]` give a range on number and date fields.

See [API.md](API.md#custom-fields).

## Export and import

The Kanbun JSON export has the board's `fields` (name, type, dropdown option names and `showOnCard: true` for fields shown on cards) and each card's `fields`, an object of values by field name, with dropdowns as the option name, a ticked checkbox as `true` and a person as their user name (so the file works on another instance). Importing a person value works like an assignee: on a new board the person is added as a member, when importing into a board only its members are taken, and anyone not found is left out. Kanbun versions before 1.9 refuse a file with checkbox, link or person fields. Importing such a file creates the fields on the new board and sets the values; a value that does not fit its field (an unknown option, text in a number field) is skipped, not fatal. Older files without fields import as before. See [IMPORT-EXPORT.md](IMPORT-EXPORT.md).

The CSV export has one column per field after the built-in columns, headed by the field's name, and the CSV import reads them back (below).

### CSV import

The CSV import ([IMPORT-EXPORT.md](IMPORT-EXPORT.md#importing-cards-from-csv)) shows the columns that are not card details under **Custom fields**, each with a choice:

- **a field of this board**: picked for you when the header is the field's name, ignoring case;
- **New field: Text**, **Number**, **Date**, **Dropdown**, **Checkbox**, **Link** or **Person**: a field named after the header is created when you import. A new dropdown gets the column's values as its options, in the order they first appear (at most 50). A new field with the name of an existing field of the same type fills that field instead;
- **Not imported**, the default for any other column.

In a file from Kanbun's own CSV export (its header starts with `title, description, column, …, archived`), every column after the built-in ones (which end with `estimate_minutes, spent_minutes` since v1.7) is a field: the ones without a matching field are set to new fields of the type their values suggest (number or date when every value is one, a dropdown when a few values repeat, text otherwise). So exporting a board as CSV and importing the file into the same board, or into a board with fields of the same names, gives the same values.

Values are read per type:

| Type | Accepted |
| --- | --- |
| Text | Up to 500 characters, trimmed |
| Number | `8`, `-3.5`, a decimal comma (`7,5`), digits grouped with spaces or `'` (`1 234,5`), or with `,` and `.` together (`1,234.5`, `1.234,5`, the later mark is the decimal one). Several `,` in groups of three (`1,234,567`) are thousands; a single `,` is always a decimal comma, so `1,234` is 1.234 |
| Date | `YYYY-MM-DD` (a time part is ignored), `DD.MM.YYYY` or `DD/MM/YYYY` |
| Dropdown | An option's name, ignoring case (or its id). A value that is not an option of an existing field is left out with a warning; no option is added |
| Checkbox | `true`, `yes`, `y`, `on`, `x`, `1` or `✓` ticks the box; `false`, `no`, `n`, `off` and `0` leave it unticked |
| Link | An `http` or `https` address, or a bare host like `example.com/page` |
| Person | A board member's user name or name, ignoring case. Anyone else is left out with a warning |

An empty cell leaves the card without a value. A value that does not fit is left out with a warning for its line, and the card is imported with its other values. A column is not imported, with a note in the preview, when the board would have more than 20 fields, when another column already fills the same field, when a new field's header is empty or is the name of a field of another type, or when a new dropdown column has no values.

Only board owners and admins can import CSV files, so only they can add fields this way, as in board settings. Each field the import creates is in the audit log as `customField.create` with `via: "csv"`, and `import.csv` counts them in `newFields`.

Deleting a card, a column or a board keeps the fields and values in the trash, and restoring brings them back; a value whose field (or dropdown option) was deleted in the meantime is left out.
