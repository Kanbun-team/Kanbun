import { z } from "zod";
import type { ExportBoard, ExportCard } from "./format";
import { htmlToMarkdown, jiraTextToMarkdown } from "./jira-markup";
import { childElement, childElements, parseXml, textOf, XmlError, type XmlElement } from "./safe-xml";

// Jira import (docs/IMPORT_JIRA.md). Two steps, both pure and client-safe:
//
// 1. parseJiraFile() reads either export Jira offers and turns it into one
//    normalized list of issues, validated with zod:
//    - the XML ("RSS") export of the issue navigator, Cloud or Server;
//    - JSON from the REST API search (`{"issues": [...]}`, v2 wiki markup or
//      v3 Atlassian Document Format), or a plain array of issues.
//    The format is detected from the content.
// 2. mapJiraProject() turns the issues into a Kanbun board (the same shape as
//    a Kanbun export), so the existing importer writes it.
//
// Decisions:
// - Each status becomes a column, in the order statuses were first seen,
//   grouped by status category: "To do" statuses first, then "in progress",
//   then "done" statuses last (Kanbun's done column is the last one).
// - Subtasks whose parent is in the file become checklist items of the
//   parent (done when the subtask's status category is done), not cards.
// - People are matched by email only, through the resolvers the caller
//   passes; users are never created. Unmatched assignees and reporters are
//   named in the card description, unmatched comment authors in the comment.
// - The issue key goes into a "Jira key" text field and the description.

export const JIRA_KEY_FIELD = "Jira key";
export const MAX_JIRA_ISSUES = 10_000;

export type JiraStatusCategory = "new" | "indeterminate" | "done";

const personSchema = z.object({
  name: z.string().max(500),
  email: z.string().max(320).nullable(),
  /** Username, account id or key: only used to name comment authors in the XML export. */
  id: z.string().max(500).nullable(),
});
export type JiraPerson = z.infer<typeof personSchema>;

const jiraIssueSchema = z.object({
  key: z.string().min(1).max(100),
  summary: z.string().max(5000),
  description: z.string().max(200_000),
  status: z.string().max(200),
  statusCategory: z.enum(["new", "indeterminate", "done"]).nullable(),
  priority: z.string().max(100).nullable(),
  labels: z.array(z.string().max(500)).max(500),
  due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  created: z.string().nullable(),
  updated: z.string().nullable(),
  assignee: personSchema.nullable(),
  reporter: personSchema.nullable(),
  comments: z
    .array(z.object({ author: personSchema.nullable(), body: z.string().max(200_000), created: z.string().nullable() }))
    .max(5000),
  parentKey: z.string().max(100).nullable(),
  isSubtask: z.boolean(),
  /** Subtasks the parent lists (the JSON has their summary and status, the XML only the key). */
  subtasks: z
    .array(z.object({ key: z.string().max(100), summary: z.string().max(5000).nullable(), done: z.boolean().nullable() }))
    .max(1000),
  /** Keys of issues this one blocks. */
  blocks: z.array(z.string().max(100)).max(1000),
  url: z.string().max(2000).nullable(),
  project: z.string().max(500).nullable(),
});
export type JiraIssue = z.infer<typeof jiraIssueSchema>;

export interface JiraProject {
  format: "xml" | "json";
  name: string | null;
  issues: JiraIssue[];
}

export class JiraFormatError extends Error {
  constructor(
    public readonly code: "notJira" | "xmlDoctype" | "invalidXml" | "invalidJiraJson" | "tooManyIssues" | "noIssues",
    public readonly issues: string[] = []
  ) {
    super(`Jira import: ${code}${issues.length ? ` (${issues.join("; ")})` : ""}`);
    this.name = "JiraFormatError";
  }
}

// ---------------------------------------------------------------------------
// Shared helpers

const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max) : s);

/** Jira dates ("2026-11-03T10:00:00.000+0100", RFC 2822 in the XML) to ISO, or null. */
export function jiraDateTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const s = value.trim().replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** A due date to YYYY-MM-DD, keeping the calendar day as written (no time zone shift). */
export function jiraDay(value: string | null | undefined): string | null {
  if (!value) return null;
  const s = value.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})/.exec(s);
  if (m) {
    const month = MONTHS.indexOf(m[2].toLowerCase());
    if (month >= 0) return `${m[3]}-${String(month + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  }
  const iso = jiraDateTime(s);
  return iso ? iso.slice(0, 10) : null;
}

const isEmail = (s: string | null | undefined): s is string => !!s && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

function category(value: string | null | undefined): JiraStatusCategory | null {
  const v = (value ?? "").toLowerCase();
  if (v === "new" || v === "to do" || v === "undefined") return "new";
  if (v === "indeterminate" || v === "in progress") return "indeterminate";
  if (v === "done" || v === "complete") return "done";
  return null;
}

// ---------------------------------------------------------------------------
// XML export

function xmlPerson(el: XmlElement | undefined): JiraPerson | null {
  if (!el) return null;
  const id = el.attrs.accountid || el.attrs.username || el.attrs.key || null;
  if (id === "-1") return null;
  const name = textOf(el).trim();
  if (!name && !id) return null;
  if (/^unassigned$/i.test(name) && !id) return null;
  const email = el.attrs.email || (isEmail(el.attrs.username) ? el.attrs.username : null) || (isEmail(name) ? name : null);
  return { name: name || id || "", email: email ?? null, id };
}

function parseXmlExport(text: string): JiraProject {
  let root: XmlElement;
  try {
    root = parseXml(text);
  } catch (err) {
    if (err instanceof XmlError && err.code === "doctype") throw new JiraFormatError("xmlDoctype");
    if (err instanceof XmlError) throw new JiraFormatError("invalidXml", [err.message]);
    throw err;
  }
  const channel = root.name === "rss" ? childElement(root, "channel") : root.name === "channel" ? root : undefined;
  const items = childElements(channel, "item");
  if (!channel) throw new JiraFormatError("notJira", ["no <rss><channel>"]);
  if (items.length > MAX_JIRA_ISSUES) throw new JiraFormatError("tooManyIssues");

  // The XML names comment authors by username / account id only; resolve
  // them through the people seen as assignee or reporter.
  const people = new Map<string, JiraPerson>();
  for (const item of items) {
    for (const p of [xmlPerson(childElement(item, "assignee")), xmlPerson(childElement(item, "reporter"))]) {
      if (p?.id && !people.has(p.id)) people.set(p.id, p);
    }
  }

  let projectName: string | null = null;
  const issues: unknown[] = items.map((item) => {
    const text = (name: string) => textOf(childElement(item, name)).trim();
    const key = text("key");
    const title = text("title");
    const summary = text("summary") || title.replace(/^\[[^\]]+\]\s*/, "");
    const status = childElement(item, "status");
    const statusCategory = childElement(item, "statusCategory");
    const project = childElement(item, "project");
    projectName ??= textOf(project).trim() || null;
    const type = childElement(item, "type");
    const parent = text("parent");
    const blocks: string[] = [];
    for (const linkType of childElements(childElement(item, "issuelinks"), "issuelinktype")) {
      for (const outward of childElements(linkType, "outwardlinks")) {
        if ((outward.attrs.description ?? "").toLowerCase() !== "blocks") continue;
        for (const link of childElements(outward, "issuelink")) {
          const target = textOf(childElement(link, "issuekey")).trim();
          if (target) blocks.push(target);
        }
      }
    }
    return {
      key,
      summary,
      description: htmlToMarkdown(textOf(childElement(item, "description"))),
      status: textOf(status).trim() || "Open",
      statusCategory: category(statusCategory?.attrs.key),
      priority: text("priority") || null,
      labels: childElements(childElement(item, "labels"), "label").map((l) => textOf(l).trim()).filter(Boolean),
      due: jiraDay(text("due")),
      created: jiraDateTime(text("created")),
      updated: jiraDateTime(text("updated")),
      assignee: xmlPerson(childElement(item, "assignee")),
      reporter: xmlPerson(childElement(item, "reporter")),
      comments: childElements(childElement(item, "comments"), "comment").map((c) => {
        const id = c.attrs.author || null;
        const known = id ? people.get(id) : undefined;
        return {
          author: known ?? (id ? { name: id, email: isEmail(id) ? id : null, id } : null),
          body: htmlToMarkdown(textOf(c)),
          created: jiraDateTime(c.attrs.created),
        };
      }),
      parentKey: parent || null,
      isSubtask: !!parent || type?.attrs.subtask === "true",
      subtasks: childElements(childElement(item, "subtasks"), "subtask")
        .map((s) => ({ key: textOf(s).trim(), summary: null, done: null }))
        .filter((s) => s.key),
      blocks,
      // Only web links back to Jira (the renderer would drop others anyway).
      url: /^https?:\/\/[^\s()<>]+$/i.test(text("link")) ? text("link") : null,
      project: textOf(project).trim() || null,
    };
  });
  return { format: "xml", name: projectName, issues: validateIssues(issues) };
}

// ---------------------------------------------------------------------------
// JSON (REST API)

const jsonPerson = z
  .object({
    displayName: z.string().nullish(),
    emailAddress: z.string().nullish(),
    accountId: z.string().nullish(),
    name: z.string().nullish(),
    key: z.string().nullish(),
  })
  .loose()
  .nullish();

const jsonStatus = z
  .object({ name: z.string().nullish(), statusCategory: z.object({ key: z.string().nullish() }).loose().nullish() })
  .loose()
  .nullish();

const jsonIssueSchema = z
  .object({
    key: z.string().min(1),
    self: z.string().nullish(),
    fields: z
      .object({
        summary: z.string().nullish(),
        description: z.unknown().optional(),
        status: jsonStatus,
        priority: z.object({ name: z.string().nullish() }).loose().nullish(),
        labels: z.array(z.string()).nullish(),
        duedate: z.string().nullish(),
        created: z.string().nullish(),
        updated: z.string().nullish(),
        assignee: jsonPerson,
        reporter: jsonPerson,
        comment: z
          .object({
            comments: z
              .array(z.object({ author: jsonPerson, body: z.unknown().optional(), created: z.string().nullish() }).loose())
              .nullish(),
          })
          .loose()
          .nullish(),
        subtasks: z
          .array(
            z
              .object({
                key: z.string(),
                fields: z.object({ summary: z.string().nullish(), status: jsonStatus }).loose().nullish(),
              })
              .loose()
          )
          .nullish(),
        parent: z.object({ key: z.string() }).loose().nullish(),
        issuetype: z.object({ name: z.string().nullish(), subtask: z.boolean().nullish() }).loose().nullish(),
        project: z.object({ key: z.string().nullish(), name: z.string().nullish() }).loose().nullish(),
        issuelinks: z
          .array(
            z
              .object({
                type: z.object({ outward: z.string().nullish() }).loose().nullish(),
                outwardIssue: z.object({ key: z.string() }).loose().nullish(),
              })
              .loose()
          )
          .nullish(),
      })
      .loose(),
  })
  .loose();

function toPerson(p: z.infer<typeof jsonPerson>): JiraPerson | null {
  if (!p) return null;
  const id = p.accountId || p.name || p.key || null;
  const email = p.emailAddress || (isEmail(p.name) ? p.name : null);
  const name = p.displayName || p.name || email || id;
  if (!name) return null;
  return { name, email: email ?? null, id };
}

/** The browse URL of an issue, from its REST `self` link. */
function browseUrl(self: string | null | undefined, key: string): string | null {
  if (!self) return null;
  try {
    const url = new URL(self);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return `${url.origin}/browse/${encodeURIComponent(key)}`;
  } catch {
    return null;
  }
}

function parseJsonExport(raw: unknown): JiraProject {
  const list = Array.isArray(raw) ? raw : (raw as { issues?: unknown }).issues;
  if (!Array.isArray(list)) throw new JiraFormatError("notJira", ['expected {"issues": [...]} or an array of issues']);
  if (list.length > MAX_JIRA_ISSUES) throw new JiraFormatError("tooManyIssues");
  const parsed = z.array(jsonIssueSchema).safeParse(list);
  if (!parsed.success) {
    throw new JiraFormatError(
      "notJira",
      parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "file"}: ${i.message}`)
    );
  }
  let projectName: string | null = null;
  const issues = parsed.data.map((issue) => {
    const f = issue.fields;
    projectName ??= f.project?.name ?? null;
    return {
      key: issue.key,
      summary: f.summary ?? "",
      description: jiraTextToMarkdown(f.description),
      status: f.status?.name || "Open",
      statusCategory: category(f.status?.statusCategory?.key),
      priority: f.priority?.name || null,
      labels: (f.labels ?? []).filter(Boolean),
      due: jiraDay(f.duedate),
      created: jiraDateTime(f.created),
      updated: jiraDateTime(f.updated),
      assignee: toPerson(f.assignee),
      reporter: toPerson(f.reporter),
      comments: (f.comment?.comments ?? []).map((c) => ({
        author: toPerson(c.author),
        body: jiraTextToMarkdown(c.body),
        created: jiraDateTime(c.created),
      })),
      parentKey: f.parent?.key ?? null,
      isSubtask: !!f.issuetype?.subtask || !!f.parent?.key,
      subtasks: (f.subtasks ?? []).map((s) => ({
        key: s.key,
        summary: s.fields?.summary ?? null,
        done: s.fields?.status?.statusCategory?.key ? category(s.fields.status.statusCategory.key) === "done" : null,
      })),
      blocks: (f.issuelinks ?? [])
        .filter((l) => (l.type?.outward ?? "").toLowerCase() === "blocks" && l.outwardIssue?.key)
        .map((l) => l.outwardIssue!.key),
      url: browseUrl(issue.self, issue.key),
      project: f.project?.name ?? null,
    };
  });
  return { format: "json", name: projectName, issues: validateIssues(issues) };
}

function validateIssues(issues: unknown[]): JiraIssue[] {
  const parsed = z.array(jiraIssueSchema).safeParse(issues);
  if (!parsed.success) {
    throw new JiraFormatError(
      "notJira",
      parsed.error.issues.slice(0, 5).map((i) => `issue ${i.path.join(".")}: ${i.message}`)
    );
  }
  if (parsed.data.length === 0) throw new JiraFormatError("noIssues");
  return parsed.data;
}

/** "xml", "json" or null, from the first meaningful character. */
export function detectJiraFormat(text: string): "xml" | "json" | null {
  const head = text.replace(/^﻿/, "").trimStart();
  if (head.startsWith("<")) return "xml";
  if (head.startsWith("{") || head.startsWith("[")) return "json";
  return null;
}

/** True when a parsed JSON value looks like a Jira search response or issue list. */
export function looksLikeJiraJson(value: unknown): boolean {
  const list = Array.isArray(value) ? value : (value as { issues?: unknown } | null)?.issues;
  if (!Array.isArray(list) || list.length === 0) return false;
  const first = list[0] as { key?: unknown; fields?: unknown } | null;
  return typeof first?.key === "string" && typeof first.fields === "object" && first.fields !== null;
}

/** Parses a Jira XML or JSON export (detected from the content). Throws JiraFormatError. */
export function parseJiraFile(text: string): JiraProject {
  const format = detectJiraFormat(text);
  if (format === "xml") return parseXmlExport(text);
  if (format === "json") {
    let raw: unknown;
    try {
      raw = JSON.parse(text.replace(/^﻿/, ""));
    } catch {
      throw new JiraFormatError("invalidJiraJson");
    }
    return parseJsonExport(raw);
  }
  throw new JiraFormatError("notJira");
}

// ---------------------------------------------------------------------------
// Mapping onto a Kanbun board

/** Jira priority names (default schemes, Cloud and Server) to Kanbun priorities. */
export function jiraPriority(name: string | null | undefined): "low" | "normal" | "high" | "critical" {
  switch ((name ?? "").trim().toLowerCase()) {
    case "highest":
    case "blocker":
    case "critical":
      return "critical";
    case "high":
    case "major":
      return "high";
    case "low":
    case "lowest":
    case "minor":
    case "trivial":
      return "low";
    default:
      return "normal";
  }
}

export interface JiraMapText {
  /** Line naming the Jira issue, e.g. "Jira issue: {key}". */
  issueLine: (keyOrLink: string) => string;
  /** Line naming an unmatched reporter. */
  reporterLine: (name: string) => string;
  /** Line naming an unmatched assignee. */
  assigneeLine: (name: string) => string;
}

export interface JiraMapOptions {
  text: JiraMapText;
  /** Username of the user who may be assigned for this email (board member, or any member user for a new board). */
  assignable: (email: string) => string | undefined;
  /** Username of any user with this email, for authorship (reporter, comments). */
  author: (email: string) => string | undefined;
  /** Board name when the file names no project. */
  fallbackName?: string;
}

export interface JiraMapStats {
  columns: number;
  cards: number;
  comments: number;
  checklistItems: number;
  tags: number;
  /** People in the file with no matching Kanbun user ("Name <email>" or the name). */
  unmatchedUsers: string[];
}

const personLabel = (p: JiraPerson) => (p.email && p.email !== p.name ? `${p.name} <${p.email}>` : p.name);
const CATEGORY_RANK: Record<string, number> = { new: 0, indeterminate: 1, done: 2 };

/** Maps parsed Jira issues onto a Kanbun board (export shape). */
export function mapJiraProject(project: JiraProject, opts: JiraMapOptions): { board: ExportBoard; stats: JiraMapStats } {
  const unmatched = new Set<string>();
  const byKey = new Map(project.issues.map((i) => [i.key, i]));
  const isDone = (i: JiraIssue) => i.statusCategory === "done";

  // Subtasks with their parent in the file become checklist items.
  const childrenOf = new Map<string, JiraIssue[]>();
  for (const issue of project.issues) {
    if (issue.parentKey && issue.isSubtask && byKey.has(issue.parentKey)) {
      const list = childrenOf.get(issue.parentKey) ?? [];
      list.push(issue);
      childrenOf.set(issue.parentKey, list);
    }
  }
  const cardIssues = project.issues.filter((i) => !(i.parentKey && i.isSubtask && byKey.has(i.parentKey)));

  // Columns: statuses by category, then by first appearance.
  const statuses = new Map<string, { name: string; rank: number; first: number }>();
  cardIssues.forEach((issue, index) => {
    const key = issue.status.trim().toLowerCase() || "open";
    if (!statuses.has(key)) {
      statuses.set(key, {
        name: clip(issue.status.trim() || "Open", 80),
        rank: CATEGORY_RANK[issue.statusCategory ?? "indeterminate"],
        first: index,
      });
    } else {
      // A status seen as "done" anywhere is a done column.
      const s = statuses.get(key)!;
      s.rank = Math.max(s.rank, CATEGORY_RANK[issue.statusCategory ?? "indeterminate"]);
    }
  });
  const columnOrder = Array.from(statuses.entries()).sort((a, b) => a[1].rank - b[1].rank || a[1].first - b[1].first);
  const cardsByStatus = new Map<string, ExportCard[]>(columnOrder.map(([k]) => [k, []]));

  const tagNames = new Map<string, string>();
  const stats: JiraMapStats = { columns: columnOrder.length, cards: 0, comments: 0, checklistItems: 0, tags: 0, unmatchedUsers: [] };

  for (const issue of cardIssues) {
    const notes: string[] = [opts.text.issueLine(issue.url ? `[${issue.key}](${issue.url})` : issue.key)];

    const assignees: string[] = [];
    if (issue.assignee) {
      const username = issue.assignee.email ? opts.assignable(issue.assignee.email) : undefined;
      if (username) assignees.push(username);
      else {
        notes.push(opts.text.assigneeLine(personLabel(issue.assignee)));
        unmatched.add(personLabel(issue.assignee));
      }
    }
    let createdBy: string | null = null;
    if (issue.reporter) {
      createdBy = (issue.reporter.email && opts.author(issue.reporter.email)) || null;
      if (!createdBy) {
        notes.push(opts.text.reporterLine(personLabel(issue.reporter)));
        unmatched.add(personLabel(issue.reporter));
      }
    }

    const comments = issue.comments
      .filter((c) => c.body.trim())
      .map((c) => {
        const author = c.author?.email ? opts.author(c.author.email) : undefined;
        if (c.author && !author) unmatched.add(personLabel(c.author));
        const createdAt = c.created ?? issue.created ?? new Date(0).toISOString();
        return {
          author: author ?? null,
          authorName: author ? null : clip(c.author?.name || "Jira", 200),
          body: clip(c.body, 18_000),
          createdAt,
        };
      });

    // Checklist: subtasks in the file, then any listed subtask not in it.
    const checklist: { title: string; done: boolean }[] = [];
    const seen = new Set<string>();
    for (const child of childrenOf.get(issue.key) ?? []) {
      seen.add(child.key);
      checklist.push({ title: clip(`${child.key} ${child.summary}`.trim(), 500), done: isDone(child) });
    }
    for (const s of issue.subtasks) {
      if (seen.has(s.key)) continue;
      seen.add(s.key);
      const sub = byKey.get(s.key);
      checklist.push({
        title: clip(`${s.key} ${s.summary ?? sub?.summary ?? ""}`.trim(), 500),
        done: s.done ?? (sub ? isDone(sub) : false),
      });
    }

    const cardTags: string[] = [];
    for (const label of issue.labels) {
      const name = clip(label.trim(), 40);
      const key = name.toLowerCase();
      if (!name) continue;
      if (!tagNames.has(key)) tagNames.set(key, name);
      if (!cardTags.some((t) => t.toLowerCase() === key)) cardTags.push(tagNames.get(key)!);
    }

    const body = issue.description.trim();
    const description = clip([body, notes.join("\n\n")].filter(Boolean).join("\n\n---\n\n"), 20_000);
    const statusKey = issue.status.trim().toLowerCase() || "open";
    cardsByStatus.get(statusKey)!.push({
      id: issue.key,
      title: clip(issue.summary.trim() || issue.key, 200),
      description,
      priority: jiraPriority(issue.priority),
      deadline: issue.due,
      createdAt: issue.created ?? undefined,
      createdBy,
      tags: cardTags,
      assignees,
      checklist,
      comments,
      blocks: issue.blocks.filter((k) => byKey.has(k) && k !== issue.key),
      fields: { [JIRA_KEY_FIELD]: clip(issue.key, 500) },
    });
    stats.cards += 1;
    stats.comments += comments.length;
    stats.checklistItems += checklist.length;
  }

  stats.tags = tagNames.size;
  stats.unmatchedUsers = Array.from(unmatched).sort((a, b) => a.localeCompare(b));
  const board: ExportBoard = {
    name: clip((project.name ?? "").trim() || opts.fallbackName || "Jira import", 120),
    tags: [],
    fields: [{ name: JIRA_KEY_FIELD, type: "text" }],
    columns: columnOrder.map(([key, s]) => ({ name: s.name, cards: cardsByStatus.get(key) ?? [] })),
  };
  if (board.columns.length === 0) board.columns.push({ name: "Imported", cards: [] });
  return { board, stats };
}
