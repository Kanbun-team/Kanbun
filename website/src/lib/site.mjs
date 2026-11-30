// Site-wide constants. Plain JS so astro.config.mjs and the pages share them.

export const SITE_URL = "https://kanbun.io";
export const REPO_URL = "https://github.com/Kanbun-team/Kanbun";
export const REPO_BRANCH = "main";
export const CONTACT_EMAIL = "mrsanten@tuta.com";
export const IMAGE_REF = "ghcr.io/kanbun-team/kanbun";

/** mailto: link with a prefilled subject, used by every commercial CTA. */
export function contactHref(subject) {
  return `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(subject)}`;
}
