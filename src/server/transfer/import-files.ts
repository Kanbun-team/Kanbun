import { writeCardAttachment } from "@/server/attachment-files";

// Files that come with an import (PLANKA, WeKan, Focalboard), stored as card
// attachments once the board is written. They cannot be part of the import's
// database transaction: the bytes go to the attachment store (disk or S3),
// each with its own row. A file that fails to read or store is counted, not
// fatal, the same way an upload failure leaves the card as it was.

export interface ImportedFile {
  /** The card's `id` in the imported file (writeBoard's cardIds key). */
  cardId: string;
  fileName: string;
  /** The bytes, read only when the file is stored (one file in memory at a time). */
  read: () => Uint8Array | Promise<Uint8Array>;
}

/** Content types by extension, for files that are not sniffed as images. */
const TYPES: Record<string, string> = {
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  zip: "application/zip",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  mp4: "video/mp4",
  mp3: "audio/mpeg",
};

export function typeFromName(name: string): string {
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  return TYPES[ext] ?? "application/octet-stream";
}

/** Stores each file on its card, without a card history entry (it came with the card). */
export async function storeImportedFiles(input: {
  boardId: string;
  cardIds: Map<string, string>;
  uploaderId: string;
  files: ImportedFile[];
}): Promise<{ stored: number; failed: number }> {
  let stored = 0;
  let failed = 0;
  for (const file of input.files) {
    const cardId = input.cardIds.get(file.cardId);
    if (!cardId) {
      failed += 1;
      continue;
    }
    let bytes: Uint8Array;
    try {
      bytes = await file.read();
    } catch (err) {
      // One line: a lost file in the source is expected, not a crash.
      console.error(`[import files] ${file.fileName}: ${err instanceof Error ? err.message : String(err)}`);
      failed += 1;
      continue;
    }
    const result = await writeCardAttachment({
      cardId,
      boardId: input.boardId,
      uploaderId: input.uploaderId,
      fileName: file.fileName,
      declaredType: typeFromName(file.fileName),
      bytes,
      history: false,
    });
    if ("error" in result) failed += 1;
    else stored += 1;
  }
  return { stored, failed };
}
