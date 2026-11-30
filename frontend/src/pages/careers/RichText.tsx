import { createElement, Fragment, type ReactNode } from "react";

// An opening's description may be simple HTML (the Job Openings editor's rich text). On a public page it is never put in
// the page as HTML: it is read with DOMParser (which runs nothing) and rebuilt as React elements from a short list of
// harmless tags; everything else keeps only its text. Plain text keeps its line breaks.

const TAGS: Record<string, { tag: string; className?: string }> = {
  p: { tag: "p", className: "mb-3 last:mb-0" },
  div: { tag: "div", className: "mb-3 last:mb-0" },
  br: { tag: "br" },
  ul: { tag: "ul", className: "mb-3 list-disc space-y-1 pl-5 last:mb-0" },
  ol: { tag: "ol", className: "mb-3 list-decimal space-y-1 pl-5 last:mb-0" },
  li: { tag: "li" },
  strong: { tag: "strong", className: "font-semibold text-slate-900" },
  b: { tag: "strong", className: "font-semibold text-slate-900" },
  em: { tag: "em" },
  i: { tag: "em" },
  u: { tag: "u" },
  h1: { tag: "h3", className: "mb-2 mt-4 text-[15px] font-semibold text-slate-900 first:mt-0" },
  h2: { tag: "h3", className: "mb-2 mt-4 text-[15px] font-semibold text-slate-900 first:mt-0" },
  h3: { tag: "h4", className: "mb-1.5 mt-3 text-sm font-semibold text-slate-900 first:mt-0" },
  h4: { tag: "h4", className: "mb-1.5 mt-3 text-sm font-semibold text-slate-900 first:mt-0" },
  blockquote: { tag: "blockquote", className: "mb-3 border-l-2 border-slate-200 pl-3 text-slate-600" },
};

/** Tags whose content is not text a reader should see. */
const DROP = new Set(["script", "style", "iframe", "object", "embed", "template", "noscript", "svg", "math", "head"]);

const looksLikeHtml = (text: string) => /<\/?[a-z][\s\S]*?>/i.test(text);

function rebuild(node: Node, key: string): ReactNode {
  if (node.nodeType === 3) return node.textContent;
  if (node.nodeType !== 1) return null;
  const el = node as Element;
  const name = el.tagName.toLowerCase();
  if (DROP.has(name)) return null;
  const children = Array.from(el.childNodes).map((c, i) => rebuild(c, `${key}.${i}`));
  const known = TAGS[name];
  if (!known) return createElement(Fragment, { key }, ...children);
  if (known.tag === "br") return createElement("br", { key });
  return createElement(known.tag, { key, className: known.className }, ...children);
}

/** The React elements of a description (exported for the tests). */
export function richTextNodes(text: string): ReactNode {
  const source = text.trim();
  if (!source) return null;
  if (!looksLikeHtml(source) || typeof DOMParser === "undefined") {
    return source.split(/\n{2,}/).map((para, i) => (
      <p key={i} className="mb-3 whitespace-pre-line last:mb-0">
        {para}
      </p>
    ));
  }
  const doc = new DOMParser().parseFromString(source, "text/html");
  return Array.from(doc.body.childNodes).map((c, i) => rebuild(c, String(i)));
}

export default function RichText({ text, className, testId }: { text: string; className?: string; testId?: string }) {
  const nodes = richTextNodes(text);
  if (!nodes) return null;
  return (
    <div className={className} data-testid={testId}>
      {nodes}
    </div>
  );
}
