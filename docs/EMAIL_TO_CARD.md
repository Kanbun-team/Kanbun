# Email to card

A board can be given an email mailbox. Kanbun checks it every few minutes and turns every unread message into a card in a column you choose: the subject becomes the title, the text becomes the description, and attachments are kept. It is a quick way to let people outside the board (customers, a shared `support@` address, a form that sends email) put work on it.

Kanbun reads the mailbox over **IMAP**, the way a mail app does, so it works with any provider that offers IMAP (your own mail server, Fastmail, Gmail or Microsoft 365 with an app password, and so on). Email to card is off until a board owner sets it up.

## Setting it up

1. Create a mailbox (or an alias that delivers to its own folder) meant only for this board. Kanbun turns **every** unread message in the folder into a card, and marks it as read.
2. In Kanbun, open the board's **Settings** (board owners and admins only), section **Email to card**.
3. Fill in:
   - **IMAP server**, for example `imap.example.com`.
   - **Encryption**: **TLS** (usually port 993) or **STARTTLS** (usually port 143). There is no unencrypted option: the password never crosses the network in clear text.
   - **Port**, **Username** and **Password**. Many providers want an app password here, not the account password.
   - **Folder**, `INBOX` unless you leave the mail for Kanbun in another folder (for example one a server-side filter fills).
   - **Add cards to**: the column new cards go to.
4. Click **Save mailbox**. The mailbox starts switched **off**.
5. Click **Test connection**. Kanbun signs in, opens the folder and says how many unread messages are waiting, without changing anything.
6. Click **Turn on**. The first check runs within a minute; after that the mailbox is checked every two minutes.

Each board has at most one mailbox. **Turn off** stops checking it, **Delete** removes the settings (cards already made stay, and nothing on the mail server changes). To change the password, type a new one and save; leave the field empty to keep the stored one.

The settings show when the mailbox was last checked, the last successful check, and the last error, if any.

## What a card looks like

| Message | Card |
|---|---|
| Subject | Title, on one line, at most 200 characters. A message without a subject gets the title "(no subject)". |
| Sender | The first line of the description: **From:** name and address. |
| Text | The description, below the sender. If the message has a plain text part, that is used; an HTML-only message is converted to plain text first, so no markup, scripts, images or tracking pixels from the mail reach the card. The description is cut at 20,000 characters. |
| Attachments | Kept as card attachments, up to 20 per message, each within the instance's attachment size limit (`ATTACHMENT_MAX_MB`, default 10 MB). Files over the limit are not stored; their names are listed at the end of the description. Inline images (for example a pasted screenshot) count as attachments. |

The card has no creator and no assignee. Its history says "Created in *column* from an email sent by *sender*". Everything else works as for a card added by hand: the column's automation rules run, board watchers are notified, and webhooks and chat notifications see a new card.

Card text written by Kanbun itself ("From:", "(no subject)", "Attachments not kept") is in English.

## How messages are handled

- **Unread messages only.** Kanbun looks at messages without the `\Seen` flag in the folder, oldest first, up to 25 per check (the rest follow on the next check). Each one is marked as read once its card exists. Kanbun never sends mail: no replies, no bounces, no auto-responders. It also never moves or deletes messages.
- **Never two cards from one message.** Kanbun records every message it handled by its `Message-ID` header (or, for a message without one, a hash of the whole message) in the same database transaction that creates the card. If a check is interrupted after the card was made but before the message was marked as read, or the same message arrives twice, the next check marks it as read without making another card. These records are kept for 180 days.
- **Messages that can not become a card** (larger than 25 MB, or about 1.4 times `ATTACHMENT_MAX_MB` when that is higher, or not readable as email) are skipped: marked as read, recorded so they are not tried again, shown as the last error and written to the audit log. They do not count as a failed check.

## Failures

A check fails when Kanbun can not connect, the server refuses the sign-in, the folder does not exist, or the connection drops. Each failure is written to the admin audit log (`emailToCard.failure`, with the kind: `connection`, `auth`, `folder`, `password`) and shown in the settings. After a failure the next check waits longer (2, 4, 8 minutes and so on, at most an hour). After **10 failed checks in a row** the mailbox is switched off (`emailToCard.disable`, marked automatic); fix the settings, test, and turn it on again. A successful check resets the count.

If the target column is deleted, the mailbox switches off at once (there is nowhere to put cards); choose another column, save, and turn it on again. Changing `AUTH_SECRET` makes the stored password unreadable; checks then fail with "The password can not be read" until you enter it again.

## Security

- **The password is a credential.** It is stored encrypted (AES-256-GCM with a key derived from `AUTH_SECRET`, its own key separate from other secrets) and never shown again: the settings page only knows that one is set. It is not part of the audit log, the REST API or board exports, and it is masked in error messages.
- **Only board owners and admins** can see or change the settings, test the connection, or turn the mailbox on or off. Members, observers and guests can not. Email to card is not part of the REST API.
- **Same network rules as webhooks.** The IMAP server must be a public address: loopback, private, link-local (including cloud metadata at `169.254.169.254`), carrier-grade NAT and other reserved addresses are refused, for IPv4 and IPv6. The host name is resolved and checked right before each connection, and Kanbun connects to the address it checked (the TLS certificate is still verified against the host name). A mail server on your own network needs `WEBHOOK_ALLOW_PRIVATE=1`; see [API.md](API.md#allowed-addresses) for what that allows.
- **Encrypted connections only**, with the server certificate verified. STARTTLS is required when chosen: a server that does not offer it is a failed check, not a fallback to clear text. A mail server with a self-signed or private-CA certificate needs that CA added to Node.js, for example with `NODE_EXTRA_CA_CERTS=/path/to/ca.pem`; there is no switch to skip verification.
- **Mail content is untrusted.** Card text is rendered by Kanbun's safe Markdown renderer, which escapes all HTML; attachments are served the same way as uploaded files (only raster images inline, everything else as a download, sandboxed).
- Saving (`emailToCard.create`, `emailToCard.update`), testing (`emailToCard.test`), turning on and off (`emailToCard.enable`, `emailToCard.disable`) and deleting (`emailToCard.delete`) are in the audit log with the server, account, folder and column, never the password.
- Deleting a board and restoring it from the trash keeps its mailbox settings (with the encrypted password), restored switched off so mail that arrived meanwhile becomes cards only once someone turns it on.

Anyone who can send mail to the address can add cards to the board. Use an address that is not public, or filter on the mail server (for example only messages from your domain into the folder Kanbun reads).

## Several instances

The check runs as a background job. With several Kanbun instances (`REDIS_URL` set) only one instance runs it at a time, and each mailbox is claimed before it is checked, so a mailbox is never checked twice at once.

## Out of scope

- **An inbound address** (Kanbun receiving mail itself, or a webhook from a mail service such as Postmark, Mailgun or SES). Planned as a follow-up; IMAP works with any provider today.
- A helpdesk: replying from the card by email, threading replies into an existing card, or tracking the sender as a contact.
- OAuth2 sign-in for IMAP (Gmail and Microsoft 365 need an app password for now).
