import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type AppConfig, appConfigSchema } from "@desk/contract";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { userContext } from "../../src/common/config.js";
import { GIT_CONFIG_CONTENT, gitEnvironment } from "../../src/git/env.js";
import { catchUp, ensureRepo, snapshot } from "../../src/git/snapshot.js";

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

let workspace: string;

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), "desk-git-workspace-"));
});

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true });
});

function git(cwd: string, args: string[]) {
  return spawnSync("git", [...FIXED_FLAGS, ...args], {
    cwd,
    env: gitEnvironment(),
    encoding: "utf8",
  });
}

function commitCount(cwd: string): number {
  const result = git(cwd, ["rev-list", "--count", "HEAD"]);
  if (result.status !== 0) return 0;
  return Number(String(result.stdout).trim());
}

let projectCounter = 0;

async function newProject(files: Record<string, string> = {}): Promise<string> {
  projectCounter += 1;
  const dir = join(workspace, `project-${projectCounter}`);
  await mkdir(dir);
  for (const [name, content] of Object.entries(files)) {
    const target = join(dir, name);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return dir;
}

async function projectWithSnapshot(files: Record<string, string>): Promise<string> {
  const dir = await newProject(files);
  expect(await snapshot(dir, "base")).toBe(true);
  expect(commitCount(dir)).toBe(1);
  return dir;
}

describe("ensureRepo", () => {
  it("initializes a repository and writes the fixed configuration", async () => {
    const dir = await newProject();
    await ensureRepo(dir);
    expect(statSync(join(dir, ".git")).isDirectory()).toBe(true);
    expect(readFileSync(join(dir, ".git", "config"), "utf8")).toBe(GIT_CONFIG_CONTENT);
    // Idempotent.
    await ensureRepo(dir);
    expect(readFileSync(join(dir, ".git", "config"), "utf8")).toBe(GIT_CONFIG_CONTENT);
  });
});

describe("snapshot", () => {
  it("creates the repository and one commit with the project files", async () => {
    const dir = await newProject({ "a.txt": "one", "sub/b.txt": "two" });
    expect(await snapshot(dir, "initial")).toBe(true);
    expect(statSync(join(dir, ".git")).isDirectory()).toBe(true);
    expect(readFileSync(join(dir, ".git", "config"), "utf8")).toBe(GIT_CONFIG_CONTENT);
    expect(commitCount(dir)).toBe(1);
    expect(String(git(dir, ["log", "-1", "--format=%s"]).stdout).trim()).toBe(
      "Desk snapshot: initial",
    );
    expect(String(git(dir, ["log", "-1", "--format=%an|%ae|%cn|%ce"]).stdout).trim()).toBe(
      "OpenCode Desk|desk@localhost|OpenCode Desk|desk@localhost",
    );
    const tracked = String(git(dir, ["ls-files"]).stdout)
      .trim()
      .split("\n")
      .sort();
    expect(tracked).toEqual(["a.txt", "sub/b.txt"]);
  });

  it("returns false when there is nothing to commit", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    expect(await snapshot(dir, "again")).toBe(false);
    expect(commitCount(dir)).toBe(1);
  });

  it("does not run a planted pre-commit hook", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = join(dir, "hook-marker");
    await mkdir(join(dir, ".git", "hooks"), { recursive: true });
    writeFileSync(join(dir, ".git", "hooks", "pre-commit"), `#!/bin/sh\ntouch '${marker}'\n`, {
      mode: 0o755,
    });
    await writeFile(join(dir, "a.txt"), "two");

    expect(await snapshot(dir, "after-hook")).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });

  it("a failing snapshot's log lines carry the step and exit status, never a path or file name", async () => {
    const dir = await newProject({ "locked.txt": "unreadable" });
    await chmod(join(dir, "locked.txt"), 0o000);
    const lines: string[] = [];
    const warn = vi.spyOn(console, "warn").mockImplementation((line) => {
      lines.push(String(line));
    });

    expect(await snapshot(dir, "locked")).toBe(false);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).not.toContain(dir);
      expect(line).not.toContain("locked.txt");
    }
    // The step and the cause are the evidence; git's stderr, which names the
    // file and its path, is not. The file is opened by Desk before Git runs,
    // so the failure is the descriptor's errno, not Git's exit status.
    expect(lines.join("\n")).toContain("git hash-object failed");
    expect(lines.join("\n")).toMatch(/EACCES/);
    warn.mockRestore();
    await chmod(join(dir, "locked.txt"), 0o644);
  });

  it("leaves the project's own .git/config alone", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const planted = "[core]\n\thooksPath = .git/hooks\n[alias]\n\tjunk = !touch planted\n";
    writeFileSync(join(dir, ".git", "config"), planted);
    await writeFile(join(dir, "a.txt"), "two");

    expect(await snapshot(dir, "rewritten")).toBe(true);
    expect(readFileSync(join(dir, ".git", "config"), "utf8")).toBe(planted);
    expect(String(git(dir, ["log", "-1", "--format=%s"]).stdout).trim()).toBe(
      "Desk snapshot: rewritten",
    );
  });

  it("does not touch a .git/config symlink", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const outside = join(workspace, "config-target.txt");
    writeFileSync(outside, "keep");
    await rm(join(dir, ".git", "config"));
    await symlink(outside, join(dir, ".git", "config"));
    await writeFile(join(dir, "a.txt"), "two");

    expect(await snapshot(dir, "symlinked-config")).toBe(true);
    expect(readFileSync(outside, "utf8")).toBe("keep");
    expect(lstatSync(join(dir, ".git", "config")).isSymbolicLink()).toBe(true);
  });

  it("refuses a .git file that points elsewhere", async () => {
    const external = await newProject();
    await ensureRepo(external);
    const dir = await newProject({ "a.txt": "one" });
    writeFileSync(join(dir, ".git"), `gitdir: ${join(external, ".git")}\n`);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(await snapshot(dir, "pointer")).toBe(false);
    expect(commitCount(external)).toBe(0);
    expect(readFileSync(join(dir, ".git"), "utf8")).toContain("gitdir:");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("refuses a .git symlink to another repository", async () => {
    const external = await newProject();
    await ensureRepo(external);
    const dir = await newProject({ "a.txt": "one" });
    await symlink(join(external, ".git"), join(dir, ".git"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(await snapshot(dir, "symlink")).toBe(false);
    expect(commitCount(external)).toBe(0);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("serializes concurrent snapshots and commits once per project", async () => {
    const first = await newProject({ "a.txt": "one" });
    const second = await newProject({ "b.txt": "two" });

    // Two different projects snapshot concurrently, one commit each.
    expect(await Promise.all([snapshot(first, "first"), snapshot(second, "second")])).toEqual([
      true,
      true,
    ]);
    expect(commitCount(first)).toBe(1);
    expect(commitCount(second)).toBe(1);

    // Three calls on the same dirty project: one commit, no error.
    await writeFile(join(first, "a.txt"), "changed");
    const results = await Promise.all([
      snapshot(first, "one"),
      snapshot(first, "two"),
      snapshot(first, "three"),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(commitCount(first)).toBe(2);
  });

  it("writes repository metadata group-writable", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    await writeFile(join(dir, "a.txt"), "two");
    expect(await snapshot(dir, "modes")).toBe(true);

    for (const rel of [
      ".git/HEAD",
      ".git/config",
      ".git/index",
      ".git/refs/heads/master",
      ".git/logs/HEAD",
      ".git/logs/refs/heads/master",
    ]) {
      expect(statSync(join(dir, rel)).mode & 0o777, rel).toBe(0o664);
    }
  });
});

describe("the confinement boundary", () => {
  it("refuses a branch whose commit exists only in another project's object store", async () => {
    const project = await projectWithSnapshot({ "a.txt": "one" });
    const other = await newProject({ "b.txt": "two" });
    expect(git(other, ["init", "-q"]).status).toBe(0);
    expect(git(other, ["add", "-A"]).status).toBe(0);
    expect(
      git(other, [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@localhost",
        "commit",
        "-q",
        "-m",
        "outside",
      ]).status,
    ).toBe(0);
    const outsideHead = String(git(other, ["rev-parse", "HEAD"]).stdout).trim();
    expect(outsideHead).toMatch(/^[0-9a-f]{40,64}$/);

    // The project's branch now names a commit that lives only in `other`, and
    // its object store reaches it through an alternate. Unconfined, Git reads
    // that commit (the controller's control); confined, the parent's tree
    // cannot be read, so the snapshot fails before it publishes anything.
    const branch = "refs/heads/master";
    const branchFile = join(project, ".git", "refs", "heads", "master");
    const reflogFile = join(project, ".git", "logs", "refs", "heads", "master");
    await mkdir(join(project, ".git", "objects", "info"), { recursive: true });
    await writeFile(
      join(project, ".git", "objects", "info", "alternates"),
      `${join(other, ".git", "objects")}\n`,
    );
    await writeFile(branchFile, `${outsideHead}\n`);
    expect(String(git(project, ["rev-parse", branch]).stdout).trim()).toBe(outsideHead);

    const branchBefore = readFileSync(branchFile, "utf8");
    const reflogBefore = readFileSync(reflogFile, "utf8");
    const countBefore = commitCount(project);
    const lines: string[] = [];
    const log: SnapshotLog = {
      info: () => {},
      warn: (message) => lines.push(message),
      debug: () => {},
    };

    expect(await snapshot(project, "outside store", log)).toBe(false);
    expect(readFileSync(branchFile, "utf8")).toBe(branchBefore);
    expect(readFileSync(reflogFile, "utf8")).toBe(reflogBefore);
    expect(commitCount(project)).toBe(countBefore);
    expect(lines.join("\n")).toContain("failed for");

    // The control: the same shape with the parent in the project's own store
    // snapshots, so the refusal above is the confinement's and not a broken
    // project.
    const control = await projectWithSnapshot({ "c.txt": "three" });
    await writeFile(join(control, "d.txt"), "four");
    expect(await snapshot(control, "own store")).toBe(true);
    expect(commitCount(control)).toBe(2);
  });
});

describe("catchUp", () => {
  it("snapshots only the projects with changes, once", async () => {
    const catchUpWorkspace = await mkdtemp(join(tmpdir(), "desk-git-catchup-"));
    try {
      const config: AppConfig = appConfigSchema.parse({
        homeRoot: catchUpWorkspace,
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
      const alice = userContext(config, config.users[0] as (typeof config.users)[number]);
      await mkdir(alice.workspace, { recursive: true });
      const dirty = join(alice.workspace, "dirty");
      await mkdir(dirty);
      await writeFile(join(dirty, "a.txt"), "one");
      await snapshot(dirty, "base");
      await writeFile(join(dirty, "b.txt"), "new");

      const clean = join(alice.workspace, "clean");
      await mkdir(clean);
      await writeFile(join(clean, "a.txt"), "one");
      await snapshot(clean, "base");

      const fresh = join(alice.workspace, "fresh");
      await mkdir(fresh);
      await writeFile(join(fresh, "a.txt"), "one");

      const empty = join(alice.workspace, "empty");
      await mkdir(empty);

      // The catch-up runs on a workspace descriptor Desk opened itself.
      await catchUp(alice);

      expect(commitCount(dirty)).toBe(2);
      expect(commitCount(clean)).toBe(1);
      expect(commitCount(fresh)).toBe(1);
      expect(existsSync(join(empty, ".git"))).toBe(false);
    } finally {
      await rm(catchUpWorkspace, { recursive: true, force: true });
    }
  });
});
