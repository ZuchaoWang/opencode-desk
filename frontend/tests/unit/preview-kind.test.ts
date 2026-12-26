import { describe, expect, it } from "vitest";
import {
  previewKindFor,
  previewKindUsesPreviewUrl,
  previewKindUsesRawUrl,
} from "../../src/utils/preview-kind";

describe("previewKindFor", () => {
  it("recognizes PDFs regardless of case", () => {
    expect(previewKindFor("report.pdf")).toBe("pdf");
    expect(previewKindFor("REPORT.PDF")).toBe("pdf");
    expect(previewKindFor("report.pdfx")).toBe("auto");
  });

  it("matches the server's office table exactly", () => {
    for (const extension of [".docx", ".doc", ".pptx", ".ppt", ".xlsx", ".xls"]) {
      expect(previewKindFor(`paper${extension}`)).toBe("office");
    }
    expect(previewKindFor("paper.odt")).toBe("none");
  });

  it("matches the server's markdown, image, csv, and text tables", () => {
    for (const name of ["notes.md", "notes.markdown"]) {
      expect(previewKindFor(name)).toBe("markdown");
    }
    for (const name of [
      "photo.png",
      "photo.jpg",
      "photo.jpeg",
      "photo.gif",
      "logo.webp",
      "diagram.svg",
    ]) {
      expect(previewKindFor(name)).toBe("image");
    }
    for (const name of ["table.csv", "table.tsv"]) {
      expect(previewKindFor(name)).toBe("csv");
    }
    for (const name of [
      "readme.txt",
      "app.log",
      "data.json",
      "config.yaml",
      "config.yml",
      "config.toml",
      "settings.ini",
      "nginx.conf",
    ]) {
      expect(previewKindFor(name)).toBe("text");
    }
  });

  it("adds the brief's extra raw-served kinds", () => {
    expect(previewKindFor("photo.bmp")).toBe("image");
    expect(previewKindFor("page.xml")).toBe("text");
  });

  it("recognizes video and audio regardless of case", () => {
    const extensions = {
      video: ["mp4", "m4v", "webm", "ogv", "mov", "mkv"],
      audio: ["mp3", "wav", "ogg", "oga", "opus", "m4a", "aac", "flac", "weba"],
    };
    for (const [kind, names] of Object.entries(extensions)) {
      for (const extension of names) {
        expect(previewKindFor(`sample.${extension}`)).toBe(kind);
        expect(previewKindFor(`SAMPLE.${extension.toUpperCase()}`)).toBe(kind);
      }
    }
  });

  it("uses auto for extensionless names, dotfiles, and unknown extensions", () => {
    for (const name of [
      "Makefile",
      "Dockerfile",
      ".gitignore",
      ".env",
      ".hidden",
      "script.py",
      "report.pdfx",
    ]) {
      expect(previewKindFor(name)).toBe("auto");
    }
  });

  it("answers none for known binary formats", () => {
    expect(previewKindFor("archive.zip")).toBe("none");
    expect(previewKindFor("data.bin")).toBe("none");
    expect(previewKindFor("bundle.tar.gz")).toBe("none");
  });
});

describe("which kinds use which url", () => {
  it("sends pdf and office to the preview url", () => {
    expect(previewKindUsesPreviewUrl("pdf")).toBe(true);
    expect(previewKindUsesPreviewUrl("office")).toBe(true);
    for (const kind of [
      "markdown",
      "image",
      "video",
      "audio",
      "csv",
      "text",
      "auto",
      "none",
    ] as const) {
      expect(previewKindUsesPreviewUrl(kind)).toBe(false);
    }
  });

  it("sends browser-rendered kinds to the raw url", () => {
    for (const kind of ["markdown", "image", "video", "audio", "csv", "text", "auto"] as const) {
      expect(previewKindUsesRawUrl(kind)).toBe(true);
    }
    for (const kind of ["pdf", "office", "none"] as const) {
      expect(previewKindUsesRawUrl(kind)).toBe(false);
    }
  });
});
