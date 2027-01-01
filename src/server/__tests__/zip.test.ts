import { describe, expect, it } from "vitest";
import { looksLikeZip, readZip, ZipError } from "@/server/transfer/zip";
import { makeZip } from "./zip-fixture";

// The ZIP reader behind the Focalboard import: what it reads, and what it refuses.

const LIMITS = { maxEntries: 10, maxTotalBytes: 10_000 };

describe("readZip", () => {
  it("reads stored and deflated entries, with and without data descriptors", () => {
    const zip = makeZip([
      { name: "version.json", data: '{"version":2}', descriptor: false },
      { name: "b1/", data: "", method: 0 },
      { name: "b1/board.jsonl", data: "x".repeat(2000) },
      { name: "b1/7img.png", data: Buffer.from([1, 2, 3]), method: 0 },
    ]);
    expect(looksLikeZip(zip)).toBe(true);
    const entries = readZip(zip, LIMITS);
    // Folders are not entries.
    expect(entries.map((e) => [e.name, e.size])).toEqual([
      ["version.json", 13],
      ["b1/board.jsonl", 2000],
      ["b1/7img.png", 3],
    ]);
    expect(entries[0].read().toString()).toBe('{"version":2}');
    expect(entries[1].read().toString()).toBe("x".repeat(2000));
    expect([...entries[2].read()]).toEqual([1, 2, 3]);
  });

  it("refuses what is not a ZIP", () => {
    expect(looksLikeZip(Buffer.from('{"version":1}'))).toBe(false);
    expect(() => readZip(Buffer.from("not a zip at all, just text"), LIMITS)).toThrow(ZipError);
  });

  it("checks the entry count and the expanded size before inflating", () => {
    const many = makeZip(Array.from({ length: 11 }, (_, i) => ({ name: `f${i}`, data: "a" })));
    expect(() => readZip(many, LIMITS)).toThrow(/entries/);
    const big = makeZip([{ name: "big", data: "a".repeat(20_000) }]);
    const err = (() => {
      try {
        readZip(big, LIMITS);
      } catch (e) {
        return e as ZipError;
      }
    })();
    expect(err?.code).toBe("tooLarge");
  });

  it("stops an entry that expands past its declared size", () => {
    // Declares 10 bytes, holds a megabyte of zeros: inflating stops at the cap.
    const bomb = makeZip([{ name: "bomb", data: Buffer.alloc(1024 * 1024), declaredSize: 10 }]);
    const [entry] = readZip(bomb, LIMITS);
    expect(() => entry.read()).toThrow(ZipError);
  });

  it("refuses encrypted entries", () => {
    expect(() => readZip(makeZip([{ name: "secret", data: "x", encrypted: true }]), LIMITS)).toThrow(/encrypted/);
  });
});
