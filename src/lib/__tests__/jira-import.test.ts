import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { exportBoardSchema } from "@/lib/transfer/format";
import {
  detectJiraFormat,
  JIRA_KEY_FIELD,
  JiraFormatError,
  jiraDateTime,
  jiraDay,
  jiraPriority,
  looksLikeJiraJson,
  mapJiraProject,
  parseJiraFile,
  type JiraMapOptions,
} from "@/lib/transfer/jira";
import { adfToMarkdown, htmlToMarkdown, wikiToMarkdown } from "@/lib/transfer/jira-markup";
import { parseXml, XmlError } from "@/lib/transfer/safe-xml";

const XML = readFileSync(path.join(__dirname, "fixtures", "jira-export.xml"), "utf8");
const JSON_TEXT = readFileSync(path.join(__dirname, "fixtures", "jira-search.json"), "utf8");

// marta and admin have Kanbun accounts; "former" is deactivated (an author, never assignable).
const USERS: Record<string, string> = {
  "marta@example.com": "marta",
  "admin@example.com": "admin",
  "gone@example.com": "former",
};
const opts: JiraMapOptions = {
  text: {
    issueLine: (k) => `Jira issue: ${k}`,
    reporterLine: (n) => `Reporter in Jira: ${n}`,
    assigneeLine: (n) => `Assignee in Jira: ${n}`,
  },
  author: (email) => USERS[email.toLowerCase()],
  assignable: (email) => (email.toLowerCase() === "gone@example.com" ? undefined : USERS[email.toLowerCase()]),
};

function code(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    if (err instanceof JiraFormatError) return err.code;
    throw err;
  }
  return undefined;
}

describe("safe XML parser", () => {
  it("parses elements, attributes, entities and CDATA", () => {
    const root = parseXml(`<?xml version="1.0"?><a x="1 &amp; 2"><b>t&lt;&#233;&#x41;</b><c/><![CDATA[<raw>]]></a>`);
    expect(root.name).toBe("a");
    expect(root.attrs.x).toBe("1 & 2");
    expect(root.children[0]).toEqual({ name: "b", attrs: {}, children: ["t<éA"] });
    expect(root.children[2]).toBe("<raw>");
  });

  it("refuses a DOCTYPE, so no external entity or DTD expansion can happen", () => {
    const xxe = `<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><rss><channel><item><summary>&xxe;</summary></item></channel></rss>`;
    expect(() => parseXml(xxe)).toThrow(XmlError);
    expect(code(() => parseJiraFile(xxe))).toBe("xmlDoctype");
    const laughs = `<!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;">]><lolz>&lol2;</lolz>`;
    expect(code(() => parseJiraFile(laughs))).toBe("xmlDoctype");
  });

  it("keeps unknown entities as text instead of resolving them", () => {
    expect(parseXml("<a>&xxe; &nbsp;</a>").children).toEqual(["&xxe; &nbsp;"]);
  });

  it("rejects malformed and too deeply nested documents", () => {
    expect(() => parseXml("<a><b></a>")).toThrow(XmlError);
    expect(() => parseXml("<a>")).toThrow(XmlError);
    expect(() => parseXml("<a>".repeat(100) + "</a>".repeat(100))).toThrow(/tooDeep/);
  });
});

describe("Jira markup", () => {
  it("converts wiki markup", () => {
    expect(
      wikiToMarkdown("h2. Plan\n* ship the *beta*\n** nested\n# first\nSee [notes|https://x.test] and {{code}}.\n{code:java}\nint *x* = 1;\n{code}\nbq. quoted")
    ).toBe(
      "## Plan\n- ship the **beta**\n  - nested\n1. first\nSee [notes](https://x.test) and `code`.\n```java\nint *x* = 1;\n```\n> quoted"
    );
    expect(wikiToMarkdown("||A||B||\n|1|2|")).toBe("| A | B |\n| --- | --- |\n| 1 | 2 |");
  });

  it("converts Atlassian Document Format", () => {
    const doc = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "Title" }] },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "a " },
            { type: "text", text: "link", marks: [{ type: "link", attrs: { href: "https://x.test" } }] },
            { type: "hardBreak" },
            { type: "mention", attrs: { text: "@Marta" } },
          ],
        },
        { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "one" }] }] }] },
      ],
    };
    expect(adfToMarkdown(doc)).toBe("### Title\n\na [link](https://x.test)\n@Marta\n\n- one");
  });

  it("converts the HTML of the XML export", () => {
    expect(htmlToMarkdown("<p>Hello <b>you</b> &amp; <a href=\"https://x.test\">them</a></p><ul><li>one</li><li>two</li></ul><pre>a &lt; b</pre>")).toBe(
      "Hello **you** & [them](https://x.test)\n\n- one\n- two\n\n```\na < b\n```"
    );
  });
});

describe("Jira dates and priorities", () => {
  it("reads both date styles and keeps the due day as written", () => {
    expect(jiraDateTime("2026-11-01T09:00:00.000+0100")).toBe("2026-11-01T08:00:00.000Z");
    expect(jiraDateTime("Mon, 2 Nov 2026 09:30:00 +0000")).toBe("2026-11-02T09:30:00.000Z");
    expect(jiraDay("Tue, 1 Dec 2026 00:00:00 +0100")).toBe("2026-12-01");
    expect(jiraDay("2026-12-24")).toBe("2026-12-24");
    expect(jiraDay("")).toBeNull();
  });

  it("maps the Jira priority names", () => {
    expect(["Highest", "High", "Medium", "Low", "Lowest", "Blocker", "Minor", "Custom"].map(jiraPriority)).toEqual([
      "critical",
      "high",
      "normal",
      "low",
      "low",
      "critical",
      "low",
      "normal",
    ]);
  });
});

describe("Jira XML export", () => {
  const project = parseJiraFile(XML);

  it("is detected and parsed", () => {
    expect(detectJiraFormat(XML)).toBe("xml");
    expect(project.format).toBe("xml");
    expect(project.name).toBe("Kanbun Pilot");
    expect(project.issues.map((i) => i.key)).toEqual(["KAN-1", "KAN-2", "KAN-3", "KAN-4", "KAN-5"]);
    const [ci] = project.issues;
    expect(ci.summary).toBe("Set up CI & deploys");
    expect(ci.statusCategory).toBe("done");
    expect(ci.assignee).toEqual({ name: "Marta Nowak", email: "marta@example.com", id: "marta@example.com" });
    expect(ci.reporter).toEqual({ name: "Ghost Person", email: null, id: "557058:ghost" });
    // The comment names its author by account id: resolved through the reporter.
    expect(ci.comments[0].author?.name).toBe("Ghost Person");
    expect(ci.comments[0].body).toBe("Pipeline is *green* now.");
    expect(ci.description).toBe(
      "Run the **tests** on every push. See [the CI server](https://ci.example.com).\n\n- lint\n- unit tests\n\n```\nnpm test && npm run build\n```"
    );
    expect(project.issues[1]).toMatchObject({ parentKey: "KAN-1", isSubtask: true, assignee: null });
    expect(project.issues[2]).toMatchObject({ due: "2026-12-01", blocks: ["KAN-5"], labels: ["design", "frontend"] });
  });

  it("maps onto a board: status columns, subtasks as checklist, people by email", () => {
    const { board, stats } = mapJiraProject(project, opts);
    expect(board.name).toBe("Kanbun Pilot");
    expect(board.columns.map((c) => [c.name, c.cards?.map((card) => card.id)])).toEqual([
      ["To Do", ["KAN-5"]],
      ["In Progress", ["KAN-3"]],
      ["Done", ["KAN-1"]],
    ]);
    expect(stats).toMatchObject({ columns: 3, cards: 3, comments: 2, checklistItems: 2, tags: 3 });
    expect(stats.unmatchedUsers).toEqual(["Ada Lovelace", "Ghost Person"]);

    const ci = board.columns[2].cards![0];
    expect(ci).toMatchObject({
      title: "Set up CI & deploys",
      priority: "critical",
      assignees: ["marta"],
      createdBy: null,
      createdAt: "2026-11-02T09:30:00.000Z",
      tags: ["infra"],
      checklist: [{ title: "KAN-2 Write the pipeline config", done: true }],
      fields: { [JIRA_KEY_FIELD]: "KAN-1" },
    });
    expect(ci.description).toContain("Jira issue: [KAN-1](https://jira.example.com/browse/KAN-1)");
    expect(ci.description).toContain("Reporter in Jira: Ghost Person");
    expect(ci.comments).toEqual([
      { author: null, authorName: "Ghost Person", body: "Pipeline is *green* now.", createdAt: "2026-11-02T10:00:00.000Z" },
      { author: "marta", authorName: null, body: "Thanks!", createdAt: "2026-11-02T11:15:00.000Z" },
    ]);

    const landing = board.columns[1].cards![0];
    expect(landing).toMatchObject({ priority: "low", deadline: "2026-12-01", createdBy: "marta", blocks: ["KAN-5"] });
    expect(landing.checklist).toEqual([{ title: "KAN-4 Pick the fonts", done: false }]);
    expect(landing.description).toContain("Assignee in Jira: Ada Lovelace");
    expect(exportBoardSchema.safeParse(board).success).toBe(true);
  });
});

describe("Jira JSON (REST API)", () => {
  const project = parseJiraFile(JSON_TEXT);

  it("is detected and parsed, v3 rich text and v2 wiki markup alike", () => {
    expect(detectJiraFormat(JSON_TEXT)).toBe("json");
    expect(looksLikeJiraJson(JSON.parse(JSON_TEXT))).toBe(true);
    expect(project.format).toBe("json");
    expect(project.name).toBe("Customer Portal");
    const [bug] = project.issues;
    expect(bug.description).toBe("Steps on **Safari 18**:\n\n1. Open the login page\n1. Sign in\n\n```text\nTypeError: undefined\n```");
    expect(bug.comments.map((c) => c.body)).toEqual(["I can reproduce it.", "Fixed in **build 42**."]);
    expect(bug.url).toBe("https://example.atlassian.net/browse/PRJ-10");
    expect(project.issues[2].description).toBe(
      "## Plan\n- ship the **beta**\n  - nested item\nSee [the notes](https://example.com/notes).\n```java\nint x = 1;\n```"
    );
  });

  it("accepts a plain array of issues too", () => {
    const issues = JSON.parse(JSON_TEXT).issues;
    expect(parseJiraFile(JSON.stringify(issues)).issues).toHaveLength(4);
  });

  it("maps onto a board", () => {
    const { board, stats } = mapJiraProject(project, opts);
    expect(board.columns.map((c) => [c.name, c.cards?.map((card) => card.id)])).toEqual([
      ["Selected for Development", ["PRJ-10"]],
      ["In Review", ["PRJ-13"]],
      ["Won't Do", ["PRJ-14"]],
    ]);
    expect(stats).toMatchObject({ cards: 3, comments: 2, checklistItems: 2, tags: 3 });
    expect(stats.unmatchedUsers).toEqual(["Outside Contractor <contractor@elsewhere.test>"]);

    const bug = board.columns[0].cards![0];
    expect(bug).toMatchObject({
      priority: "high",
      deadline: "2026-12-24",
      // Emails match ignoring case.
      assignees: ["marta"],
      createdBy: "admin",
      createdAt: "2026-11-01T08:00:00.000Z",
      tags: ["bug", "safari"],
      blocks: ["PRJ-13"],
      checklist: [
        { title: "PRJ-11 Reproduce", done: true },
        { title: "PRJ-12 Fix the cookie flag", done: false },
      ],
    });
    expect(bug.comments?.[1]).toMatchObject({ author: null, authorName: "Outside Contractor" });
    // "Release" and "release" are one tag.
    expect(board.columns[2].cards![0].tags).toEqual(["release"]);
    // A deactivated user still counts as the author, without a note.
    expect(board.columns[2].cards![0]).toMatchObject({ createdBy: "former", priority: "normal" });
    expect(board.columns[2].cards![0].description).not.toContain("Reporter in Jira");
  });
});

describe("Jira format errors", () => {
  it("reports what is wrong", () => {
    expect(code(() => parseJiraFile("hello"))).toBe("notJira");
    expect(code(() => parseJiraFile("{not json"))).toBe("invalidJiraJson");
    expect(code(() => parseJiraFile('{"hello": 1}'))).toBe("notJira");
    expect(code(() => parseJiraFile('{"issues": []}'))).toBe("noIssues");
    expect(code(() => parseJiraFile('{"issues": [{"fields": {}}]}'))).toBe("notJira");
    expect(code(() => parseJiraFile("<rss><channel></rss>"))).toBe("invalidXml");
    expect(code(() => parseJiraFile("<html><body/></html>"))).toBe("notJira");
    expect(looksLikeJiraJson({ format: "kanbun-export" })).toBe(false);
  });
});
