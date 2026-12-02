# Calendar feeds (iCal)

Kanbun publishes read-only iCalendar feeds that Apple Calendar, Google Calendar, Outlook and any other app that subscribes to an `.ics` URL can show next to the rest of your week. A feed lists cards with a deadline; it updates on its own and never writes back to Kanbun.

There are two kinds:

- **Your personal feed** (**Settings**, section **Calendar feed**): the cards assigned to you that have a deadline, on every board you can open. Like My work, archived boards are left out.
- **A board's feed** (the **Calendar feed** button in the board header, for anyone on the board): every card with a deadline on that board.

Archived cards and cards in the trash are never listed. Each feed belongs to the person who created it and shows only what that person can open right now: leave a board (or be removed from it) and its cards drop out of your personal feed, and that board's feed stops answering.

## Subscribing

1. Click **Create feed address**. Kanbun shows the address twice:
   - **Address for calendar apps (webcal)**, `webcal://…/api/calendar/kcal_….ics`. **Open in calendar app** hands it to the calendar app on your device (Apple Calendar, Outlook for desktop).
   - **Web address (https)**, the same feed over `https://`. Paste this one into Google Calendar (**Other calendars**, **+**, **From URL**) or Outlook on the web (**Add calendar**, **Subscribe from web**).
2. Copy it right away: the address is shown only once, because Kanbun keeps only a hash of the token in it. If you lose it, create a new one with **New address**.

Calendar apps decide how often they fetch a subscribed calendar. The feed suggests once an hour (`REFRESH-INTERVAL`, `X-PUBLISHED-TTL`); Google Calendar can take several hours between fetches whatever the feed says.

## What a feed contains

One event per card:

- the card title as the event title;
- the deadline as an all-day event on that date. Deadlines in Kanbun are calendar dates, so the event is on the same day the board shows, in every time zone;
- the board and column in the notes, with a link back to the card (also as the event URL), and the card's tags as categories;
- a stable event id per card (`card-<id>@<your host>`), so moving or renaming a card updates the event instead of adding a new one.

A feed never contains card descriptions, comments, attachments, assignees or anyone's email address. It lists up to 2000 cards, the latest deadlines first. Events are marked as free time, so deadlines do not block your calendar.

## Keeping the address private

Anyone who has the address can read the feed, without an account, so treat it like a password. The token in it can read that one feed and nothing else: not the board, not the API, not any other feed.

- **New address** replaces the token: the old address stops working at once, and subscribed calendars need the new one.
- **Turn off** deletes the feed: the address stops working at once.
- An admin resetting your password turns off all of your feeds, and a deactivated account's feeds stop answering. Deleting a board deletes its feeds (restoring the board from the trash does not bring them back).

Creating, replacing and turning off a feed is recorded in the admin audit log (**Calendar feed created**, with `replaced` when it took the place of an earlier address, and **Calendar feed turned off**). The token never appears in the log.

## For operators

- Feeds are served at `/api/calendar/<token>.ics` with `Content-Type: text/calendar; charset=utf-8`, `Cache-Control: private, max-age=300` and an `ETag`, so a calendar app that sends `If-None-Match` gets `304 Not Modified` when nothing changed. The links in a feed use `NEXTAUTH_URL` (or `AUTH_URL`), so set it to the public address of your instance.
- An unknown or revoked token, a deactivated user and a board the user can no longer open all get the same plain `404`, so a feed URL never tells whether a board exists. A client address that asks for 30 feeds that do not exist within 15 minutes gets `429` (with `Retry-After`) until the window ends, and each feed answers at most 60 requests per 15 minutes. With `REDIS_URL` set these limits are shared by all instances.
- The path is not behind the sign-in redirect and never reads the session cookie.
- Feed tokens are managed in the app only, not through the REST API, like API tokens and webhook secrets.
- Out of scope: creating or changing cards from a calendar, and CalDAV.
