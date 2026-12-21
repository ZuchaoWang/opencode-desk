import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// Fixed 30-day lifetime; exp = iat + TOKEN_TTL_SECONDS (see the constraints).
export const TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

export function randomSecret(): Buffer {
  return randomBytes(32);
}

export interface TokenPayload {
  sub: string;
  iat: number;
  exp: number;
}

export interface TokenSigner {
  sign(userId: string, now?: number): string;
  verify(token: string, now?: number): TokenPayload | null;
}

// Token format: base64url(JSON payload).base64url(HMAC-SHA256 of the payload).
// No server-side store: a backend restart generates a new secret and every
// token becomes invalid, which the architecture treats as expected.
export function createTokenSigner(secret: Buffer): TokenSigner {
  const nowSeconds = () => Math.floor(Date.now() / 1000);

  const sign = (userId: string, now = nowSeconds()): string => {
    const body = Buffer.from(
      JSON.stringify({
        sub: userId,
        iat: now,
        exp: now + TOKEN_TTL_SECONDS,
      } satisfies TokenPayload),
    ).toString("base64url");
    const mac = createHmac("sha256", secret).update(body).digest("base64url");
    return `${body}.${mac}`;
  };

  const verify = (token: string, now = nowSeconds()): TokenPayload | null => {
    const dot = token.indexOf(".");
    if (dot <= 0 || dot === token.length - 1) return null;
    const body = token.slice(0, dot);
    const expected = createHmac("sha256", secret).update(body).digest();
    let actual: Buffer;
    try {
      actual = Buffer.from(token.slice(dot + 1), "base64url");
    } catch {
      return null;
    }
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    let payload: unknown;
    try {
      payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    } catch {
      return null;
    }
    if (typeof payload !== "object" || payload === null) return null;
    const { sub, iat, exp } = payload as Record<string, unknown>;
    if (typeof sub !== "string" || typeof iat !== "number" || typeof exp !== "number") return null;
    if (!Number.isInteger(iat) || !Number.isInteger(exp) || exp !== iat + TOKEN_TTL_SECONDS) {
      return null;
    }
    if (now >= exp) return null;
    return { sub, iat, exp };
  };

  return { sign, verify };
}
