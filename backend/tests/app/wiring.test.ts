// The Task 10 wiring: a finished turn commits the project it ran in, a browser
// write commits right after the write, the startup catch-up commits for every
// configured user, and none of it can fail a request or the stream.
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AppConfig, appConfigSchema, loginResponseSchema } from "@desk/contract";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp, wireGitSnapshots } from "../../src/app.js";
import { hashPassword } from "../../src/auth/passwords.js";
import { randomSecret } from "../../src/auth/tokens.js";
import type { UserContext } from "../../src/common/config.js";
import type { EventsHub } from "../../src/events/hub.js";
import { GIT_CONFIG_CONTENT, gitEnvironment } from "../../src/git/env.js";
import type { SnapshotLog } from "../../src/git/snapshot.js";

// The same hardening flags the implementation uses; the tests must not depend
// on the host's global Git configuration either.
const FIXED_FLAGS = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "gc.auto=0",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.untrackedCache=false",
];

function git(cwd: string, args: string[]): { status: number; stdout: string } {
  const result = spawnSync("git", [...FIXED_FLAGS, ...args], {
    cwd,
    env: gitEnvironment(),
    encoding: "utf8",
  });
  return { status: result.status ?? 1, stdout: String(result.stdout) };
}

function commitCount(cwd: string): number {
  const result = git(cwd, ["rev-list", "--count", "HEAD"]);
  return result.status === 0 ? Number(result.stdout.trim()) : 0;
}

function commitSubject(cwd: string): string {
  return git(cwd, ["log", "-1", "--format=%s"]).stdout.trim();
}

async function eventually(check: () => void, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}

function stubHub(): EventsHub {
  return { hooks: {} } as EventsHub;
}

function asUser(id: string): UserContext {
  return { config: { id } } as unknown as UserContext;
}

function recorder(): SnapshotLog & { infos: string[]; warns: string[] } {
  const infos: string[] = [];
  const warns: string[] = [];
  return {
    infos,
    warns,
    info: (message) => infos.push(message),
    warn: (message) => warns.push(message),
  };
}

describe("the Git snapshot wiring", () => {
  let workspace: string;

  beforeAll(async () => {
    workspace = await mkdtemp(join(tmpdir(), "desk-wiring-"));
  });

  afterAll(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  it("one turn end produces one snapshot commit and one commit log line", async () => {
    const project = join(workspace, "Lab");
    await mkdir(project);
    await writeFile(join(project, "result.txt"), "the agent wrote this");
    const log = recorder();
    const hub = stubHub();
    wireGitSnapshots(hub, log);

    // The hook returns its promise, so awaiting it guarantees the commit and
    // the log line both exist before the assertions — no polling, no timing.
    await hub.hooks.onTurnEnd?.(asUser("01"), project, "succeeded");
    expect(commitCount(project)).toBe(1);
    expect(commitSubject(project)).toBe("Desk snapshot: turn succeeded");
    // One line per commit, naming the project and the reason: never a path,
    // never a file name.
    expect(log.infos).toEqual([`snapshot: committed Lab (turn succeeded)`]);
    // A second turn over an unchanged tree commits nothing.
    await hub.hooks.onTurnEnd?.(asUser("01"), project, "succeeded");
    expect(commitCount(project)).toBe(1);
    expect(log.infos).toHaveLength(1);
  });

  it("a failing snapshot is logged and never throws out of the hook", async () => {
    const project = join(workspace, "Broken");
    await mkdir(project);
    // A `.git` file makes every snapshot refuse the project.
    writeFileSync(join(project, ".git"), "not a directory\n");
    const log = recorder();
    const hub = stubHub();
    wireGitSnapshots(hub, log);

    expect(() => hub.hooks.onTurnEnd?.(asUser("01"), project, "failed")).not.toThrow();

    await eventually(() => expect(log.warns.length).toBeGreaterThan(0));
    expect(commitCount(project)).toBe(0);
    expect(log.warns.join("\n")).not.toContain(workspace);
  });

  it("the wiring leaves the hub's file-change frame untouched", () => {
    // The `files.changed` frame for agent and OpenCode changes is emitted by
    // the events hub itself (Task 4, with its own tests); the wiring adds only
    // the snapshot hook. This pins that no second hook appeared.
    const hub = stubHub();
    wireGitSnapshots(hub, recorder());
    expect(hub.hooks.onTurnEnd).toBeTypeOf("function");
    expect(hub.hooks.onFileChanged).toBeUndefined();
  });
});

describe("the startup catch-up and the default file hook", () => {
  let homeRoot: string;
  let app: FastifyInstance;
  let aliceToken: string;
  const config = {} as AppConfig;

  function multipart(
    filename: string,
    content: string,
  ): {
    headers: Record<string, string>;
    payload: string;
  } {
    return {
      headers: {
        authorization: `Bearer ${aliceToken}`,
        "content-type": "multipart/form-data; boundary=desk",
      },
      payload:
        "--desk\r\n" +
        `Content-Disposition: form-data; name="files"; filename="${filename}"\r\n` +
        "Content-Type: text/plain\r\n\r\n" +
        `${content}\r\n--desk--\r\n`,
    };
  }

  beforeAll(async () => {
    homeRoot = await mkdtemp(join(tmpdir(), "desk-wiring-homes-"));
    const passwordHash = await hashPassword("correct horse");
    Object.assign(
      config,
      appConfigSchema.parse({
        homeRoot,
        users: [
          {
            username: "alice",
            id: "01",
            passwordHash,
            uid: 1001,
            gid: 2001,
            opencodeUrl: "http://127.0.0.1:4096",
          },
          {
            username: "bob",
            id: "02",
            passwordHash,
            uid: 1002,
            gid: 2002,
            opencodeUrl: "http://127.0.0.1:4097",
          },
        ],
      }),
    );
    // Content left behind before the start: one project for each user.
    const lab = join(homeRoot, "user-01", "workspace", "Lab");
    const notes = join(homeRoot, "user-02", "workspace", "Notes");
    await mkdir(lab, { recursive: true });
    await mkdir(notes, { recursive: true });
    await writeFile(join(lab, "left-behind.txt"), "from an earlier run");
    await writeFile(join(notes, "earlier.txt"), "from an earlier run");
    app = await buildApp({
      config,
      tokenSecret: randomSecret(),
      passwords: {},
      logLevel: "silent",
    });
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "alice", password: "correct horse" },
    });
    aliceToken = loginResponseSchema.parse(login.json()).token;
  });

  afterAll(async () => {
    await app?.close();
    await rm(homeRoot, { recursive: true, force: true });
  });

  it("catch-up commits for each configured user at start", async () => {
    const lab = join(homeRoot, "user-01", "workspace", "Lab");
    const notes = join(homeRoot, "user-02", "workspace", "Notes");
    await eventually(() => expect(commitCount(lab)).toBe(1));
    await eventually(() => expect(commitCount(notes)).toBe(1));
    expect(commitSubject(lab)).toBe("Desk snapshot: catch-up");
  });

  it("a browser write commits through the default file hook", async () => {
    const projectPath = join(homeRoot, "user-01", "workspace", "Lab");
    const upload = await app.inject({
      method: "POST",
      url: "/api/projects/Lab/files/upload?path=",
      ...multipart("note.txt", "uploaded"),
    });
    expect(upload.statusCode).toBe(201);
    await eventually(() => expect(commitCount(projectPath)).toBe(2));
    expect(commitSubject(projectPath)).toBe("Desk snapshot: file write");
    // The snapshot rewrote the repository configuration as always.
    expect(await readFile(join(projectPath, ".git", "config"), "utf8")).toBe(GIT_CONFIG_CONTENT);
  });

  it("a failing snapshot does not fail the request", async () => {
    const projectPath = join(homeRoot, "user-01", "workspace", "Lab");
    // A `.git` file breaks the snapshot of this write, not the write itself.
    await rm(projectPath, { recursive: true, force: true });
    await mkdir(projectPath, { recursive: true });
    writeFileSync(join(projectPath, ".git"), "not a directory\n");
    const upload = await app.inject({
      method: "POST",
      url: "/api/projects/Lab/files/upload?path=",
      ...multipart("after.txt", "still stored"),
    });
    expect(upload.statusCode).toBe(201);
    expect(await readFile(join(projectPath, "after.txt"), "utf8")).toBe("still stored");
    expect(existsSync(join(projectPath, "after.txt"))).toBe(true);
  });
});
