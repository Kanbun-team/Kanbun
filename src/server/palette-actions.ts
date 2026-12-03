"use server";

import { z } from "zod";
import { prisma } from "@/lib/db-local";
import { ActionError, type ActionResult } from "@/lib/action-result";
import { loadBoardAccess } from "@/server/board-access";
import { safeAction } from "@/server/safe-action";

// What the command palette needs to offer card and board actions (move,
// assign, priority, deadline, tags, watch, trash, new card). The mutations
// themselves go through the regular card actions (tasks-actions.ts,
// watch-actions.ts).

export interface PaletteColumn {
  id: string;
  name: string;
}

export interface PaletteBoard {
  id: string;
  name: string;
  columns: PaletteColumn[];
  /** False for observers: no new cards, moves or edits from the palette. */
  canEdit: boolean;
}

export interface PaletteTag {
  id: string;
  name: string;
  color: string;
  /** On this card. */
  on: boolean;
}

export interface PalettePerson {
  id: string;
  username: string;
  displayName: string | null;
  avatarUrl: string | null;
  /** Assigned to this card. */
  on: boolean;
}

export interface PaletteCard {
  id: string;
  title: string;
  boardId: string;
  columnId: string;
  priority: string;
  /** The signed-in user, for "Assign to me". */
  meId: string;
  assignedToMe: boolean;
  /** Only board members can be assigned (an admin may not be one). */
  canAssignMe: boolean;
  /** Stored deadline (UTC midnight, ISO) or null. */
  deadline: string | null;
  /** The board's tags, in board order, marked when on the card. */
  tags: PaletteTag[];
  /**
   * Who can be assigned: active board members, plus anyone still assigned who
   * no longer is (so they can be removed).
   */
  people: PalettePerson[];
  watching: boolean;
  /** Archived cards get "Restore from archive" instead of the board actions. */
  archived: boolean;
  board: PaletteBoard;
}

const person = { select: { id: true, username: true, displayName: true, avatarUrl: true } } as const;

const idSchema = z.string().min(1).max(64);

async function boardWithColumns(boardId: string, canEdit: boolean): Promise<PaletteBoard> {
  const board = await prisma.board.findUnique({
    where: { id: boardId },
    select: { id: true, name: true, columns: { orderBy: { position: "asc" }, select: { id: true, name: true } } },
  });
  if (!board) throw new ActionError("notFound");
  return { ...board, canEdit };
}

export async function paletteBoardAction(boardId: string): Promise<ActionResult<PaletteBoard>> {
  return safeAction(async () => {
    const id = idSchema.parse(boardId);
    const access = await loadBoardAccess(id, "view");
    return boardWithColumns(id, access.canEdit);
  });
}

export async function paletteCardAction(cardId: string): Promise<ActionResult<PaletteCard>> {
  return safeAction(async () => {
    const id = idSchema.parse(cardId);
    const card = await prisma.taskCard.findUnique({
      where: { id },
      select: {
        id: true,
        title: true,
        columnId: true,
        priority: true,
        deadline: true,
        archivedAt: true,
        column: { select: { boardId: true } },
        tags: { select: { tagId: true } },
        assignees: { select: { user: person } },
      },
    });
    if (!card) throw new ActionError("notFound");
    const boardId = card.column.boardId;
    const access = await loadBoardAccess(boardId, "view");
    const [board, members, tags, watcher] = await Promise.all([
      boardWithColumns(boardId, access.canEdit),
      prisma.boardMember.findMany({
        where: { boardId, user: { deactivatedAt: null } },
        select: { user: person },
      }),
      prisma.boardTag.findMany({
        where: { boardId },
        orderBy: { position: "asc" },
        select: { id: true, name: true, color: true },
      }),
      prisma.cardWatcher.findUnique({
        where: { cardId_userId: { cardId: id, userId: access.userId } },
        select: { userId: true },
      }),
    ]);
    const assigned = new Set(card.assignees.map((a) => a.user.id));
    const tagged = new Set(card.tags.map((tg) => tg.tagId));
    const people = new Map<string, PalettePerson>();
    for (const { user } of [...members, ...card.assignees]) {
      if (!people.has(user.id)) people.set(user.id, { ...user, on: assigned.has(user.id) });
    }
    const isMember = members.some((m) => m.user.id === access.userId);
    return {
      id: card.id,
      title: card.title,
      boardId,
      columnId: card.columnId,
      priority: card.priority,
      meId: access.userId,
      assignedToMe: assigned.has(access.userId),
      canAssignMe: access.canEdit && (assigned.has(access.userId) || isMember),
      deadline: card.deadline ? card.deadline.toISOString() : null,
      tags: tags.map((tg) => ({ ...tg, on: tagged.has(tg.id) })),
      people: [...people.values()],
      watching: !!watcher,
      archived: card.archivedAt !== null,
      board,
    };
  });
}
