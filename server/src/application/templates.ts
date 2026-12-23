import type {
  RenderedTemplate,
  Template,
  TemplateInput,
  TemplateValues,
  TemplateVariable,
} from "../../../client/src/types";
import {
  TEMPLATE_LIMITS,
  VARIABLE_TYPE,
  type VariableType,
} from "../constants";
import { AppError } from "../errors";
import { HTML_PLACE, htmlPlacesOf } from "./template-html";

const OPEN = "{{";
const CLOSE = "}}";
export const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

interface Placeholder {
  readonly name: string;
  readonly start: number;
  readonly end: number;
}

type Part = "subject" | "text" | "html";

function invalid(param: string, detail: string): never {
  throw new AppError("template_invalid", { param, detail });
}

/** `{{name}}`, with spaces allowed inside the braces. Nothing else is understood, so a template holds no logic and no way around escaping. */
function placeholdersOf(source: string, part: Part): readonly Placeholder[] {
  const found: Placeholder[] = [];
  let start = source.indexOf(OPEN);
  while (start !== -1) {
    const close = source.indexOf(CLOSE, start);
    const name = source.slice(start + OPEN.length, close).trim();
    if (close === -1 || !VARIABLE_NAME.test(name)) {
      invalid(part, "Only `{{name}}` can stand between double braces.");
    }
    const end = close + CLOSE.length;
    found.push({ name, start, end });
    start = source.indexOf(OPEN, end);
  }
  return found;
}

function isHttpUrl(value: string): boolean {
  const url = /^https?:\/\/\S+$/i.test(value) ? URL.parse(value) : null;
  return url !== null && url.username === "" && url.password === "";
}

/** The value as text, or `null` when it is not of the variable's type. */
function textOf(type: VariableType, value: string | number): string | null {
  if (type === VARIABLE_TYPE.number) {
    return typeof value === "number" ? String(value) : null;
  }
  if (type === VARIABLE_TYPE.url) {
    return typeof value === "string" && isHttpUrl(value) ? value : null;
  }
  return String(value);
}

/** Refuses a template whose placeholders are not declared, or stand where a value could act as code. */
export function checkTemplate(template: TemplateInput): void {
  const html = template.html ?? "";
  const sources = [template.subject, template.text, html];
  const bytes = Buffer.byteLength(sources.join(""));
  if (bytes > TEMPLATE_LIMITS.bytes) {
    invalid("html", `A template is at most ${TEMPLATE_LIMITS.bytes} bytes.`);
  }
  const variables = template.variables ?? [];
  const typeOf = new Map(variables.map(({ name, type }) => [name, type]));
  if (typeOf.size < variables.length) {
    invalid("variables", "Each variable is declared once.");
  }
  for (const { name, type, default: value } of variables) {
    if (value !== undefined && textOf(type, value) === null) {
      invalid("variables", `The default of \`${name}\` is not a ${type}.`);
    }
  }
  const declared = (part: Part, source: string) => {
    const placeholders = placeholdersOf(source, part);
    const unknown = placeholders.find(({ name }) => !typeOf.has(name));
    if (unknown) invalid(part, `\`${unknown.name}\` is not in \`variables\`.`);
    return placeholders;
  };
  declared("subject", template.subject);
  declared("text", template.text);
  const inHtml = declared("html", html);
  const places = htmlPlacesOf(
    html,
    inHtml.map(({ start }) => start),
  );
  for (const [index, { name }] of inHtml.entries()) {
    const isLink = places[index] === HTML_PLACE.link;
    if (isLink && typeOf.get(name) !== VARIABLE_TYPE.url) {
      invalid("html", `\`${name}\` is used as a link, so its type is \`url\`.`);
    }
  }
}

function valuesInvalid(name: string, detail: string): never {
  throw new AppError("template_values_invalid", {
    param: `values.${name}`,
    detail,
  });
}

function resolved(
  variables: readonly TemplateVariable[],
  given: TemplateValues,
): ReadonlyMap<string, string> {
  const names = new Set(variables.map(({ name }) => name));
  const unknown = Object.keys(given).find((name) => !names.has(name));
  if (unknown !== undefined) {
    valuesInvalid(unknown, "The template has no variable with this name.");
  }
  const texts = new Map<string, string>();
  for (const { name, type, default: fallback } of variables) {
    const value = Object.hasOwn(given, name) ? given[name] : fallback;
    if (value === undefined) {
      valuesInvalid(name, `\`${name}\` needs a value.`);
    }
    const text = textOf(type, value);
    if (text === null) valuesInvalid(name, `\`${name}\` is not a ${type}.`);
    texts.set(name, text);
  }
  return texts;
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#x27;",
  "`": "&#x60;",
};

const escapeHtml = (value: string) =>
  value.replace(/[&<>"'`]/g, (character) => HTML_ESCAPES[character] ?? "");

function filled(
  source: string,
  part: Part,
  textFor: (name: string) => string,
): string {
  let out = "";
  let position = 0;
  for (const { name, start, end } of placeholdersOf(source, part)) {
    out += source.slice(position, start) + textFor(name);
    if (out.length > TEMPLATE_LIMITS.renderedLength) {
      valuesInvalid(name, "The message would be too long with these values.");
    }
    position = end;
  }
  return out + source.slice(position);
}

/** Values are escaped in the HTML part and put as they are in the subject and the plain text, which are not HTML. */
export function renderTemplate(
  template: Pick<Template, "subject" | "text" | "html" | "variables">,
  given: TemplateValues,
): RenderedTemplate {
  const values = resolved(template.variables, given);
  const plain = (name: string) => values.get(name) ?? "";
  const { html } = template;
  return {
    subject: filled(template.subject, "subject", plain),
    text: filled(template.text, "text", plain),
    html:
      html === null
        ? null
        : filled(html, "html", (name) => escapeHtml(plain(name))),
  };
}
