// Entry point for the mock OpenCode server. Backend tests run it in-process
// through startMockOpenCode; browser tests drive a standalone process over
// the /__control endpoint (see standalone.ts).
import { createMockServer } from "./server.js";
import { createControl, type MockControl, MockState } from "./state.js";

export type MockOpenCode = {
  url: string;
  password: string;
  close(): Promise<void>;
  control: MockControl;
};

export {
  ASK_QUESTION,
  defaultScript,
  FAILED_TURN,
  SCENARIOS,
  SIMPLE_REPLY,
  SUBAGENT_RUN,
  TOOL_THEN_REPLY,
} from "./scenarios.js";
export type { PromptBehavior, ScriptStep } from "./script.js";
export type {
  FailNextFailure,
  FailNextMatch,
  MockSession,
  SessionOutcome,
  Subscriber,
  TokenUsage,
} from "./state.js";

export async function startMockOpenCode(
  options: { password?: string; heartbeatMs?: number; models?: number; port?: number } = {},
): Promise<MockOpenCode> {
  const password = options.password ?? "mock";
  const heartbeatMs = options.heartbeatMs ?? 15_000;
  const state = new MockState({ password, modelTotal: options.models ?? 3 });
  const server = createMockServer(state);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("mock server did not report a TCP port");
  }
  state.url = `http://127.0.0.1:${address.port}`;
  const heartbeat =
    heartbeatMs > 0
      ? setInterval(() => {
          state.writeHeartbeat();
        }, heartbeatMs)
      : null;
  return {
    url: state.url,
    password,
    close: () =>
      new Promise<void>((resolve) => {
        if (heartbeat !== null) clearInterval(heartbeat);
        state.endSubscribers();
        server.close(() => resolve());
        // Close keep-alive sockets so tests do not wait out the idle timeout.
        server.closeAllConnections();
      }),
    control: createControl(state),
  };
}
