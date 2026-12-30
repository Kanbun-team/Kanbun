// Chat notifications: board activity posted to a Slack, Discord, Mattermost
// or Microsoft Teams channel through an incoming webhook (for Teams, a
// Workflows "When a Teams webhook request is received" URL). Pure helpers: event names, the URL
// hint shown instead of the stored URL, and one message turned into each
// provider's JSON. The queue and the HTTP client live in
// src/server/chat-notifications.ts and src/server/outbound-http.ts.
//
// Everything a user typed (card titles, board, column and people's names,
// comments) is escaped for the provider's markup, and mentions are disarmed:
// a card called "@here" must not ping a whole channel.

export const CHAT_PROVIDERS = ["slack", "discord", "mattermost", "teams"] as const;
export type ChatProvider = (typeof CHAT_PROVIDERS)[number];

export const CHAT_EVENTS = ["card.created", "card.moved", "card.assigned", "comment.created", "card.due_soon"] as const;
export type ChatEvent = (typeof CHAT_EVENTS)[number];

/** Sent by the "Send test" button; not something a destination subscribes to. */
export const CHAT_TEST_EVENT = "ping";

export const MAX_CHAT_WEBHOOKS_PER_BOARD = 5;
/** Consecutive failed deliveries after which a destination is switched off. */
export const CHAT_FAILURE_LIMIT = 10;
/** Deliveries kept per destination for the "Recent deliveries" list. */
export const CHAT_HISTORY = 20;
/** Longest comment excerpt quoted in a message. */
export const CHAT_EXCERPT = 300;

export function isChatProvider(value: unknown): value is ChatProvider {
  return typeof value === "string" && (CHAT_PROVIDERS as readonly string[]).includes(value);
}

export function isChatEvent(value: unknown): value is ChatEvent {
  return typeof value === "string" && (CHAT_EVENTS as readonly string[]).includes(value);
}

/** Subscribed events stored as a JSON array; unknown names are dropped. */
export function parseChatEvents(raw: string | null | undefined): ChatEvent[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(value) ? value.filter(isChatEvent) : [];
  } catch {
    return [];
  }
}

/**
 * What the settings page shows instead of the webhook URL, which is a
 * credential: the host and the last four characters of the path, e.g.
 * `hooks.slack.com/…/x7Qa`.
 */
export function chatUrlHint(url: URL): string {
  const tail = (url.pathname + url.search).replace(/\/+$/, "").slice(-4);
  return tail ? `${url.host}/…${tail}` : url.host;
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

/** One notification, already in the destination's language. */
export interface ChatMessage {
  /** What happened, e.g. "Ada moved a card from To do to Done". */
  headline: string;
  /** The card and its link; null for the test message. */
  card: { title: string; url: string } | null;
  board: { name: string; url: string };
  /** The card's column. */
  column: string | null;
  /** A comment excerpt, quoted below the headline. */
  quote: string | null;
  /** Field names, translated. */
  labels: { board: string; column: string };
  /** For the message time stamp (Discord). */
  at: Date;
}

/** The name shown as the sender where the provider lets a webhook choose it. */
const SENDER = "Kanbun";

export function truncate(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : chars.slice(0, max - 1).join("") + "…";
}

/** A comment cut to CHAT_EXCERPT characters, with runs of blank lines folded. */
export function excerpt(body: string): string {
  return truncate(body.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim(), CHAT_EXCERPT);
}

// Slack mrkdwn: only &, < and > are special; a link is <url|text>, so a "|"
// in the text would end it early. "<!here>" style mentions need a literal
// "<", which escaping removes.
export function slackEscape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function slackLink(url: string, text: string): string {
  return `<${url}|${slackEscape(text).replace(/\|/g, "¦")}>`;
}

// Discord and Mattermost markdown: backslash-escape the characters that
// format, quote, link or make headings.
export function markdownEscape(text: string): string {
  return text.replace(/([\\*_~`|>#[\]()!-])/g, "\\$1");
}

// Mattermost turns @name, @channel, @all and @here into mentions anywhere in
// the text. A zero-width space after "@" keeps the text readable and inert.
export function disarmMentions(text: string): string {
  return text.replace(/@/g, "@​");
}

function quoteLines(text: string, escape: (s: string) => string): string {
  return text
    .split("\n")
    .map((line) => `> ${escape(line)}`)
    .join("\n");
}

export function slackPayload(m: ChatMessage): Record<string, unknown> {
  const head = m.card ? `${slackEscape(m.headline)}\n*${slackLink(m.card.url, truncate(m.card.title, 200))}*` : slackEscape(m.headline);
  const blocks: Record<string, unknown>[] = [{ type: "section", text: { type: "mrkdwn", text: head } }];
  if (m.quote) blocks.push({ type: "section", text: { type: "mrkdwn", text: quoteLines(m.quote, slackEscape) } });
  const context = [`${slackEscape(m.labels.board)}: ${slackLink(m.board.url, m.board.name)}`];
  if (m.column) context.push(`${slackEscape(m.labels.column)}: ${slackEscape(m.column)}`);
  blocks.push({ type: "context", elements: context.map((text) => ({ type: "mrkdwn", text })) });
  return {
    // Shown in notifications and by clients without Block Kit.
    text: slackEscape(m.card ? `${m.headline}: ${truncate(m.card.title, 200)}` : m.headline),
    blocks,
    unfurl_links: false,
    unfurl_media: false,
  };
}

export function discordPayload(m: ChatMessage): Record<string, unknown> {
  const description = [markdownEscape(m.headline), m.quote ? quoteLines(m.quote, markdownEscape) : null]
    .filter(Boolean)
    .join("\n\n");
  const fields = [{ name: m.labels.board, value: truncate(`[${markdownEscape(m.board.name)}](${m.board.url})`, 1024), inline: true }];
  if (m.column) fields.push({ name: m.labels.column, value: truncate(markdownEscape(m.column), 1024), inline: true });
  return {
    username: SENDER,
    // No @everyone, @here, role or user pings, whatever the text says.
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: truncate(m.card ? m.card.title : SENDER, 256),
        ...(m.card ? { url: m.card.url } : { url: m.board.url }),
        description: truncate(description, 4096),
        fields,
        timestamp: m.at.toISOString(),
      },
    ],
  };
}

export function mattermostPayload(m: ChatMessage): Record<string, unknown> {
  const md = (s: string) => markdownEscape(disarmMentions(s));
  const fields = [{ short: true, title: disarmMentions(m.labels.board), value: `[${md(m.board.name)}](${m.board.url})` }];
  if (m.column) fields.push({ short: true, title: disarmMentions(m.labels.column), value: md(m.column) });
  const fallback = disarmMentions(m.card ? `${m.headline}: ${m.card.title}` : m.headline);
  return {
    username: SENDER,
    attachments: [
      {
        fallback,
        pretext: md(m.headline),
        ...(m.card ? { title: disarmMentions(truncate(m.card.title, 200)), title_link: m.card.url } : {}),
        ...(m.quote ? { text: quoteLines(m.quote, md) } : {}),
        fields,
      },
    ],
  };
}

// Microsoft Teams: the Workflows webhook trigger takes a message with
// Adaptive Card attachments and posts each card. Text the user typed goes in
// TextRuns, which Adaptive Cards never read as markdown, and a mention needs
// an explicit `msteams.entities` entry, which Kanbun never sends: so neither
// formatting nor "@" text can do anything. Version 1.2 (the one that brought
// RichTextBlock and TextRun links): some Teams clients drop newer cards that
// a Workflows webhook posts.
const run = (text: string, extra: Record<string, unknown> = {}) => ({ type: "TextRun", text, ...extra });
const openUrl = (url: string) => ({ type: "Action.OpenUrl", url });

export function teamsPayload(m: ChatMessage): Record<string, unknown> {
  const body: Record<string, unknown>[] = [{ type: "RichTextBlock", inlines: [run(m.headline)] }];
  if (m.card) {
    body.push({
      type: "RichTextBlock",
      spacing: "Small",
      inlines: [run(truncate(m.card.title, 200), { weight: "Bolder", size: "Medium", color: "Accent", selectAction: openUrl(m.card.url) })],
    });
  }
  if (m.quote) {
    // One block per line: a TextRun is plain text, so line breaks are made
    // with blocks rather than markdown.
    const lines = m.quote.split("\n");
    body.push({
      type: "Container",
      style: "emphasis",
      items: lines.map((line, i) => ({
        type: "RichTextBlock",
        spacing: i === 0 ? "Default" : line === "" || lines[i - 1] === "" ? "Small" : "None",
        inlines: [run(line || " ", { italic: true })],
      })),
    });
  }
  const context = [run(`${m.labels.board}: `, { isSubtle: true }), run(m.board.name, { isSubtle: true, selectAction: openUrl(m.board.url) })];
  if (m.column) context.push(run(` · ${m.labels.column}: ${m.column}`, { isSubtle: true }));
  body.push({ type: "RichTextBlock", spacing: "Medium", inlines: context.map((r) => ({ ...r, size: "Small" })) });
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.2",
          // Shown in notifications and by clients that can not draw the card.
          fallbackText: m.card ? `${m.headline}: ${truncate(m.card.title, 200)}` : m.headline,
          body,
          // The whole card opens the card (or, for the test, the board).
          selectAction: openUrl(m.card ? m.card.url : m.board.url),
          msteams: { width: "Full" },
        },
      },
    ],
  };
}

export function chatPayload(provider: ChatProvider, m: ChatMessage): Record<string, unknown> {
  if (provider === "slack") return slackPayload(m);
  if (provider === "discord") return discordPayload(m);
  if (provider === "teams") return teamsPayload(m);
  return mattermostPayload(m);
}
