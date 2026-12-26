import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { AppConfig } from "@desk/contract";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig, parsePasswordsEnv } from "../../src/common/config.js";
import { ConfigError } from "../../src/common/errors.js";

const run = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../../..");

const validConfig = {
  users: [
    {
      username: "alice",
      id: "01",
      // Placeholder long enough for the schema; loadConfig never verifies it.
      passwordHash: "scrypt$32768$8$1$c2FsdA$c2FsdA",
      uid: 1001,
      gid: 2001,
      opencodeUrl: "http://127.0.0.1:4096",
    },
  ],
};

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

async function writeConfig(data: unknown): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "desk-config-"));
  tempDirs.push(dir);
  const path = join(dir, "config.json");
  await writeFile(path, JSON.stringify(data, null, 2));
  return path;
}

describe("loadConfig", () => {
  it("parses a valid file and fills the defaults", async () => {
    const path = await writeConfig(validConfig);
    const config: AppConfig = loadConfig(path);
    expect(config.port).toBe(8080);
    expect(config.homeRoot).toBe("/home");
    expect(config.gitSnapshots).toBe(true);
    expect(config.users).toHaveLength(1);
    expect(config.users[0]?.username).toBe("alice");
  });

  it("reads gitSnapshots: false", async () => {
    const path = await writeConfig({ ...validConfig, gitSnapshots: false });
    expect(loadConfig(path).gitSnapshots).toBe(false);
  });

  it("rejects a duplicate username", async () => {
    const path = await writeConfig({
      users: [validConfig.users[0], { ...validConfig.users[0], id: "02", uid: 1002, gid: 2002 }],
    });
    expect(() => loadConfig(path)).toThrow(ConfigError);
    expect(() => loadConfig(path)).toThrow(/duplicate/);
  });

  it("rejects a non-loopback opencodeUrl", async () => {
    const path = await writeConfig({
      users: [{ ...validConfig.users[0], opencodeUrl: "http://10.0.0.5:4096" }],
    });
    expect(() => loadConfig(path)).toThrow(ConfigError);
    expect(() => loadConfig(path)).toThrow(/loopback/);
  });

  it("rejects a duplicate user id, uid, or gid", async () => {
    const second = { ...validConfig.users[0], username: "bob" };
    const duplicateId = await writeConfig({ users: [validConfig.users[0], second] });
    expect(() => loadConfig(duplicateId)).toThrow(/duplicate user id/);

    const duplicateUid = await writeConfig({
      users: [validConfig.users[0], { ...second, id: "02" }],
    });
    expect(() => loadConfig(duplicateUid)).toThrow(/duplicate uid/);

    const duplicateGid = await writeConfig({
      users: [validConfig.users[0], { ...second, id: "02", uid: 1002 }],
    });
    expect(() => loadConfig(duplicateGid)).toThrow(/duplicate gid/);
  });

  it("accepts distinct ids, uids, and gids across users", async () => {
    const path = await writeConfig({
      users: [
        validConfig.users[0],
        {
          username: "bob",
          id: "02",
          passwordHash: "scrypt$32768$8$1$c2FsdQ$c2FsdQ",
          uid: 1002,
          gid: 2002,
          opencodeUrl: "http://127.0.0.1:4097",
        },
      ],
    });
    const config = loadConfig(path);
    expect(config.users.map((user) => user.id)).toEqual(["01", "02"]);
  });

  it("rejects an id that is not two digits", async () => {
    for (const id of ["1", "abc", "001"]) {
      const path = await writeConfig({ users: [{ ...validConfig.users[0], id }] });
      expect(() => loadConfig(path)).toThrow(ConfigError);
    }
  });

  it("reports the file and field without values for a broken file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "desk-config-"));
    tempDirs.push(dir);
    const path = join(dir, "config.json");
    await writeFile(path, "{ not json");
    expect(() => loadConfig(path)).toThrow(ConfigError);
  });
});

describe("parsePasswordsEnv", () => {
  it("parses a JSON object of strings", () => {
    expect(parsePasswordsEnv('{"01":"a"}')).toEqual({ "01": "a" });
  });

  it("returns an empty map when the variable is unset", () => {
    expect(parsePasswordsEnv(undefined)).toEqual({});
  });

  it("treats an empty string like an unset variable", () => {
    // Compose interpolates an unset DESK_OPENCODE_PASSWORDS= as "".
    expect(parsePasswordsEnv("")).toEqual({});
  });

  it("rejects non-string values", () => {
    expect(() => parsePasswordsEnv('{"01":1}')).toThrow(ConfigError);
  });

  it("rejects invalid JSON and non-objects", () => {
    expect(() => parsePasswordsEnv("{")).toThrow(ConfigError);
    expect(() => parsePasswordsEnv("[1]")).toThrow(ConfigError);
  });
});

describe("validate-config --json", () => {
  it("prints one JSON line with the account list and no passwordHash", async () => {
    const path = await writeConfig({
      port: 8081,
      users: [
        validConfig.users[0],
        {
          username: "bob",
          id: "02",
          passwordHash: "scrypt$32768$8$1$c2FsdQ$c2FsdQ",
          uid: 1002,
          gid: 2002,
          opencodeUrl: "http://127.0.0.1:4097",
        },
      ],
    });
    const { stdout } = await run(
      "npx",
      ["tsx", "backend/src/cli/validate-config.ts", "--json", path],
      { cwd: repoRoot },
    );
    const lines = stdout.trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(stdout).not.toContain("passwordHash");
    const summary = JSON.parse(lines[0] ?? "{}") as {
      port: number;
      users: Array<Record<string, unknown>>;
    };
    expect(summary.port).toBe(8081);
    expect(summary.users).toHaveLength(2);
    expect(Object.keys(summary.users[0] ?? {}).sort()).toEqual([
      "gid",
      "id",
      "opencodeUrl",
      "uid",
      "username",
    ]);
    expect(summary.users[0]).toMatchObject({
      id: "01",
      uid: 1001,
      gid: 2001,
      username: "alice",
      opencodeUrl: "http://127.0.0.1:4096",
    });
  });
});
