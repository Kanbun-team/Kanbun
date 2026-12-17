# Roles: owners, members, observers and guests

Kanbun has two kinds of roles. An **instance role** says what someone can do on the whole instance; a **board role** says what they can do on one board.

| Instance role | Who | Sees |
| --- | --- | --- |
| **Admin** | Runs the instance | Every board, the admin pages (users, audit log, data) |
| **Member** | The team | The boards they are on; can create boards and categories, import |
| **Guest** | A client, freelancer or anyone outside the core team | Only the boards they were invited to, nothing else of the instance |

| Board role | Can |
| --- | --- |
| **Owner** | Everything a member can, plus deleting anyone's time entries, and board settings: name, members and their roles, tags, custom fields, templates, recurring cards, automations, webhooks, chat notifications, share link, auto-archive, CSV import, moving and deleting columns, copying the board (not guests), deleting the board |
| **Member** | Open the board, create, edit, duplicate, move, archive and delete cards, add columns, checklists, attachments, tags on cards, custom field values, blockers, saved filters, comments, the estimate, logging time and the timer (deleting their own time entries) |
| **Observer** | Open the board and its cards, comment (and delete their own comments), watch cards and the board, pin the board, subscribe to its calendar feed, export it. Nothing else |

Admins can do everything on every board, whether or not they are on it.

## Observers

An observer sees the board like everyone else, read only:

- drag and drop is off, there is no **Add card**, no column or card menu (except **Collapse**), and the keyboard shortcuts that change cards do nothing;
- the card panel shows the card's details read only (the same view a [share link](SHARING.md) shows, with attachment downloads) and the comments, where the observer can write;
- the command palette offers opening, watching and copying the link of a card, but no moves or edits;
- saved filters can be applied but not saved, renamed or deleted; archived cards can be read but not restored.

The UI only hides what the server refuses anyway: every server action and every REST API route checks the board role (`src/server/board-access.ts`), so an observer's API token gets `403 forbidden` for every write but comments, even with the write scope.

## Guests

A guest is an instance account that only ever sees the boards it is on. On a board a guest is a **member** or an **observer**, never an owner: owners manage members and settings, which would show a guest the rest of the instance. A guest:

- sees only their boards on the boards page, in the board switcher, in search and the command palette, in My work and in their calendar feeds;
- gets notifications only about boards they are on now (an old assignment or watch on a board they were removed from stays silent);
- sees only people who share a board with them: profile pages of anyone else answer `404`, and profiles show only activity on the guest's boards;
- can not create boards or categories, import, rearrange the boards page, restore a board from the trash, or open the admin pages;
- has the same limits through an API token.

Guests can still use everything a member or observer can on their boards, set up two-factor authentication, create API tokens and calendar feeds for themselves.

## Managing roles

- **Board roles:** board owners and admins change them in board settings, section **Members**: pick **Owner**, **Member** or **Observer** next to a person and click **Change** (guests are offered **Member** and **Observer** only). **Add** invites an existing account as a member or an observer.
- **Guests:** admins mark or unmark a guest in **Admin → Users** by changing the role to **Guest** or back to **Member**. A user who becomes a guest stops being owner on every board (they stay on as a member). **Create user** can create a guest directly and invite them to one board as a member or observer.

- **From the identity provider:** with [SCIM](SCIM.md) the IdP can set the instance role, guests included, and groups linked to a board in **Admin → Groups** decide who is on it and with which role. People added by hand are not affected.

Existing data keeps working: every board member from before this change is still a member, and unknown roles are read as member.

## Audit log

| Action | When |
| --- | --- |
| `user.role` | An admin, or the identity provider over SCIM, changes someone's instance role (including marking or unmarking a guest) |
| `board.memberAdd` | Someone who is not a guest is added to a board (with their board role) |
| `board.guestInvite` | A guest is added to a board (with their board role) |
| `board.memberRole` | A board role changes, including the owner rows a new guest loses |
| `board.memberRemove` | Someone is removed from a board |

Changes that follow from a SCIM group have `via: group` in the details ([SCIM.md](SCIM.md#audit-log)).

## Share links, calendar feeds, chat notifications

- **Share links** are turned on by board owners and admins only, so neither observers nor guests can share a board outside the instance.
- **Calendar feeds:** observers can subscribe to the board feed; a guest's personal feed only has cards on their own boards. Access is checked on every fetch.
- **Chat notifications** and **webhooks** are configured by board owners and admins only. A comment by an observer is posted like any other comment.

Out of scope: custom permission matrices.
