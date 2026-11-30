import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs build script without type declarations
import * as notes from "../../../scripts/release-notes.mjs";

const extract = notes.extractChangelogSection as (markdown: string, version: string) => string | null;
const ROOT = join(__dirname, "..", "..", "..");
const SCRIPT = join(ROOT, "scripts", "release-notes.mjs");
const CHANGELOG = readFileSync(join(ROOT, "CHANGELOG.md"), "utf8");

const SAMPLE = `# Changelog

## [Unreleased]

### Added

- Not released yet.

## [1.2.0] - 2026-11-19

Phase 5, the intro line.

### Added

- New thing.

### Fixed

- Old bug.

## [1.1.0] - 2026-11-18

### Added

- Older thing.

[Unreleased]: https://example.com/compare/v1.2.0...HEAD
[1.2.0]: https://example.com/compare/v1.1.0...v1.2.0
[1.1.0]: https://example.com/releases/tag/v1.1.0
`;

describe("extractChangelogSection", () => {
  it("returns the section body with its intro and subsections, without the heading", () => {
    expect(extract(SAMPLE, "1.2.0")).toBe(
      "Phase 5, the intro line.\n\n### Added\n\n- New thing.\n\n### Fixed\n\n- Old bug.",
    );
  });

  it("stops at the compare-link footer for the last section", () => {
    expect(extract(SAMPLE, "1.1.0")).toBe("### Added\n\n- Older thing.");
  });

  it("returns null for a missing or empty section", () => {
    expect(extract(SAMPLE, "1.3.0")).toBeNull();
    expect(extract("## [2.0.0] - 2027-01-01\n\n## [1.0.0]\n\n- x\n", "2.0.0")).toBeNull();
  });

  it("matches the version exactly", () => {
    expect(extract(SAMPLE, "1.2")).toBeNull();
    expect(extract(SAMPLE, "1.2.0.1")).toBeNull();
  });

  it("accepts a heading without a date and CRLF line endings", () => {
    expect(extract("## [1.0.0]\r\n\r\n- One.\r\n", "1.0.0")).toBe("- One.");
  });

  it("strips the v from a tag", () => {
    expect(notes.versionFromTag("v1.4.0")).toBe("1.4.0");
    expect(notes.versionFromTag("1.4.0-rc.1")).toBe("1.4.0-rc.1");
  });
});

describe("CHANGELOG.md", () => {
  // Every version in the compare-link footer is a released tag and needs a section.
  const released = [...CHANGELOG.matchAll(/^\[(\d+\.\d+\.\d+[^\]]*)\]: /gm)].map((m) => m[1]);

  it("has a section for every released version", () => {
    expect(released.length).toBeGreaterThan(0);
    for (const version of released) {
      const section = extract(CHANGELOG, version);
      expect(section, version).not.toBeNull();
      expect(section, version).not.toMatch(/^## \[|^\[[^\]]+\]: /m);
    }
  });
});

describe("node scripts/release-notes.mjs", () => {
  it("prints the section for a tag", () => {
    const out = execFileSync("node", [SCRIPT, "v1.4.0"], { encoding: "utf8" });
    expect(out).toBe(`${extract(CHANGELOG, "1.4.0")}\n`);
  });

  it("fails for a tag without a section", () => {
    expect(() => execFileSync("node", [SCRIPT, "v0.0.0"], { stdio: "pipe" })).toThrow(/No "## \[0\.0\.0\]" section/);
  });
});
