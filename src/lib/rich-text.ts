import sanitizeHtml from "sanitize-html";
import { marked } from "marked";
export const HTML_MARKER = "<!--cms-html-->";
export function cleanHtml(html: string) {
  return sanitizeHtml(html, { allowedTags: [...sanitizeHtml.defaults.allowedTags, "img", "iframe", "s", "u"], allowedAttributes: { a: ["href", "title", "target", "rel"], img: ["src", "alt", "title", "width", "height", "data-media-id", "data-public-id"], iframe: ["src", "width", "height", "allowfullscreen", "title"], td: ["colspan", "rowspan"], th: ["colspan", "rowspan"] }, allowedSchemes: ["https", "http", "mailto", "tel"], allowedSchemesByTag: { img: ["https", "http"], iframe: ["https"] }, allowedIframeHostnames: ["www.youtube.com", "www.youtube-nocookie.com"], allowProtocolRelative: false });
}
export function editorHtml(value: string) { return cleanHtml(value.startsWith(HTML_MARKER) ? value.slice(HTML_MARKER.length) : marked.parse(value, { async: false })); }
