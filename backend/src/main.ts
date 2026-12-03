import type { AppConfig } from "@desk/contract";
import { buildApp } from "./app.js";
import { randomSecret } from "./auth/tokens.js";
import { loadConfig, parsePasswordsEnv } from "./common/config.js";
import { ConfinementError, checkConfinement } from "./common/confinement.js";
import { ConfigError } from "./common/errors.js";

const bootstrap = async (): Promise<void> => {
  // Group-writable files created by Desk (previews, uploads) keep the
  // per-user workspace group; see docs/implementation/deploy.md §2.2.
  process.umask(0o002);

  const configPath = process.env.DESK_CONFIG;
  if (configPath === undefined || configPath === "") {
    console.error("DESK_CONFIG is not set");
    process.exit(1);
  }
  let config: AppConfig;
  let passwords: Record<string, string>;
  try {
    config = loadConfig(configPath);
    passwords = parsePasswordsEnv(process.env.DESK_OPENCODE_PASSWORDS);
  } catch (error) {
    if (error instanceof ConfigError) {
      // Messages carry paths and field names only, never file contents or
      // password material.
      console.error(`invalid application configuration: ${error.message}`);
      process.exit(1);
    }
    throw error;
  }

  // The helpers run confined to the project they process. Prove that the
  // confinement holds before listening: without it the backend does not start.
  // There is no setting or environment variable that runs a helper unconfined.
  let confinementAbi: number;
  try {
    confinementAbi = checkConfinement().abi;
  } catch (error) {
    if (error instanceof ConfinementError) {
      console.error(`confinement is not available: ${error.message}`);
      for (const line of error.lines) console.error(`  ${line}`);
      process.exit(1);
    }
    throw error;
  }
  console.log(`confinement: Landlock ABI ${confinementAbi}`);

  const app = await buildApp({
    config,
    tokenSecret: randomSecret(),
    passwords,
    staticDir: process.env.DESK_STATIC_DIR,
    logLevel: process.env.DESK_LOG_LEVEL,
  });

  let closing = false;
  const shutdown = (signal: string): void => {
    if (closing) return;
    closing = true;
    app.log.info(`received ${signal}, shutting down`);
    void app
      .close()
      .catch((error) => {
        app.log.warn({ err: error }, "error while closing the application");
      })
      .finally(() => process.exit(0));
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  await app.listen({ port: config.port, host: process.env.DESK_HOST ?? "0.0.0.0" });
  app.log.info(`desk listening on port ${config.port}`);
};

await bootstrap();
