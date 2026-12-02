// The reconnect backoff formula, tested directly: the loop's real timing is
// not part of this test, only the delay it would pick.
import { afterEach, describe, expect, it, vi } from "vitest";
import { reconnectDelay } from "../../src/events/upstream.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("reconnectDelay", () => {
  it("doubles from 1 s up to a 30 s ceiling with ±20 % jitter", () => {
    for (let attempt = 0; attempt <= 6; attempt += 1) {
      const base = Math.min(30_000, 1_000 * 2 ** attempt);
      const random = vi.spyOn(Math, "random");

      random.mockReturnValue(0);
      expect(reconnectDelay(attempt)).toBe(Math.round(base * 0.8));

      random.mockReturnValue(0.9999999);
      const high = reconnectDelay(attempt);
      expect(high).toBeGreaterThanOrEqual(Math.round(base * 0.8));
      expect(high).toBeLessThanOrEqual(Math.round(base * 1.2));
    }
  });
});
