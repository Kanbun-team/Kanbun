import { inflateRawSync } from "node:zlib";

// A small, strict ZIP reader for imported archives (Focalboard's
// `.boardarchive`). It reads the central directory, so archives written with
// data descriptors (Go's archive/zip does that) work, and it refuses what an
// import never needs: ZIP64, encryption, methods other than stored and
// deflate, and more entries or bytes than the caller allows. Nothing is
// written to disk; entry names are only used as keys.

export class ZipError extends Error {
  constructor(
    public readonly code: "notZip" | "tooLarge",
    message: string
  ) {
    super(message);
    this.name = "ZipError";
  }
}

export interface ZipEntry {
  name: string;
  /** Uncompressed size, as the central directory declares it. */
  size: number;
  /** Reads and inflates the entry. Throws ZipError. */
  read: () => Buffer;
}

export interface ZipLimits {
  /** Most entries (directories included). */
  maxEntries: number;
  /** Most uncompressed bytes of all entries together. */
  maxTotalBytes: number;
}

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;

/** True when the bytes start like a ZIP file (a local file header or an empty archive). */
export function looksLikeZip(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  const sig = Buffer.from(bytes.buffer, bytes.byteOffset, 4).readUInt32LE(0);
  return sig === LOC_SIG || sig === EOCD_SIG;
}

/**
 * Lists the entries of a ZIP archive. Declared sizes are checked against the
 * limits before anything is inflated, and each entry is inflated with its
 * declared size as a hard cap, so a crafted archive cannot expand past them.
 */
export function readZip(input: Uint8Array, limits: ZipLimits): ZipEntry[] {
  const buf = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  // The end of central directory record: 22 bytes plus a comment of up to 64 KiB.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipError("notZip", "no end of central directory");
  const count = buf.readUInt16LE(eocd + 10);
  const cenSize = buf.readUInt32LE(eocd + 12);
  const cenOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cenOffset === 0xffffffff) throw new ZipError("notZip", "ZIP64 is not supported");
  if (count > limits.maxEntries) throw new ZipError("tooLarge", `more than ${limits.maxEntries} entries`);
  if (cenOffset + cenSize > eocd) throw new ZipError("notZip", "central directory out of range");

  const entries: ZipEntry[] = [];
  let total = 0;
  let p = cenOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > eocd || buf.readUInt32LE(p) !== CEN_SIG) throw new ZipError("notZip", "bad central directory entry");
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compressed = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString(flags & 0x800 ? "utf8" : "latin1", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (compressed === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) {
      throw new ZipError("notZip", "ZIP64 is not supported");
    }
    if (name.endsWith("/")) continue;
    if (flags & 0x1) throw new ZipError("notZip", `encrypted entry ${name}`);
    if (method !== 0 && method !== 8) throw new ZipError("notZip", `unsupported compression in ${name}`);
    total += size;
    if (total > limits.maxTotalBytes) throw new ZipError("tooLarge", "archive expands past the limit");

    entries.push({
      name,
      size,
      read: () => {
        if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== LOC_SIG) {
          throw new ZipError("notZip", `bad local header for ${name}`);
        }
        const start = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
        if (start + compressed > buf.length) throw new ZipError("notZip", `truncated entry ${name}`);
        const raw = buf.subarray(start, start + compressed);
        let out: Buffer;
        if (method === 0) out = Buffer.from(raw);
        else {
          try {
            // One byte more than declared, so an entry that lies about its size is caught.
            out = inflateRawSync(raw, { maxOutputLength: size + 1 });
          } catch {
            throw new ZipError("notZip", `cannot inflate ${name}`);
          }
        }
        if (out.length !== size) throw new ZipError("notZip", `size mismatch in ${name}`);
        return out;
      },
    });
  }
  return entries;
}
