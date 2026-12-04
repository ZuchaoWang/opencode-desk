import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The public directory holds the icon files; this test reads them from disk
// and checks their binary headers, so no DOM or server is involved.
const publicDir = new URL("../../public/", import.meta.url);

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// PNG layout: 8-byte signature, then the IHDR chunk — 4-byte length, "IHDR",
// then width and height as big-endian uint32, bit depth, colour type.
function readIcon(name: string): Buffer {
  return readFileSync(new URL(name.replace(/^\.?\//, ""), publicDir));
}

function pngSize(bytes: Buffer): { width: number; height: number } {
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function pngColourType(bytes: Buffer): number {
  return bytes.readUInt8(25);
}

// "sizes" is one or more "WIDTHxHEIGHT" tokens separated by spaces.
function parseSizes(sizes: string): Array<{ width: number; height: number }> {
  return sizes.split(/\s+/).map((token) => {
    const match = /^(\d+)x(\d+)$/.exec(token);
    if (match === null) throw new Error(`unsupported manifest sizes: ${sizes}`);
    return { width: Number(match[1]), height: Number(match[2]) };
  });
}

const manifest = JSON.parse(readFileSync(new URL("manifest.webmanifest", publicDir), "utf8")) as {
  icons: Array<{ src: string; sizes: string }>;
};

const indexHtml = readFileSync(new URL("../../index.html", import.meta.url), "utf8");

describe("the PWA icon files", () => {
  it("lists PNG icons in the manifest at the size each one declares", () => {
    expect(manifest.icons.length).toBeGreaterThan(0);
    for (const icon of manifest.icons) {
      const file = readIcon(icon.src);
      expect(file.subarray(0, PNG_SIGNATURE.length)).toEqual(PNG_SIGNATURE);
      for (const size of parseSizes(icon.sizes)) {
        expect(pngSize(file)).toEqual(size);
      }
    }
  });

  it("names an opaque 180x180 PNG as the apple-touch-icon", () => {
    const link = /<link\b[^>]*\brel="apple-touch-icon"[^>]*>/.exec(indexHtml)?.[0];
    if (link === undefined) throw new Error("index.html must have an apple-touch-icon link");
    const href = /href="([^"]+)"/.exec(link)?.[1];
    if (href === undefined) throw new Error("the apple-touch-icon link must have an href");
    const file = readIcon(href);
    expect(file.subarray(0, PNG_SIGNATURE.length)).toEqual(PNG_SIGNATURE);
    expect(pngSize(file)).toEqual({ width: 180, height: 180 });
    // Colour types 4 (gray + alpha) and 6 (RGBA) carry an alpha channel.
    expect([4, 6]).not.toContain(pngColourType(file));
  });
});
