// A small, deliberately limited XML parser for import files (the Jira XML
// export). It never fetches or expands anything:
//
// - A DOCTYPE (and with it any DTD, entity declaration or external entity)
//   is refused outright, so XXE and "billion laughs" style expansion are
//   impossible by construction.
// - Only the five predefined entities (&lt; &gt; &amp; &quot; &apos;) and
//   numeric character references are decoded; any other &name; is kept as
//   text.
// - Nesting depth and node count are capped.
//
// Comments and processing instructions are skipped, CDATA becomes text.
// Client-safe and dependency-free.

export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
}
export type XmlNode = XmlElement | string;

export class XmlError extends Error {
  constructor(public readonly code: "doctype" | "malformed" | "tooDeep" | "tooLarge", detail?: string) {
    super(`XML ${code}${detail ? `: ${detail}` : ""}`);
    this.name = "XmlError";
  }
}

const MAX_DEPTH = 64;
const MAX_NODES = 2_000_000;

const NAMED: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

/** Decodes the predefined XML entities and numeric references; leaves anything else as is. */
export function decodeXmlEntities(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z]+);/g, (m, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code < 1 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return m;
      return String.fromCodePoint(code);
    }
    return NAMED[body] ?? m;
  });
}

const NAME = /^[A-Za-z_:][-A-Za-z0-9_:.]*/;
const ATTR = /\s*([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)')/y;

/** Parses an XML document and returns its root element. Throws XmlError. */
export function parseXml(input: string): XmlElement {
  const src = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const root: XmlElement = { name: "#document", attrs: {}, children: [] };
  const stack: XmlElement[] = [root];
  let nodes = 0;
  let i = 0;
  const top = () => stack[stack.length - 1];
  const addText = (text: string) => {
    if (!text) return;
    const parent = top();
    const last = parent.children[parent.children.length - 1];
    if (typeof last === "string") parent.children[parent.children.length - 1] = last + text;
    else {
      parent.children.push(text);
      if (++nodes > MAX_NODES) throw new XmlError("tooLarge");
    }
  };

  while (i < src.length) {
    const lt = src.indexOf("<", i);
    if (lt === -1) {
      addText(decodeXmlEntities(src.slice(i)));
      break;
    }
    if (lt > i) addText(decodeXmlEntities(src.slice(i, lt)));
    i = lt;

    if (src.startsWith("<!--", i)) {
      const end = src.indexOf("-->", i + 4);
      if (end === -1) throw new XmlError("malformed", "unclosed comment");
      i = end + 3;
    } else if (src.startsWith("<![CDATA[", i)) {
      const end = src.indexOf("]]>", i + 9);
      if (end === -1) throw new XmlError("malformed", "unclosed CDATA");
      addText(src.slice(i + 9, end));
      i = end + 3;
    } else if (src.startsWith("<?", i)) {
      const end = src.indexOf("?>", i + 2);
      if (end === -1) throw new XmlError("malformed", "unclosed processing instruction");
      i = end + 2;
    } else if (src.startsWith("<!", i)) {
      // <!DOCTYPE ...>, <!ENTITY ...> and anything else of the kind.
      throw new XmlError("doctype");
    } else if (src.startsWith("</", i)) {
      const end = src.indexOf(">", i);
      if (end === -1) throw new XmlError("malformed", "unclosed end tag");
      const name = src.slice(i + 2, end).trim();
      const open = top();
      if (stack.length === 1 || open.name !== name) throw new XmlError("malformed", `unexpected </${name}>`);
      stack.pop();
      i = end + 1;
    } else {
      const nameMatch = NAME.exec(src.slice(i + 1, i + 200));
      if (!nameMatch) throw new XmlError("malformed", "bad tag");
      const el: XmlElement = { name: nameMatch[0], attrs: {}, children: [] };
      let j = i + 1 + nameMatch[0].length;
      for (;;) {
        ATTR.lastIndex = j;
        const m = ATTR.exec(src);
        if (!m) break;
        el.attrs[m[1]] = decodeXmlEntities(m[3] ?? m[4] ?? "");
        j = ATTR.lastIndex;
      }
      while (j < src.length && /\s/.test(src[j])) j++;
      let selfClosing = false;
      if (src[j] === "/") {
        selfClosing = true;
        j++;
      }
      if (src[j] !== ">") throw new XmlError("malformed", `bad tag <${el.name}>`);
      i = j + 1;
      top().children.push(el);
      if (++nodes > MAX_NODES) throw new XmlError("tooLarge");
      if (!selfClosing) {
        stack.push(el);
        if (stack.length > MAX_DEPTH) throw new XmlError("tooDeep");
      }
    }
  }
  if (stack.length !== 1) throw new XmlError("malformed", `unclosed <${top().name}>`);
  const rootEl = root.children.find((c): c is XmlElement => typeof c !== "string");
  if (!rootEl) throw new XmlError("malformed", "no root element");
  return rootEl;
}

/** Child elements named `name` (all of them, in order). */
export function childElements(el: XmlElement | undefined, name?: string): XmlElement[] {
  if (!el) return [];
  return el.children.filter((c): c is XmlElement => typeof c !== "string" && (!name || c.name === name));
}

/** The first child element named `name`. */
export function childElement(el: XmlElement | undefined, name: string): XmlElement | undefined {
  return el?.children.find((c): c is XmlElement => typeof c !== "string" && c.name === name);
}

/** All text inside an element, concatenated. */
export function textOf(el: XmlElement | undefined): string {
  if (!el) return "";
  return el.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");
}
