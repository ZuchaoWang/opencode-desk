// Standalone mock OpenCode server for browser tests and scripts/dev.sh.
// Reads DESK_MOCK_PORT (default 0 = random) and DESK_MOCK_PASSWORD
// (default "mock"), seeds nothing, prints exactly one JSON line
// {"url":...,"password":...} on stdout, and exits on SIGTERM/SIGINT.
import { startMockOpenCode } from "./index.js";

const portValue = Number(process.env.DESK_MOCK_PORT ?? "0");
const port = Number.isInteger(portValue) && portValue > 0 ? portValue : 0;
const password = process.env.DESK_MOCK_PASSWORD ?? "mock";

const mock = await startMockOpenCode({ port, password });
process.stdout.write(`${JSON.stringify({ url: mock.url, password })}\n`);

let stopping = false;
const stop = (): void => {
  if (stopping) return;
  stopping = true;
  void mock.close().then(() => {
    process.exit(0);
  });
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
