// One long-lived subscription to a user's OpenCode event stream. A dropped or
// refused connection reconnects with jittered exponential backoff; stop()
// aborts an idle stream (an SSI reader has no other way to end) and waits for
// the loop to exit so no socket or timer survives a shutdown.
import type { OpenCodeClient } from "../opencode/client.js";
import type { NativeEvent } from "../opencode/shapes.js";

// The native event vocabulary the hub consumes. The server rejects an unknown
// `types` name, so this list is pinned to the recorded API; 2.6.7 accepts every
// name in it.
export const UPSTREAM_TYPES: readonly string[] = [
  "session.created",
  "session.renamed",
  "session.deleted",
  "session.archived",
  "session.unarchived",
  "session.moved",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.idle",
  "session.inbox.enqueued",
  "session.inbox.delivered",
  "session.text.delta",
  "session.text.started",
  "session.text.ended",
  "session.tool.called",
  "session.tool.success",
  "session.tool.failed",
  "session.step.ended",
  "form.created",
  "form.replied",
  "form.cancelled",
  "filesystem.changed",
  "model.updated",
  "location.shutdown",
];

export interface UpstreamHandlers {
  onEvent(event: NativeEvent): void;
  onStateChange(connected: boolean): void;
}

export interface UpstreamOptions {
  // Test seam (and an operator knob): the next delay for a failed attempt.
  reconnectDelayMs?: (attempt: number) => number;
  log?: (message: string) => void;
}

export interface UpstreamSubscription {
  stop(): Promise<void>;
}

const MAX_BACKOFF_MS = 30_000;
const BASE_BACKOFF_MS = 1_000;

// min(30 s, 1 s * 2^attempt), jittered by ±20 % so clients do not reconnect in
// lockstep after a server restart.
export function reconnectDelay(attempt: number): number {
  const base = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** attempt);
  const jitter = 0.8 + Math.random() * 0.4;
  return Math.round(base * jitter);
}

export function subscribeUpstream(
  client: OpenCodeClient,
  handlers: UpstreamHandlers,
  options: UpstreamOptions = {},
): UpstreamSubscription {
  const delayFor = options.reconnectDelayMs ?? reconnectDelay;
  const log = options.log ?? (() => {});
  const controller = new AbortController();
  let stopped = false;
  let attempt = 0;
  // Only report real transitions: every failed attempt would otherwise emit a
  // second `false` without a connection in between.
  let reported: boolean | null = null;

  const report = (connected: boolean): void => {
    if (reported === connected) return;
    reported = connected;
    handlers.onStateChange(connected);
  };

  const loop = async (): Promise<void> => {
    while (!stopped) {
      try {
        for await (const event of client.events(UPSTREAM_TYPES, { signal: controller.signal })) {
          if (stopped) break;
          report(true);
          attempt = 0;
          try {
            handlers.onEvent(event);
          } catch {
            // A handler must never kill the stream; the hub already catches
            // its own failures, so this is a last-resort guard.
            log("an upstream event handler failed");
          }
        }
      } catch {
        // A dropped or refused connection is expected; reconnect below.
      }
      if (stopped) break;
      report(false);
      await sleep(delayFor(attempt), controller.signal);
      attempt += 1;
    }
  };

  const running = loop()
    .catch(() => {})
    .finally(() => {
      stopped = true;
    });

  return {
    async stop(): Promise<void> {
      stopped = true;
      controller.abort();
      await running;
    },
  };
}

// An abortable, unref'd delay: a pending reconnect never holds the process
// open and stop() wakes it at once.
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    timer = setTimeout(done, ms);
    timer.unref();
    signal.addEventListener("abort", done, { once: true });
  });
}
