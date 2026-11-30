// @ts-check
import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";
import { fileURLToPath } from "node:url";
import { REPO_URL, REPO_BRANCH, SITE_URL } from "./src/lib/site.mjs";
import { ROOT_DOCS } from "./src/lib/docs-manifest.mjs";
import { satteri } from "@astrojs/markdown-satteri";
import { listPublishedSources, repoDocsPlugin, wrapTablesPlugin } from "./src/lib/markdown-plugins.mjs";
import { syncRepoAssets } from "./src/lib/sync-repo-assets.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

// A fully static site. Cloudflare serves dist/ as Workers Static Assets
// (wrangler.jsonc); no adapter or Worker script is needed.
export default defineConfig({
  site: SITE_URL,
  trailingSlash: "always",
  build: { format: "directory" },
  integrations: [syncRepoAssets({ repoRoot }), sitemap()],
  markdown: {
    processor: satteri({
      mdastPlugins: [
        repoDocsPlugin({
          repoRoot,
          repoUrl: REPO_URL,
          branch: REPO_BRANCH,
          publishedSources: listPublishedSources(repoRoot, ROOT_DOCS),
        }),
      ],
      hastPlugins: [wrapTablesPlugin],
      // Render the docs as written, the way GitHub shows them.
      features: { smartPunctuation: false },
    }),
    shikiConfig: {
      themes: { light: "github-light-default", dark: "github-dark-default" },
      defaultColor: false,
    },
  },
  vite: {
    // The docs, the screenshot and the icons live one level up, in the app's repository.
    server: { fs: { allow: [repoRoot] } },
  },
});
