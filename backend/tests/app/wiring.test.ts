// The Task 10 wiring: a finished turn commits the project it ran in, a browser
// write commits right after the write, the startup catch-up commits for every
// configured user, and none of it can fail a request or the stream.
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AppConfig, appConfigSchema, loginResponseSchema } from "@desk/contract";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp, wireConversationLists, wireGitSnapshots } from "../../src/app.js";
import { hashPassword } from "../../src/auth/passwords.js";
import { randomSecret } from "../../src/auth/tokens.js";
import { type UserContext, userContext } from "../../src/common/config.js";
import type { ConversationService } from "../../src/conversations/service.js";
import type { EventsHub } from "../../src/events/hub.js";
import { GIT_CONFIG_CONTENT, gitEnvironment } from "../../src/git/env.js";
import type { SnapshotLog } from "../../src/git/snapshot.js";
import { type MockOpenCode, startMockOpenCode } from "../../src/mock/index.js";
import { OpenCodeClient } from "../../src/opencode/client.js";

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

function commitSubjects(cwd: string): string[] {
  return git(cwd, ["log", "--format=%s"])
    .stdout.trim()
    .split("\n")
    .filter((line) => line !== "");
}

async function eventually(check: () => void | Promise<void>, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await check();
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
  let homeRoot: string;
  let alice: UserContext;

  beforeAll(async () => {
    homeRoot = await mkdtemp(join(tmpdir(), "desk-wiring-"));
    const config: AppConfig = appConfigSchema.parse({
      homeRoot,
      users: [
        {
          username: "alice",
          id: "01",
          passwordHash: "scrypt$32768$8$1$c2FsdA==$aGFzaA==",
          uid: 1001,
          gid: 2001,
          opencodeUrl: "http://127.0.0.1:4096",
        },
      ],
    });
    alice = userContext(config, config.users[0] as (typeof config.users)[number]);
    await mkdir(alice.workspace, { recursive: true });
  });

  afterAll(async () => {
    await rm(homeRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("one turn end produces one snapshot commit and one commit log line", async () => {
    await mkdir(alice.projectDir("Lab"), { recursive: true });
    await writeFile(join(alice.projectDir("Lab"), "result.txt"), "the agent wrote this");
    const log = recorder();
    const hub = stubHub();
    wireGitSnapshots(hub, log);

    // The hook returns its promise, so awaiting it guarantees the commit and
    // the log line both exist before the assertions — no polling, no timing.
    await hub.hooks.onTurnEnd?.(alice, "Lab", "succeeded");
    expect(commitCount(alice.projectDir("Lab"))).toBe(1);
    expect(commitSubject(alice.projectDir("Lab"))).toBe("Desk snapshot: turn succeeded");
    // One line per commit, naming the project and the reason: never a path,
    // never a file name.
    expect(log.infos).toEqual([`snapshot: committed Lab (turn succeeded)`]);
    // A second turn over an unchanged tree commits nothing.
    await hub.hooks.onTurnEnd?.(alice, "Lab", "succeeded");
    expect(commitCount(alice.projectDir("Lab"))).toBe(1);
    expect(log.infos).toHaveLength(1);
  });

  it("a failing snapshot is logged and never throws out of the hook", async () => {
    await mkdir(alice.projectDir("Broken"), { recursive: true });
    // A `.git` file makes every snapshot refuse the project.
    writeFileSync(join(alice.projectDir("Broken"), ".git"), "not a directory\n");
    const log = recorder();
    const hub = stubHub();
    wireGitSnapshots(hub, log);

    expect(() => hub.hooks.onTurnEnd?.(alice, "Broken", "failed")).not.toThrow();

    await eventually(() => expect(log.warns.length).toBeGreaterThan(0));
    expect(commitCount(alice.projectDir("Broken"))).toBe(0);
    expect(log.warns.join("\n")).not.toContain(homeRoot);
  });

  it("a project entry that is a link snapshots nothing, with one warning", async () => {
    // The account renames the project and leaves a link to an outside
    // directory at its name; the turn-end hook must refuse it wholesale.
    const outside = join(homeRoot, "outside");
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, "secret.txt"), "outside\n");
    await mkdir(alice.projectDir("Linked"), { recursive: true });
    await rename(alice.projectDir("Linked"), `${alice.projectDir("Linked")}.real`);
    await symlink(outside, alice.projectDir("Linked"));
    try {
      const log = recorder();
      const hub = stubHub();
      wireGitSnapshots(hub, log);
      await hub.hooks.onTurnEnd?.(alice, "Linked", "succeeded");
      expect(log.warns).toEqual(["snapshot: the project is not a directory; skipping"]);
      expect(existsSync(join(outside, ".git"))).toBe(false);
    } finally {
      await rm(alice.projectDir("Linked"), { force: true, recursive: true });
      await rename(`${alice.projectDir("Linked")}.real`, alice.projectDir("Linked"));
    }
  });

  it("the wiring installs exactly the snapshot hook", () => {
    // The `files.changed` frame for agent and OpenCode changes is emitted by
    // the events hub itself (Task 4, with its own tests); the wiring adds only
    // the snapshot hook, and nothing else appears beside it.
    const hub = stubHub();
    wireGitSnapshots(hub, recorder());
    expect(Object.keys(hub.hooks)).toEqual(["onTurnEnd"]);
    expect(hub.hooks.onTurnEnd).toBeTypeOf("function");
  });

  it("the list wiring drops the cached list through the conversation service", () => {
    const hub = stubHub();
    const dropped: Array<{ user: UserContext; projectId: string }> = [];
    const conversations = {
      invalidateList: (user: UserContext, projectId: string) => {
        dropped.push({ user, projectId });
      },
    } as unknown as ConversationService;
    wireConversationLists(hub, conversations);

    // The hub calls the hook with the session's project and its canonical
    // user; the service's cached list for that project is what must go.
    hub.hooks.onSummaryChanged?.(alice, "Lab");
    expect(dropped).toEqual([{ user: alice, projectId: "Lab" }]);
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
    // The catch-up and the file hook are background work; retry the tree
    // removal while a late snapshot finishes writing its repository.
    await rm(homeRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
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

// The real call site: buildApp wires the real hub with wireGitSnapshots, and a
// turn fed through the mock's event stream must land as a commit. Deleting the
// wiring call in buildApp fails this describe — the hook would never be
// installed and no commit would appear.
describe("the turn-end call site in buildApp", () => {
  let homeRoot: string;
  let app: FastifyInstance;
  let aliceToken: string;
  let bobToken: string;
  let mocks: MockOpenCode[] = [];
  const config = {} as AppConfig;

  const lab = () => join(homeRoot, "user-01", "workspace", "Lab");
  const notes = () => join(homeRoot, "user-02", "workspace", "Notes");
  const workspaceOf = (id: string) => join(homeRoot, `user-${id}`, "workspace");

  function bearer(token: string): Record<string, string> {
    return { authorization: `Bearer ${token}` };
  }

  beforeAll(async () => {
    homeRoot = await mkdtemp(join(tmpdir(), "desk-wiring-callsite-"));
    mocks = [await startMockOpenCode(), await startMockOpenCode()];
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
            opencodeUrl: mocks[0]?.url,
          },
          {
            username: "bob",
            id: "02",
            passwordHash,
            uid: 1002,
            gid: 2002,
            opencodeUrl: mocks[1]?.url,
          },
        ],
      }),
    );
    // One project per user, both empty: the startup catch-up skips an empty
    // project, so the only commit a repository can carry is the turn's. The
    // canary project next to it gives the catch-up something to commit — its
    // commit is the signal that the pass over that workspace is done.
    await mkdir(lab(), { recursive: true });
    await mkdir(notes(), { recursive: true });
    for (const id of ["01", "02"]) {
      const canary = join(workspaceOf(id), "AAAcanary");
      await mkdir(canary, { recursive: true });
      await writeFile(join(canary, "left-behind.txt"), "from an earlier run");
    }
    app = await buildApp({
      config,
      tokenSecret: randomSecret(),
      // The real hub talks to the mocks with these control passwords.
      passwords: { "01": mocks[0]?.password ?? "", "02": mocks[1]?.password ?? "" },
      logLevel: "silent",
    });
    for (const [username, set] of [
      ["alice", (token: string) => (aliceToken = token)],
      ["bob", (token: string) => (bobToken = token)],
    ] as const) {
      const login = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { username, password: "correct horse" },
      });
      set(loginResponseSchema.parse(login.json()).token);
    }
    // The turn-end hook needs the session's directory, so the mock sessions
    // are seeded into each user's project before any turn runs.
    mocks[0]?.control.seed({ id: "ses_callsi01", directory: lab(), title: "Turn" });
    mocks[1]?.control.seed({ id: "ses_callsi02", directory: notes(), title: "Quiet" });
  });

  afterAll(async () => {
    await app?.close();
    for (const mock of mocks) await mock.close();
    // A turn-end snapshot is fire-and-forget; retry the tree removal while a
    // late one finishes writing its repository.
    await rm(homeRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  async function awaitReady(token: string): Promise<void> {
    await eventually(async () => {
      const me = await app.inject({ method: "GET", url: "/api/me", headers: bearer(token) });
      expect(me.json()).toMatchObject({ opencode: { state: "ready" } });
    }, 10_000);
  }

  async function send(token: string, project: string, chatId: string, messageId: string) {
    return app.inject({
      method: "POST",
      url: `/api/projects/${encodeURIComponent(project)}/conversations/${chatId}/messages`,
      headers: { ...bearer(token), "content-type": "application/json" },
      payload: { text: `Start ${chatId}.`, clientMessageId: messageId },
    });
  }

  it("one finished turn commits exactly once, in that user's project only", async () => {
    // Both upstreams are open, so each turn's terminal event reaches the hub.
    for (const mock of mocks) await eventually(() => expect(mock.control.openStreams()).toBe(1));
    // The catch-up is done in both workspaces once both canaries are committed.
    await eventually(
      () => expect(commitCount(join(workspaceOf("01"), "AAAcanary"))).toBe(1),
      10_000,
    );
    await eventually(
      () => expect(commitCount(join(workspaceOf("02"), "AAAcanary"))).toBe(1),
      10_000,
    );
    await awaitReady(aliceToken);
    await awaitReady(bobToken);

    // The work a turn produces: files in the project, written before the turn
    // ends, so the turn-end snapshot has something to commit.
    await writeFile(join(lab(), "result.txt"), "the agent wrote this");
    await writeFile(join(notes(), "summary.txt"), "the agent wrote this");

    const aliceSend = await send(aliceToken, "Lab", "ses_callsi01", "msg_callsi01");
    expect(aliceSend.statusCode).toBe(202);
    const bobSend = await send(bobToken, "Notes", "ses_callsi02", "msg_callsi02");
    expect(bobSend.statusCode).toBe(202);

    await eventually(
      () => expect(commitSubjects(lab())).toContain("Desk snapshot: turn succeeded"),
      10_000,
    );
    await eventually(
      () => expect(commitSubjects(notes())).toContain("Desk snapshot: turn succeeded"),
      10_000,
    );
    // Each project carries exactly its own user's turn commit, and nothing
    // from the other user's turn.
    expect(commitSubjects(lab())).toEqual(["Desk snapshot: turn succeeded"]);
    expect(commitSubjects(notes())).toEqual(["Desk snapshot: turn succeeded"]);

    // A second turn over the unchanged tree commits nothing: exactly once.
    const again = await send(aliceToken, "Lab", "ses_callsi01", "msg_callsi03");
    expect(again.statusCode).toBe(202);
    await eventually(
      () => expect(mocks[0]?.control.session("ses_callsi01")?.outcome).not.toBeNull(),
      10_000,
    );
    expect(commitCount(lab())).toBe(1);
    expect(commitCount(notes())).toBe(1);
  });

  it("a turn whose session sits at the workspace root commits nothing and initializes no repository", async () => {
    const root = workspaceOf("01");
    mocks[0]?.control.seed({ id: "ses_root0001", directory: root, title: "At the root" });
    const client = new OpenCodeClient({
      baseUrl: mocks[0]?.url ?? "",
      password: mocks[0]?.password ?? "",
    });
    await client.prompt("ses_root0001", {
      id: "msg_root0001",
      text: "Start at the root.",
      delivery: "steer",
    });
    // The turn really ended; the hook then resolved the root to no project.
    await eventually(
      () => expect(mocks[0]?.control.session("ses_root0001")?.outcome).not.toBeNull(),
      10_000,
    );
    expect(existsSync(join(root, ".git"))).toBe(false);
    // Neither project gained a commit from this turn.
    expect(commitCount(lab())).toBe(1);
    expect(commitCount(notes())).toBe(1);
  });
});

// With the server-side switch off, Desk makes no commit of its own: no
// startup catch-up, no hook after a browser write, and no hook at a turn end.
// The repository is not created by any of them.
describe("buildApp with gitSnapshots disabled", () => {
  let homeRoot: string;
  let app: FastifyInstance;
  let token: string;
  let mock: MockOpenCode | undefined;
  const lab = () => join(homeRoot, "user-01", "workspace", "Lab");
  const bearer = () => ({ authorization: `Bearer ${token}` });

  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 150));
  }

  beforeAll(async () => {
    homeRoot = await mkdtemp(join(tmpdir(), "desk-wiring-off-"));
    mock = await startMockOpenCode();
    const passwordHash = await hashPassword("correct horse");
    const config = appConfigSchema.parse({
      homeRoot,
      gitSnapshots: false,
      users: [
        {
          username: "alice",
          id: "01",
          passwordHash,
          uid: 1001,
          gid: 2001,
          opencodeUrl: mock.url,
        },
      ],
    });
    await mkdir(lab(), { recursive: true });
    await writeFile(join(lab(), "left-behind.txt"), "from an earlier run");
    app = await buildApp({
      config,
      tokenSecret: randomSecret(),
      passwords: { "01": mock.password },
      logLevel: "silent",
    });
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "alice", password: "correct horse" },
    });
    token = loginResponseSchema.parse(login.json()).token;
    mock.control.seed({ id: "ses_off00001", directory: lab(), title: "Off" });
  });

  afterAll(async () => {
    await app?.close();
    await mock?.close();
    await rm(homeRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  it("makes no commit at startup, after an upload, or at a turn end", async () => {
    await settle();
    expect(existsSync(join(lab(), ".git"))).toBe(false);

    const upload = await app.inject({
      method: "POST",
      url: "/api/projects/Lab/files/upload?path=",
      headers: {
        ...bearer(),
        "content-type": "multipart/form-data; boundary=desk",
      },
      payload:
        "--desk\r\n" +
        'Content-Disposition: form-data; name="files"; filename="note.txt"\r\n' +
        "Content-Type: text/plain\r\n\r\n" +
        "uploaded\r\n--desk--\r\n",
    });
    expect(upload.statusCode).toBe(201);
    await settle();
    expect(existsSync(join(lab(), ".git"))).toBe(false);

    const client = new OpenCodeClient({
      baseUrl: mock?.url ?? "",
      password: mock?.password ?? "",
    });
    await client.prompt("ses_off00001", {
      id: "msg_off00001",
      text: "Start the turn.",
      delivery: "steer",
    });
    await eventually(
      () => expect(mock?.control.session("ses_off00001")?.outcome).not.toBeNull(),
      10_000,
    );
    await settle();
    expect(existsSync(join(lab(), ".git"))).toBe(false);
    expect(commitCount(lab())).toBe(0);
  });
});
