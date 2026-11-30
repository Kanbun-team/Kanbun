# kanbun.io

The marketing and docs site for Kanbun: a static [Astro](https://astro.build) site, served by Cloudflare as [Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/). It lives here, next to the app, so the docs it shows are always the ones on the branch it was built from.

This folder is its own npm package. Nothing in it is a dependency of the app, and the app's `package.json` does not know about it.

## What is where

| Path | What it is |
| --- | --- |
| `src/pages/index.astro` | Landing page |
| `src/pages/pricing.astro` | Community, enterprise license and managed hosting. No prices: "Contact" goes to `mailto:hello@kanbun.io` (`CONTACT_EMAIL` in `src/lib/site.mjs`, also used by the landing page and the footer). Keep it in line with `LICENSING.md` section 3. |
| `src/pages/docs/` | `/docs/` and one page per doc |
| `src/lib/docs-manifest.mjs` | Which repository files become doc pages, their slugs, sidebar labels and groups |
| `src/lib/markdown-plugins.mjs` | Rewrites links written for GitHub (`ROADMAP.md`, `../README.md#environment`) into site links, and wraps tables |
| `src/lib/sync-repo-assets.mjs` | Copies `docs/openapi.json`, `docs/screenshot.png` and the icons into `public/` on every dev start and build (the copies are git-ignored) |
| `src/styles/global.css` | Design tokens from `docs/DESIGN.md` (colors, type, radii, elevation), light and dark |
| `public/_headers` | Response headers on Cloudflare (security headers, long cache for `/_astro/*`) |
| `wrangler.jsonc` | Worker `kanbun-site`: serves `dist/`, no script, no routes |

### How the docs stay in sync

The doc pages are not copies. `src/content.config.ts` loads `../docs/*.md`, `../README.md`, `../CHANGELOG.md`, `../LICENSING.md` and `../SECURITY.md` at build time, and the pages render them. Edit the Markdown in the repository as usual; the next build shows it. A new `docs/*.md` is published automatically (slug from the file name, in the "More" group); add it to `src/lib/docs-manifest.mjs` to give it a label and a group.

The README page starts at its first `##` section, because the logo and badges at the top are for GitHub. Relative links to another published doc go to its page, `docs/openapi.json` goes to `/openapi.json`, and any other repository path goes to the file on GitHub (`main` branch).

## Local development

Needs Node.js 22.23.4 or newer (CI uses Node 24).

```bash
cd website
npm install
npm run dev        # http://localhost:4321, reloads on changes
npm run build      # static site in dist/
npm run preview    # serves dist/ at http://localhost:4321
npm run check      # type-checks the .astro and .ts files
```

To try the build on the Workers runtime itself (trailing-slash redirects, the 404 page, `_headers`), no Cloudflare login needed:

```bash
npm run build && npx wrangler dev
```

CI runs `npm ci`, `npm run check`, `npm run build` and `wrangler deploy --dry-run` in this folder on every pull request and push to `main` (the `website` job in `.github/workflows/ci.yml`).

## Deploying (needs Szymon's go-ahead)

Nothing below has been done. The pull request that added this folder only adds code: no Worker is deployed, no route or custom domain exists, and DNS for kanbun.io is unchanged. Each step is a decision for Szymon.

### Where things stand

- Cloudflare account `6f38a2f97ae454d06e3bed2cf0e72df7` has a zone for `kanbun.io` (zone id `909cac7ce836c142dc906f011d73be5a`, Free plan). It is **pending** and has **no DNS records**.
- The domain is registered at OVH, and OVH still serves its DNS (`ns109.ovh.net`, `dns109.ovh.net`). Live records today:

  | Name | Type | Value |
  | --- | --- | --- |
  | `kanbun.io` | A | `213.186.33.5` (OVH default page) |
  | `www.kanbun.io` | A | `213.186.33.5` |
  | `kanbun.io` | MX | `1 mx1.mail.ovh.net`, `5 mx2.mail.ovh.net`, `100 mx3.mail.ovh.net` |
  | `kanbun.io` | TXT | `"v=spf1 include:mx.ovh.com -all"` |
  | `kanbun.io` | TXT | `"1\|www.kanbun.io"` (OVH hosting marker) |
  | `www.kanbun.io` | TXT | `"3\|welcome"` (OVH welcome page marker) |

**Because the Cloudflare zone is empty, switching the nameservers before step 3 would stop email for kanbun.io.**

### 1. Merge the pull request

After reviewing the site (locally with the commands above, or with the preview in step 2).

### 2. Deploy the Worker

Either from a machine:

```bash
cd website
npx wrangler login          # once, opens the browser
npm ci
npm run deploy              # astro build && wrangler deploy
```

or with [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/): in the Cloudflare dashboard, Workers & Pages, create a Worker from the GitHub repository `Kanbun-team/Kanbun` with:

- Root directory: `website`
- Build command: `npm run build`
- Deploy command: `npx wrangler deploy`
- Non-production branch deploy command: `npx wrangler versions upload` (preview URLs for pull requests)

The Worker name in the dashboard must be `kanbun-site`, the `name` in `wrangler.jsonc`.

The first deploy only answers on `https://kanbun-site.<account subdomain>.workers.dev` (wrangler prints the URL). That is a full preview that does not touch the domain. To preview under a separate name, so `kanbun-site` stays untouched, use `npm run deploy:preview` (Worker `kanbun-site-preview`) and delete that Worker afterwards.

### 3. Copy the mail records into the Cloudflare zone, before touching the nameservers

In Cloudflare, zone `kanbun.io`, DNS, Records, add (all **DNS only**, not proxied; MX records can not be proxied anyway):

| Type | Name | Mail server / content | Priority |
| --- | --- | --- | --- |
| MX | `@` | `mx1.mail.ovh.net` | 1 |
| MX | `@` | `mx2.mail.ovh.net` | 5 |
| MX | `@` | `mx3.mail.ovh.net` | 100 |
| TXT | `@` | `v=spf1 include:mx.ovh.com -all` | |

Do **not** copy the OVH parking `A` records for `kanbun.io` and `www`, or the OVH `"1|www.kanbun.io"` and `"3|welcome"` TXT records: the Worker serves the site, and those records would conflict with its custom domain.

Before moving on, check in the OVH control panel (Domains, kanbun.io, DNS zone) for records a public lookup does not show, and copy those too if they exist: DKIM (`*._domainkey`), DMARC (`_dmarc`), `autodiscover` / `autoconfig` for mail clients, and any verification TXT records. Also check whether **DNSSEC** is on for kanbun.io at OVH; if it is, turn it off there first and wait for the DS record to expire (a day is safe), or the domain stops resolving after the switch. It can be turned on again from Cloudflare once the zone is active.

### 4. Point the domain at Cloudflare

At OVH (Domains, kanbun.io, DNS servers), replace `ns109.ovh.net` and `dns109.ovh.net` with:

- `justin.ns.cloudflare.com`
- `nancy.ns.cloudflare.com`

Then wait until Cloudflare shows the zone as **Active** (usually minutes to a few hours; Cloudflare emails when it is). Send a test email to an `@kanbun.io` address once it is active.

### 5. Attach the domain to the Worker

With the zone active, in Workers & Pages, `kanbun-site`, Settings, Domains & Routes, add the custom domain `kanbun.io`. Cloudflare creates the DNS record and the certificate. The same in `wrangler.jsonc`, if deploys should keep it:

```jsonc
"routes": [{ "pattern": "kanbun.io", "custom_domain": true }]
```

Redirect `www` to the apex, so there is one canonical address (the site's canonical URLs, sitemap and Open Graph tags all use `https://kanbun.io`):

1. DNS: add `AAAA` `www` `100::`, **proxied** (a placeholder; the redirect answers before it is used).
2. Rules, Redirect Rules: create a rule from the "Redirect from WWW to root" template, or by hand: when hostname equals `www.kanbun.io`, redirect dynamically to `concat("https://kanbun.io", http.request.uri.path)`, status 301, preserve the query string.

And in SSL/TLS, Edge Certificates, turn on **Always Use HTTPS**.

Once `https://kanbun.io` serves the site, set `"workers_dev": false` in `wrangler.jsonc` (and deploy) if the `workers.dev` address should stop answering.

### 6. Repository homepage

In the GitHub repository, About (gear icon), set Website to `https://kanbun.io`. Then tick item 4 of Phase 7 in `docs/ROADMAP.md`.
