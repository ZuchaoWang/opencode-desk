// The preview kind of a file, inferred from its extension. The `pdf` and
// `office` tables must match the server's (`backend/src/previews/convert.ts`)
// exactly: only those two kinds may call the preview route, and a mismatch
// there answers 415. The other kinds are fetched from the raw route, which
// serves any file, so their tables may carry the brief's extras (`.bmp`
// image, `.xml` text).

export type PreviewKind = "pdf" | "markdown" | "image" | "csv" | "text" | "office" | "none";

const PDF_EXTENSIONS = new Set([".pdf"]);
const MARKDOWN_EXTENSIONS = new Set([".md", ".markdown"]);
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp"]);
const CSV_EXTENSIONS = new Set([".csv", ".tsv"]);
const TEXT_EXTENSIONS = new Set([
  ".txt",
  ".log",
  ".json",
  ".xml",
  ".yaml",
  ".yml",
  ".toml",
  ".ini",
  ".conf",
]);
const OFFICE_EXTENSIONS = new Set([".docx", ".doc", ".pptx", ".ppt", ".xlsx", ".xls"]);

export function previewKindFor(name: string): PreviewKind {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "none";
  const extension = name.slice(dot).toLowerCase();
  if (PDF_EXTENSIONS.has(extension)) return "pdf";
  if (MARKDOWN_EXTENSIONS.has(extension)) return "markdown";
  if (IMAGE_EXTENSIONS.has(extension)) return "image";
  if (CSV_EXTENSIONS.has(extension)) return "csv";
  if (TEXT_EXTENSIONS.has(extension)) return "text";
  if (OFFICE_EXTENSIONS.has(extension)) return "office";
  return "none";
}

// `pdf` and `office` come from the preview route (PDF bytes, Office converted
// to PDF); the server answers 415 for every other kind there.
export function previewKindUsesPreviewUrl(kind: PreviewKind): kind is "pdf" | "office" {
  return kind === "pdf" || kind === "office";
}

// These four are rendered by the browser from the original bytes.
export function previewKindUsesRawUrl(
  kind: PreviewKind,
): kind is "markdown" | "image" | "csv" | "text" {
  return kind === "markdown" || kind === "image" || kind === "csv" || kind === "text";
}
