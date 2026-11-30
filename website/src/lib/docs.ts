import { getCollection, type CollectionEntry } from "astro:content";
import { GROUPS, pageForSource, pageOrder, type DocPage } from "./docs-manifest.mjs";

export interface Doc extends DocPage {
  entry: CollectionEntry<"docs">;
  /** Page heading: the file's "# " heading, or the manifest title. */
  title: string;
  description: string;
  /** True when the Markdown has its own "# " heading (the page then does not add one). */
  hasOwnHeading: boolean;
}

/** Repository-relative path of an entry ("docs/SSO.md"); the loader's base is "..". */
export function sourceOf(entry: CollectionEntry<"docs">): string {
  return (entry.filePath ?? "").replace(/^(\.\.\/)+/, "");
}

/** Markdown to plain text, enough for a meta description. */
function plain(md: string): string {
  return md
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[`*_]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function clip(text: string, max = 160): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  return `${cut.slice(0, cut.lastIndexOf(" "))}…`;
}

function firstHeading(body: string): string | undefined {
  const m = body.match(/^#\s+(.+)$/m);
  return m ? plain(m[1]) : undefined;
}

function firstParagraph(body: string): string {
  const blocks = body.split(/\n\s*\n/).map((b) => b.trim());
  const para = blocks.find((b) => b && !/^(#|<|\||```|[-*] |\d+\. |>)/.test(b));
  return para ? plain(para) : "";
}

let cached: Doc[] | undefined;

/** Every published doc, in sidebar order. */
export async function getDocs(): Promise<Doc[]> {
  if (cached) return cached;
  const entries = await getCollection("docs");
  cached = entries
    .map((entry) => {
      const source = sourceOf(entry);
      const page = pageForSource(source);
      const body = entry.body ?? "";
      const heading = firstHeading(body);
      // The README's own heading is the bare product name; the manifest gives a better one.
      const hasOwnHeading = Boolean(heading) && !page.title;
      const title = page.title ?? heading ?? page.label;
      return {
        ...page,
        entry,
        title,
        hasOwnHeading,
        description: page.description ?? clip(firstParagraph(body)),
      };
    })
    .sort((a, b) => pageOrder(a.source) - pageOrder(b.source) || a.source.localeCompare(b.source));
  return cached;
}

export async function getDocGroups(): Promise<{ group: string; docs: Doc[] }[]> {
  const docs = await getDocs();
  return GROUPS.map((group) => ({ group, docs: docs.filter((d) => d.group === group) })).filter(
    (g) => g.docs.length > 0,
  );
}
