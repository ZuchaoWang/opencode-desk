// Tests for the provider-failure classifier. It reads the native text once
// and returns one reason from the contract's closed set; the text itself is
// dropped. The table is the vocabulary the interface has a sentence for.
import { turnFailureReasonSchema } from "@desk/contract";
import { describe, expect, it } from "vitest";
import { classifyFailure } from "../../src/conversations/failure.js";

const classify = (message: string) => classifyFailure({ message });

describe("classifyFailure", () => {
  it("returns null when the record carries no error", () => {
    expect(classifyFailure(null)).toBeNull();
    expect(classifyFailure(undefined)).toBeNull();
  });

  it("classifies a rate limit, including its common spellings", () => {
    expect(classify("Rate limit reached. Try again in 20 seconds.")).toBe("rate_limited");
    expect(classify("429 Too Many Requests")).toBe("rate_limited");
    expect(classify("the request was throttled")).toBe("rate_limited");
  });

  it("classifies an exhausted quota or billing problem", () => {
    expect(classify("insufficient quota for this model")).toBe("quota_exhausted");
    expect(classify("billing failure: the card was declined")).toBe("quota_exhausted");
    expect(classify("provider free limit reached")).toBe("quota_exhausted");
    expect(classify("402 Payment Required")).toBe("quota_exhausted");
  });

  it("classifies a refused credential", () => {
    expect(classify("401 Unauthorized")).toBe("credential_rejected");
    expect(classify("invalid api key")).toBe("credential_rejected");
    expect(classify("the credential expired")).toBe("credential_rejected");
    expect(classify("authentication failed")).toBe("credential_rejected");
  });

  it("classifies a request that is too long for the model", () => {
    expect(classify("the context length is exceeded")).toBe("request_too_long");
    expect(classify("prompt is too long for this model")).toBe("request_too_long");
    expect(classify("413 payload too large")).toBe("request_too_long");
  });

  it("classifies an unavailable model", () => {
    expect(classify("model glm-9 is not available")).toBe("model_unavailable");
    expect(classify("no such model: gpt-99")).toBe("model_unavailable");
  });

  it("classifies an overloaded or unavailable service", () => {
    expect(classify("the service is overloaded")).toBe("service_unavailable");
    expect(classify("503 Service Unavailable")).toBe("service_unavailable");
    expect(classify("bad gateway")).toBe("service_unavailable");
  });

  it("classifies a timeout", () => {
    expect(classify("request timed out")).toBe("timed_out");
    expect(classify("deadline exceeded")).toBe("timed_out");
    expect(classify("ETIMEDOUT")).toBe("timed_out");
  });

  it("classifies anything it does not recognize as other", () => {
    expect(classify("something unexpected happened")).toBe("other");
    expect(classify("")).toBe("other");
    // A bare hex string carries no known prefix: nothing of it is recognized,
    // and nothing of it crosses.
    expect(classify("0123456789abcdef0123456789abcdef rejected")).toBe("other");
  });

  it("prefers the actionable family when a text names several", () => {
    // A quota failure that mentions the credential path is still quota.
    expect(classify("billing failure: the api key is valid but the quota is empty")).toBe(
      "quota_exhausted",
    );
    // A rate limit inside a 500 is still a rate limit.
    expect(classify("500 server error after rate limit retries")).toBe("rate_limited");
  });

  it("answers other for a record whose message is not text, and never throws", () => {
    expect(classifyFailure({ message: 42 })).toBe("other");
    expect(classifyFailure({})).toBe("other");
    expect(classifyFailure({ message: undefined })).toBe("other");
  });

  it("only ever returns a contract reason or null", () => {
    const samples = [
      "whatever",
      "rate limit",
      "billing",
      "401",
      "too long",
      "model not found",
      "overloaded",
      "timeout",
    ];
    for (const sample of samples) {
      const reason = classify(sample);
      expect(reason === null || turnFailureReasonSchema.safeParse(reason).success).toBe(true);
    }
  });
});
