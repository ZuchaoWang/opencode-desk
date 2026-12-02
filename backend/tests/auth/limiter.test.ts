import { describe, expect, it } from "vitest";
import { LoginRateLimiter } from "../../src/auth/plugin.js";

// The login limiter keeps one failure window per client address and username.
// A window that has expired is dropped the next time its key is touched, but
// a key that is never touched again would stay forever, so spraying distinct
// usernames grows the map without a cap. These tests pin the cap.

describe("login rate limiter", () => {
  it("blocks after ten failures of one username and not before", () => {
    const limiter = new LoginRateLimiter();
    for (let attempt = 1; attempt < 10; attempt += 1) {
      limiter.recordFailure("127.0.0.1", "alice");
      expect(limiter.isBlocked("127.0.0.1", "alice")).toBe(false);
    }
    limiter.recordFailure("127.0.0.1", "alice");
    expect(limiter.isBlocked("127.0.0.1", "alice")).toBe(true);
    expect(limiter.isBlocked("127.0.0.1", "bob")).toBe(false);
    expect(limiter.isBlocked("127.0.0.2", "alice")).toBe(false);
  });

  it("drops the least recently recorded key once the cap is reached", () => {
    const limiter = new LoginRateLimiter(2);
    limiter.recordFailure("127.0.0.1", "alice");
    limiter.recordFailure("127.0.0.1", "bob");
    expect(limiter.size).toBe(2);
    limiter.recordFailure("127.0.0.1", "carol");
    expect(limiter.size).toBe(2);
    // alice's window was the oldest recorded and is gone; the other two stay.
    expect(limiter.isBlocked("127.0.0.1", "alice")).toBe(false);
    expect(limiter.size).toBe(2);
  });

  it("counts a key as recent when it is recorded again", () => {
    const limiter = new LoginRateLimiter(2);
    limiter.recordFailure("127.0.0.1", "alice");
    limiter.recordFailure("127.0.0.1", "bob");
    // Recording alice again moves her window after bob's.
    limiter.recordFailure("127.0.0.1", "alice");
    limiter.recordFailure("127.0.0.1", "carol");
    expect(limiter.isBlocked("127.0.0.1", "bob")).toBe(false);
    for (let attempt = 0; attempt < 8; attempt += 1) limiter.recordFailure("127.0.0.1", "alice");
    expect(limiter.isBlocked("127.0.0.1", "alice")).toBe(true);
  });

  it("forgets a window once it has expired", () => {
    const limiter = new LoginRateLimiter();
    const now = Date.now();
    limiter.recordFailure("127.0.0.1", "alice");
    expect(limiter.size).toBe(1);
    const originalNow = Date.now;
    Date.now = () => now + 61_000;
    try {
      expect(limiter.isBlocked("127.0.0.1", "alice")).toBe(false);
      expect(limiter.size).toBe(0);
    } finally {
      Date.now = originalNow;
    }
  });
});
