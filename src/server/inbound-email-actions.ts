"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db-local";
import { requireUser } from "@/auth";
import { safeAction } from "@/server/safe-action";
import { ActionError } from "@/lib/action-result";
import { audit, type AuditAction } from "@/server/audit";
import { canManageBoard, loadBoardAccess } from "@/server/board-access";
import { generateInboundToken, inboundAddress, inboundConfig } from "@/lib/inbound-email";

// The board's inbound email address: only board owners and admins see and
// change it, like the IMAP mailbox. Not part of the REST API.

async function manage(formData: FormData) {
  const user = await requireUser();
  const boardId = String(formData.get("boardId") ?? "");
  if (!canManageBoard(await loadBoardAccess(boardId))) throw new ActionError("forbidden");
  const address = await prisma.boardInboundAddress.findUnique({
    where: { boardId },
    select: { id: true, token: true, columnId: true, enabled: true },
  });
  return { user, boardId, address };
}

type Managed = Awaited<ReturnType<typeof manage>>;

async function column(boardId: string, formData: FormData) {
  const id = String(formData.get("columnId") ?? "");
  const row = await prisma.boardColumn.findUnique({ where: { id }, select: { id: true, boardId: true, name: true } });
  if (!row || row.boardId !== boardId) throw new ActionError("invalid");
  return row;
}

async function record(
  action: AuditAction,
  { user, boardId }: Managed,
  address: { id: string; token: string },
  details: Record<string, unknown> = {}
) {
  const config = inboundConfig();
  await audit({
    action,
    actor: { id: user.id, name: user.username },
    target: {
      type: "inboundAddress",
      id: address.id,
      // The start of the address tells one from the next without repeating it.
      name: config ? inboundAddress(`${address.token.slice(0, 11)}…`, config.domain) : `${address.token.slice(0, 11)}…`,
    },
    details: { boardId, ...details },
  });
  revalidatePath(`/tasks/${boardId}/settings`);
}

/** Gives the board an address, or a new one in place of the old, which stops working at once. */
export async function issueInboundAddressAction(formData: FormData) {
  return safeAction(async () => {
    const managed = await manage(formData);
    const { user, boardId, address } = managed;
    if (!inboundConfig()) throw new ActionError("invalid");
    const token = generateInboundToken();
    if (address) {
      await prisma.boardInboundAddress.update({ where: { id: address.id }, data: { token, lastReceivedAt: null } });
      await record("inboundEmail.rotate", managed, { id: address.id, token });
      return;
    }
    const target = await column(boardId, formData);
    const created = await prisma.boardInboundAddress.create({
      data: { boardId, token, columnId: target.id, createdById: user.id },
      select: { id: true },
    });
    await record("inboundEmail.create", managed, { id: created.id, token }, { column: target.name });
  });
}

export async function setInboundColumnAction(formData: FormData) {
  return safeAction(async () => {
    const managed = await manage(formData);
    const { boardId, address } = managed;
    if (!address) throw new ActionError("notFound");
    const target = await column(boardId, formData);
    await prisma.boardInboundAddress.update({ where: { id: address.id }, data: { columnId: target.id } });
    await record("inboundEmail.update", managed, address, { column: target.name });
  });
}

/** While off, mail sent to the address is discarded. */
export async function setInboundEnabledAction(formData: FormData) {
  return safeAction(async () => {
    const managed = await manage(formData);
    const { address } = managed;
    if (!address) throw new ActionError("notFound");
    const enabled = formData.get("enabled") === "true";
    await prisma.boardInboundAddress.update({ where: { id: address.id }, data: { enabled } });
    await record(enabled ? "inboundEmail.enable" : "inboundEmail.disable", managed, address);
  });
}

export async function deleteInboundAddressAction(formData: FormData) {
  return safeAction(async () => {
    const managed = await manage(formData);
    const { address } = managed;
    if (!address) throw new ActionError("notFound");
    await prisma.boardInboundAddress.delete({ where: { id: address.id } });
    await record("inboundEmail.delete", managed, address);
  });
}
