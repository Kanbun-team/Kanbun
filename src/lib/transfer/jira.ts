import { z } from "zod";
import { FIELD_NAME_MAX, FIELD_OPTION_MAX, FIELD_TEXT_MAX, MAX_FIELD_OPTIONS, type FieldType } from "@/lib/custom-fields";
import type { ExportBoard, ExportCard, ExportField } from "./format";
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
// - Issue type, epic, sprint, story points, components and fix versions go
//   into custom fields the caller chooses (jiraFieldInfo() describes them for
//   the preview, `fields` in the map options says where each one goes).
//   Epics stay cards of their own; an issue whose parent is an epic is not a
//   subtask but gets the epic in its Epic field.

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
  issueType: z.string().max(200).nullable(),
  components: z.array(z.string().max(500)).max(200),
  fixVersions: z.array(z.string().max(500)).max(200),
  /** The sprint the issue is in now: the active one, else the next, else the last closed one. */
  sprint: z.string().max(500).nullable(),
  /** Key of the issue's epic (Jira Cloud parent, or the Epic Link field). */
  epicKey: z.string().max(100).nullable(),
  /** The epic's summary, when the file has it. */
  epicName: z.string().max(5000).nullable(),
  storyPoints: z.number().finite().nullable(),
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

const ISSUE_KEY_RE = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
const SPRINT_NAME_RE = /^sprints?$/i;
const STORY_POINTS_RE = /^(story points?|story point estimate)$/i;
const EPIC_LINK_RE = /^epic link$/i;
const isEpicType = (type: string | null | undefined) => (type ?? "").trim().toLowerCase() === "epic";
const isSubtaskType = (type: string | null | undefined) => /^sub-?task$/i.test((type ?? "").trim());

/** Numbers as Jira writes them ("5", "2.5", 3) to a number, or null. */
function numberOf(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && /^\s*[+-]?(\d+(\.\d*)?|\.\d+)\s*$/.test(value)) return Number(value);
  return null;
}

interface SprintRef {
  name: string;
  state: string;
}

/**
 * The sprint an issue is in now, from all the sprints it has been in: the
 * active one, else the first future one, else the last one.
 */
function currentSprint(sprints: SprintRef[]): string | null {
  const named = sprints.filter((s) => s.name.trim());
  if (named.length === 0) return null;
  const pick =
    named.find((s) => s.state.toLowerCase() === "active") ??
    named.find((s) => s.state.toLowerCase() === "future") ??
    named[named.length - 1];
  return pick.name.trim();
}

/**
 * Sprints from a JSON custom field value: objects (`{name, state}`, Cloud and
 * newer Server) or the old Server strings
 * "com.atlassian.greenhopper.service.sprint.Sprint@1a2b[id=1,state=CLOSED,name=Sprint 1,...]".
 * Null when the value does not look like sprints at all.
 */
function sprintsOf(value: unknown): SprintRef[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const out: SprintRef[] = [];
  for (const v of value) {
    if (typeof v === "string" && v.includes("greenhopper.service.sprint.Sprint")) {
      const name = /[[,]name=([^,\]]*)/.exec(v)?.[1];
      if (!name) return null;
      out.push({ name, state: /[[,]state=([^,\]]*)/.exec(v)?.[1] ?? "" });
    } else if (v && typeof v === "object" && typeof (v as { name?: unknown }).name === "string" && "state" in v && "id" in v) {
      out.push({ name: (v as { name: string }).name, state: String((v as { state?: unknown }).state ?? "") });
    } else return null;
  }
  return out;
}

// ---------------------------------------------------------------------------
// XML export

interface XmlCustomField {
  key: string;
  name: string;
  values: { text: string; state: string }[];
}

function xmlCustomFields(item: XmlElement): XmlCustomField[] {
  return childElements(childElement(item, "customfields"), "customfield").map((cf) => ({
    key: cf.attrs.key ?? "",
    name: textOf(childElement(cf, "customfieldname")).trim(),
    values: childElements(childElement(cf, "customfieldvalues"), "customfieldvalue")
      .map((v) => ({ text: textOf(v).trim(), state: v.attrs.state ?? "" }))
      .filter((v) => v.text),
  }));
}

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
    const custom = xmlCustomFields(item);
    const customValues = (match: (cf: XmlCustomField) => boolean) => custom.find(match)?.values ?? [];
    const sprints = customValues((cf) => cf.key.endsWith(":gh-sprint") || SPRINT_NAME_RE.test(cf.name));
    const epicLink = customValues((cf) => cf.key.endsWith(":gh-epic-link") || EPIC_LINK_RE.test(cf.name))[0]?.text ?? "";
    const points = customValues((cf) => STORY_POINTS_RE.test(cf.name))[0]?.text;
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
      issueType: textOf(type).trim() || null,
      components: childElements(item, "component").map((c) => textOf(c).trim()).filter(Boolean),
      fixVersions: childElements(item, "fixVersion").map((c) => textOf(c).trim()).filter(Boolean),
      sprint: currentSprint(sprints.map((v) => ({ name: v.text, state: v.state }))),
      epicKey: ISSUE_KEY_RE.test(epicLink) ? epicLink : null,
      epicName: null,
      storyPoints: numberOf(points),
    };
  });
  return { format: "xml", name: projectName, issues: resolveEpics(validateIssues(issues)) };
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
        parent: z
          .object({
            key: z.string(),
            fields: z
              .object({
                summary: z.string().nullish(),
                issuetype: z
                  .object({ name: z.string().nullish(), subtask: z.boolean().nullish(), hierarchyLevel: z.number().nullish() })
                  .loose()
                  .nullish(),
              })
              .loose()
              .nullish(),
          })
          .loose()
          .nullish(),
        issuetype: z
          .object({ name: z.string().nullish(), subtask: z.boolean().nullish(), hierarchyLevel: z.number().nullish() })
          .loose()
          .nullish(),
        components: z.array(z.object({ name: z.string().nullish() }).loose()).nullish(),
        fixVersions: z.array(z.object({ name: z.string().nullish() }).loose()).nullish(),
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

/** The ids of the custom fields whose name (from `expand=names`) matches. */
function fieldIds(names: Record<string, string>, re: RegExp): string[] {
  return Object.entries(names)
    .filter(([id, name]) => id.startsWith("customfield_") && re.test(name.trim()))
    .map(([id]) => id);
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
  // Custom fields are known by name only with `expand=names`; sprints are
  // also recognized by the shape of their value.
  const rawNames = Array.isArray(raw) ? null : (raw as { names?: unknown }).names;
  const names: Record<string, string> = {};
  if (rawNames && typeof rawNames === "object") {
    for (const [id, name] of Object.entries(rawNames)) if (typeof name === "string") names[id] = name;
  }
  const sprintIds = fieldIds(names, SPRINT_NAME_RE);
  const pointIds = fieldIds(names, STORY_POINTS_RE);
  const epicLinkIds = fieldIds(names, EPIC_LINK_RE);

  let projectName: string | null = null;
  const issues = parsed.data.map((issue) => {
    const f = issue.fields;
    const custom = f as Record<string, unknown>;
    projectName ??= f.project?.name ?? null;

    let sprints: SprintRef[] | null = null;
    for (const id of sprintIds.length ? sprintIds : Object.keys(custom).filter((k) => k.startsWith("customfield_"))) {
      sprints = sprintsOf(custom[id]);
      if (sprints) break;
    }
    const storyPoints = pointIds.map((id) => numberOf(custom[id])).find((n) => n !== null) ?? null;
    const epicLink = epicLinkIds.map((id) => custom[id]).find((v): v is string => typeof v === "string" && ISSUE_KEY_RE.test(v));

    // In Jira Cloud an issue's parent is its epic, unless the issue is a
    // subtask. A parent of type Epic (or one level up) is always an epic.
    // An epic's own parent (an initiative, say) is not its epic.
    const parentType = f.parent?.fields?.issuetype;
    const ownLevel = f.issuetype?.hierarchyLevel;
    const parentIsEpic =
      !!f.parent &&
      f.issuetype?.subtask !== true &&
      !isEpicType(f.issuetype?.name) &&
      !(typeof ownLevel === "number" && ownLevel >= 1) &&
      (f.issuetype?.subtask === false ||
        isEpicType(parentType?.name) ||
        (typeof parentType?.hierarchyLevel === "number" && parentType.hierarchyLevel >= 1));
    const parentKey = f.parent && !parentIsEpic ? f.parent.key : null;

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
      parentKey,
      isSubtask: !!f.issuetype?.subtask || !!parentKey,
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
      issueType: f.issuetype?.name?.trim() || null,
      components: (f.components ?? []).map((c) => (c.name ?? "").trim()).filter(Boolean),
      fixVersions: (f.fixVersions ?? []).map((c) => (c.name ?? "").trim()).filter(Boolean),
      sprint: sprints ? currentSprint(sprints) : null,
      epicKey: parentIsEpic ? f.parent!.key : (epicLink ?? null),
      epicName: parentIsEpic ? (f.parent!.fields?.summary?.trim() || null) : null,
      storyPoints,
    };
  });
  return { format: "json", name: projectName, issues: resolveEpics(validateIssues(issues)) };
}

/**
 * Epics in the file: an issue whose parent is an Epic issue in the file is
 * not a subtask (the XML export can not tell), and an epic's name is its
 * summary when the issue's own data did not carry it.
 */
function resolveEpics(issues: JiraIssue[]): JiraIssue[] {
  const byKey = new Map(issues.map((i) => [i.key, i]));
  for (const issue of issues) {
    const parent = issue.parentKey ? byKey.get(issue.parentKey) : undefined;
    if (parent && isEpicType(parent.issueType) && !isSubtaskType(issue.issueType)) {
      issue.epicKey ??= parent.key;
      issue.parentKey = null;
      issue.isSubtask = false;
    }
    if (issue.epicKey && !issue.epicName) issue.epicName = byKey.get(issue.epicKey)?.summary.trim() || null;
  }
  return issues;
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

/** Jira data that can go into a custom field, in the order the preview lists them. */
export const JIRA_FIELD_ATTRS = ["issueType", "epic", "sprint", "storyPoints", "components", "fixVersions"] as const;
export type JiraFieldAttr = (typeof JIRA_FIELD_ATTRS)[number];

/** The name a new field gets (English, like "Jira key"; owners can rename it). */
export const JIRA_FIELD_NAMES: Record<JiraFieldAttr, string> = {
  issueType: "Issue type",
  epic: "Epic",
  sprint: "Sprint",
  storyPoints: "Story points",
  components: "Components",
  fixVersions: "Fix versions",
};

export interface JiraFieldInfo {
  attr: JiraFieldAttr;
  /** Cards (not subtasks turned into checklist items) with a value. */
  cards: number;
  /** Distinct values. */
  values: number;
  /** The type a new field gets: a dropdown when one value per card and at most 50 of them, else text. */
  type: FieldType;
  /** Types of existing fields the values can go into. */
  compatible: FieldType[];
}

/** Where one kind of Jira data goes: a field by name (new or existing on the board) and its type. */
export interface JiraFieldTarget {
  attr: JiraFieldAttr;
  name: string;
  type: FieldType;
}

export interface JiraMapOptions {
  text: JiraMapText;
  /** Custom fields to fill; Jira data not named here is left out. */
  fields?: JiraFieldTarget[];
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

/** Issues that become cards, and subtasks (checklist items) by parent key. */
function splitIssues(project: JiraProject) {
  const byKey = new Map(project.issues.map((i) => [i.key, i]));
  const childrenOf = new Map<string, JiraIssue[]>();
  for (const issue of project.issues) {
    if (issue.parentKey && issue.isSubtask && byKey.has(issue.parentKey)) {
      const list = childrenOf.get(issue.parentKey) ?? [];
      list.push(issue);
      childrenOf.set(issue.parentKey, list);
    }
  }
  const cardIssues = project.issues.filter((i) => !(i.parentKey && i.isSubtask && byKey.has(i.parentKey)));
  return { byKey, childrenOf, cardIssues };
}

/**
 * Names for the epics in the file: the summary, or the key when there is
 * none; with the key in front when two epics share a summary. Clipped to
 * fit a dropdown option.
 */
function epicLabels(issues: JiraIssue[]): Map<string, string> {
  const summaries = new Map<string, string>();
  for (const i of issues) if (i.epicKey && !summaries.has(i.epicKey)) summaries.set(i.epicKey, (i.epicName ?? "").trim());
  const count = new Map<string, number>();
  for (const s of summaries.values()) if (s) count.set(s.toLowerCase(), (count.get(s.toLowerCase()) ?? 0) + 1);
  const out = new Map<string, string>();
  for (const [key, summary] of summaries) {
    const label = !summary ? key : (count.get(summary.toLowerCase()) ?? 0) > 1 ? `${key} ${summary}` : summary;
    out.set(key, clip(label, FIELD_OPTION_MAX).trim());
  }
  return out;
}

/** An issue's values for one kind of data: names, a number (story points) or nothing. */
function attrValue(issue: JiraIssue, attr: JiraFieldAttr, epics: Map<string, string>): string[] | number | null {
  switch (attr) {
    case "issueType":
      return issue.issueType ? [issue.issueType] : null;
    case "epic":
      return issue.epicKey ? [epics.get(issue.epicKey) ?? issue.epicKey] : null;
    case "sprint":
      return issue.sprint ? [issue.sprint] : null;
    case "storyPoints":
      return issue.storyPoints;
    case "components":
      return issue.components.length ? issue.components : null;
    case "fixVersions":
      return issue.fixVersions.length ? issue.fixVersions : null;
  }
}

/** Distinct names, first spelling kept, compared ignoring case after clipping to an option. */
function distinctNames(values: string[]): string[] {
  const seen = new Map<string, string>();
  for (const v of values) {
    const name = clip(v.trim(), FIELD_OPTION_MAX).trim();
    if (name && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
  }
  return Array.from(seen.values());
}

/** What the file holds for each kind of Jira data that can go into a custom field (only kinds with values). */
export function jiraFieldInfo(project: JiraProject): JiraFieldInfo[] {
  const { cardIssues } = splitIssues(project);
  const epics = epicLabels(project.issues);
  const out: JiraFieldInfo[] = [];
  for (const attr of JIRA_FIELD_ATTRS) {
    let cards = 0;
    let multi = false;
    const names: string[] = [];
    const numbers = new Set<number>();
    for (const issue of cardIssues) {
      const v = attrValue(issue, attr, epics);
      if (v === null) continue;
      cards += 1;
      if (typeof v === "number") numbers.add(v);
      else {
        if (distinctNames(v).length > 1) multi = true;
        names.push(...v);
      }
    }
    if (cards === 0) continue;
    if (attr === "storyPoints") {
      out.push({ attr, cards, values: numbers.size, type: "number", compatible: ["number", "text"] });
      continue;
    }
    const values = distinctNames(names).length;
    const dropdown = !multi && values <= MAX_FIELD_OPTIONS;
    out.push({ attr, cards, values, type: dropdown ? "dropdown" : "text", compatible: multi ? ["text"] : ["dropdown", "text"] });
  }
  return out;
}

/** Maps parsed Jira issues onto a Kanbun board (export shape). */
export function mapJiraProject(project: JiraProject, opts: JiraMapOptions): { board: ExportBoard; stats: JiraMapStats } {
  const unmatched = new Set<string>();
  const { byKey, childrenOf, cardIssues } = splitIssues(project);
  const isDone = (i: JiraIssue) => i.statusCategory === "done";
  const epics = epicLabels(project.issues);
  const targets = (opts.fields ?? []).filter((f) => f.name.trim() && f.name.trim().toLowerCase() !== JIRA_KEY_FIELD.toLowerCase());
  /** A card's value for a target field, in the form the importer takes. */
  const targetValue = (issue: JiraIssue, target: JiraFieldTarget): string | number | null => {
    const v = attrValue(issue, target.attr, epics);
    if (v === null) return null;
    if (typeof v === "number") return target.type === "number" ? v : target.type === "text" ? String(v) : null;
    if (target.type === "dropdown") return distinctNames(v).length === 1 ? distinctNames(v)[0] : null;
    if (target.type === "text") return clip(distinctNames(v).join(", "), FIELD_TEXT_MAX);
    return null;
  };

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

  const cardFields = (issue: JiraIssue) => {
    const fields: Record<string, string | number> = { [JIRA_KEY_FIELD]: clip(issue.key, 500) };
    for (const target of targets) {
      const value = targetValue(issue, target);
      if (value !== null && value !== "") fields[clip(target.name.trim(), FIELD_NAME_MAX)] = value;
    }
    return fields;
  };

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
      fields: cardFields(issue),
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
    fields: [
      { name: JIRA_KEY_FIELD, type: "text" },
      ...targets.map((target): ExportField => {
        const options =
          target.type === "dropdown"
            ? distinctNames(
                cardIssues.flatMap((issue) => {
                  const v = targetValue(issue, target);
                  return typeof v === "string" ? [v] : [];
                })
              ).slice(0, MAX_FIELD_OPTIONS)
            : [];
        return { name: clip(target.name.trim(), FIELD_NAME_MAX), type: target.type, options };
      }),
    ],
    columns: columnOrder.map(([key, s]) => ({ name: s.name, cards: cardsByStatus.get(key) ?? [] })),
  };
  if (board.columns.length === 0) board.columns.push({ name: "Imported", cards: [] });
  return { board, stats };
}
