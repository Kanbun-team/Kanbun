// REST API: writing automation rules. Board owners and admins only, like
// board settings; the input is the same shape the GET returns. Saving goes
// through src/server/automation-rules.ts, which records the audit log.

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db-local";
import { ActionError } from "@/lib/action-result";
import {
  automationRuleInputSchema,
  MAX_RULES_PER_BOARD,
  parseActions,
  type AutomationRuleData,
} from "@/lib/automations";
import { createRule, deleteRule, missingRuleRefs, updateRule } from "@/server/automation-rules";
import { ApiError, notFound, type ApiContext } from "./http";
import { access, requireManage } from "./service";
import { automationJson } from "./serialize";

const auditActor = (ctx: ApiContext) => ({ id: ctx.user.id, name: ctx.user.username });
/** Marks API writes in the audit log details. */
const viaApi = (ctx: ApiContext) => ({ via: "api", tokenId: ctx.token.id });

async function checkRefs(boardId: string, data: AutomationRuleData): Promise<void> {
  const missing = await missingRuleRefs(boardId, data);
  if (missing) {
    throw new ApiError(
      422,
      "validation_failed",
      "The rule names columns, tags or people that are not on this board (people must be active members).",
      missing
    );
  }
}

/** Board settings list the rules. */
const refreshSettings = (boardId: string) => revalidatePath(`/tasks/${boardId}/settings`);

async function ruleJson(ruleId: string) {
  return automationJson(await prisma.automationRule.findUniqueOrThrow({ where: { id: ruleId } }));
}

export async function createAutomation(ctx: ApiContext, boardId: string, body: unknown) {
  requireManage(await access(ctx, boardId));
  const data = automationRuleInputSchema.parse(body);
  await checkRefs(boardId, data);
  let id: string;
  try {
    id = await createRule(boardId, data, auditActor(ctx), viaApi(ctx));
  } catch (err) {
    if (err instanceof ActionError && err.code === "limitReached") {
      throw new ApiError(409, "limit_reached", `A board can have at most ${MAX_RULES_PER_BOARD} automation rules.`);
    }
    throw err;
  }
  refreshSettings(boardId);
  return ruleJson(id);
}

async function manageRule(ctx: ApiContext, ruleId: string) {
  const rule = await prisma.automationRule.findUnique({ where: { id: ruleId } });
  if (!rule) throw notFound("Automation rule");
  requireManage(await access(ctx, rule.boardId));
  return rule;
}

/** Any subset of the fields; the result is checked as a whole rule. */
const patchSchema = z.object({
  name: z.unknown().optional(),
  trigger: z.unknown().optional(),
  columnId: z.unknown().optional(),
  actions: z.unknown().optional(),
  enabled: z.unknown().optional(),
});

/**
 * Changes some of a rule's fields. The rule after the change must be valid
 * as a whole: switching `trigger` usually needs new `actions` (and a
 * `columnId` for cardEntersColumn).
 */
export async function updateAutomation(ctx: ApiContext, ruleId: string, body: unknown) {
  const patch = patchSchema.parse(body);
  const rule = await manageRule(ctx, ruleId);
  const current = {
    name: rule.name,
    trigger: rule.trigger,
    columnId: rule.columnId,
    actions: parseActions(rule.actions),
    enabled: rule.enabled,
  };
  const merged = Object.fromEntries(
    Object.entries({ ...current, ...patch }).filter(([, v]) => v !== undefined)
  );
  const data = automationRuleInputSchema.parse(merged);
  await checkRefs(rule.boardId, data);
  await updateRule(rule, data, auditActor(ctx), viaApi(ctx));
  refreshSettings(rule.boardId);
  return ruleJson(rule.id);
}

export async function deleteAutomation(ctx: ApiContext, ruleId: string) {
  const rule = await manageRule(ctx, ruleId);
  await deleteRule(rule, auditActor(ctx), viaApi(ctx));
  refreshSettings(rule.boardId);
}
