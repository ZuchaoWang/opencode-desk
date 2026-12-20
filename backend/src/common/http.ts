import type { ErrorCode } from "@desk/contract";
import type { FastifyReply } from "fastify";

// From the global security constraints. Every response carries the HTML CSP;
// raw file and preview responses (later tasks) swap in the sandbox CSP.
export const HTML_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; " +
  "connect-src 'self'; " +
  "worker-src 'self' blob:; object-src 'none'; base-uri 'none'; " +
  "form-action 'self'; frame-ancestors 'none'";

export const SANDBOX_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'";

export function applySecurityHeaders(reply: FastifyReply, options?: { sandbox?: boolean }): void {
  reply.header("content-security-policy", options?.sandbox ? SANDBOX_CSP : HTML_CSP);
  reply.header("x-content-type-options", "nosniff");
  reply.header("referrer-policy", "no-referrer");
}

export function jsonError(
  reply: FastifyReply,
  status: number,
  code: ErrorCode,
  message: string,
): FastifyReply {
  return reply.code(status).send({ error: code, message });
}
