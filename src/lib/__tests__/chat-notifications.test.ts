import { describe, expect, it } from "vitest";
import {
  CHAT_EXCERPT,
  chatPayload,
  chatUrlHint,
  disarmMentions,
  discordPayload,
  excerpt,
  isChatEvent,
  isChatProvider,
  markdownEscape,
  mattermostPayload,
  parseChatEvents,
  slackEscape,
  slackPayload,
  teamsPayload,
  truncate,
  type ChatMessage,
} from "@/lib/chat-notifications";
import { decryptFor, encryptFor, encryptSecret } from "@/lib/secret-box";

const message = (over: Partial<ChatMessage> = {}): ChatMessage => ({
  headline: "Ada moved a card from To do to Done",
  card: { title: "Fix <login> & *signup*", url: "https://k.example/tasks/b1/cards/c1" },
  board: { name: "Web | app", url: "https://k.example/tasks/b1" },
  column: "Done",
  quote: null,
  labels: { board: "Board", column: "Column" },
  at: new Date("2026-12-02T10:00:00Z"),
  ...over,
});

describe("events and providers", () => {
  it("knows its events and providers and drops unknown ones", () => {
    expect(isChatEvent("card.created")).toBe(true);
    expect(isChatEvent("card.deleted")).toBe(false);
    expect(isChatProvider("mattermost")).toBe(true);
    expect(isChatProvider("teams")).toBe(true);
    expect(isChatProvider("rocketchat")).toBe(false);
    expect(parseChatEvents('["card.moved","nope","card.due_soon"]')).toEqual(["card.moved", "card.due_soon"]);
    expect(parseChatEvents("not json")).toEqual([]);
    expect(parseChatEvents(null)).toEqual([]);
  });
});

describe("chatUrlHint", () => {
  it("shows the host and only the last four characters of the secret path", () => {
    expect(chatUrlHint(new URL("https://hooks.slack.com/services/T0/B0/abcdefghWXYZ"))).toBe("hooks.slack.com/…WXYZ");
    expect(chatUrlHint(new URL("https://discord.com/api/webhooks/123/tok_en9Q/"))).toBe("discord.com/…en9Q");
    expect(chatUrlHint(new URL("https://chat.example.com:8065/"))).toBe("chat.example.com:8065");
  });
});

describe("text helpers", () => {
  it("escapes Slack mrkdwn so mentions and links can not be injected", () => {
    expect(slackEscape("<!channel> & <https://evil|x>")).toBe("&lt;!channel&gt; &amp; &lt;https://evil|x&gt;");
  });

  it("escapes markdown and disarms Mattermost mentions", () => {
    expect(markdownEscape("**bold** [x](y) > q `c`")).toBe("\\*\\*bold\\*\\* \\[x\\]\\(y\\) \\> q \\`c\\`");
    expect(disarmMentions("ping @channel and @all")).toBe("ping @​channel and @​all");
  });

  it("truncates by characters and cuts long comments", () => {
    expect(truncate("abcdef", 4)).toBe("abc…");
    expect(truncate("😀😀😀", 3)).toBe("😀😀😀");
    expect(excerpt("a\r\n\r\n\r\n\r\nb")).toBe("a\n\nb");
    expect(Array.from(excerpt("x".repeat(1000)))).toHaveLength(CHAT_EXCERPT);
  });
});

describe("payloads", () => {
  it("Slack: Block Kit with a fallback text, the card link and board context", () => {
    const p = slackPayload(message()) as { text: string; blocks: { type: string; text?: { text: string }; elements?: { text: string }[] }[] };
    expect(p.text).toBe("Ada moved a card from To do to Done: Fix &lt;login&gt; &amp; *signup*");
    expect(p.blocks[0].text!.text).toBe(
      "Ada moved a card from To do to Done\n*<https://k.example/tasks/b1/cards/c1|Fix &lt;login&gt; &amp; *signup*>*"
    );
    expect(p.blocks[1].elements!.map((e) => e.text)).toEqual(["Board: <https://k.example/tasks/b1|Web ¦ app>", "Column: Done"]);
    expect(p).toMatchObject({ unfurl_links: false, unfurl_media: false });
  });

  it("Slack: quotes a comment line by line", () => {
    const p = slackPayload(message({ quote: "one\n<two>" })) as { blocks: { text?: { text: string } }[] };
    expect(p.blocks[1].text!.text).toBe("> one\n> &lt;two&gt;");
  });

  it("Discord: an embed with no pings allowed", () => {
    const p = discordPayload(message({ quote: "@everyone look" })) as {
      username: string;
      allowed_mentions: unknown;
      embeds: { title: string; url: string; description: string; fields: unknown[]; timestamp: string }[];
    };
    expect(p.username).toBe("Kanbun");
    expect(p.allowed_mentions).toEqual({ parse: [] });
    expect(p.embeds[0]).toMatchObject({
      title: "Fix <login> & *signup*",
      url: "https://k.example/tasks/b1/cards/c1",
      description: "Ada moved a card from To do to Done\n\n> @everyone look",
      timestamp: "2026-12-02T10:00:00.000Z",
    });
    expect(p.embeds[0].fields).toEqual([
      { name: "Board", value: "[Web \\| app](https://k.example/tasks/b1)", inline: true },
      { name: "Column", value: "Done", inline: true },
    ]);
    // A very long title stays inside Discord's limits.
    const long = discordPayload(message({ card: { title: "t".repeat(400), url: "https://k.example/c" } })) as { embeds: { title: string }[] };
    expect(Array.from(long.embeds[0].title)).toHaveLength(256);
  });

  it("Mattermost: a Slack-style attachment with mentions disarmed", () => {
    const p = mattermostPayload(message({ headline: "@all moved a card", quote: "cc @here" })) as {
      username: string;
      attachments: { fallback: string; pretext: string; title: string; title_link: string; text: string; fields: unknown[] }[];
    };
    const [a] = p.attachments;
    expect(p.username).toBe("Kanbun");
    expect(a.pretext).toBe("@​all moved a card");
    expect(a.text).toBe("> cc @​here");
    expect(a.fallback).not.toMatch(/@all|@here/);
    expect(a).toMatchObject({ title: "Fix <login> & *signup*", title_link: "https://k.example/tasks/b1/cards/c1" });
    expect(a.fields).toEqual([
      { short: true, title: "Board", value: "[Web \\| app](https://k.example/tasks/b1)" },
      { short: true, title: "Column", value: "Done" },
    ]);
  });

  it("Teams: an Adaptive Card for the Workflows webhook, user text only in plain TextRuns", () => {
    type Run = { type: string; text: string; selectAction?: { type: string; url: string } };
    type Block = { type: string; inlines?: Run[]; items?: Block[]; style?: string };
    const p = teamsPayload(message({ headline: "@General moved a card", quote: "**not bold**\n\n[x](https://evil)" })) as {
      type: string;
      attachments: { contentType: string; content: { type: string; version: string; fallbackText: string; body: Block[]; selectAction: unknown } }[];
    };
    expect(p.type).toBe("message");
    const [a] = p.attachments;
    expect(a.contentType).toBe("application/vnd.microsoft.card.adaptive");
    const card = a.content;
    expect(card).toMatchObject({ type: "AdaptiveCard", version: "1.2", selectAction: { type: "Action.OpenUrl", url: "https://k.example/tasks/b1/cards/c1" } });
    expect(card.fallbackText).toBe("@General moved a card: Fix <login> & *signup*");
    // Every piece of text is a TextRun (never markdown) and nothing is a mention.
    const runs = (blocks: Block[]): Run[] => blocks.flatMap((b) => [...(b.inlines ?? []), ...runs(b.items ?? [])]);
    const all = runs(card.body);
    expect(all.every((r) => r.type === "TextRun")).toBe(true);
    expect(JSON.stringify(card)).not.toContain("msteams\":{\"entities");
    expect(card.body.every((b) => b.type !== "TextBlock")).toBe(true);
    expect(all.map((r) => r.text)).toEqual([
      "@General moved a card",
      "Fix <login> & *signup*",
      "**not bold**",
      " ",
      "[x](https://evil)",
      "Board: ",
      "Web | app",
      " · Column: Done",
    ]);
    expect(all[1].selectAction).toEqual({ type: "Action.OpenUrl", url: "https://k.example/tasks/b1/cards/c1" });
    expect(all[6].selectAction).toEqual({ type: "Action.OpenUrl", url: "https://k.example/tasks/b1" });
    expect(card.body[2]).toMatchObject({ type: "Container", style: "emphasis" });
  });

  it("the test message has no card and links the board", () => {
    const m = message({ card: null, column: null, headline: "Kanbun is connected." });
    expect((chatPayload("slack", m) as { text: string }).text).toBe("Kanbun is connected.");
    expect((chatPayload("discord", m) as { embeds: { title: string; url: string }[] }).embeds[0]).toMatchObject({
      title: "Kanbun",
      url: "https://k.example/tasks/b1",
    });
    expect((chatPayload("mattermost", m) as { attachments: { title?: string; fields: unknown[] }[] }).attachments[0].title).toBeUndefined();
    const teams = (chatPayload("teams", m) as { attachments: { content: { body: unknown[]; selectAction: unknown; fallbackText: string } }[] })
      .attachments[0].content;
    expect(teams.body).toHaveLength(2);
    expect(teams).toMatchObject({ fallbackText: "Kanbun is connected.", selectAction: { url: "https://k.example/tasks/b1" } });
  });
});

describe("secret-box purposes", () => {
  it("keeps keys apart per purpose and stays compatible with TOTP secrets", () => {
    const secret = "test-secret";
    const sealed = encryptFor("chat-webhook-url-v1", "https://hooks.slack.com/services/x", secret);
    expect(decryptFor("chat-webhook-url-v1", sealed, secret)).toBe("https://hooks.slack.com/services/x");
    expect(decryptFor("totp-secret-v1", sealed, secret)).toBeNull();
    expect(decryptFor("chat-webhook-url-v1", sealed, "other-secret")).toBeNull();
    expect(decryptFor("totp-secret-v1", encryptSecret("JBSWY3DP", secret), secret)).toBe("JBSWY3DP");
  });
});
