// Validates the application configuration and exits 0 ("ok") or 1 (error).
// With --json, prints exactly one JSON line with the account list the
// container entrypoint provisions from — never passwordHash or any other
// secret.
// Usage: node dist/cli/validate-config.js [--json] [path]

import type { AppConfig } from "@desk/contract";
import { loadConfig } from "../common/config.js";

const accountSummary = (config: AppConfig): string => {
  const summary = {
    port: config.port,
    users: config.users.map((user) => ({
      id: user.id,
      uid: user.uid,
      gid: user.gid,
      username: user.username,
      opencodeUrl: user.opencodeUrl,
    })),
  };
  return JSON.stringify(summary);
};

const args = process.argv.slice(2);
const json = args.includes("--json");
const positional = args.filter((argument) => argument !== "--json");
const path = positional[0] ?? process.env.DESK_CONFIG ?? "/etc/opencode-desk/config.json";

try {
  const config = loadConfig(path);
  if (json) {
    process.stdout.write(`${accountSummary(config)}\n`);
  } else {
    process.stdout.write("ok\n");
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
