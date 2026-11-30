// Astro integration: copies files the site serves as-is from the repository
// into website/public/ before every dev server start and build. The copies are
// git-ignored; the repository files stay the only source.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Repository path -> path under website/public/. */
const FILES = {
  "docs/openapi.json": "openapi.json",
  "docs/screenshot.png": "og/screenshot.png",
  "public/icons/logo-mark.svg": "favicon.svg",
  "public/icons/kanbun-32.png": "favicon-32.png",
  "public/icons/kanbun-180.png": "apple-touch-icon.png",
  "public/icons/kanbun-512.png": "icons/kanbun-512.png",
};

export function syncRepoAssets({ repoRoot }) {
  return {
    name: "kanbun:sync-repo-assets",
    hooks: {
      "astro:config:setup": ({ config, logger }) => {
        const publicDir = fileURLToPath(config.publicDir);
        for (const [from, to] of Object.entries(FILES)) {
          const src = path.join(repoRoot, from);
          const dest = path.join(publicDir, to);
          if (!fs.existsSync(src)) throw new Error(`Missing ${from}: the website copies it from the repository.`);
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.copyFileSync(src, dest);
        }
        logger.info(`Copied ${Object.keys(FILES).length} files from the repository into public/`);
      },
    },
  };
}
