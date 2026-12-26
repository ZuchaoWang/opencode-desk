import { describe, expect, it } from "vitest";
import { decodePreviewText } from "../../src/utils/preview-text";

function bytes(...values: number[]): ArrayBuffer {
  return Uint8Array.from(values).buffer;
}

describe("decodePreviewText", () => {
  it("decodes UTF-8 text including non-ASCII, a BOM, and an empty file", () => {
    const encoded = new TextEncoder().encode("hello\n世界\n");
    const buffer = encoded.buffer.slice(
      encoded.byteOffset,
      encoded.byteOffset + encoded.byteLength,
    ) as ArrayBuffer;
    expect(decodePreviewText(buffer)).toBe("hello\n世界\n");
    expect(decodePreviewText(bytes(0xef, 0xbb, 0xbf, 0x68, 0x69))).toBe("hi");
    expect(decodePreviewText(new ArrayBuffer(0))).toBe("");
  });

  it("refuses NUL bytes and invalid UTF-8", () => {
    expect(decodePreviewText(bytes(0x61, 0x00, 0x62))).toBeNull();
    expect(decodePreviewText(bytes(0x61, 0xff, 0x62))).toBeNull();
  });
});
