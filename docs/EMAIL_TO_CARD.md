# Email to card

A board can be given an email mailbox. Kanbun checks it every few minutes and turns every unread message into a card in a column you choose: the subject becomes the title, the text becomes the description, and attachments are kept. It is a quick way to let people outside the board (customers, a shared `support@` address, a form that sends email) put work on it.

There are two ways to get mail onto a board, and a board can use either or both:

- **A mailbox (IMAP)**: Kanbun reads a mailbox you already have, the way a mail app does, so it works with any provider that offers IMAP (your own mail server, Fastmail, Gmail or Microsoft 365 with an app password, and so on). Described first below.
- **[An address per board](#an-address-per-board)**: a mail service or your mail server delivers the mail to Kanbun, so no board needs a mailbox of its own.

Email to card is off until a board owner sets it up.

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

## An address per board

Each board can have its own address, such as `card-k3m7…@in.example.com`. The instance receives mail for one domain through a mail service (Postmark, Mailgun, Amazon SES) or your own mail server, which posts every message to Kanbun over HTTPS. Kanbun does not listen for SMTP itself.

### Instance setup (once, by whoever runs Kanbun)

1. Pick a domain or subdomain only for this, for example `in.example.com`, and point its MX record at the mail service you use (their setup pages give the record).
2. Set two environment variables and restart Kanbun:

   | Variable | Value |
   |---|---|
   | `INBOUND_EMAIL_DOMAIN` | The domain, for example `in.example.com`. |
   | `INBOUND_EMAIL_SECRET` | A long random string, at least 24 characters, for example from `openssl rand -hex 32`. The service sends it with every message. |

   The feature stays off unless both are valid.
3. Tell the service to post incoming mail to Kanbun. Replace `SECRET` and `kanbun.example.com`; Kanbun must be reachable from the service over HTTPS.

**Postmark.** In the server's inbound stream, set the webhook to

```
https://kanbun:SECRET@kanbun.example.com/api/inbound/email/postmark
```

and set the inbound domain to `INBOUND_EMAIL_DOMAIN`.

**Mailgun.** Add a receiving route for `.*@in.example.com` with the action `forward(...)`. The URL has to end in `mailgun-mime`, which makes Mailgun send the whole message:

```
https://kanbun:SECRET@kanbun.example.com/api/inbound/email/mailgun-mime
```

Instead of the credentials in the URL you can set `INBOUND_EMAIL_MAILGUN_SIGNING_KEY` to the account's HTTP webhook signing key; Kanbun then accepts messages that carry Mailgun's signature.

**Amazon SES.** Verify the domain for receiving, then add a receipt rule with an **SNS** action (UTF-8 or Base64) and subscribe the SNS topic over HTTPS to

```
https://kanbun:SECRET@kanbun.example.com/api/inbound/email/ses
```

Kanbun confirms the subscription by itself (only at `sns.<region>.amazonaws.com` addresses). The SNS action carries messages up to 150 KB, and SES bounces larger ones; for bigger attachments use another service, or a Lambda that posts the raw message to the `raw` endpoint below. Messages SES marks as failing its virus scan are dropped.

**Your own mail server** (or a Cloudflare Email Worker). Post the raw message (RFC 5322) to the `raw` endpoint. Give the envelope recipient as `recipient`, so mail sent as Bcc or through an alias still finds its board. With Postfix, a pipe transport that runs this works:

```sh
curl --fail --silent --show-error \
  -H "Authorization: Bearer $INBOUND_EMAIL_SECRET" \
  -H "Content-Type: message/rfc822" \
  --data-binary @- \
  "https://kanbun.example.com/api/inbound/email/raw?recipient=$RECIPIENT"
```

Have the pipe return a temporary failure (exit 75) when `curl` fails, so the mail server tries again.

### For a board

In the board's **Settings**, section **Email address** (owners and admins; shown once the instance is set up), pick the column and click **Create address**. Copy the address and give it to whoever should send cards.

- **New address** replaces it; the old one stops working at once. Use this if the address leaks or collects spam.
- **Turn off** keeps the address but discards mail sent to it. **Delete** removes it.
- If the column is deleted, new cards go to the board's first column, so no mail is lost.
- Cards, history, attachments, column rules and notifications are the same as for a mailbox (below).
- A message addressed to several boards becomes a card on each (up to five). The same message delivered twice becomes one card.
- An address takes up to 100 messages an hour; further ones are answered "try again later".

### Answers to the service

| Status | Meaning |
|---|---|
| 200 | Taken: `{"created": 1, "duplicate": 0, "ignored": 0}`. Unknown, replaced and switched-off addresses count as `ignored`, so a probe learns nothing. |
| 401 | Missing or wrong secret. After 30 failures in 15 minutes a client address gets 429. |
| 403 (Postmark), 406 (Mailgun), 422 (others) | The message can not be read or is too large; the service should not try again. The limit is 25 MB (or about 1.4 times `ATTACHMENT_MAX_MB` when that is higher) for `raw`, and three times that for the other formats, whose encoding is larger. |
| 429, 500, 503 | Not taken; the service delivers it again later. |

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
- **Inbound addresses.** The endpoint takes mail only with the instance secret (compared in constant time) or Mailgun's signature. A board's address is a random 100-bit name; anyone who knows it can add cards, and nothing else. It is stored as it is, so owners and admins can read it again; the audit log has only its first characters (`inboundEmail.create`, `.rotate`, `.update`, `.enable`, `.disable`, `.delete`). Deleting a board and restoring it keeps the address.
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

- An SMTP server inside Kanbun: an inbound address needs a mail service or a mail server in front of it.
- A helpdesk: replying from the card by email, threading replies into an existing card, or tracking the sender as a contact.
- OAuth2 sign-in for IMAP (Gmail and Microsoft 365 need an app password for now).
