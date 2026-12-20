import { describe, expect, it } from "vitest";
import {
  previewKindFor,
  previewKindUsesPreviewUrl,
  previewKindUsesRawUrl,
} from "../../src/utils/preview-kind";

describe("previewKindFor", () => {
  it("matches the server's pdf table exactly", () => {
    expect(previewKindFor("report.pdf")).toBe("pdf");
    expect(previewKindFor("REPORT.PDF")).toBe("pdf");
    expect(previewKindFor("report.pdfx")).toBe("none");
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

  it("answers none for missing and unknown extensions", () => {
    expect(previewKindFor("Makefile")).toBe("none");
    expect(previewKindFor("archive.zip")).toBe("none");
    expect(previewKindFor("data.bin")).toBe("none");
    expect(previewKindFor(".hidden")).toBe("none");
  });
});

describe("which kinds use which url", () => {
  it("sends pdf and office to the preview url", () => {
    expect(previewKindUsesPreviewUrl("pdf")).toBe(true);
    expect(previewKindUsesPreviewUrl("office")).toBe(true);
    for (const kind of ["markdown", "image", "video", "audio", "csv", "text", "none"] as const) {
      expect(previewKindUsesPreviewUrl(kind)).toBe(false);
    }
  });

  it("sends browser-rendered kinds to the raw url", () => {
    for (const kind of ["markdown", "image", "video", "audio", "csv", "text"] as const) {
      expect(previewKindUsesRawUrl(kind)).toBe(true);
    }
    for (const kind of ["pdf", "office", "none"] as const) {
      expect(previewKindUsesRawUrl(kind)).toBe(false);
    }
  });
});
