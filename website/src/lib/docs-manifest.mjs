// Which repository files become pages under /docs/, and how they are grouped.
//
// The pages are rendered from the files themselves at build time (see
// src/content.config.ts), so the site can not drift from the repository.
// Every docs/*.md is published, also one that is not listed below: it gets a
// slug from its file name and lands in the "More" group. List a file here only
// to give it a shorter sidebar label or a place in a group.
//
// No Node APIs in this module: the pages import it too.

/** Root-level files published next to docs/*.md. */
export const ROOT_DOCS = ["README.md", "CHANGELOG.md", "LICENSING.md", "SECURITY.md"];

/** Glob patterns for the content loader, relative to the repository root. */
export const DOC_PATTERNS = ["docs/*.md", ...ROOT_DOCS];

export const GROUPS = ["Start here", "Run Kanbun", "Build on Kanbun", "Project", "More"];

/**
 * @typedef {object} DocPage
 * @property {string} source Repository-relative path of the Markdown file.
 * @property {string} slug The page is /docs/<slug>/.
 * @property {string} label Sidebar label.
 * @property {string} group Sidebar group, one of GROUPS.
 * @property {string} [title] Page title when the file has no "# " heading of its own.
 * @property {string} [description] Meta description; defaults to the file's first paragraph.
 */

/** @type {DocPage[]} */
export const LISTED = [
  {
    source: "README.md",
    slug: "overview",
    label: "Overview and setup",
    group: "Start here",
    title: "Kanbun overview and setup",
    description:
      "Features, the local and Docker quick start, environment variables, attachments in S3, backup and restore, and the project layout.",
  },
  { source: "docs/SCALING.md", slug: "scaling", label: "PostgreSQL and Redis", group: "Run Kanbun" },
  { source: "docs/SSO.md", slug: "sso", label: "Single sign-on and 2FA", group: "Run Kanbun" },
  { source: "docs/SCIM.md", slug: "scim", label: "SCIM provisioning", group: "Run Kanbun" },
  { source: "docs/IMPORT-EXPORT.md", slug: "import-export", label: "Import, export and backup", group: "Run Kanbun" },
  { source: "docs/OFFLINE.md", slug: "offline", label: "Offline and installing", group: "Run Kanbun" },
  { source: "docs/PERFORMANCE.md", slug: "performance", label: "Performance", group: "Run Kanbun" },
  {
    source: "SECURITY.md",
    slug: "security",
    label: "Security",
    group: "Run Kanbun",
    description: "How to report a vulnerability, the security model and a hardening checklist for operators.",
  },
  { source: "docs/API.md", slug: "api", label: "REST API and webhooks", group: "Build on Kanbun" },
  { source: "docs/CALENDAR.md", slug: "calendar", label: "Calendar feeds (iCal)", group: "Build on Kanbun" },
  { source: "docs/SHARING.md", slug: "sharing", label: "Read-only share links", group: "Build on Kanbun" },
  { source: "docs/CHAT_NOTIFICATIONS.md", slug: "chat-notifications", label: "Chat notifications", group: "Build on Kanbun" },
  { source: "docs/CUSTOM_FIELDS.md", slug: "custom-fields", label: "Custom fields", group: "Build on Kanbun" },
  { source: "docs/EMAIL_TO_CARD.md", slug: "email-to-card", label: "Email to card", group: "Build on Kanbun" },
  { source: "docs/TIME_TRACKING.md", slug: "time-tracking", label: "Time tracking", group: "Build on Kanbun" },
  { source: "docs/DESIGN.md", slug: "design", label: "Design standards", group: "Build on Kanbun" },
  {
    source: "docs/ROADMAP.md",
    slug: "roadmap",
    label: "Roadmap",
    group: "Project",
    description: "Where Kanbun is heading: the goals, what shipped in each phase and what is planned next.",
  },
  {
    source: "CHANGELOG.md",
    slug: "changelog",
    label: "Changelog",
    group: "Project",
    description: "Every Kanbun release and what changed in it, newest first.",
  },
  {
    source: "LICENSING.md",
    slug: "licensing",
    label: "Licensing",
    group: "Project",
    description:
      "Kanbun is dual-licensed: AGPL-3.0-only for open source and self-hosted use, and a commercial license, enterprise licensing and managed hosting for organizations that need other terms.",
  },
];

/**
 * The page for a repository-relative path such as "docs/SSO.md".
 * @param {string} source
 * @returns {DocPage}
 */
export function pageForSource(source) {
  const listed = LISTED.find((p) => p.source === source);
  if (listed) return listed;
  const name = source.split("/").pop().replace(/\.md$/i, "");
  return { source, slug: name.toLowerCase(), label: name.charAt(0) + name.slice(1).toLowerCase(), group: "More" };
}

/** Sort key: listed pages in list order, the rest after them by path. */
export function pageOrder(source) {
  const i = LISTED.findIndex((p) => p.source === source);
  return i === -1 ? LISTED.length : i;
}

/** Repository files that are served from the site root instead of linked on GitHub. */
export const SERVED_FILES = {
  "docs/openapi.json": "/openapi.json",
};
