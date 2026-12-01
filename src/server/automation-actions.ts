"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db-local";
import { requireUser } from "@/auth";
import { safeAction } from "@/server/safe-action";
import { ActionError } from "@/lib/action-result";
import { audit } from "@/server/audit";
import { canManageBoard, loadBoardAccess } from "@/server/board-access";
import { publishBoard } from "@/lib/realtime";
import { emitBoardEvent } from "@/server/webhooks";
import { undoAutomationRun } from "@/server/automations";
import { automationRuleInputSchema, type AutomationRuleInput } from "@/lib/automations";
import { checkRuleRefs, createRule, deleteRule, updateRule } from "@/server/automation-rules";

// Board automation rules: board owners and admins manage them in board
// settings, and through the REST API; both save through
// src/server/automation-rules.ts. Undoing a rule's changes is open to every
// board member, like editing the card by hand.

async function manageRule(ruleId: string) {
  const rule = await prisma.automationRule.findUnique({
    where: { id: z.string().min(1).parse(ruleId) },
    select: { id: true, boardId: true, name: true },
  });
  if (!rule) throw new ActionError("notFound");
  const access = await loadBoardAccess(rule.boardId);
  if (!canManageBoard(access)) throw new ActionError("forbidden");
  return rule;
}

function refresh(boardId: string) {
  revalidatePath(`/tasks/${boardId}/settings`);
}

export async function createAutomationRuleAction(boardId: string, input: AutomationRuleInput) {
  return safeAction(async () => {
    const user = await requireUser();
    const access = await loadBoardAccess(z.string().min(1).parse(boardId));
    if (!canManageBoard(access)) throw new ActionError("forbidden");
    const data = automationRuleInputSchema.parse(input);
    await checkRuleRefs(boardId, data);
    const id = await createRule(boardId, data, { id: user.id, name: user.username });
    refresh(boardId);
    return { id };
  });
}

export async function updateAutomationRuleAction(ruleId: string, input: AutomationRuleInput) {
  return safeAction(async () => {
    const user = await requireUser();
    const rule = await manageRule(ruleId);
    const data = automationRuleInputSchema.parse(input);
    await checkRuleRefs(rule.boardId, data);
    await updateRule(rule, data, { id: user.id, name: user.username });
    refresh(rule.boardId);
  });
}

export async function setAutomationRuleEnabledAction(ruleId: string, enabled: boolean) {
  return safeAction(async () => {
    const user = await requireUser();
    const rule = await manageRule(ruleId);
    const on = z.boolean().parse(enabled);
    await prisma.automationRule.update({ where: { id: rule.id }, data: { enabled: on } });
    await audit({
      action: "automation.update",
      actor: { id: user.id, name: user.username },
      target: { type: "automation", id: rule.id, name: rule.name },
      details: { boardId: rule.boardId, enabled: on },
    });
    refresh(rule.boardId);
  });
}

export async function deleteAutomationRuleAction(ruleId: string) {
  return safeAction(async () => {
    const user = await requireUser();
    const rule = await manageRule(ruleId);
    await deleteRule(rule, { id: user.id, name: user.username });
    refresh(rule.boardId);
  });
}

/** "Undo" on a rule's changes (the toast after a move, or the card history). */
export async function undoAutomationRunAction(runId: string) {
  return safeAction(async () => {
    const id = z.string().min(1).parse(runId);
    const run = await prisma.automationRun.findUnique({ where: { id }, select: { boardId: true, cardId: true } });
    if (!run) throw new ActionError("notFound");
    const card = await prisma.taskCard.findUnique({ where: { id: run.cardId }, select: { column: { select: { boardId: true } } } });
    if (!card) throw new ActionError("notFound");
    const access = await loadBoardAccess(card.column.boardId);
    const result = await undoAutomationRun(id, access.userId);
    if (!result?.undone) return { undone: false };
    const boardId = card.column.boardId;
    revalidatePath(`/tasks/${boardId}`);
    revalidatePath(`/tasks/${boardId}/cards/${run.cardId}`);
    publishBoard(boardId);
    if (result.move) {
      emitBoardEvent(boardId, "card.moved", {
        cardId: run.cardId,
        actorId: access.userId,
        extra: { from: result.move.from, to: result.move.to },
      });
    }
    if (result.fields.length) {
      emitBoardEvent(boardId, "card.updated", { cardId: run.cardId, actorId: access.userId, extra: { changes: result.fields } });
    }
    return { undone: true };
  });
}
