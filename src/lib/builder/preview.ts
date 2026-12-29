import type { AiFile, AiFiles } from "@/lib/aiApi";
import { dirname, getExtension, IMAGE_EXTENSIONS } from "./staticFiles";

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";

const TRANSPARENT_PIXEL =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/**
 * Locks the preview iframe down to inline resources only. Local stylesheets,
 * scripts, and images are already inlined as data URLs, so anything still
 * pointing at the network is blocked by the browser itself.
 */
const PREVIEW_CSP = [
  "default-src 'none'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data:",
  "style-src 'unsafe-inline'",
  "script-src 'unsafe-inline' 'unsafe-eval'",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

/**
 * Tiny runtime guard injected before any page script: keeps links from
 * navigating the preview iframe away and stops form submissions. In-page
 * hash links keep working.
 */
const PREVIEW_RUNTIME = `(function () {
  var doc = document;
  function handleHashLink(href) {
    if (href === "#") {
      window.scrollTo(0, 0);
      return;
    }
    var id = href.slice(1);
    try { id = decodeURIComponent(id); } catch (err) {}
    if (!id) {
      window.scrollTo(0, 0);
      return;
    }
    var targetEl = doc.getElementById(id);
    if (!targetEl) {
      var named = doc.getElementsByName(id);
      targetEl = named && named.length ? named[0] : null;
    }
    if (targetEl && targetEl.scrollIntoView) {
      targetEl.scrollIntoView();
    } else {
      window.scrollTo(0, 0);
    }
  }
  function blockNavigation(event) {
    var target = event.target;
    var anchor = target && target.closest ? target.closest("a[href], area[href]") : null;
    if (!anchor) return;
    var href = anchor.getAttribute("href") || "";
    if (href.charAt(0) === "#") {
      event.preventDefault();
      handleHashLink(href);
      return;
    }
    event.preventDefault();
  }
  doc.addEventListener("click", blockNavigation, true);
  doc.addEventListener("auxclick", blockNavigation, true);
  doc.addEventListener("submit", function (event) { event.preventDefault(); }, true);
  function createMemoryStorage() {
    var store = {};
    return {
      getItem: function (key) {
        key = String(key);
        return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null;
      },
      setItem: function (key, value) {
        store[String(key)] = String(value);
      },
      removeItem: function (key) {
        delete store[String(key)];
      },
      clear: function () {
        store = {};
      },
      key: function (index) {
        var keys = Object.keys(store);
        return index >= 0 && index < keys.length ? keys[index] : null;
      },
      get length() {
        return Object.keys(store).length;
      }
    };
  }
  function installMemoryStorage(name) {
    var usable = false;
    try {
      var existing = window[name];
      if (existing) {
        var probe = "__preview_probe__";
        existing.setItem(probe, "1");
        existing.removeItem(probe);
        usable = true;
      }
    } catch (err) {
      usable = false;
    }
    if (usable) return;
    try {
      Object.defineProperty(window, name, {
        value: createMemoryStorage(),
        configurable: true,
        enumerable: true
      });
    } catch (err) {}
  }
  installMemoryStorage("localStorage");
  installMemoryStorage("sessionStorage");
})();`;

const CSS_URL_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]*))\s*\)/gi;
const CSS_IMPORT_RE =
  /@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]+))\s*\)|"([^"]*)"|'([^']*)')\s*([^;]*);/gi;

type ResourceResolution =
  | { kind: "local"; path: string; file: AiFile }
  | { kind: "passthrough" }
  | { kind: "blocked" };

interface PreviewContext {
  doc: Document;
  files: AiFiles;
  pageDir: string;
  entryPath: string;
  /** Classic deferred scripts collected in document order for end-of-body run. */
  deferredScripts: Element[];
}

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

/** Converts a draft file into a self-contained `data:` URL for the preview. */
export function fileToDataUrl(filePath: string, file: AiFile): string {
  if (file.isBinary) {
    if (/^data:/i.test(file.content)) return file.content;
    const contentType = file.contentType || "application/octet-stream";
    return `data:${contentType};base64,${file.content}`;
  }
  if (/^data:/i.test(file.content)) return file.content;
  const extension = getExtension(filePath);
  const mime =
    IMAGE_EXTENSIONS[extension] ??
    file.contentType?.split(";")[0]?.trim() ??
    "application/octet-stream";
  return `data:${mime};base64,${encodeUtf8Base64(file.content)}`;
}

function normalizeRelativePath(ref: string, fromDir: string): string | null {
  const segments = ref.startsWith("/") || !fromDir ? [] : fromDir.split("/");
  for (const part of ref.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    segments.push(part);
  }
  return segments.join("/");
}

/**
 * Classifies a URL found in the draft HTML/CSS:
 * - local: points at a file in the draft map (caller inlines it)
 * - passthrough: `#fragment`, `data:`, or `blob:` (no network)
 * - blocked: external or missing (caller neutralizes it)
 */
function resolveResource(
  raw: string,
  fromDir: string,
  files: AiFiles,
): ResourceResolution {
  const value = raw.trim();
  if (!value) return { kind: "blocked" };
  if (value.startsWith("#")) return { kind: "passthrough" };
  if (/^data:/i.test(value) || /^blob:/i.test(value)) return { kind: "passthrough" };
  if (value.startsWith("//")) return { kind: "blocked" };
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) return { kind: "blocked" };

  const withoutSuffix = value.split("#")[0].split("?")[0];
  if (!withoutSuffix || withoutSuffix.endsWith("/")) return { kind: "blocked" };

  const candidates: string[] = [withoutSuffix];
  try {
    const decoded = decodeURIComponent(withoutSuffix);
    if (decoded !== withoutSuffix) candidates.unshift(decoded);
  } catch {
    // Keep the raw path when it is not valid percent-encoding.
  }

  for (const candidate of candidates) {
    const normalized = normalizeRelativePath(candidate, fromDir);
    if (!normalized) continue;
    if (Object.prototype.hasOwnProperty.call(files, normalized)) {
      return { kind: "local", path: normalized, file: files[normalized] };
    }
  }
  return { kind: "blocked" };
}

function inlineCssUrls(
  css: string,
  fromDir: string,
  files: AiFiles,
): string {
  return css.replace(
    CSS_URL_RE,
    (match, dq: string | undefined, sq: string | undefined, bare: string | undefined) => {
      const raw = (dq ?? sq ?? bare ?? "").trim();
      if (!raw) return match;
      if (raw.startsWith("#")) return match;
      if (/^data:/i.test(raw) || /^blob:/i.test(raw)) return match;
      const resolved = resolveResource(raw, fromDir, files);
      if (resolved.kind === "local") {
        return `url("${fileToDataUrl(resolved.path, resolved.file)}")`;
      }
      return `url("${TRANSPARENT_PIXEL}")`;
    },
  );
}

function inlineCss(
  css: string,
  fromDir: string,
  files: AiFiles,
  stack: Set<string>,
  depth: number,
): string {
  let output = css;

  if (depth <= 4) {
    output = output.replace(
      CSS_IMPORT_RE,
      (
        _match,
        a: string | undefined,
        b: string | undefined,
        c: string | undefined,
        d: string | undefined,
        e: string | undefined,
        mediaRaw: string | undefined,
      ) => {
        const raw = (a ?? b ?? c ?? d ?? e ?? "").trim();
        const media = (mediaRaw ?? "").trim();
        const resolved = resolveResource(raw, fromDir, files);
        if (resolved.kind !== "local" || resolved.file.isBinary) return "";
        if (getExtension(resolved.path) !== ".css") return "";
        if (stack.has(resolved.path)) return "";
        const nextStack = new Set(stack);
        nextStack.add(resolved.path);
        const imported = inlineCss(
          resolved.file.content,
          dirname(resolved.path),
          files,
          nextStack,
          depth + 1,
        );
        if (media && !/(layer|supports)\s*\(/i.test(media)) {
          return `@media ${media} {\n${imported}\n}`;
        }
        return imported;
      },
    );
  } else {
    output = output.replace(CSS_IMPORT_RE, "");
  }

  return inlineCssUrls(output, fromDir, files);
}

function escapeStyleText(css: string): string {
  return css.replace(/<\/style/gi, "<\\/style");
}

function escapeScriptText(code: string): string {
  return code
    .replace(/<\/script/gi, "<\\/script")
    .replace(/<!--/g, "<\\!--");
}

function resolveAttrValue(
  raw: string | null,
  ctx: PreviewContext,
): string | null | undefined {
  if (raw === null) return undefined;
  const resolved = resolveResource(raw, ctx.pageDir, ctx.files);
  if (resolved.kind === "local") return fileToDataUrl(resolved.path, resolved.file);
  if (resolved.kind === "passthrough" && /^(data|blob):/i.test(raw.trim())) {
    return raw;
  }
  return null;
}

function rewriteAttr(el: Element, attr: string, ctx: PreviewContext): void {
  if (!el.hasAttribute(attr)) return;
  const next = resolveAttrValue(el.getAttribute(attr), ctx);
  if (next === null) {
    el.removeAttribute(attr);
  } else if (typeof next === "string") {
    el.setAttribute(attr, next);
  }
}

/**
 * `srcset` candidates are collapsed to the first local candidate on `src`
 * and then removed: data URLs contain commas, which srcset cannot carry.
 */
function rewriteSrcset(el: Element, ctx: PreviewContext): void {
  if (!el.hasAttribute("srcset")) return;
  const raw = el.getAttribute("srcset") ?? "";
  el.removeAttribute("srcset");
  if (el.getAttribute("src")) return;
  const first = raw.split(",")[0]?.trim().split(/\s+/)[0] ?? "";
  if (!first) return;
  const next = resolveAttrValue(first, ctx);
  if (typeof next === "string") el.setAttribute("src", next);
}

function getSvgHref(el: Element): { attr: "href" | "xlink:href"; value: string } | null {
  const href = el.getAttribute("href");
  if (href !== null) return { attr: "href", value: href };
  const xlink =
    el.getAttribute("xlink:href") ??
    (el.hasAttributeNS(XLINK_NS, "href")
      ? el.getAttributeNS(XLINK_NS, "href")
      : null);
  if (xlink !== null) return { attr: "xlink:href", value: xlink };
  return null;
}

function removeSvgHref(el: Element): void {
  el.removeAttribute("href");
  el.removeAttribute("xlink:href");
  try {
    el.removeAttributeNS(XLINK_NS, "href");
  } catch {
    // Attribute was not namespaced.
  }
}

function setSvgHref(el: Element, attr: "href" | "xlink:href", value: string): void {
  if (attr === "href") {
    el.setAttribute("href", value);
  } else {
    el.setAttribute("xlink:href", value);
  }
}

function rewriteInlineStyle(el: Element, ctx: PreviewContext): void {
  const styleAttr = el.getAttribute("style");
  if (styleAttr && /url\(/i.test(styleAttr)) {
    el.setAttribute(
      "style",
      inlineCss(styleAttr, ctx.pageDir, ctx.files, new Set<string>(), 0),
    );
  }
}

function processElement(el: Element, ctx: PreviewContext, depth = 0): void {
  const tag = (el.localName || el.tagName || "").toLowerCase();
  const isSvg = el.namespaceURI === SVG_NS;

  switch (tag) {
    case "link": {
      const rel = (el.getAttribute("rel") ?? "").toLowerCase().split(/\s+/);
      const href = el.getAttribute("href");
      if (rel.includes("stylesheet")) {
        const resolved = href ? resolveResource(href, ctx.pageDir, ctx.files) : null;
        if (
          resolved &&
          resolved.kind === "local" &&
          !resolved.file.isBinary &&
          getExtension(resolved.path) === ".css"
        ) {
          const style = ctx.doc.createElement("style");
          const media = el.getAttribute("media");
          if (media) style.setAttribute("media", media);
          style.textContent = escapeStyleText(
            inlineCss(
              resolved.file.content,
              dirname(resolved.path),
              ctx.files,
              new Set([resolved.path]),
              0,
            ),
          );
          el.replaceWith(style);
        } else {
          // External, missing, or non-CSS stylesheets never hit the network.
          el.remove();
        }
      } else if (
        rel.includes("icon") ||
        rel.includes("apple-touch-icon") ||
        rel.includes("mask-icon")
      ) {
        rewriteAttr(el, "href", ctx);
        if (!el.hasAttribute("href")) el.remove();
      } else {
        // preload / prefetch / preconnect / manifest / canonical, etc.
        el.remove();
      }
      return;
    }

    case "style": {
      const css = inlineCss(
        el.textContent ?? "",
        ctx.pageDir,
        ctx.files,
        new Set([ctx.entryPath]),
        0,
      );
      el.textContent = escapeStyleText(css);
      return;
    }

    case "script": {
      if (isSvg) {
        const href = getSvgHref(el);
        if (!href) return;
        const resolved = resolveResource(href.value, ctx.pageDir, ctx.files);
        removeSvgHref(el);
        if (resolved.kind === "local" && !resolved.file.isBinary) {
          el.textContent = escapeScriptText(resolved.file.content);
        }
        return;
      }

      const type = (el.getAttribute("type") ?? "").trim().toLowerCase();
      const isClassicJs =
        type === "" ||
        type === "text/javascript" ||
        type === "application/javascript" ||
        type === "application/ecmascript" ||
        type === "text/ecmascript";
      const src = el.getAttribute("src");
      if (src === null) {
        if (isClassicJs || type === "module") {
          const inlineCode = el.textContent ?? "";
          if (inlineCode.includes("<!--") || /<\/script/i.test(inlineCode)) {
            el.textContent = escapeScriptText(inlineCode);
          }
        }
        return;
      }
      const resolved = resolveResource(src, ctx.pageDir, ctx.files);
      if (resolved.kind !== "local" || resolved.file.isBinary) {
        el.remove();
        return;
      }
      const code = escapeScriptText(resolved.file.content);
      const shouldDefer = isClassicJs && el.hasAttribute("defer");
      el.removeAttribute("src");
      for (const attr of [
        "integrity",
        "crossorigin",
        "referrerpolicy",
        "async",
        "defer",
      ]) {
        el.removeAttribute(attr);
      }
      el.textContent = code;
      if (shouldDefer && depth === 0) {
        // Inline classic scripts ignore `defer` and run immediately; move
        // them to the end of <body> in document order so DOM lookups work
        // without wrapping in DOMContentLoaded.
        ctx.deferredScripts.push(el);
      }
      return;
    }

    case "img": {
      rewriteAttr(el, "src", ctx);
      rewriteSrcset(el, ctx);
      rewriteInlineStyle(el, ctx);
      return;
    }

    case "source": {
      rewriteAttr(el, "src", ctx);
      rewriteSrcset(el, ctx);
      rewriteInlineStyle(el, ctx);
      return;
    }

    case "video": {
      rewriteAttr(el, "src", ctx);
      rewriteAttr(el, "poster", ctx);
      rewriteInlineStyle(el, ctx);
      return;
    }

    case "audio":
    case "input": {
      rewriteAttr(el, "src", ctx);
      rewriteInlineStyle(el, ctx);
      return;
    }

    case "track":
    case "iframe":
    case "frame":
    case "frameset":
    case "embed":
    case "object":
    case "applet":
    case "base": {
      el.remove();
      return;
    }

    case "a":
    case "area": {
      el.removeAttribute("ping");
      rewriteInlineStyle(el, ctx);
      return;
    }

    default:
      break;
  }

  if (isSvg) {
    if (tag === "image" || tag === "feimage") {
      const href = getSvgHref(el);
      if (href && !href.value.trim().startsWith("#")) {
        const resolved = resolveResource(href.value, ctx.pageDir, ctx.files);
        if (resolved.kind === "local") {
          setSvgHref(el, href.attr, fileToDataUrl(resolved.path, resolved.file));
        } else if (
          resolved.kind === "passthrough" &&
          /^(data|blob):/i.test(href.value.trim())
        ) {
          // Already inline.
        } else {
          removeSvgHref(el);
        }
      }
    } else if (tag === "use") {
      const href = getSvgHref(el);
      if (href && !href.value.trim().startsWith("#")) {
        removeSvgHref(el);
      }
    }

    for (const attr of [
      "fill",
      "stroke",
      "filter",
      "clip-path",
      "mask",
      "marker-start",
      "marker-mid",
      "marker-end",
      "cursor",
    ]) {
      const value = el.getAttribute(attr);
      if (value && /url\(/i.test(value)) {
        el.setAttribute(
          attr,
          inlineCss(value, ctx.pageDir, ctx.files, new Set<string>(), 0),
        );
      }
    }
  }

  if (el.hasAttribute("background")) {
    rewriteAttr(el, "background", ctx);
  }

  rewriteInlineStyle(el, ctx);
}

function processTree(root: Document | DocumentFragment, ctx: PreviewContext, depth = 0): void {
  const elements = Array.from(root.querySelectorAll("*"));
  for (const el of elements) {
    processElement(el, ctx, depth);
  }
  if (depth >= 2) return;
  for (const el of elements) {
    if ((el.localName || "").toLowerCase() !== "template") continue;
    const content = (el as HTMLTemplateElement).content;
    if (content) processTree(content, ctx, depth + 1);
  }
}

function buildFallbackDocument(message: string): string {
  const safe = message
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}" />
    <style>
      body {
        margin: 0;
        min-height: 100vh;
        display: grid;
        place-items: center;
        background: #fbfbf6;
        color: #1e5fa8;
        font-family: "JetBrains Mono", ui-monospace, Menlo, monospace;
        font-size: 12px;
      }
      div {
        border: 1.5px dashed rgba(30, 95, 168, 0.55);
        background: #f6f4ec;
        padding: 18px 22px;
        max-width: 28rem;
        text-align: center;
        line-height: 1.6;
      }
    </style>
  </head>
  <body>
    <div>${safe}</div>
  </body>
</html>`;
}

/**
 * Builds a fully self-contained `srcdoc` document from the draft file map.
 * Local stylesheets, scripts, @imports, CSS url() assets, images, and SVGs
 * are inlined as data URLs; external or missing resources are neutralized
 * and a strict CSP blocks anything left over — the preview makes zero
 * network calls.
 */
export function buildPreviewDocument(
  files: AiFiles,
  entryPath = "index.html",
): string {
  const entry = files[entryPath];
  if (!entry) {
    return buildFallbackDocument(
      "Add an index.html file to your project to see the live preview.",
    );
  }
  if (entry.isBinary) {
    return buildFallbackDocument(
      "index.html must be an HTML text file to render the preview.",
    );
  }
  if (typeof DOMParser === "undefined") {
    return entry.content;
  }

  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(entry.content, "text/html");
  } catch {
    return entry.content;
  }
  if (!doc.documentElement) return entry.content;

  const head = doc.head ?? doc.createElement("head");
  if (!doc.head) {
    doc.documentElement.insertBefore(head, doc.body ?? null);
  }

  doc.documentElement.removeAttribute("manifest");

  // Drop anything that loads by itself or can navigate away before the CSP
  // and runtime guard are installed.
  doc.querySelectorAll("base").forEach((node) => node.remove());
  doc.querySelectorAll("meta[http-equiv]").forEach((meta) => {
    const equiv = (meta.getAttribute("http-equiv") ?? "").trim().toLowerCase();
    if (equiv === "content-security-policy" || equiv === "refresh") {
      meta.remove();
    }
  });

  const csp = doc.createElement("meta");
  csp.setAttribute("http-equiv", "Content-Security-Policy");
  csp.setAttribute("content", PREVIEW_CSP);

  const runtime = doc.createElement("script");
  runtime.textContent = PREVIEW_RUNTIME;

  head.insertBefore(runtime, head.firstChild);
  head.insertBefore(csp, runtime);

  const ctx: PreviewContext = {
    doc,
    files,
    pageDir: dirname(entryPath),
    entryPath,
    deferredScripts: [],
  };

  processTree(doc, ctx);

  if (ctx.deferredScripts.length > 0) {
    let body = doc.body;
    if (!body) {
      body = doc.createElement("body");
      doc.documentElement.appendChild(body);
    }
    for (const script of ctx.deferredScripts) {
      body.appendChild(script);
    }
  }

  return `<!doctype html>\n${doc.documentElement.outerHTML}`;
}
