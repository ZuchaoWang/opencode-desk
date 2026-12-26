// Decodes raw bytes for a text preview. Valid UTF-8 without a NUL byte is
// shown as text; anything else is treated as binary and has no preview. The
// decoder is fatal so a file with a malformed byte sequence never appears
// partly decoded as text.

export function decodePreviewText(bytes: ArrayBuffer): string | null {
  const data = new Uint8Array(bytes);
  if (data.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return null;
  }
}
