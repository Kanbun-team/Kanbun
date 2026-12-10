// Delivery of a message a mail service posted: finds the boards it is
// addressed to and turns it into a card on each, the same card the IMAP
// mailbox makes (src/server/email-to-card.ts). The HTTP side, with
// authentication and the services' payloads, is in src/server/inbound-http.ts.

import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db-local";
import { messageKey } from "@/lib/email-to-card";
import { ADDRESS_WINDOW_MS, MESSAGES_PER_ADDRESS, recipientTokens } from "@/lib/inbound-email";
import { getLimiter } from "@/lib/limiter";
import { announceMailCards, createCardFromMail, type ParsedMessage } from "@/server/email-to-card";

export interface InboundResult {
  created: number;
  /** Already a card on that board (the service delivered it again). */
  duplicate: number;
  /** Addresses that are unknown, replaced or switched off. */
  ignored: number;
}

/** The message was not taken; the service should deliver it again later. */
export class InboundRetry extends Error {
  constructor(
    readonly status: 429 | 503,
    message: string
  ) {
    super(message);
  }
}

/**
 * Turns `mail` into a card on every board whose address is among
 * `recipients`. `source` identifies a message without a Message-ID.
 * Delivering the same message again makes no second card.
 */
export async function deliverInbound(
  mail: ParsedMessage,
  recipients: string[],
  source: Buffer | string,
  domain: string,
  opts: { db?: PrismaClient; now?: Date } = {}
): Promise<InboundResult> {
  const db = opts.db ?? prisma;
  const now = opts.now ?? new Date();
  const key = messageKey(mail.messageId, source);
  const result: InboundResult = { created: 0, duplicate: 0, ignored: 0 };
  const tokens = recipientTokens(recipients, domain);

  for (const token of tokens) {
    const address = await db.boardInboundAddress.findUnique({
      where: { token },
      select: {
        id: true,
        boardId: true,
        columnId: true,
        enabled: true,
        board: { select: { columns: { orderBy: { position: "asc" }, select: { id: true, name: true } } } },
      },
    });
    if (!address || !address.enabled) {
      result.ignored++;
      continue;
    }
    const known = await db.boardInboundMessage.findUnique({
      where: { addressId_messageId: { addressId: address.id, messageId: key } },
      select: { id: true },
    });
    if (known) {
      result.duplicate++;
      continue;
    }
    const limit = await getLimiter().hit(`inbound:${address.id}`, MESSAGES_PER_ADDRESS, ADDRESS_WINDOW_MS);
    if (!limit.allowed) throw new InboundRetry(429, "Too many messages for this address.");
    // A deleted column must not lose mail: the first column takes its place.
    const column = address.board.columns.find((c) => c.id === address.columnId) ?? address.board.columns[0];
    if (!column) throw new InboundRetry(503, "The board has no column for the card.");

    const made = await createCardFromMail(
      db,
      {
        boardId: address.boardId,
        column,
        async claim(tx) {
          const row = await tx.boardInboundMessage.create({ data: { addressId: address.id, messageId: key }, select: { id: true } });
          return (cardId) => tx.boardInboundMessage.update({ where: { id: row.id }, data: { cardId } });
        },
      },
      mail
    );
    if (made.outcome.kind !== "created") {
      result.duplicate++;
      continue;
    }
    result.created++;
    await db.boardInboundAddress.updateMany({ where: { id: address.id }, data: { lastReceivedAt: now } });
    const sender = mail.from?.value[0];
    await announceMailCards(
      db,
      address.boardId,
      [{ id: made.outcome.cardId, title: made.title ?? "", sender: sender?.name || sender?.address || "" }],
      made.runs
    );
  }
  return result;
}
