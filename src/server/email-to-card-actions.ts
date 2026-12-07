"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db-local";
import { requireUser } from "@/auth";
import { safeAction } from "@/server/safe-action";
import { ActionError } from "@/lib/action-result";
import { audit } from "@/server/audit";
import { canManageBoard, loadBoardAccess } from "@/server/board-access";
import { allowPrivateTargets } from "@/lib/webhooks";
import { DEFAULT_FOLDER, MAILBOX_SECURITY, checkMailHost } from "@/lib/email-to-card";
import { encryptMailboxPassword, testMailbox } from "@/server/email-to-card";

// Email to card settings (one IMAP mailbox per board): only board owners and
// admins manage it, like chat notifications. The password is write-only: it
// is encrypted on save and never sent back to the browser or written to the
// audit log. Not part of the REST API.

async function manageMailbox(boardId: string) {
  const access = await loadBoardAccess(boardId);
  if (!canManageBoard(access)) throw new ActionError("forbidden");
  return access;
}

const schema = z.object({
  boardId: z.string().min(1),
  host: z.string().trim().min(1).max(253),
  port: z.coerce.number().int().min(1).max(65535),
  security: z.enum(MAILBOX_SECURITY),
  username: z.string().trim().min(1).max(320),
  password: z.string().max(1000),
  folder: z.string().trim().max(200),
  columnId: z.string().min(1),
});

const label = (m: { username: string; host: string }) => `${m.username}@${m.host}`;

/**
 * Creates or updates the board's mailbox. An empty password keeps the stored
 * one (required the first time). A new mailbox starts switched off; changing
 * the server or account starts the failure count afresh.
 */
export async function saveMailboxAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    const data = schema.parse({
      boardId: formData.get("boardId"),
      host: formData.get("host"),
      port: formData.get("port"),
      security: formData.get("security"),
      username: formData.get("username"),
      password: formData.get("password") ?? "",
      folder: formData.get("folder") ?? "",
      columnId: formData.get("columnId"),
    });
    await manageMailbox(data.boardId);
    const host = checkMailHost(data.host, allowPrivateTargets());
    if (!host.ok) throw new ActionError("mailboxHost");
    const column = await prisma.boardColumn.findUnique({ where: { id: data.columnId }, select: { boardId: true, name: true } });
    if (!column || column.boardId !== data.boardId) throw new ActionError("invalid");
    const existing = await prisma.boardMailbox.findUnique({
      where: { boardId: data.boardId },
      select: { id: true, host: true, port: true, username: true, security: true },
    });
    if (!existing && !data.password) throw new ActionError("invalid");

    const fields = {
      host: host.host,
      port: data.port,
      security: data.security,
      username: data.username,
      folder: data.folder || DEFAULT_FOLDER,
      columnId: data.columnId,
      ...(data.password ? { passwordEnc: encryptMailboxPassword(data.password) } : {}),
    };
    const details = {
      boardId: data.boardId,
      host: fields.host,
      port: fields.port,
      security: fields.security,
      username: fields.username,
      folder: fields.folder,
      column: column.name,
      passwordChanged: !!data.password,
    };
    if (!existing) {
      const created = await prisma.boardMailbox.create({
        data: { boardId: data.boardId, ...fields, passwordEnc: fields.passwordEnc!, enabled: false, createdById: user.id },
        select: { id: true },
      });
      await audit({
        action: "emailToCard.create",
        actor: { id: user.id, name: user.username },
        target: { type: "mailbox", id: created.id, name: label(fields) },
        details,
      });
    } else {
      const account =
        existing.host !== fields.host ||
        existing.port !== fields.port ||
        existing.username !== fields.username ||
        existing.security !== fields.security ||
        !!data.password;
      await prisma.boardMailbox.update({
        where: { id: existing.id },
        data: { ...fields, ...(account ? { failureCount: 0, lastError: null } : {}) },
      });
      await audit({
        action: "emailToCard.update",
        actor: { id: user.id, name: user.username },
        target: { type: "mailbox", id: existing.id, name: label(fields) },
        details,
      });
    }
    revalidatePath(`/tasks/${data.boardId}/settings`);
  });
}

async function loadMailbox(boardId: string) {
  const mailbox = await prisma.boardMailbox.findUnique({
    where: { boardId },
    select: { id: true, host: true, username: true, columnId: true },
  });
  if (!mailbox) throw new ActionError("notFound");
  return mailbox;
}

/** Switches polling on or off. Switching on starts the failure count afresh. */
export async function setMailboxEnabledAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    const boardId = String(formData.get("boardId") ?? "");
    await manageMailbox(boardId);
    const mailbox = await loadMailbox(boardId);
    const enabled = formData.get("enabled") === "true";
    if (enabled && !mailbox.columnId) throw new ActionError("invalid");
    await prisma.boardMailbox.update({
      where: { id: mailbox.id },
      // Checked on the next run of the job (within a minute).
      data: { enabled, ...(enabled ? { failureCount: 0, lastError: null, lastCheckedAt: null } : {}) },
    });
    await audit({
      action: enabled ? "emailToCard.enable" : "emailToCard.disable",
      actor: { id: user.id, name: user.username },
      target: { type: "mailbox", id: mailbox.id, name: label(mailbox) },
      details: { boardId },
    });
    revalidatePath(`/tasks/${boardId}/settings`);
  });
}

export async function deleteMailboxAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    const boardId = String(formData.get("boardId") ?? "");
    await manageMailbox(boardId);
    const mailbox = await loadMailbox(boardId);
    await prisma.boardMailbox.delete({ where: { id: mailbox.id } });
    await audit({
      action: "emailToCard.delete",
      actor: { id: user.id, name: user.username },
      target: { type: "mailbox", id: mailbox.id, name: label(mailbox) },
      details: { boardId },
    });
    revalidatePath(`/tasks/${boardId}/settings`);
  });
}

/** Signs in with the saved settings and reports how many unread messages wait. Changes nothing. */
export async function testMailboxAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    const boardId = String(formData.get("boardId") ?? "");
    await manageMailbox(boardId);
    const mailbox = await loadMailbox(boardId);
    const result = await testMailbox(mailbox.id);
    await audit({
      action: "emailToCard.test",
      actor: { id: user.id, name: user.username },
      target: { type: "mailbox", id: mailbox.id, name: label(mailbox) },
      details: { boardId, ok: result.ok, ...(result.ok ? { unseen: result.unseen } : { error: result.error }) },
    });
    return result;
  });
}
