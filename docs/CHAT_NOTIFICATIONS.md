# Chat notifications (Slack, Discord, Mattermost, Microsoft Teams)

A board can post what happens on it to a chat channel: a new card, a card moved to another column, someone assigned, a new comment, a deadline coming up. Kanbun posts through the channel's **incoming webhook**, so there is no bot to install and nothing to run next to Kanbun. Chat notifications are off until a board owner adds one.

## Adding one

1. In Slack, Discord, Mattermost or Microsoft Teams, create an incoming webhook for the channel and copy its URL:
   - **Slack:** create an app with *Incoming Webhooks* turned on and add a webhook to the channel (`https://hooks.slack.com/services/…`).
   - **Discord:** channel settings, **Integrations**, **Webhooks**, **New Webhook**, **Copy Webhook URL** (`https://discord.com/api/webhooks/…`).
   - **Mattermost:** **Integrations**, **Incoming Webhooks**, **Add Incoming Webhook** (`https://<your server>/hooks/…`).
   - **Microsoft Teams:** in the channel, **…** (more options), **Workflows**, pick the template **Send webhook alerts to a channel**, choose the team and channel, then copy the URL the workflow shows (`https://….environment.api.powerplatform.com/powerautomate/automations/direct/workflows/…`, or `https://prod-….logic.azure.com/workflows/…` for older workflows). If the workflow asks who can trigger it, choose **Anyone**: Kanbun does not sign in to Microsoft, the secret in the URL is what protects it. The old Office 365 *Incoming Webhook* connector (`…webhook.office.com/…`) was retired by Microsoft and is not supported.
2. In Kanbun, open the board's **Settings** (board owners and admins only), section **Chat notifications**.
3. Pick the **Chat service**, optionally give it a **Label** (for example the channel name), paste the **Incoming webhook URL** and choose what to post. Click **Add chat notification**.
4. Click **Send test**. A short message appears in the channel and Kanbun shows the answer it got.

A board can have up to 5 chat notifications, for example one per channel.

Each one has **Send test**, **Edit** (service, label, events, and a new URL if you type one; leave the URL empty to keep the current one), **Turn off** / **Turn on** and **Delete**. **Recent deliveries** lists the last 20 messages with the result, HTTP status, time taken and attempts.

## What gets posted

| Event | Posted when | Message |
|---|---|---|
| Card created | A card is added (board, REST API, template, recurring card) | "Ada added a card" |
| Card moved | A card moves to another column (by hand, the API or an automation) | "Ada moved a card from To do to Done" |
| Card assigned | Someone is added to a card's assignees | "Ada assigned Ben to a card" |
| New comment | A comment is posted | "Ada commented on a card", with the first 300 characters quoted |
| Deadline approaching | A card that is not done is due today or tomorrow, once per deadline (the same check as the "deadline approaching" notification) | "A card is due 03 Dec 2026" |

Every message has the card title linked to the card, the board linked to the board, and the card's column. Reordering cards within a column, edits, deletes and archiving are not posted; use [webhooks](API.md#webhooks) for those.

Messages are written in the language of the person who added or last edited the chat notification (the language Kanbun was shown in at the time). Links use `NEXTAUTH_URL` (or `AUTH_URL`), so set it to your instance's public address.

Each service gets its own format:

- **Slack:** Block Kit (a section with the headline and the linked card title, a context line with board and column) and a plain `text` for notifications. Link previews are off.
- **Discord:** an embed with the card title as a link, the headline, and board and column fields. `allowed_mentions` is empty, so nothing in a card can ping `@everyone`, a role or a person.
- **Mattermost:** a message attachment (title link, pretext, board and column fields). `@` mentions in Kanbun text are made inert, so a card called "@channel" does not notify the channel.
- **Microsoft Teams:** an Adaptive Card (version 1.2, the newest that every Teams client shows when a workflow posts it) with the headline, the card title as a link, the comment in a shaded box, and a board and column line; clicking the card opens it in Kanbun. All Kanbun text is in plain text runs, which Teams never reads as markdown, and no mentions are sent, so a card called "@General" notifies no one. Teams shows the message as posted by the person who owns the workflow, through the Workflows app; workflows can not post to private channels as the Workflows bot.

Card titles, names and comments are escaped for each service's markup, so they can not add links, formatting or mentions.

## Security and delivery

- **The webhook URL is a password.** Anyone who has it can post to the channel. Kanbun stores it encrypted (AES-256-GCM with a key derived from `AUTH_SECRET`) and never shows it again after saving: the settings page shows only the host and the last four characters (`hooks.slack.com/…x7Qa`). It is not part of the audit log, the REST API or board exports. Changing `AUTH_SECRET` makes stored URLs unreadable; deliveries then fail with "The webhook URL can not be read" until you enter the URL again with **Edit**.
- **Same network rules as webhooks.** URLs must be `http` or `https` without a user name or password. Loopback, private, link-local (including cloud metadata at `169.254.169.254`), carrier-grade NAT and other reserved addresses are refused, for IPv4 and IPv6, and the host name is checked again every time it is resolved. A self-hosted Mattermost on your own network needs `WEBHOOK_ALLOW_PRIVATE=1`; see [API.md](API.md#allowed-addresses) for what that allows.
- **Never in the way.** A change is saved first; the message is stored as a pending delivery and posted in the background, so a slow or broken chat service never delays anyone, and a restart loses nothing (the `webhooks` background job sends what is left). Each message is tried up to 3 times (after 5 and 30 seconds) with a 10-second timeout; client errors other than `408` and `429` are not retried. Redirects are not followed.
- After 10 failed deliveries in a row the chat notification is switched off; the settings page shows the failures as they add up. Turn it back on once the webhook works again.
- Adding, editing (including turning on or off), testing and deleting a chat notification is recorded in the admin audit log (`chatWebhook.create`, `chatWebhook.update`, `chatWebhook.test`, `chatWebhook.delete`) with the service, events and URL hint.
- Deleting a board and restoring it from the trash keeps its chat notifications (with their encrypted URLs); their delivery history is not kept.

## Out of scope

A chat bot, slash commands, creating or changing cards from chat, threads per card, and workspace-wide destinations (each board has its own). For anything else, a [webhook](API.md#webhooks) with a small relay can post exactly what you need.
