import { AppError } from "../errors";

/** What a value put at one place in an HTML part must be. */
export const HTML_PLACE = {
  /** Any value: escaped, it can only be text. */
  text: "text",
  /** The start of an address: only an http or https URL. */
  link: "link",
} as const;
export type HtmlPlace = (typeof HTML_PLACE)[keyof typeof HTML_PLACE];

/** Attributes a browser only shows, measures or matches by, on any element but those below. */
const TEXT_ATTRIBUTE =
  /^(abbr|align|alt|bgcolor|border|cellpadding|cellspacing|class|color|cols|colspan|datetime|dir|face|height|id|label|lang|name|nowrap|placeholder|role|rows|rowspan|scope|size|span|start|summary|title|valign|value|width|(aria|data)-[a-z0-9-]+)$/;
/** Attributes that hold one address, and the elements they may be filled in on. */
const ADDRESS_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
  action: ["form"],
  background: ["body", "table", "tbody", "td", "tfoot", "th", "thead", "tr"],
  cite: ["blockquote", "del", "ins", "q"],
  formaction: ["button", "input"],
  href: ["a", "area"],
  poster: ["video"],
  src: ["audio", "img", "input", "source", "track", "video"],
};
/** Elements that load or run something, or change how the rest is read: no value belongs in their tags. */
const CLOSED_ELEMENT =
  /^(animate.*|applet|base|embed|frame|iframe|link|meta|object|param|script|set|style)$/;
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

/** HTML has these five spaces only (WHATWG HTML, 13.2.5): `\s` also takes a no-break space, which a browser reads as part of a name or a value. */
const TAG_OPEN = /<(\/?)([a-z][^\t\n\f\r />]*)/iy;
const ATTRIBUTE =
  /[\t\n\f\r /]*([^\t\n\f\r />][^\t\n\f\r />=]*)([\t\n\f\r ]*=[\t\n\f\r ]*)?/y;
const UNQUOTED = /[^\t\n\f\r >]*/y;
const LEADING_SPACE = /^[\t\n\f\r ]*/;
/** Read as it is written: a scheme or a host spelled with entities or line breaks is not taken for one. */
const OWN_HOST = /^[\t\n\f\r ]*https?:\/\/[^\s/?#{}\\&@]+[/?#]/i;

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
  /** Both the placeholders and the places come in the order of the HTML, so each is looked at once. */
  let index = 0;
  const allow = (from: number, to: number, place: HtmlPlace) => {
    for (; index < placeholders.length; index += 1) {
      const offset = placeholders[index] ?? to;
      if (offset >= to) return;
      if (offset >= from) places.set(offset, place);
    }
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
      `\`${near}\` is in a place where a value could act as code. Use it in text, in a quoted attribute such as title, at the start of a link, or after https://your.host/ in one.`,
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
    if (html.startsWith("{{", start + 1)) return html.indexOf("}}", start);
    if (!isMarkup) return start + 1;
    const end = html.indexOf(">", start);
    return end === -1 ? html.length : end + 1;
  }
  const [opened, slash, name = ""] = tag;
  const element = name.toLowerCase();
  const end = attributesEnd(html, start + opened.length, element, allow);
  const isSelfClosed =
    (element === "svg" || element === "math") && html.startsWith("/>", end - 2);
  if (slash === "/" || isSelfClosed || !RAW_ELEMENTS.has(element)) return end;
  return rawEnd(html, element, end);
}

/** Searched in the HTML as it is: a changed copy, in lower case for one, can have other offsets. */
function rawEnd(html: string, element: string, start: number): number {
  const close = new RegExp(`</${element}(?=[\\t\\n\\f\\r />])`, "gi");
  close.lastIndex = start;
  const end = close.exec(html)?.index ?? html.length;
  const script = element === "script" ? html.slice(start, end) : "";
  const comment = script.indexOf("<!--");
  if (comment !== -1 && /<script/i.test(script.slice(comment))) {
    refuse("A script in the HTML ends where browsers do not agree.");
  }
  return end;
}

function attributesEnd(
  html: string,
  start: number,
  element: string,
  allow: Allow,
): number {
  let position = start;
  while (position < html.length) {
    ATTRIBUTE.lastIndex = position;
    const read = ATTRIBUTE.exec(html);
    if (read === null) {
      const end = html.indexOf(">", position);
      return end === -1 ? html.length : end + 1;
    }
    const [text, name = "", equals] = read;
    position += text.length;
    if (equals === undefined) continue;
    const quote = html[position];
    if (quote !== '"' && quote !== "'") {
      UNQUOTED.lastIndex = position;
      position += UNQUOTED.exec(html)?.[0].length ?? 0;
      continue;
    }
    const close = html.indexOf(quote, position + 1);
    if (close === -1) return html.length;
    const attribute = { element, name: name.toLowerCase() };
    allowValue(html, attribute, [position + 1, close], allow);
    position = close + 1;
  }
  return position;
}

/** An attribute that is not listed takes no value. An address takes a whole `url` at its start, or any value once its scheme and host are the template's own. */
function allowValue(
  html: string,
  { element, name }: { readonly element: string; readonly name: string },
  [from, to]: readonly [number, number],
  allow: Allow,
): void {
  if (CLOSED_ELEMENT.test(element)) return;
  if (TEXT_ATTRIBUTE.test(name)) {
    allow(from, to, HTML_PLACE.text);
    return;
  }
  const isAddress =
    Object.hasOwn(ADDRESS_ATTRIBUTES, name) &&
    ADDRESS_ATTRIBUTES[name]?.includes(element);
  if (!isAddress) return;
  const value = html.slice(from, to);
  const ownHost = OWN_HOST.exec(value)?.[0];
  if (ownHost !== undefined) {
    allow(from + ownHost.length, to, HTML_PLACE.text);
    return;
  }
  const start = from + (LEADING_SPACE.exec(value)?.[0].length ?? 0);
  allow(start, start + 1, HTML_PLACE.link);
}
