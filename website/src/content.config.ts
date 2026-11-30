import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { DOC_PATTERNS, pageForSource } from "./lib/docs-manifest.mjs";

// The docs pages are the repository's own Markdown files, read from one level
// up at build time. Nothing is copied into website/, so the site always shows
// what is on the branch it was built from.
const docs = defineCollection({
  loader: glob({
    base: "..",
    pattern: DOC_PATTERNS,
    generateId: ({ entry }) => pageForSource(entry).slug,
  }),
});

export const collections = { docs };
