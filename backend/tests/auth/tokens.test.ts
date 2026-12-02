import { describe, expect, it } from "vitest";
import { createTokenSigner, randomSecret, TOKEN_TTL_SECONDS } from "../../src/auth/tokens.js";

describe("token signer", () => {
  it("uses the fixed 24-hour lifetime", () => {
    expect(TOKEN_TTL_SECONDS).toBe(86400);
  });

  it("generates a 32-byte secret", () => {
    const secret = randomSecret();
    expect(secret).toBeInstanceOf(Buffer);
    expect(secret).toHaveLength(32);
    expect(randomSecret().equals(secret)).toBe(false);
  });

  it("signs a token in the documented format", () => {
    const { sign } = createTokenSigner(randomSecret());
    const token = sign("01", 1000);
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    const [body, mac] = token.split(".");
    expect(body).toBeDefined();
    expect(mac).toBeDefined();
    expect(JSON.parse(Buffer.from(body ?? "", "base64url").toString())).toEqual({
      sub: "01",
      iat: 1000,
      exp: 1000 + 86400,
    });
  });

  it("round-trips a token", () => {
    const { sign, verify } = createTokenSigner(randomSecret());
    const token = sign("02", 5000);
    // The default `now` is the real clock, so pass the issue time explicitly.
    expect(verify(token, 5000)).toEqual({ sub: "02", iat: 5000, exp: 5000 + 86400 });
  });

  it("fails at and after expiry", () => {
    const { sign, verify } = createTokenSigner(randomSecret());
    const token = sign("01", 1000);
    expect(verify(token, 1000 + 86400 - 1)).toEqual({
      sub: "01",
      iat: 1000,
      exp: 1000 + 86400,
    });
    expect(verify(token, 1000 + 86400)).toBeNull();
    expect(verify(token, 1000 + 86400 + 5)).toBeNull();
  });

  it("fails on a tampered payload or signature", () => {
    const secret = randomSecret();
    const { sign, verify } = createTokenSigner(secret);
    const token = sign("01", 1000);
    const [body, mac] = token.split(".");
    const forged = `${Buffer.from(
      JSON.stringify({ sub: "01", iat: 1000, exp: 999999999 }),
    ).toString("base64url")}.${mac}`;
    expect(verify(forged)).toBeNull();
    expect(verify(`${body}.${(mac ?? "").slice(0, -2)}aa`)).toBeNull();
    expect(verify(`${token}x`)).toBeNull();
    // A token signed with a different secret is rejected.
    expect(verify(createTokenSigner(randomSecret()).sign("01", 1000))).toBeNull();
  });
});
