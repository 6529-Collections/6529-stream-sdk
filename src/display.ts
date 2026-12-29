// SPDX-License-Identifier: Apache-2.0

/** How a page may show a verified file without giving the file power over the page. */
export interface DisplayAdvice {
  /**
   * - `"image"`: a raster image. Show it with `<img>` from a blob or data URL.
   * - `"svg"`: an SVG. Show it ONLY with `<img>` (scripts in it then do not run). Never inline
   *   it into the page and never open it as a document from your own origin.
   * - `"document"`: HTML or a script: active content. Show it ONLY in an `<iframe>` with the
   *   `sandbox` attribute and WITHOUT `allow-same-origin`, from a blob or `srcdoc`.
   * - `"media"`: audio or video, for `<audio>` / `<video>`.
   * - `"text"`: plain text or JSON. Show it as text, never as HTML.
   * - `"download"`: anything else. Offer it as a download; do not render it.
   */
  readonly kind: "image" | "svg" | "document" | "media" | "text" | "download";
  /** True for content that can run code if it is given the page's origin. */
  readonly active: boolean;
  /** The `sandbox` attribute to use for `"document"`; null otherwise. */
  readonly iframeSandbox: string | null;
}

/**
 * How to show a file of a given MIME type without giving it power over your page. "Verified"
 * means the bytes are the ones the work commits to, and such a file can still run code in a
 * page.
 *
 * The content store accepts any type, including `image/svg+xml`, `text/html` and
 * `text/javascript`, and those can run code. A page that inlines a verified SVG, sets it as
 * `innerHTML`, or serves a verified HTML file from its own origin gives the creator's file the
 * page's cookies and wallet connection.
 *
 * Contract: the MIME type is the one declared in the file's manifest
 * ([`ContentStore.registerManifest`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/content/ContentStore.sol)),
 * limited by the store to lowercase letters, digits and `+-._/`.
 */
export function displayAdvice(mimeType: string): DisplayAdvice {
  const type = mimeType.toLowerCase().split(";")[0]?.trim() ?? "";
  if (type === "image/svg+xml") return { kind: "svg", active: true, iframeSandbox: null };
  if (type.startsWith("image/")) return { kind: "image", active: false, iframeSandbox: null };
  if (type === "text/html" || type === "application/xhtml+xml" || type.endsWith("javascript") || type.endsWith("ecmascript") || type.endsWith("+xml") || type === "application/xml" || type === "text/xml") {
    return { kind: "document", active: true, iframeSandbox: "allow-scripts" };
  }
  if (type.startsWith("audio/") || type.startsWith("video/")) return { kind: "media", active: false, iframeSandbox: null };
  if (type === "application/json" || type.startsWith("text/")) return { kind: "text", active: false, iframeSandbox: null };
  return { kind: "download", active: false, iframeSandbox: null };
}
