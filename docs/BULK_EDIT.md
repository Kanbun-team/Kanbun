# Several cards at once

Select cards on the board, then change all of them in one step: move them to a column, assign or unassign someone, add or remove a tag, set the priority or the deadline, archive or delete them. One **Undo** in the toast takes the whole step back.

This is Phase 10 item 3 of the [roadmap](ROADMAP.md). It works on the board and in the list view, and the selection carries over when you switch between them.

## Selecting

- **Mouse:** hold Ctrl (Cmd on a Mac) or Shift and click a card. While any card is selected, a plain click selects or deselects a card instead of opening it.
- **Keyboard:** `x` selects or deselects the focused card (move between cards with `j`/`k`/`h`/`l` or the arrows). `Esc` clears the selection.
- **Card menu:** **Select** (or **Deselect**) is the second item of every card menu, on a phone too: open the menu, choose **Select**, then tap more cards.
- **Column menu:** **Select all cards** adds every card the column shows.
- **List view:** a checkbox at the start of every row. Shift and a checkbox selects (or deselects) every row from the last checkbox you used, in the order the list is sorted. The checkbox in the header selects all rows the list shows, or none. Ctrl, Cmd or Shift and a click on a title, `x` and `Esc` work as on the board.

A long press is not used: on a phone, holding a card picks it up to drag it, and two meanings for one gesture would get in each other's way. The card menu does the same in one more tap.

The selection is only what you see. A filter, a switch to swimlanes and a teammate's change keep the cards that are still on show and drop the others; going to the calendar view clears it. Up to 200 cards in one step.

Selected cards have an accent outline and a check mark, and a screen reader hears "Selected" before the card's title. The bar at the bottom of the screen says how many are selected (a live region) and has the actions; **Clear selection** (the X) ends it.

## The actions

| Action | What it does |
| --- | --- |
| **Move** | Puts the cards at the end of the column, in board order. The column's automation rules run on each card, as on a drag. |
| **Assignees** | **Assign** or **Unassign** one board member. Only active members can be assigned. Each newly assigned card notifies the person, like one card at a time. |
| **Tags** | **Add tag** or **Remove tag**, one of the board's tags. |
| **Priority** | Sets one priority on every card. |
| **Deadline** | Sets one date, or clears it. |
| **Archive** | Archives the cards, like **Archive** in the card menu. |
| **Delete** | Asks once ("Delete 3 cards"), then puts the cards in the trash. |

Cards that already show the change are left alone and do not count as changed. The toast says how many cards changed.

Every change is in each card's history, with you as the author, and sends the same webhooks (`card.moved`, `card.updated`, `card.archived`, `card.deleted`), chat posts and notifications as the same change made card by card.

## Undo

**Undo** in the toast works for 15 minutes and only for the person who made the change. It takes back:

- a move, assignees, tags, priority or deadline as far as the cards still show them, the same way as Undo for an automation rule. A card someone changed since keeps that newer change. Rules that a move set off are undone first.
- an archive, by bringing the cards back to their columns.
- a delete, by restoring the cards from the trash (cards already restored or emptied from the trash are skipped).

The undo is a sealed token kept by the browser for the toast, bound to your account and the board; nothing waits on the server. After 15 minutes, use the card history, the archive or the trash.

## Who can

Everyone who can edit the board, as for one card. Observers cannot select cards, and the server refuses the step for them. Not available offline: the board says so, as for archiving and deleting.
