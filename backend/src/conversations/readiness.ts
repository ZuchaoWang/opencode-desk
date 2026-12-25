// Tracks whether one user's OpenCode server is ready to accept prompts. The
// readiness signal for the pinned release is a model catalog with at least one
// entry: `GET /api/model` answers 200 with `[]` while the catalog is still
// loading and fills it later. One tracker per user; the background poll keeps
// running only while the state is not ready, so a settled server costs
// nothing.
import type { OpencodeState } from "@desk/contract";
import type { OpenCodeClient } from "../opencode/client.js";
import { OpenCodeError } from "../opencode/errors.js";

const DEFAULT_POLL_MS = 5000;

export class ReadinessTracker {
  private current: OpencodeState = "starting";
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private readonly pollMs: number;
  private readonly onChange: ((state: OpencodeState) => void) | undefined;
  private readonly listeners = new Set<(state: OpencodeState) => void>();

  constructor(
    private readonly client: OpenCodeClient,
    options: { pollMs?: number; onChange?: (state: OpencodeState) => void } = {},
  ) {
    this.pollMs = options.pollMs ?? DEFAULT_POLL_MS;
    this.onChange = options.onChange;
    // Probe once now; the poll below keeps retrying until the server is ready.
    void this.refresh();
  }

  state(): OpencodeState {
    return this.current;
  }

  // Change notifications for consumers that attach after construction (the
  // events hub). The listener is called on every change, like `onChange`.
  subscribe(listener: (state: OpencodeState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // One live probe. Never rejects: every failure maps to a state.
  async refresh(): Promise<OpencodeState> {
    if (this.disposed) return this.current;
    let next: OpencodeState;
    try {
      next = (await this.client.listModels()) > 0 ? "ready" : "starting";
    } catch (error) {
      // The recorded startup window answers 503 while the catalog loads;
      // anything else (other statuses, network, timeout, unparsable body)
      // means the server cannot be reached.
      next =
        error instanceof OpenCodeError && error.kind === "http" && error.status === 503
          ? "starting"
          : "unavailable";
    }
    if (next !== this.current) {
      this.current = next;
      this.onChange?.(next);
      for (const listener of this.listeners) listener(next);
    }
    if (next === "ready") {
      this.stopTimer();
    } else {
      this.armPoll();
    }
    return next;
  }

  dispose(): void {
    this.disposed = true;
    this.stopTimer();
  }

  private stopTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private armPoll(): void {
    if (this.disposed || this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.refresh();
    }, this.pollMs);
    // A background readiness poll never holds the process open.
    this.timer.unref();
  }
}
