import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../../src/auth/passwords.js";

describe("password hashing", () => {
  it("round-trips a password in the documented scrypt format", async () => {
    const hash = await hashPassword("correct horse");
    const parts = hash.split("$");
    expect(parts).toHaveLength(6);
    expect(parts[0]).toBe("scrypt");
    expect(parts[1]).toBe("32768");
    expect(parts[2]).toBe("8");
    expect(parts[3]).toBe("1");
    expect(Buffer.from(parts[4] ?? "", "base64")).toHaveLength(16);
    expect(Buffer.from(parts[5] ?? "", "base64")).toHaveLength(32);
    await expect(verifyPassword(hash, "correct horse")).resolves.toBe(true);
  });

  it("rejects a wrong password", async () => {
    const hash = await hashPassword("correct horse");
    await expect(verifyPassword(hash, "wrong horse")).resolves.toBe(false);
  });

  it("rejects a malformed hash instead of throwing", async () => {
    for (const hash of ["", "scrypt", "scrypt$x$y$z$aa$bb", "bcrypt$32768$8$1$aa$bb"]) {
      await expect(verifyPassword(hash, "correct horse")).resolves.toBe(false);
    }
  });

  it("produces a different hash each time", async () => {
    const first = await hashPassword("same password");
    const second = await hashPassword("same password");
    expect(first).not.toBe(second);
  });
});
