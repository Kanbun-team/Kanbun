import { revalidatePath } from "next/cache";
import type { NextRequest } from "next/server";
import { auth } from "@/auth";
import { ActionError } from "@/lib/action-result";
import { prisma } from "@/lib/db-local";
import { getLocale } from "@/lib/get-locale";
import { t } from "@/lib/i18n";
import { getLimiter } from "@/lib/limiter";
import { can } from "@/lib/permissions";
import { publishBoard, publishBoardList } from "@/lib/realtime";
import { exportBoardSchema } from "@/lib/transfer/format";
import { FIELD_NAME_MAX, MAX_FIELDS_PER_BOARD, toFieldDefs, type FieldDef } from "@/lib/custom-fields";
import {
  JIRA_FIELD_ATTRS,
  JIRA_FIELD_NAMES,
  JIRA_KEY_FIELD,
  JiraFormatError,
  jiraFieldInfo,
  mapJiraProject,
  MAX_JIRA_ISSUES,
  parseJiraFile,
  type JiraFieldTarget,
} from "@/lib/transfer/jira";
import { audit } from "@/server/audit";
import { canManageBoard, loadBoardAccess } from "@/server/board-access";
import { IMPORT_TX, writeBoard } from "@/server/transfer/import";
import { fail, maxImportBytes, readTextLimited, sameOrigin, statusOf } from "@/server/transfer/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Jira import (docs/IMPORT_JIRA.md): POST /api/import/jira with the Jira XML
// or JSON file as the raw body.
//
//   ?preview=1     parse and map only; returns the counts, writes nothing
//   ?boardId=<id>  add to that existing board (owners and admins of it)
//                  instead of creating a new board (anyone but guests)
//   ?fields=<json> where issue type, epic, sprint, story points, components
//                  and fix versions go: {"sprint": "new" | "skip" | <field id>}.
//                  Kinds left out get what the preview suggested.
//
// The browser previews first and then sends the same file again to import:
// nothing about the preview is kept on the server. Both steps count towards
// a per-user rate limit, since each parses the whole file.

const RATE_LIMIT = 30;
const RATE_WINDOW_MS = 15 * 60 * 1000;

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return fail("forbidden", 403);
  const user = (await auth())?.user;
  if (!user?.id) return fail("unauthorized", 401);
  const preview = req.nextUrl.searchParams.get("preview") === "1";
  const boardId = req.nextUrl.searchParams.get("boardId") || null;

  if (boardId) {
    // Observers, guests' boards they only joined, and non-members are refused.
    try {
      const access = await loadBoardAccess(boardId, "edit");
      if (!canManageBoard(access)) return fail("forbidden", 403);
    } catch (err) {
      const code = err instanceof ActionError ? err.code : "unknown";
      return fail(code, statusOf(code));
    }
  } else if (!can.useInstance(user.role)) {
    // Guests can not create boards.
    return fail("forbidden", 403);
  }

  const limit = await getLimiter().hit(`import-jira:${user.id}`, RATE_LIMIT, RATE_WINDOW_MS);
  if (!limit.allowed) {
    return Response.json(
      { ok: false, error: "rateLimited" },
      { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000))) } }
    );
  }

  const max = maxImportBytes();
  const text = await readTextLimited(req, max);
  if (text === null) return fail("tooLarge", 413, { maxMb: Math.round(max / 1024 / 1024) });
  if (!text.trim()) return fail("empty", 400);

  let project;
  try {
    project = parseJiraFile(text);
  } catch (err) {
    if (err instanceof JiraFormatError) return fail(err.code, 400, { issues: err.issues, max: MAX_JIRA_ISSUES });
    throw err;
  }

  // People are matched by email, never created. Ambiguous emails (two
  // accounts) match nobody.
  const users = await prisma.user.findMany({
    where: { email: { not: null } },
    select: { id: true, username: true, email: true, role: true, deactivatedAt: true },
  });
  const byEmail = new Map<string, (typeof users)[number] | null>();
  for (const u of users) {
    const key = u.email!.trim().toLowerCase();
    byEmail.set(key, byEmail.has(key) ? null : u);
  }
  let boardMembers: Set<string> | null = null;
  let boardName: string | null = null;
  let boardFields: FieldDef[] = [];
  const existingColumns = new Set<string>();
  if (boardId) {
    const board = await prisma.board.findUnique({
      where: { id: boardId },
      select: {
        name: true,
        columns: { select: { name: true } },
        customFields: { orderBy: { position: "asc" }, select: { id: true, name: true, type: true, options: true } },
        members: { where: { role: { not: "observer" } }, select: { userId: true } },
      },
    });
    if (!board) return fail("notFound", 404);
    boardName = board.name;
    boardMembers = new Set(board.members.map((m) => m.userId));
    for (const c of board.columns) existingColumns.add(c.name.toLowerCase());
    boardFields = toFieldDefs(board.customFields);
  }

  // Custom fields for issue type, epic, sprint and so on: a suggestion per
  // kind (the board's field of the same name and a fitting type, else a new
  // field while there is room, else nothing), then the caller's choice.
  const fieldInfo = jiraFieldInfo(project);
  const takenNames = new Set(boardFields.map((f) => f.name.trim().toLowerCase()));
  const fieldRoom = Math.max(
    0,
    MAX_FIELDS_PER_BOARD - boardFields.length - (takenNames.has(JIRA_KEY_FIELD.toLowerCase()) ? 0 : 1)
  );
  takenNames.add(JIRA_KEY_FIELD.toLowerCase());
  let roomLeft = fieldRoom;
  const fieldPlan = fieldInfo.map((info) => {
    const base = JIRA_FIELD_NAMES[info.attr];
    let newName = base;
    for (let n = 1; takenNames.has(newName.toLowerCase()); n++) {
      newName = `${base} (Jira${n > 1 ? ` ${n}` : ""})`.slice(0, FIELD_NAME_MAX);
    }
    takenNames.add(newName.toLowerCase());
    const same = boardFields.find(
      (f) => f.name.trim().toLowerCase() === base.toLowerCase() && info.compatible.includes(f.type)
    );
    let suggestion: string = "skip";
    if (same) suggestion = same.id;
    else if (roomLeft > 0) {
      suggestion = "new";
      roomLeft -= 1;
    }
    return { ...info, newName, suggestion };
  });

  let chosen: Record<string, unknown> = {};
  const fieldsParam = req.nextUrl.searchParams.get("fields");
  if (fieldsParam) {
    try {
      const value: unknown = JSON.parse(fieldsParam);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object");
      chosen = value as Record<string, unknown>;
    } catch {
      return fail("invalidFieldMap", 400);
    }
    if (Object.keys(chosen).some((k) => !(JIRA_FIELD_ATTRS as readonly string[]).includes(k))) {
      return fail("invalidFieldMap", 400);
    }
  }
  const targets: JiraFieldTarget[] = [];
  const usedFields = new Set<string>();
  let newFields = 0;
  for (const plan of fieldPlan) {
    const choice = chosen[plan.attr] ?? plan.suggestion;
    if (choice === "skip") continue;
    if (choice === "new") {
      newFields += 1;
      targets.push({ attr: plan.attr, name: plan.newName, type: plan.type });
      continue;
    }
    const field = boardFields.find((f) => f.id === choice);
    if (!field || !plan.compatible.includes(field.type) || usedFields.has(field.id)) return fail("invalidFieldMap", 400);
    usedFields.add(field.id);
    targets.push({ attr: plan.attr, name: field.name, type: field.type });
  }
  if (newFields > fieldRoom) return fail("tooManyFields", 400, { max: MAX_FIELDS_PER_BOARD });

  const locale = await getLocale();
  const fill = (key: Parameters<typeof t>[0], values: Record<string, string>) =>
    t(key, locale).replace(/\{(\w+)\}/g, (m, k: string) => values[k] ?? m);
  const mapped = mapJiraProject(project, {
    text: {
      issueLine: (key) => fill("jiraCardIssue", { key }),
      reporterLine: (name) => fill("jiraCardReporter", { name }),
      assigneeLine: (name) => fill("jiraCardAssignee", { name }),
    },
    author: (email) => byEmail.get(email.trim().toLowerCase())?.username,
    assignable: (email) => {
      const u = byEmail.get(email.trim().toLowerCase());
      if (!u || u.deactivatedAt) return undefined;
      // Into a board: only its current members. A new board: anyone but
      // guests (who would otherwise be let onto the new board).
      if (boardMembers) return boardMembers.has(u.id) ? u.username : undefined;
      return can.isGuest(u.role) ? undefined : u.username;
    },
    fallbackName: t("jiraDefaultBoardName", locale),
    fields: targets,
  });
  const parsed = exportBoardSchema.safeParse(mapped.board);
  if (!parsed.success) {
    return fail("notJira", 400, {
      issues: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`),
    });
  }
  const board = parsed.data;

  if (preview) {
    const columns = board.columns.map((c) => ({
      name: c.name,
      cards: c.cards.length,
      exists: existingColumns.has(c.name.toLowerCase()),
    }));
    return Response.json({
      ok: true,
      preview: true,
      format: project.format,
      name: boardName ?? board.name,
      stats: {
        // New columns only: cards for a column the board has go there.
        columns: columns.filter((c) => !c.exists).length,
        cards: mapped.stats.cards,
        comments: mapped.stats.comments,
        checklistItems: mapped.stats.checklistItems,
        tags: mapped.stats.tags,
      },
      columns,
      fields: fieldPlan,
      boardFields: boardFields.map((f) => ({ id: f.id, name: f.name, type: f.type })),
      fieldRoom,
      unmatchedUsers: mapped.stats.unmatchedUsers,
    });
  }

  const originallyBy = (name: string, date: string) =>
    t("importOriginallyBy", locale).replace("{name}", name).replace("{date}", date);
  let result;
  try {
    result = await prisma.$transaction(
      (tx) => writeBoard(tx, board, { id: user.id, username: user.username }, { originallyBy, intoBoardId: boardId ?? undefined }),
      IMPORT_TX
    );
  } catch (err) {
    console.error("[import jira]", err);
    return fail("unknown", 500);
  }

  await audit({
    action: "import.jira",
    actor: { id: user.id, name: user.username },
    target: { type: "board", id: result.boardId, name: boardName ?? board.name },
    details: {
      format: project.format,
      into: !!boardId,
      cards: result.stats.cards,
      columns: result.stats.columns,
      comments: result.stats.comments,
      fields: targets.map((f) => ({ jira: f.attr, field: f.name, type: f.type })),
      unmatchedUsers: mapped.stats.unmatchedUsers.length,
    },
  });
  revalidatePath("/tasks");
  if (boardId) {
    revalidatePath(`/tasks/${boardId}`);
    publishBoard(boardId);
  } else publishBoardList();

  return Response.json({
    ok: true,
    format: project.format,
    board: { id: result.boardId, name: boardName ?? board.name },
    stats: {
      columns: result.stats.columns,
      cards: result.stats.cards,
      comments: result.stats.comments,
      checklistItems: result.stats.checklistItems,
      tags: result.stats.tags,
    },
    unmatchedUsers: mapped.stats.unmatchedUsers,
  });
}
