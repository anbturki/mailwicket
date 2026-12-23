import { AppError } from "../errors";

/** What a value put at one place in an HTML part must be. */
export const HTML_PLACE = {
  /** Any value: escaped, it can only be text. */
  text: "text",
  /** The start of an address: only an http or https URL. */
  link: "link",
} as const;
export type HtmlPlace = (typeof HTML_PLACE)[keyof typeof HTML_PLACE];

const LINK_ATTRIBUTES: ReadonlySet<string> = new Set([
  "action",
  "background",
  "cite",
  "classid",
  "codebase",
  "data",
  "dynsrc",
  "formaction",
  "href",
  "longdesc",
  "lowsrc",
  "by",
  "from",
  "to",
  "usemap",
  "values",
  "manifest",
  "poster",
  "src",
  "xlink:href",
]);
/** Attributes read as code, styles, documents or lists of addresses, where escaping does not make a value harmless. */
const CODE_ATTRIBUTE = /^(on.*|style|srcdoc|srcset|ping|http-equiv|content)$/;
/** Elements whose content is not read as HTML text. */
const RAW_ELEMENTS: ReadonlySet<string> = new Set([
  "iframe",
  "noembed",
  "noframes",
  "noscript",
  "plaintext",
  "script",
  "style",
  "svg",
  "math",
  "template",
  "textarea",
  "title",
  "xmp",
]);

const TAG_OPEN = /<(\/?)([a-z][^\s/>]*)/iy;
const ATTRIBUTE = /[\s/]*([^\s/>=][^\s/>=]*)(\s*=\s*)?/y;

function refuse(why: string): never {
  throw new AppError("template_invalid", { param: "html", detail: why });
}

/**
 * Reads the HTML part as a browser would, in the parts that matter here, and
 * answers what each placeholder's place takes. A placeholder is given as its
 * offset. One in a place where escaping is not enough is refused: in a
 * script, a style, a comment, a tag or attribute name, an unquoted value or
 * an event handler.
 */
export function htmlPlacesOf(
  html: string,
  placeholders: readonly number[],
): readonly HtmlPlace[] {
  const places = new Map<number, HtmlPlace>();
  const within = (from: number, to: number) =>
    placeholders.filter((offset) => offset >= from && offset < to);
  const allow = (from: number, to: number, place: HtmlPlace) => {
    for (const offset of within(from, to)) places.set(offset, place);
  };

  let position = 0;
  while (position < html.length) {
    const next = html.indexOf("<", position);
    const textEnd = next === -1 ? html.length : next;
    allow(position, textEnd, HTML_PLACE.text);
    if (next === -1) break;
    position = markupEnd(html, next, allow);
  }

  return placeholders.map((offset) => {
    const place = places.get(offset);
    if (place !== undefined) return place;
    const near = html.slice(offset, html.indexOf("}}", offset) + 2);
    return refuse(
      `\`${near}\` is in a place where a value could act as code: use it in text or in a quoted attribute.`,
    );
  });
}

type Allow = (from: number, to: number, place: HtmlPlace) => void;

function commentEnd(html: string, start: number): number {
  const close = html.indexOf("-->", start + 4);
  const end = close === -1 ? html.length : close + 3;
  const comment = html.slice(start, end);
  if (/^<!---?>/.test(comment) || comment.includes("--!>")) {
    refuse("A comment in the HTML ends where browsers do not agree.");
  }
  return end;
}

/** Where the markup that starts at `start` ends; places in it are allowed only inside quoted attribute values. */
function markupEnd(html: string, start: number, allow: Allow): number {
  if (html.startsWith("<!--", start)) return commentEnd(html, start);
  TAG_OPEN.lastIndex = start;
  const tag = TAG_OPEN.exec(html);
  if (tag === null) {
    const isMarkup = /^<[!?/]/.test(html.slice(start, start + 2));
    if (!isMarkup) return start + 1;
    const end = html.indexOf(">", start);
    return end === -1 ? html.length : end + 1;
  }
  const [opened, slash, name = ""] = tag;
  const end = attributesEnd(html, start + opened.length, allow);
  const element = name.toLowerCase();
  if (slash === "/" || !RAW_ELEMENTS.has(element)) return end;
  const close = html.toLowerCase().indexOf(`</${element}`, end);
  return close === -1 ? html.length : close;
}

function attributesEnd(html: string, start: number, allow: Allow): number {
  let position = start;
  while (position < html.length) {
    ATTRIBUTE.lastIndex = position;
    const attribute = ATTRIBUTE.exec(html);
    if (attribute === null) {
      const end = html.indexOf(">", position);
      return end === -1 ? html.length : end + 1;
    }
    const [read, name = "", equals] = attribute;
    position += read.length;
    if (equals === undefined) continue;
    const quote = html[position];
    if (quote !== '"' && quote !== "'") {
      const unquoted = /[^\s>]*/y;
      unquoted.lastIndex = position;
      position += unquoted.exec(html)?.[0].length ?? 0;
      continue;
    }
    const close = html.indexOf(quote, position + 1);
    if (close === -1) return html.length;
    allowValue(html, name.toLowerCase(), [position + 1, close], allow);
    position = close + 1;
  }
  return position;
}

function allowValue(
  html: string,
  name: string,
  [from, to]: readonly [number, number],
  allow: Allow,
): void {
  if (CODE_ATTRIBUTE.test(name) || name.includes("{{")) return;
  /** Once the scheme and the host are the template's own, a value can only fill in the rest. */
  const hasOwnHost = /^\s*https?:\/\/[^\s/?#{}]+[/?#]/i.test(
    html.slice(from, to),
  );
  const isLink = LINK_ATTRIBUTES.has(name) && !hasOwnHost;
  allow(from, to, isLink ? HTML_PLACE.link : HTML_PLACE.text);
}
