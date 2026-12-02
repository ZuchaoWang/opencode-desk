import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type AppConfig, appConfigSchema, type UserConfig } from "@desk/contract";
import { ConfigError, formatZodError } from "./errors.js";

// Loads and validates the application configuration. Throws `ConfigError`;
// `main.ts` turns that into a non-zero exit, never into a log of the contents.
export function loadConfig(path: string): AppConfig {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`cannot read the configuration file ${path}: ${reason}`);
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new ConfigError(`the configuration file ${path} is not valid JSON`);
  }
  const parsed = appConfigSchema.safeParse(data);
  if (!parsed.success) {
    throw new ConfigError(`invalid configuration: ${formatZodError(parsed.error)}`);
  }
  const usernames = new Set<string>();
  const ids = new Set<string>();
  const uids = new Set<number>();
  const gids = new Set<number>();
  for (const user of parsed.data.users) {
    // Mappings must be conflict-free: a repeated id would point two accounts
    // at one home directory, a repeated uid/gid at one Linux account
    // (architecture §7.2). Values here are identifiers, not secrets.
    if (usernames.has(user.username)) {
      throw new ConfigError(`invalid configuration: duplicate username ${user.username}`);
    }
    if (ids.has(user.id)) {
      throw new ConfigError(`invalid configuration: duplicate user id ${user.id}`);
    }
    if (uids.has(user.uid)) {
      throw new ConfigError(`invalid configuration: duplicate uid ${user.uid}`);
    }
    if (gids.has(user.gid)) {
      throw new ConfigError(`invalid configuration: duplicate gid ${user.gid}`);
    }
    usernames.add(user.username);
    ids.add(user.id);
    uids.add(user.uid);
    gids.add(user.gid);
  }
  return parsed.data;
}

// Parses DESK_OPENCODE_PASSWORDS (`{ "<userId>": "<password>" }`). The value
// itself is never logged and never leaves this process except to OpenCode.
export function parsePasswordsEnv(raw: string | undefined): Record<string, string> {
  // Compose interpolates an unset variable as the empty string, so "" means
  // "no passwords configured", same as undefined.
  if (raw === undefined || raw === "") return {};
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new ConfigError("DESK_OPENCODE_PASSWORDS is not valid JSON");
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new ConfigError("DESK_OPENCODE_PASSWORDS must be a JSON object");
  }
  const passwords: Record<string, string> = {};
  for (const [key, value] of Object.entries(data)) {
    if (typeof value !== "string") {
      throw new ConfigError(`DESK_OPENCODE_PASSWORDS value for ${key} is not a string`);
    }
    passwords[key] = value;
  }
  return passwords;
}

// Everything a request handler needs to reach one user's files. `home` matches
// the deployment layout (`<homeRoot>/user-<id>`); the workspace sits inside it.
export interface UserContext {
  config: UserConfig;
  home: string;
  workspace: string;
  projectDir: (name: string) => string;
}

export function userContext(config: AppConfig, user: UserConfig): UserContext {
  const home = join(config.homeRoot, `user-${user.id}`);
  const workspace = join(home, "workspace");
  return {
    config: user,
    home,
    workspace,
    projectDir: (name: string) => join(workspace, name),
  };
}
