"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db-local";
import { requireUser } from "@/auth";
import { safeAction } from "@/server/safe-action";
import { ActionError } from "@/lib/action-result";
import { audit } from "@/server/audit";
import { getLocale } from "@/lib/get-locale";
import { canManageBoard, loadBoardAccess } from "@/server/board-access";
import { encryptChatUrl, sendChatTest } from "@/server/chat-notifications";
import { allowPrivateTargets, checkWebhookUrl } from "@/lib/webhooks";
import { CHAT_EVENTS, CHAT_PROVIDERS, MAX_CHAT_WEBHOOKS_PER_BOARD, chatUrlHint } from "@/lib/chat-notifications";

// Board chat notifications (Slack, Discord, Mattermost, Teams): only board owners
// and admins manage them. The webhook URL is write-only: it is encrypted on
// save and only its hint is ever shown or logged.

async function manageChatWebhook(id: string) {
  const target = await prisma.chatWebhook.findUnique({
    where: { id },
    select: { id: true, boardId: true, provider: true, name: true, urlHint: true },
  });
  if (!target) throw new ActionError("notFound");
  const access = await loadBoardAccess(target.boardId);
  if (!canManageBoard(access)) throw new ActionError("forbidden");
  return { target, access };
}

/** Checks a URL as typed and returns what is stored: the encrypted URL and its hint. */
function storedUrl(raw: string) {
  const check = checkWebhookUrl(raw, allowPrivateTargets());
  if (!check.ok) throw new ActionError("webhookUrl");
  const url = check.url.toString();
  return { urlEnc: encryptChatUrl(url), urlHint: chatUrlHint(check.url) };
}

const fields = {
  provider: z.enum(CHAT_PROVIDERS),
  name: z.string().trim().max(80),
  events: z.array(z.enum(CHAT_EVENTS)).min(1),
};

const createSchema = z.object({ boardId: z.string().min(1), url: z.string().trim().min(1).max(2000), ...fields });
const updateSchema = z.object({ chatWebhookId: z.string().min(1), url: z.string().trim().max(2000), ...fields });

const label = (t: { name: string; provider: string; urlHint: string }) => t.name || `${t.provider} ${t.urlHint}`;

export async function createChatWebhookAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    const data = createSchema.parse({
      boardId: formData.get("boardId"),
      url: formData.get("url"),
      provider: formData.get("provider"),
      name: formData.get("name") ?? "",
      events: formData.getAll("events"),
    });
    const access = await loadBoardAccess(data.boardId);
    if (!canManageBoard(access)) throw new ActionError("forbidden");
    const url = storedUrl(data.url);
    const count = await prisma.chatWebhook.count({ where: { boardId: data.boardId } });
    if (count >= MAX_CHAT_WEBHOOKS_PER_BOARD) throw new ActionError("limitReached");
    const events = [...new Set(data.events)];
    const target = await prisma.chatWebhook.create({
      data: {
        boardId: data.boardId,
        provider: data.provider,
        name: data.name,
        ...url,
        events: JSON.stringify(events),
        locale: await getLocale(),
        createdById: user.id,
      },
      select: { id: true, provider: true, name: true, urlHint: true },
    });
    await audit({
      action: "chatWebhook.create",
      actor: { id: user.id, name: user.username },
      target: { type: "chatWebhook", id: target.id, name: label(target) },
      details: { boardId: data.boardId, provider: data.provider, url: target.urlHint, events },
    });
    revalidatePath(`/tasks/${data.boardId}/settings`);
    return { id: target.id };
  });
}

/** Saves name, provider, events and, when a new one is typed, the URL. An empty URL keeps the old one. */
export async function updateChatWebhookAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    const data = updateSchema.parse({
      chatWebhookId: formData.get("chatWebhookId"),
      url: formData.get("url") ?? "",
      provider: formData.get("provider"),
      name: formData.get("name") ?? "",
      events: formData.getAll("events"),
    });
    const { target } = await manageChatWebhook(data.chatWebhookId);
    const url = data.url ? storedUrl(data.url) : null;
    const events = [...new Set(data.events)];
    const saved = await prisma.chatWebhook.update({
      where: { id: target.id },
      // A new URL is a new receiver: its failure count starts afresh.
      data: { provider: data.provider, name: data.name, events: JSON.stringify(events), ...(url ? { ...url, failureCount: 0 } : {}) },
      select: { provider: true, name: true, urlHint: true },
    });
    await audit({
      action: "chatWebhook.update",
      actor: { id: user.id, name: user.username },
      target: { type: "chatWebhook", id: target.id, name: label(saved) },
      details: { boardId: target.boardId, provider: data.provider, events, urlChanged: !!url, ...(url ? { url: url.urlHint } : {}) },
    });
    revalidatePath(`/tasks/${target.boardId}/settings`);
  });
}

export async function setChatWebhookActiveAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    const { target } = await manageChatWebhook(String(formData.get("chatWebhookId") ?? ""));
    const active = formData.get("active") === "true";
    // Switching back on starts the failure count afresh.
    await prisma.chatWebhook.update({ where: { id: target.id }, data: { active, ...(active ? { failureCount: 0 } : {}) } });
    await audit({
      action: "chatWebhook.update",
      actor: { id: user.id, name: user.username },
      target: { type: "chatWebhook", id: target.id, name: label(target) },
      details: { boardId: target.boardId, active },
    });
    revalidatePath(`/tasks/${target.boardId}/settings`);
  });
}

export async function deleteChatWebhookAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    const { target } = await manageChatWebhook(String(formData.get("chatWebhookId") ?? ""));
    await prisma.chatWebhook.delete({ where: { id: target.id } });
    await audit({
      action: "chatWebhook.delete",
      actor: { id: user.id, name: user.username },
      target: { type: "chatWebhook", id: target.id, name: label(target) },
      details: { boardId: target.boardId, provider: target.provider, url: target.urlHint },
    });
    revalidatePath(`/tasks/${target.boardId}/settings`);
  });
}

/** Posts a test message right away and reports the chat service's answer. */
export async function testChatWebhookAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    const { target } = await manageChatWebhook(String(formData.get("chatWebhookId") ?? ""));
    const result = await sendChatTest(target.id);
    await audit({
      action: "chatWebhook.test",
      actor: { id: user.id, name: user.username },
      target: { type: "chatWebhook", id: target.id, name: label(target) },
      details: { boardId: target.boardId, ok: result.ok, status: result.status },
    });
    revalidatePath(`/tasks/${target.boardId}/settings`);
    return { ok: result.ok, status: result.status, error: result.error };
  });
}
