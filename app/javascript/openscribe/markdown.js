import { marked } from "marked";
import DOMPurify from "dompurify";

marked.setOptions({
  gfm: true,
  breaks: true,
});

export function renderMarkdown(markdown, writing = false) {
  const content = DOMPurify.sanitize(marked.parse(markdown || ""), {
    ALLOWED_TAGS: ["p", "br", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li",
      "b", "strong", "i", "em", "del", "hr", "blockquote", "code", "pre", "a",
      "table", "thead", "tbody", "tr", "td", "th"],
    ALLOWED_ATTR: ["href", "title", "start"],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    RETURN_DOM: true,
  });

  if (writing) {
    const caret = document.createElement("span");
    caret.className = "os-caret";
    caret.setAttribute("aria-hidden", "true");
    const blocks = content.querySelectorAll("p, li, h1, h2, h3, h4, h5, h6, blockquote, code");
    (blocks[blocks.length - 1] || content).append(caret);
  }
  return content.innerHTML;
}

export function formatRelativeTime(isoString) {
  if (!isoString) return "";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return "";

  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.round(diffMs / 60000);

  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.round(diffHr / 24);
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 7) return `${diffDays}d ago`;

  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function formatVisitDate(isoString) {
  if (!isoString) return "";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function noteToMarkdown(note) {
  if (!note || !Array.isArray(note.sections)) return "";
  return note.sections
    .map((s) => `## ${s.title}\n\n${(s.markdown || "").trim()}`)
    .join("\n\n");
}
