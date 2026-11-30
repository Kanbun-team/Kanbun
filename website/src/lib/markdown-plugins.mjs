// Sätteri plugins (Astro's Markdown processor) for the repository docs
// rendered under /docs/.
//
// The docs are written for GitHub, so their links are relative to the file
// (`ROADMAP.md`, `../README.md#backup-and-restore`, `./LICENSE`). On the site,
// links to another published doc go to its page, `docs/openapi.json` goes to
// the copy served at /openapi.json, and everything else goes to the file on
// GitHub. Astro slugs heading ids the way GitHub does, so `#...` fragments
// keep working.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pageForSource, SERVED_FILES } from "./docs-manifest.mjs";

const EXTERNAL = /^([a-z][a-z0-9+.-]*:|\/\/)/i;

/** Repository-relative paths of the files the docs collection publishes. */
export function listPublishedSources(repoRoot, rootDocs) {
  const docs = fs
    .readdirSync(path.join(repoRoot, "docs"))
    .filter((f) => f.endsWith(".md"))
    .map((f) => `docs/${f}`);
  return new Set([...rootDocs.filter((f) => fs.existsSync(path.join(repoRoot, f))), ...docs]);
}

/**
 * Turns a link written for GitHub into one for the site.
 * @param {string} url
 * @param {string} source Repository-relative path of the file the link is in.
 * @param {{ repoRoot: string, repoUrl: string, branch: string, publishedSources: Set<string> }} options
 */
export function rewriteLink(url, source, { repoRoot, repoUrl, branch, publishedSources }) {
  if (!url || url.startsWith("#") || url.startsWith("/") || EXTERNAL.test(url)) return url;
  const hashAt = url.indexOf("#");
  const rawPath = hashAt === -1 ? url : url.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : url.slice(hashAt);
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(source), decodeURI(rawPath)));
  if (target.startsWith("..")) return url;
  if (publishedSources.has(target)) return `/docs/${pageForSource(target).slug}/${hash}`;
  if (SERVED_FILES[target]) return SERVED_FILES[target];
  let kind = "blob";
  try {
    if (fs.statSync(path.join(repoRoot, target)).isDirectory()) kind = "tree";
  } catch {
    // Missing on disk: still point at GitHub, which the link was written for.
  }
  return `${repoUrl}/${kind}/${branch}/${encodeURI(target)}${hash}`;
}

function rewriteImage(url, source, { repoUrl, branch }) {
  if (!url || url.startsWith("/") || EXTERNAL.test(url)) return url;
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(source), decodeURI(url)));
  const raw = repoUrl.replace("https://github.com/", "https://raw.githubusercontent.com/");
  return `${raw}/${branch}/${encodeURI(target)}`;
}

/**
 * mdast plugin: rewrites links and images, and drops the README's GitHub-only
 * header (logo, badges, screenshot) so its page starts at the first section.
 * @param {{ repoRoot: string, repoUrl: string, branch: string, publishedSources: Set<string> }} options
 */
export function repoDocsPlugin(options) {
  return (doc) => {
    if (!doc.fileURL) return null;
    const source = path.relative(options.repoRoot, fileURLToPath(doc.fileURL)).split(path.sep).join("/");
    if (source.startsWith("..") || source.startsWith("website/")) return null;

    const fixUrl = (node, ctx) => {
      const url = rewriteLink(node.url, source, options);
      if (url !== node.url) ctx.setField(node, "url", url);
    };

    return {
      name: "kanbun-repo-docs",
      before(root, ctx) {
        if (source !== "README.md") return;
        const first = root.children.findIndex((n) => n.type === "heading" && n.depth === 2);
        for (const node of root.children.slice(0, Math.max(first, 0))) ctx.removeNode(node);
      },
      link: fixUrl,
      definition: fixUrl,
      image(node, ctx) {
        const url = rewriteImage(node.url, source, options);
        if (url !== node.url) ctx.setField(node, "url", url);
      },
    };
  };
}

/** hast plugin: wraps tables in a scroll container so wide ones do not widen the page on phones. */
export const wrapTablesPlugin = {
  name: "kanbun-wrap-tables",
  element: {
    filter: ["table"],
    visit(node, ctx) {
      ctx.wrapNode(node, {
        type: "element",
        tagName: "div",
        properties: { className: ["table-wrap"], tabIndex: 0, role: "region", ariaLabel: "Scrollable table" },
        children: [],
      });
    },
  },
};
