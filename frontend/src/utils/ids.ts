// Client-generated ids for the first Send. OpenCode treats a repeated session
// or message id as the same item, so a retry with the same id cannot create a
// duplicate. The contract's identifier pattern only allows letters and digits.
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

function randomCharacters(length: number): string {
  const bytes = new Uint8Array(length * 2);
  let result = "";
  while (result.length < length) {
    crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      // Rejection sampling keeps every character equally likely.
      if (byte < 248) {
        result += ALPHABET.charAt(byte % ALPHABET.length);
        if (result.length === length) break;
      }
    }
  }
  return result;
}

export function newClientId(prefix: "ses" | "msg"): string {
  return `${prefix}_${randomCharacters(22)}`;
}
