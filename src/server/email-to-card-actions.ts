"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { prisma } from "@/lib/db-local";
import { requireUser } from "@/auth";
import { safeAction } from "@/server/safe-action";
import { ActionError } from "@/lib/action-result";
import { audit } from "@/server/audit";
import { canManageBoard, loadBoardAccess } from "@/server/board-access";
import { allowPrivateTargets } from "@/lib/webhooks";
import { DEFAULT_FOLDER, MAILBOX_SECURITY, checkMailHost } from "@/lib/email-to-card";
import { encryptMailboxPassword, testMailbox } from "@/server/email-to-card";
import { MAIL_OAUTH_PROVIDERS, mailOauthConfig } from "@/lib/mail-oauth";
import {
  MAIL_OAUTH_COOKIE,
  forgetMailToken,
  mailOauthAuthorizeUrl,
  newPendingMailOauth,
  sealPendingMailOauth,
} from "@/server/mail-oauth";
import { mailOauthCookieOptions, mailOauthRedirectUri } from "@/server/mail-oauth-connect";

// Email to card settings (one IMAP mailbox per board): only board owners and
// admins manage it, like chat notifications. The password is write-only: it
// is encrypted on save and never sent back to the browser or written to the
// audit log. A Google or Microsoft 365 mailbox has no password: the sign-in
// is started here and finished by the callback route
// (src/server/mail-oauth-connect.ts). Not part of the REST API.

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

async function boardColumn(boardId: string, columnId: string) {
  const column = await prisma.boardColumn.findUnique({ where: { id: columnId }, select: { boardId: true, name: true } });
  if (!column || column.boardId !== boardId) throw new ActionError("invalid");
  return column;
}

const oauthSchema = z.object({
  boardId: z.string().min(1),
  provider: z.enum(MAIL_OAUTH_PROVIDERS),
  username: z.string().trim().max(320).regex(/^[^\s@]+@[^\s@]+$/),
  folder: z.string().trim().max(200),
  columnId: z.string().min(1),
});

/**
 * Starts the sign-in at Google or Microsoft: keeps what was filled in, with
 * the state and PKCE verifier, in an encrypted cookie and returns the
 * provider's address for the browser to go to. Nothing is saved yet.
 */
export async function startMailboxOauthAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    const data = oauthSchema.parse({
      boardId: formData.get("boardId"),
      provider: formData.get("provider"),
      username: formData.get("username"),
      folder: formData.get("folder") ?? "",
      columnId: formData.get("columnId"),
    });
    await manageMailbox(data.boardId);
    await boardColumn(data.boardId, data.columnId);
    const config = mailOauthConfig(data.provider);
    if (!config) throw new ActionError("invalid");
    const pending = newPendingMailOauth({ ...data, folder: data.folder || DEFAULT_FOLDER, userId: user.id });
    (await cookies()).set(MAIL_OAUTH_COOKIE, sealPendingMailOauth(pending), mailOauthCookieOptions());
    return {
      url: mailOauthAuthorizeUrl(config, {
        redirectUri: mailOauthRedirectUri(),
        state: pending.state,
        verifier: pending.verifier,
        address: data.username,
      }),
    };
  });
}

/** Changes the folder and column of a signed-in mailbox; the account stays. */
export async function saveOauthMailboxAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    const boardId = String(formData.get("boardId") ?? "");
    await manageMailbox(boardId);
    const columnId = String(formData.get("columnId") ?? "");
    const folder = z.string().trim().max(200).parse(formData.get("folder") ?? "") || DEFAULT_FOLDER;
    const column = await boardColumn(boardId, columnId);
    const mailbox = await prisma.boardMailbox.findUnique({ where: { boardId } });
    if (!mailbox || mailbox.authType === "password") throw new ActionError("notFound");
    await prisma.boardMailbox.update({ where: { id: mailbox.id }, data: { folder, columnId } });
    await audit({
      action: "emailToCard.update",
      actor: { id: user.id, name: user.username },
      target: { type: "mailbox", id: mailbox.id, name: label(mailbox) },
      details: { boardId, signIn: mailbox.authType, username: mailbox.username, folder, column: column.name },
    });
    revalidatePath(`/tasks/${boardId}/settings`);
  });
}

/**
 * Creates or updates the board's mailbox with a password. An empty password
 * keeps the stored one (required the first time, and when the mailbox signed
 * in with OAuth2 before). A new mailbox starts switched off; changing the
 * server or account starts the failure count afresh.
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
    const column = await boardColumn(data.boardId, data.columnId);
    const existing = await prisma.boardMailbox.findUnique({
      where: { boardId: data.boardId },
      select: { id: true, host: true, port: true, username: true, security: true, authType: true },
    });
    if ((!existing || existing.authType !== "password") && !data.password) throw new ActionError("invalid");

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
        // A password replaces a sign-in at a provider, whose token is dropped.
        data: { ...fields, authType: "password", oauthTokenEnc: null, ...(account ? { failureCount: 0, lastError: null } : {}) },
      });
      forgetMailToken(existing.id);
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
    forgetMailToken(mailbox.id);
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
