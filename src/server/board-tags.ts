// Board tags: creating one, shared by board settings (createBoardTagAction)
// and the REST API. Callers check that the user may manage the board.

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db-local";
import { publishBoard } from "@/lib/realtime";

export const tagNameSchema = z.string().trim().min(1).max(40);

/** "#rrggbb", with or without the "#"; stored with it. */
export const tagColorSchema = z
  .string()
  .trim()
  .regex(/^#?[0-9a-fA-F]{6}$/, "Use a hex color like #2563eb")
  .transform((v) => (v.startsWith("#") ? v : `#${v}`));

/** A tag of the board with this name, compared without case (names are short labels). */
export async function findTagByName(boardId: string, name: string) {
  const wanted = name.trim().toLocaleLowerCase();
  const tags = await prisma.boardTag.findMany({ where: { boardId }, orderBy: { position: "asc" } });
  return tags.find((t) => t.name.trim().toLocaleLowerCase() === wanted) ?? null;
}

/** Adds a tag at the end of the board's tags. `color` is "#rrggbb". */
export async function createBoardTag(boardId: string, name: string, color: string) {
  const last = await prisma.boardTag.findFirst({
    where: { boardId },
    orderBy: { position: "desc" },
    select: { position: true },
  });
  const tag = await prisma.boardTag.create({
    data: { boardId, name: name.trim(), color, position: (last?.position ?? -1) + 1 },
  });
  revalidatePath(`/tasks/${boardId}/settings`);
  revalidatePath(`/tasks/${boardId}`);
  publishBoard(boardId);
  return tag;
}
