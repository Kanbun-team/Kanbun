import { decodeXmlEntities } from "./safe-xml";

// Best-effort conversion of Jira rich text to the Markdown Kanbun cards use.
// Three inputs exist, depending on where the file came from:
//
// - Jira wiki markup: the REST API v2 (`/rest/api/2/search`) and Jira Server.
// - Atlassian Document Format (ADF), a JSON tree: the REST API v3.
// - Rendered HTML: the XML (RSS) export, inside <description> and <comment>.
//
// Anything not recognized is kept as plain text, never dropped silently.
// The output is only ever rendered through Kanbun's own Markdown renderer,
// which escapes HTML, so nothing here needs to be "safe"; it only needs to
// read well. Client-safe.

const collapseBlankLines = (s: string) => s.replace(/\n{3,}/g, "\n\n").trim();

// ---------------------------------------------------------------------------
// Jira wiki markup

function wikiInline(s: string): string {
  return (
    s
      // {{monospace}}
      .replace(/\{\{([^}]+?)\}\}/g, "`$1`")
      // [text|url] and [url]
      .replace(/\[([^\]|]+)\|([^\]]+)\]/g, (_, text: string, url: string) => `[${text.trim()}](${url.trim()})`)
      .replace(/\[((?:https?|mailto):[^\]\s]+)\]/g, "<$1>")
      // [~accountid:...] / [~username] mentions
      .replace(/\[~(?:accountid:)?([^\]]+)\]/g, "@$1")
      // *bold*, _italic_, -strike-, +underline+ (no Markdown equivalent: plain)
      .replace(/(^|[\s(])\*(\S(?:[^*\n]*\S)?)\*(?=$|[\s).,:;!?])/g, "$1**$2**")
      .replace(/(^|[\s(])_(\S(?:[^_\n]*\S)?)_(?=$|[\s).,:;!?])/g, "$1*$2*")
      .replace(/(^|[\s(])-(\S(?:[^-\n]*\S)?)-(?=$|[\s).,:;!?])/g, "$1~~$2~~")
      .replace(/(^|[\s(])\+(\S(?:[^+\n]*\S)?)\+(?=$|[\s).,:;!?])/g, "$1$2")
      // {color:red}text{color}
      .replace(/\{color(?::[^}]*)?\}/g, "")
      // !image.png! and !image.png|thumbnail!
      .replace(/!([^!\s|]+)(?:\|[^!]*)?!/g, "[$1]")
  );
}

/** Jira wiki markup to Markdown. */
export function wikiToMarkdown(input: string | null | undefined): string {
  if (!input) return "";
  const lines = input.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let fence: "code" | "noformat" | null = null;
  let inQuote = false;
  for (const raw of lines) {
    let line = raw;
    if (fence) {
      const close = fence === "code" ? /\{code\}/ : /\{noformat\}/;
      const m = close.exec(line);
      if (m) {
        if (m.index > 0) out.push(line.slice(0, m.index));
        out.push("```");
        fence = null;
        const rest = line.slice(m.index + m[0].length).trim();
        if (rest) out.push(wikiInline(rest));
      } else out.push(line);
      continue;
    }
    const open = /^\s*\{(code|noformat)(?::([^}]*))?\}(.*)$/.exec(line);
    if (open) {
      const lang = open[1] === "code" ? (open[2] ?? "").split("|")[0].replace(/^language=/, "").trim() : "";
      out.push("```" + (lang.includes("=") ? "" : lang));
      fence = open[1] as "code" | "noformat";
      const rest = open[3];
      const close = fence === "code" ? "{code}" : "{noformat}";
      if (rest.includes(close)) {
        out.push(rest.slice(0, rest.indexOf(close)));
        out.push("```");
        fence = null;
      } else if (rest) out.push(rest);
      continue;
    }
    if (/^\s*\{quote\}\s*$/.test(line)) {
      inQuote = !inQuote;
      continue;
    }
    line = line.replace(/\{quote\}/g, "");
    let md: string;
    let m: RegExpExecArray | null;
    if ((m = /^\s*h([1-6])\.\s+(.*)$/.exec(line))) md = `${"#".repeat(Number(m[1]))} ${wikiInline(m[2])}`;
    else if ((m = /^\s*bq\.\s+(.*)$/.exec(line))) md = `> ${wikiInline(m[1])}`;
    else if ((m = /^\s*([*#-]+)\s+(.*)$/.exec(line)) && !/^-{2,}$/.test(m[1])) {
      const marks = m[1];
      const depth = marks.length - 1;
      const bullet = marks.endsWith("#") ? "1." : "-";
      md = `${"  ".repeat(depth)}${bullet} ${wikiInline(m[2])}`;
    } else if (/^\s*-{4,}\s*$/.test(line)) md = "---";
    else if ((m = /^\s*\|\|(.*)\|\|\s*$/.exec(line))) {
      const cells = m[1].split("||").map((c) => wikiInline(c.trim()));
      md = `| ${cells.join(" | ")} |\n|${cells.map(() => " --- ").join("|")}|`;
    } else if ((m = /^\s*\|(.*)\|\s*$/.exec(line))) {
      md = `| ${m[1].split("|").map((c) => wikiInline(c.trim())).join(" | ")} |`;
    } else md = wikiInline(line);
    out.push(inQuote && md ? `> ${md}` : md);
  }
  if (fence) out.push("```");
  return collapseBlankLines(out.join("\n"));
}

// ---------------------------------------------------------------------------
// Atlassian Document Format

interface AdfNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type?: string; attrs?: Record<string, unknown> }[];
  content?: AdfNode[];
}

const isAdfNode = (v: unknown): v is AdfNode => typeof v === "object" && v !== null && !Array.isArray(v);

/** True for an ADF document ({ type: "doc", content: [...] }). */
export function isAdf(value: unknown): boolean {
  return isAdfNode(value) && value.type === "doc" && Array.isArray(value.content);
}

function adfInline(nodes: AdfNode[] | undefined): string {
  return (nodes ?? [])
    .map((n) => {
      if (!isAdfNode(n)) return "";
      switch (n.type) {
        case "text": {
          let t = n.text ?? "";
          for (const mark of n.marks ?? []) {
            if (mark.type === "strong") t = `**${t}**`;
            else if (mark.type === "em") t = `*${t}*`;
            else if (mark.type === "strike") t = `~~${t}~~`;
            else if (mark.type === "code") t = `\`${t}\``;
            else if (mark.type === "link" && typeof mark.attrs?.href === "string") t = `[${t}](${mark.attrs.href})`;
          }
          return t;
        }
        case "hardBreak":
          return "\n";
        case "mention":
          return String(n.attrs?.text ?? "@someone");
        case "emoji":
          return String(n.attrs?.text ?? n.attrs?.shortName ?? "");
        case "inlineCard":
          return typeof n.attrs?.url === "string" ? `<${n.attrs.url}>` : "";
        case "date": {
          const ts = Number(n.attrs?.timestamp);
          return Number.isFinite(ts) ? new Date(ts).toISOString().slice(0, 10) : "";
        }
        case "status":
          return String(n.attrs?.text ?? "");
        default:
          return adfInline(n.content);
      }
    })
    .join("");
}

function adfBlocks(nodes: AdfNode[] | undefined, indent = ""): string[] {
  const out: string[] = [];
  for (const n of nodes ?? []) {
    if (!isAdfNode(n)) continue;
    switch (n.type) {
      case "paragraph":
        out.push(indent + adfInline(n.content).replace(/\n/g, `\n${indent}`));
        break;
      case "heading": {
        const level = Math.min(6, Math.max(1, Number(n.attrs?.level) || 1));
        out.push(`${indent}${"#".repeat(level)} ${adfInline(n.content)}`);
        break;
      }
      case "bulletList":
      case "orderedList":
        for (const item of n.content ?? []) {
          const [first = "", ...rest] = adfBlocks(item.content, `${indent}  `).map((s) => s.trimEnd());
          out.push(`${indent}${n.type === "bulletList" ? "-" : "1."} ${first.trimStart()}`, ...rest);
        }
        break;
      case "taskList":
        for (const item of n.content ?? []) {
          const done = item.attrs?.state === "DONE";
          out.push(`${indent}- [${done ? "x" : " "}] ${adfInline(item.content)}`);
        }
        break;
      case "codeBlock": {
        const lang = typeof n.attrs?.language === "string" ? n.attrs.language : "";
        // One block, so no blank lines are put between its lines.
        out.push([`\`\`\`${lang}`, ...adfInline(n.content).split("\n"), "```"].map((l) => indent + l).join("\n"));
        break;
      }
      case "blockquote":
      case "panel":
        out.push(...adfBlocks(n.content).map((b) => b.split("\n").map((l) => `${indent}> ${l}`).join("\n")));
        break;
      case "rule":
        out.push(`${indent}---`);
        break;
      case "table": {
        const rows = (n.content ?? []).map((row) =>
          (row.content ?? []).map((cell) => adfBlocks(cell.content).join(" ").replace(/\|/g, "\\|").trim())
        );
        rows.forEach((cells, r) => {
          out.push(`${indent}| ${cells.join(" | ")} |`);
          if (r === 0) out.push(`${indent}|${cells.map(() => " --- ").join("|")}|`);
        });
        break;
      }
      case "mediaSingle":
      case "mediaGroup":
      case "media":
        out.push(`${indent}[attachment]`);
        break;
      default:
        if (n.content) out.push(...adfBlocks(n.content, indent));
        else if (n.text) out.push(indent + n.text);
    }
  }
  return out;
}

/** Atlassian Document Format to Markdown. */
export function adfToMarkdown(doc: unknown): string {
  if (!isAdfNode(doc)) return "";
  const blocks = adfBlocks(doc.content);
  // Blank line between blocks, but keep list items together.
  const out: string[] = [];
  for (const b of blocks) {
    const prev = out[out.length - 1];
    const listy = (s: string | undefined) => !!s && /^\s*(-|1\.|>|\|)\s/.test(s);
    if (prev !== undefined && !(listy(prev) && listy(b)) && !/^\s+/.test(b)) out.push("");
    out.push(b);
  }
  return collapseBlankLines(out.join("\n"));
}

// ---------------------------------------------------------------------------
// HTML (the XML export renders descriptions and comments as HTML)

/** Rendered Jira HTML to Markdown. Tags it does not know are dropped, their text kept. */
export function htmlToMarkdown(input: string | null | undefined): string {
  if (!input) return "";
  let s = input.replace(/\r\n?/g, "\n");
  // Code blocks first, so their content is not touched by the inline rules.
  const codes: string[] = [];
  s = s.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_, body: string) => {
    codes.push(decodeXmlEntities(body.replace(/<[^>]+>/g, "")).replace(/\n+$/, ""));
    return `\n\uE000${codes.length - 1}\uE000\n`;
  });
  s = s
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/\n/g, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, l: string, t: string) => `\n\n${"#".repeat(Number(l))} ${t.trim()}\n\n`)
    .replace(/<(strong|b)(\s[^>]*)?>([\s\S]*?)<\/\1>/gi, "**$3**")
    .replace(/<(em|i)(\s[^>]*)?>([\s\S]*?)<\/\1>/gi, "*$3*")
    .replace(/<(del|s|strike)(\s[^>]*)?>([\s\S]*?)<\/\1>/gi, "~~$3~~")
    .replace(/<(tt|code)(\s[^>]*)?>([\s\S]*?)<\/\1>/gi, "`$3`")
    .replace(/<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href: string, text: string) => {
      const label = text.replace(/<[^>]+>/g, "").trim();
      const url = decodeXmlEntities(href);
      return label && label !== url ? `[${label}](${url})` : `<${url}>`;
    })
    .replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, body: string) =>
      `\n\n${body.replace(/<\/?p[^>]*>/gi, "\n").trim().split("\n").map((l) => `> ${l.trim()}`).join("\n")}\n\n`
    )
    .replace(/<hr\s*\/?>/gi, "\n\n---\n\n");
  // Lists, innermost first, tracking depth.
  for (let guard = 0; guard < 10 && /<(ul|ol)[^>]*>/i.test(s); guard++) {
    s = s.replace(/<(ul|ol)[^>]*>((?:(?!<(?:ul|ol)[\s>])[\s\S])*?)<\/\1>/gi, (_, kind: string, body: string) => {
      const bullet = kind.toLowerCase() === "ol" ? "1." : "-";
      const items = Array.from(body.matchAll(/<li[^>]*>([\s\S]*?)(?:<\/li>|(?=<li[\s>])|$)/gi), (m) => m[1]);
      const lines = items.map((item) => {
        const [first, ...rest] = item.replace(/<\/?p[^>]*>/gi, " ").trim().split("\n");
        return [`${bullet} ${first.trim()}`, ...rest.map((r) => `  ${r}`)].join("\n");
      });
      return `\n\n${lines.join("\n")}\n\n`;
    });
  }
  s = s
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<p[^>]*>/gi, "\n\n")
    .replace(/<\/?(div|table|tbody|thead)[^>]*>/gi, "\n")
    .replace(/<\/tr>/gi, " |\n")
    .replace(/<tr[^>]*>/gi, "|")
    .replace(/<t[hd][^>]*>/gi, " ")
    .replace(/<\/t[hd]>/gi, " |")
    .replace(/<img[^>]*alt="([^"]*)"[^>]*>/gi, "[$1]")
    .replace(/<[^>]+>/g, "");
  s = decodeXmlEntities(s.replace(/&nbsp;/g, " "))
    .split("\n")
    .map((l) => l.replace(/[ \t]+$/g, "").replace(/^[ \t]+(?![-1>])/, ""))
    .join("\n");
  s = s.replace(/\uE000(\d+)\uE000/g, (_, n: string) => "```\n" + codes[Number(n)] + "\n```");
  return collapseBlankLines(s);
}

/** Any Jira rich-text value (wiki string or ADF object) to Markdown. */
export function jiraTextToMarkdown(value: unknown): string {
  if (typeof value === "string") return wikiToMarkdown(value);
  if (isAdf(value)) return adfToMarkdown(value);
  return "";
}
