# Read-only share links

A board owner (or an admin) can turn on a secret link that shows the board, and each card on it, without an account: for a client, a stakeholder, or a TV on the office wall. The link never allows edits, comments, membership changes or access to anything else on the instance.

## Turning a link on

1. Open the board and click **Share link** in the board header. Only board owners and admins see it.
2. Pick when the link expires (**Never**, or after 7, 30 or 90 days) and click **Turn on link**.
3. Copy the link right away: it is shown only once, because Kanbun keeps only a hash of the token in it. **Open link** opens the share view in a new tab. If you lose the link, make a new one with **New link**.

The dialog then shows that the link is on, the start of its token (`ksh_…`), when it was made, when it expires and when it was last opened.

- **New link** replaces the token, with the same expiry counted from now: the old URL stops working at once. Use it to renew an expired link too.
- **Turn off** deletes the link: the URL stops working at once.

Deleting the board deletes its link; restoring the board from the trash does not bring it back.

## What people with the link see

The share view (`/share/ksh_…`) shows the board as it is right now, read only:

- the board name, description and columns, with each column's card count (and WIP limit);
- every card that is not archived, with its title, tags, cover color, priority, deadline, checklist progress, attachment count, a "Blocked" chip and the assignees' initials. Card faces look the same as on the board: neutral edges, with priority and cover color as pills in the tag row;
- the values of the [custom fields](CUSTOM_FIELDS.md#on-the-card-face) a board owner marked **Show on card**, as pills in the tag row like on the board. Other custom fields, their names and their values are never part of the share view;
- the [time pill](TIME_TRACKING.md#on-the-card-face): time spent against the estimate, as on the board. Who logged the time and their notes are never part of the share view;
- clicking a card opens its details, read only: column, priority, deadline, assignees, tags, the custom fields shown on cards, the description, the checklist (with due dates), the names and sizes of its attachments, and the titles of the cards on the board that block it.

It never shows comments, card history, usernames, email addresses, avatar images, archived cards or anything outside the board. People appear by their display name only ("Team member" when they have none). Attachments can not be downloaded through the link.

The view updates on its own about once a minute while it is open, so a TV keeps showing the current board. When the link is replaced, turned off or expires, the next update shows the "This link does not work" page.

## Keeping the link private

Anyone who has the URL can see the board, so share it like a password. The token can read that one board and nothing else: not other boards, not the API, not a calendar feed.

Turning a link on, replacing it and turning it off is recorded in the admin audit log (**Share link turned on**, **Share link replaced**, **Share link turned off**, with the expiry date). The token never appears in the log.

## For operators

- Share pages are not behind the sign-in redirect and do not need a session. They are sent with `X-Robots-Tag: noindex, nofollow`, a `robots` meta tag with the same values, `Referrer-Policy: no-referrer` (so the token is not passed on to sites linked from a description) and `Cache-Control: private, no-store`, and the service worker never stores them.
- The links use `NEXTAUTH_URL` (or `AUTH_URL`), so set it to the public address of your instance.
- An unknown, replaced, turned-off or expired token gets the same `404` page, so a share URL never tells whether a board exists. A client address that asks for 30 share links that do not exist within 15 minutes gets that same `404` for every share link, without a database lookup, until the window ends. With `REDIS_URL` set this limit is shared by all instances.
- Only the token's SHA-256 hash is stored (`BoardShareLink`), and it is compared in constant time.
- Share links are managed in the app only, not through the REST API, like API tokens, webhook secrets and calendar feeds.
- Out of scope: links that allow comments or edits, links to a single card only, and password-protected links.
