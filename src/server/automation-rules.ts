// Saving automation rules: shared by board settings (automation-actions.ts)
// and the REST API. Callers check that the user may manage the board and
// parse the input with automationRuleInputSchema first. Every write is
// recorded in the audit log.

import { prisma } from "@/lib/db-local";
import { ActionError } from "@/lib/action-result";
import { audit } from "@/server/audit";
import { MAX_RULES_PER_BOARD, type AutomationRuleData } from "@/lib/automations";

export interface RuleActor {
  id: string;
  /** The user name shown in the audit log. */
  name: string;
}

export interface MissingRuleRefs {
  columnIds: string[];
  tagIds: string[];
  userIds: string[];
}

/**
 * Columns, tags and people a rule names that are not on the board (people
 * must be active members). Null when everything is there.
 */
export async function missingRuleRefs(boardId: string, rule: AutomationRuleData): Promise<MissingRuleRefs | null> {
  const columnIds = new Set<string>();
  const tagIds = new Set<string>();
  const userIds = new Set<string>();
  if (rule.columnId) columnIds.add(rule.columnId);
  for (const a of rule.actions) {
    if (a.type === "moveToColumn") columnIds.add(a.columnId);
    if (a.type === "addTag" || a.type === "removeTag") tagIds.add(a.tagId);
    if (a.type === "assign") for (const id of a.userIds) userIds.add(id);
  }
  const [columns, tags, members] = await Promise.all([
    prisma.boardColumn.findMany({ where: { boardId, id: { in: [...columnIds] } }, select: { id: true } }),
    prisma.boardTag.findMany({ where: { boardId, id: { in: [...tagIds] } }, select: { id: true } }),
    prisma.boardMember.findMany({
      where: { boardId, userId: { in: [...userIds] }, user: { deactivatedAt: null } },
      select: { userId: true },
    }),
  ]);
  const found = new Set([...columns.map((c) => c.id), ...tags.map((t) => t.id), ...members.map((m) => m.userId)]);
  const missing = {
    columnIds: [...columnIds].filter((id) => !found.has(id)),
    tagIds: [...tagIds].filter((id) => !found.has(id)),
    userIds: [...userIds].filter((id) => !found.has(id)),
  };
  return missing.columnIds.length || missing.tagIds.length || missing.userIds.length ? missing : null;
}

/** Throws ActionError("invalid") when the rule names something not on the board. */
export async function checkRuleRefs(boardId: string, rule: AutomationRuleData): Promise<void> {
  if (await missingRuleRefs(boardId, rule)) throw new ActionError("invalid");
}

/** Creates a rule; throws ActionError("limitReached") at MAX_RULES_PER_BOARD. Returns its id. */
export async function createRule(
  boardId: string,
  data: AutomationRuleData,
  actor: RuleActor,
  extraDetails: Record<string, unknown> = {}
): Promise<string> {
  const count = await prisma.automationRule.count({ where: { boardId } });
  if (count >= MAX_RULES_PER_BOARD) throw new ActionError("limitReached");
  const rule = await prisma.automationRule.create({
    data: {
      boardId,
      name: data.name,
      trigger: data.trigger,
      columnId: data.columnId,
      actions: JSON.stringify(data.actions),
      enabled: data.enabled,
      createdById: actor.id,
    },
    select: { id: true },
  });
  await audit({
    action: "automation.create",
    actor,
    target: { type: "automation", id: rule.id, name: data.name },
    details: { boardId, trigger: data.trigger, actions: data.actions.map((a) => a.type), ...extraDetails },
  });
  return rule.id;
}

/** Replaces a rule's name, trigger, column, actions and enabled state. */
export async function updateRule(
  rule: { id: string; boardId: string },
  data: AutomationRuleData,
  actor: RuleActor,
  extraDetails: Record<string, unknown> = {}
): Promise<void> {
  await prisma.automationRule.update({
    where: { id: rule.id },
    data: {
      name: data.name,
      trigger: data.trigger,
      columnId: data.columnId,
      actions: JSON.stringify(data.actions),
      enabled: data.enabled,
    },
  });
  await audit({
    action: "automation.update",
    actor,
    target: { type: "automation", id: rule.id, name: data.name },
    details: {
      boardId: rule.boardId,
      trigger: data.trigger,
      actions: data.actions.map((a) => a.type),
      enabled: data.enabled,
      ...extraDetails,
    },
  });
}

export async function deleteRule(
  rule: { id: string; boardId: string; name: string },
  actor: RuleActor,
  extraDetails: Record<string, unknown> = {}
): Promise<void> {
  await prisma.automationRule.delete({ where: { id: rule.id } });
  await audit({
    action: "automation.delete",
    actor,
    target: { type: "automation", id: rule.id, name: rule.name },
    details: { boardId: rule.boardId, ...extraDetails },
  });
}
