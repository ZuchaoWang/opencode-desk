import { describe, expect, it } from "vitest";
import { classifyPost, classifyProbe, nextSendState, type SendOutcome } from "../../src/utils/send";

describe("send state machine", () => {
  it("accepts a 202 response", () => {
    expect(classifyPost(202, "")).toBe("accepted");
  });

  it("treats a 502 uncertain answer as unresolved", () => {
    expect(classifyPost(502, "uncertain")).toBe("uncertain");
  });

  it("treats every other post answer as a failure", () => {
    expect(classifyPost(500, "internal")).toBe("failed");
    expect(classifyPost(503, "opencode_not_ready")).toBe("failed");
    expect(classifyPost(0, "network")).toBe("failed");
    expect(classifyPost(404, "not_found")).toBe("failed");
  });

  it("confirms delivery when the probe finds the message in the snapshot", () => {
    expect(classifyProbe(200, true)).toBe("accepted");
  });

  it("asks for a retry when the session exists without the message", () => {
    expect(classifyProbe(200, false)).toBe("retry");
  });

  it("asks for a retry when the session does not exist", () => {
    expect(classifyProbe(404, false)).toBe("retry");
  });

  it("stays unresolved when the probe itself fails", () => {
    expect(classifyProbe(500, false)).toBe("unknown");
    expect(classifyProbe(0, false)).toBe("unknown");
    expect(classifyProbe(401, false)).toBe("unknown");
  });

  it("maps outcomes to the composer's visible state", () => {
    const outcomes: SendOutcome[] = [
      { kind: "accepted" },
      { kind: "delivered" },
      { kind: "retry" },
      { kind: "unknown", message: "not sure" },
      { kind: "failed", message: "no" },
    ];
    expect(outcomes.map(nextSendState)).toEqual(["idle", "idle", "idle", "uncertain", "failed"]);
  });
});
