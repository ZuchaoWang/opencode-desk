import { apiErrorSchema } from "@desk/contract";
import type { FastifyReply } from "fastify";
import { describe, expect, it } from "vitest";
import { applySecurityHeaders, HTML_CSP, jsonError, SANDBOX_CSP } from "../src/common/http.js";

class ReplyStub {
  headers: Record<string, string> = {};
  statusCode = 200;
  body: unknown;

  header(name: string, value: string): this {
    this.headers[name.toLowerCase()] = value;
    return this;
  }

  code(status: number): this {
    this.statusCode = status;
    return this;
  }

  send(body: unknown): this {
    this.body = body;
    return this;
  }
}

describe("security header constants", () => {
  it("matches the documented HTML content security policy", () => {
    expect(HTML_CSP).toBe(
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; " +
        "connect-src 'self'; " +
        "worker-src 'self' blob:; object-src 'none'; base-uri 'none'; " +
        "form-action 'self'; frame-ancestors 'none'",
    );
  });

  it("matches the documented sandbox content security policy", () => {
    expect(SANDBOX_CSP).toBe("sandbox; default-src 'none'; style-src 'unsafe-inline'");
  });
});

describe("applySecurityHeaders", () => {
  it("sets the CSP, nosniff, and referrer policy on every reply", () => {
    const reply = new ReplyStub();
    applySecurityHeaders(reply as unknown as FastifyReply);
    expect(reply.headers["content-security-policy"]).toBe(HTML_CSP);
    expect(reply.headers["x-content-type-options"]).toBe("nosniff");
    expect(reply.headers["referrer-policy"]).toBe("no-referrer");
  });

  it("uses the sandbox CSP when asked", () => {
    const reply = new ReplyStub();
    applySecurityHeaders(reply as unknown as FastifyReply, { sandbox: true });
    expect(reply.headers["content-security-policy"]).toBe(SANDBOX_CSP);
  });
});

describe("jsonError", () => {
  it("sends the status with an api error body", () => {
    const reply = new ReplyStub();
    jsonError(reply as unknown as FastifyReply, 404, "not_found", "unknown project");
    expect(reply.statusCode).toBe(404);
    expect(apiErrorSchema.parse(reply.body)).toEqual({
      error: "not_found",
      message: "unknown project",
    });
  });
});
