// The preview kind of a file, inferred from its extension. The `pdf` and
// `office` tables must match the server's (`backend/src/previews/convert.ts`)
// exactly: only those two kinds may call the preview route, and a mismatch
// there answers 415. The browser renders the other supported kinds from
// the raw route and decides which video and audio codecs it can play.
// Extensionless names, dotfiles, and unknown extensions use `auto`: the
// preview fetches the raw bytes and shows them as plain text only when they
// decode as UTF-8 without a NUL byte.

type RawKind = "markdown" | "image" | "video" | "audio" | "csv" | "text";
export type PreviewKind = "pdf" | "office" | RawKind | "auto" | "none";

const PDF_EXTENSIONS = new Set([".pdf"]);
const MARKDOWN_EXTENSIONS = new Set([".md", ".markdown"]);
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp"]);
const VIDEO_EXTENSIONS = new Set([".mp4", ".m4v", ".webm", ".ogv", ".mov", ".mkv"]);
const AUDIO_EXTENSIONS = new Set([
  ".mp3",
  ".wav",
  ".ogg",
  ".oga",
  ".opus",
  ".m4a",
  ".aac",
  ".flac",
  ".weba",
]);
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
// Known binary files that would fail the UTF-8 check anyway: answering none
// avoids fetching them when opened.
const BINARY_EXTENSIONS = new Set([
  ".zip",
  ".gz",
  ".tgz",
  ".bz2",
  ".xz",
  ".7z",
  ".rar",
  ".tar",
  ".zst",
  ".bin",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".wasm",
  ".o",
  ".a",
  ".class",
  ".jar",
  ".odt",
  ".ods",
  ".odp",
]);

export function previewKindFor(name: string): PreviewKind {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "auto";
  const extension = name.slice(dot).toLowerCase();
  if (PDF_EXTENSIONS.has(extension)) return "pdf";
  if (MARKDOWN_EXTENSIONS.has(extension)) return "markdown";
  if (IMAGE_EXTENSIONS.has(extension)) return "image";
  if (VIDEO_EXTENSIONS.has(extension)) return "video";
  if (AUDIO_EXTENSIONS.has(extension)) return "audio";
  if (CSV_EXTENSIONS.has(extension)) return "csv";
  if (TEXT_EXTENSIONS.has(extension)) return "text";
  if (OFFICE_EXTENSIONS.has(extension)) return "office";
  if (BINARY_EXTENSIONS.has(extension)) return "none";
  return "auto";
}

// `pdf` and `office` come from the preview route (PDF bytes, Office converted
// to PDF); the server answers 415 for every other kind there.
export function previewKindUsesPreviewUrl(kind: PreviewKind): kind is "pdf" | "office" {
  return kind === "pdf" || kind === "office";
}

export function previewKindUsesRawUrl(kind: PreviewKind): kind is RawKind | "auto" {
  return kind !== "none" && !previewKindUsesPreviewUrl(kind);
}
