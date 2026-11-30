#!/usr/bin/env node
// Prints the CHANGELOG.md section for a release, used by the Release workflow
// (.github/workflows/release.yml) as the "Changes" part of the GitHub release.
//
//   node scripts/release-notes.mjs v1.4.0              section ## [1.4.0], without its heading
//   node scripts/release-notes.mjs 1.4.0 path/to/CHANGELOG.md
//
// Exits with status 1 when the section is missing or empty, so a tag without
// a changelog entry never gets a release with no changes listed.

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** "v1.4.0" or "1.4.0" -> "1.4.0". */
export function versionFromTag(tag) {
  return String(tag).trim().replace(/^v/, "");
}

/**
 * The body of the `## [version]` section: everything after its heading up to
 * the next `## [` heading or the compare-link footer (`[1.4.0]: https://...`),
 * with surrounding blank lines trimmed. null when there is no such section or
 * it has no content.
 */
export function extractChangelogSection(markdown, version) {
  const lines = markdown.split(/\r?\n/);
  const heading = `## [${version}]`;
  const start = lines.findIndex((line) => line === heading || line.startsWith(`${heading} `));
  if (start === -1) return null;

  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("## [")) break;
    if (/^\[[^\]]+\]:\s*\S/.test(line)) break;
    body.push(line);
  }
  const text = body.join("\n").trim();
  return text === "" ? null : text;
}

function main(argv) {
  const [tag, file = join(ROOT, "CHANGELOG.md")] = argv;
  if (!tag) {
    console.error("usage: node scripts/release-notes.mjs <tag> [CHANGELOG.md]");
    return 2;
  }
  const version = versionFromTag(tag);
  const section = extractChangelogSection(readFileSync(file, "utf8"), version);
  if (section === null) {
    console.error(`No "## [${version}]" section with content in ${file}. Add it before tagging ${tag}.`);
    return 1;
  }
  process.stdout.write(`${section}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
