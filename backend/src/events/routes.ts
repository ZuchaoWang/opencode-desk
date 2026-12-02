// GET /api/events: the browser's server-sent event stream. One response per
// browser; the hub merges every browser of a user onto that user's single
// upstream subscription. Events are validated by the hub before they reach
// here, and again on the way out, so an invalid payload is never written.
import { deskEventSchema } from "@desk/contract";
import type { FastifyPluginAsync } from "fastify";
import { createTokenSigner } from "../auth/tokens.js";
import { HTML_CSP } from "../common/http.js";
import type { EventsHub } from "./hub.js";

const DEFAULT_HEARTBEAT_MS = 25_000;
// A consumer whose response buffer grows past this is dropped; the browser
// reconnects and reloads the state it missed.
const MAX_BUFFER_BYTES = 1024 * 1024;

export interface EventRoutesOptions {
  hub: EventsHub;
  tokenSecret: Buffer;
  // Test seam: a short heartbeat lets a test observe it quickly.
  heartbeatMs?: number;
}

export const eventRoutes: FastifyPluginAsync<EventRoutesOptions> = async (app, opts) => {
  const signer = createTokenSigner(opts.tokenSecret);
  const heartbeatMs = opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;

  app.get("/api/events", async (request, reply) => {
    const header = request.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
    const subscription = opts.hub.subscribe(request.user);

    // The stream is written by hand; Fastify's onSend hook does not run on a
    // hijacked reply, so the security headers go in with the rest.
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
      "content-security-policy": HTML_CSP,
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    });

    let finished = false;
    let heartbeat: ReturnType<typeof setInterval> | null = null;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      if (heartbeat !== null) clearInterval(heartbeat);
      subscription.close();
      if (!raw.writableEnded) raw.end();
    };
    raw.on("close", finish);
    raw.on("error", finish);

    heartbeat = setInterval(() => {
      if (finished) return;
      // The token can expire while the stream is open. Once the headers are
      // sent the status cannot change; ending the stream here means the
      // browser's reconnect answers 401 and the client signs out.
      if (signer.verify(token) === null || raw.writableLength > MAX_BUFFER_BYTES) {
        finish();
        return;
      }
      raw.write(": heartbeat\n\n");
    }, heartbeatMs);

    try {
      for await (const event of subscription) {
        if (finished) break;
        const parsed = deskEventSchema.safeParse(event);
        if (!parsed.success) continue;
        raw.write(`data: ${JSON.stringify(parsed.data)}\n\n`);
        if (raw.writableLength > MAX_BUFFER_BYTES) {
          finish();
          break;
        }
      }
    } catch {
      // A broken socket ends the stream; it is not an application error.
    } finally {
      finish();
    }
  });
};
