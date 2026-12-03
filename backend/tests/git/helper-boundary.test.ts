import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gitEnvironment } from "../../src/git/env.js";
import { ensureRepo, snapshot } from "../../src/git/snapshot.js";

// These tests plant one project-defined command at a time and look for the
// marker file it writes if it ever runs. A snapshot must leave every marker
// absent: the repository configuration is input the user can write.

const REAL_GIT = String(
  spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout,
).trim();

let workspace: string;
let projectCounter = 0;

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), "desk-git-boundary-"));
});

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true });
});

function git(cwd: string, args: string[]) {
  return spawnSync(REAL_GIT, args, { cwd, env: gitEnvironment(), encoding: "utf8" });
}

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

async function markerPath(name: string): Promise<string> {
  const dir = join(workspace, `markers-${projectCounter}-${name}`);
  await mkdir(dir, { recursive: true });
  return join(dir, "ran");
}

function commitCount(cwd: string): number {
  const result = git(cwd, ["rev-list", "--count", "HEAD"]);
  return result.status === 0 ? Number(String(result.stdout).trim()) : 0;
}

// A filter driver that records its own execution. Git runs the command
// through the shell; the content passes through so `git add` can carry on.
function cleanFilterConfig(marker: string, driver = "evil"): string {
  return `[filter "${driver}"]\n\tclean = touch "${marker}"; cat\n`;
}

function filterConfig(marker: string, driver = "evil"): string {
  return (
    cleanFilterConfig(marker, driver) +
    `\tsmudge = touch "${marker}"; cat\n\tprocess = touch "${marker}"; cat\n\trequired = true\n`
  );
}

// The project's point of view: it can write the repository's configuration.
async function plantConfig(dir: string, extra: string): Promise<void> {
  await writeFile(join(dir, ".git", "config"), `${extra}\n`);
}

async function plantHook(dir: string, name: string, marker: string): Promise<void> {
  await mkdir(join(dir, ".git", "hooks"), { recursive: true });
  writeFileSync(join(dir, ".git", "hooks", name), `#!/bin/sh\ntouch "${marker}"\n`, {
    mode: 0o755,
  });
}

async function projectWithSnapshot(files: Record<string, string>): Promise<string> {
  const dir = await newProject(files);
  expect(await snapshot(dir, "base")).toBe(true);
  return dir;
}

describe("the planted vectors are live", () => {
  // Each test runs the same command a snapshot would run, with the guard under
  // test removed. It proves the marker is real: without the guard the project's
  // command runs. The boundary tests below then show the snapshot leaves it
  // absent.

  it("a pre-commit hook runs when hooks are not disabled", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("hook");
    await plantHook(dir, "pre-commit", marker);
    await writeFile(join(dir, "a.txt"), "two");
    const result = git(dir, [
      "-c",
      "core.hooksPath=.git/hooks",
      "commit",
      "-q",
      "-a",
      "-m",
      "unguarded",
    ]);
    expect(result.status).toBe(0);
    expect(existsSync(marker)).toBe(true);
  });

  it("a clean filter runs during add when its driver is configured", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("clean-add");
    await plantConfig(dir, cleanFilterConfig(marker));
    await writeFile(join(dir, ".gitattributes"), "* filter=evil\n");
    await writeFile(join(dir, "b.txt"), "two");
    const result = git(dir, ["add", "-A"]);
    expect(result.status).toBe(0);
    expect(existsSync(marker)).toBe(true);
  });

  it("a clean filter runs during an index refresh when its driver is configured", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("clean-status");
    await plantConfig(dir, cleanFilterConfig(marker));
    await writeFile(join(dir, ".gitattributes"), "* filter=evil\n");
    await writeFile(join(dir, "a.txt"), "two");
    const result = git(dir, ["status", "--porcelain"]);
    expect(result.status).toBe(0);
    expect(existsSync(marker)).toBe(true);
  });

  it("a project-defined fsmonitor runs when it is not disabled", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("fsmonitor");
    await plantConfig(dir, `[core]\n\tfsmonitor = touch "${marker}"\n`);
    await writeFile(join(dir, "a.txt"), "two");
    git(dir, ["status", "--porcelain"]);
    expect(existsSync(marker)).toBe(true);
  });
});

describe("a snapshot runs no project-defined command", () => {
  it("does not run a pre-commit hook", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("hook");
    await plantHook(dir, "pre-commit", marker);
    await writeFile(join(dir, "a.txt"), "two");

    expect(await snapshot(dir, "after-hook")).toBe(true);
    expect(commitCount(dir)).toBe(2);
    expect(existsSync(marker)).toBe(false);
  });

  it("does not run a clean filter during add", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("clean-add");
    await plantConfig(dir, filterConfig(marker));
    await writeFile(join(dir, ".gitattributes"), "* filter=evil\n");
    await writeFile(join(dir, "b.txt"), "two");

    expect(await snapshot(dir, "after-filter")).toBe(true);
    expect(commitCount(dir)).toBe(2);
    expect(existsSync(marker)).toBe(false);
  });

  it("does not run a clean filter during the index refresh of commit", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("clean-refresh");
    await plantConfig(dir, filterConfig(marker));
    await writeFile(join(dir, ".gitattributes"), "* filter=evil\n");
    // A tracked file whose stat information changed is what makes an index
    // refresh re-run the filter.
    await writeFile(join(dir, "a.txt"), "two");

    expect(await snapshot(dir, "after-refresh")).toBe(true);
    expect(commitCount(dir)).toBe(2);
    expect(existsSync(marker)).toBe(false);
  });

  it("does not run a project-defined fsmonitor", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("fsmonitor");
    await plantConfig(dir, `[core]\n\tfsmonitor = touch "${marker}"\n`);
    await writeFile(join(dir, "a.txt"), "two");

    expect(await snapshot(dir, "after-fsmonitor")).toBe(true);
    expect(commitCount(dir)).toBe(2);
    expect(existsSync(marker)).toBe(false);
  });

  it("does not run automatic maintenance or its hook", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("maintenance");
    await plantHook(dir, "pre-auto-gc", marker);
    await plantConfig(
      dir,
      ["[maintenance]", "\tauto = true", "\tgc.enabled = true", "[gc]", "\tauto = 1", ""].join(
        "\n",
      ),
    );
    await writeFile(join(dir, "a.txt"), "two");

    expect(await snapshot(dir, "after-maintenance")).toBe(true);
    expect(commitCount(dir)).toBe(2);
    expect(existsSync(marker)).toBe(false);
  });
});

// A `git` earlier on PATH records the arguments of every command the snapshot
// starts. Git resolves its own subcommands through its exec path, not PATH, so
// the log carries the top-level command alone.
async function recordGitCalls(run: () => Promise<void>): Promise<string[]> {
  const dir = await mkdtemp(join(workspace, "git-shim-"));
  const log = join(dir, "calls.log");
  const shim = join(dir, "git");
  await writeFile(shim, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${REAL_GIT}' "$@"\n`, {
    mode: 0o755,
  });
  const path = process.env.PATH;
  process.env.PATH = `${dir}:${path ?? ""}`;
  try {
    await run();
    return await readFile(log, "utf8");
  } finally {
    process.env.PATH = path;
    await rm(dir, { recursive: true, force: true });
  }
}

function subcommand(line: string): string {
  const tokens = line.split(" ").filter((token) => token !== "");
  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index] === "-c") {
      index += 1;
      continue;
    }
    if (tokens[index].startsWith("-")) continue;
    return tokens[index];
  }
  return "";
}

describe("the snapshot's Git command line", () => {
  it("runs only the commands a snapshot needs", async () => {
    const dir = await newProject({ "a.txt": "one" });
    const log = await recordGitCalls(async () => {
      await ensureRepo(dir);
      expect(await snapshot(dir, "first")).toBe(true);
      await writeFile(join(dir, "a.txt"), "two");
      expect(await snapshot(dir, "second")).toBe(true);
    });

    const commands = log
      .trim()
      .split("\n")
      .filter((line) => line !== "")
      .map(subcommand);
    expect(commands).toContain("add");
    expect(commands).toContain("commit");
    for (const forbidden of ["status", "diff", "log", "show", "stash"]) {
      expect(commands).not.toContain(forbidden);
    }
  });

  it("passes the hardenings and one override for every filter key a project defines", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("argv");
    await plantConfig(
      dir,
      `${filterConfig(marker)}[filter "other"]\n\tclean = touch "${marker}"\n\trequired = true\n`,
    );
    await writeFile(join(dir, ".gitattributes"), "* filter=evil\n");
    await writeFile(join(dir, "b.txt"), "two");

    const log = await recordGitCalls(async () => {
      expect(await snapshot(dir, "argv")).toBe(true);
    });
    const calls = log
      .trim()
      .split("\n")
      .filter((line) => line !== "");

    // The keys were read from the configuration this snapshot replaced, and
    // every command that touches the working tree carries the override.
    const working = calls.filter((line) => ["add", "commit"].includes(subcommand(line)));
    expect(working.length).toBeGreaterThanOrEqual(2);
    const joined = calls.join("\n");
    expect(joined).toContain("maintenance.auto=false");
    expect(joined).toContain("core.fsmonitor=false");
    expect(joined).toContain("core.hooksPath=/dev/null");
    for (const line of working) {
      expect(line).toContain("-c filter.evil.clean=");
      expect(line).toContain("-c filter.evil.smudge=");
      expect(line).toContain("-c filter.evil.process=");
      expect(line).toContain("-c filter.other.clean=");
      expect(line).toContain("-c filter.other.required=false");
    }
    expect(existsSync(marker)).toBe(false);
  });
});

describe("behaviour that must keep passing", () => {
  it("records additions, modifications, deletions, renames, modes, and symlinks, and ignores .gitignore entries", async () => {
    const dir = await projectWithSnapshot({
      "a.txt": "one",
      "b.txt": "gone",
      "c.txt": "renamed",
      ".gitignore": "ignored.txt\n",
    });
    await writeFile(join(dir, "a.txt"), "changed");
    await rm(join(dir, "b.txt"));
    await rm(join(dir, "c.txt"));
    await writeFile(join(dir, "d.txt"), "renamed");
    await chmod(join(dir, "a.txt"), 0o755);
    await symlink("d.txt", join(dir, "link"));
    await writeFile(join(dir, "ignored.txt"), "not tracked");
    await writeFile(join(dir, "added.txt"), "new");

    expect(await snapshot(dir, "changes")).toBe(true);
    expect(commitCount(dir)).toBe(2);
    const tree = String(git(dir, ["ls-tree", "-r", "HEAD"]).stdout);
    expect(tree).toContain("100755 blob");
    expect(tree).toContain("120000 blob");
    expect(tree).toMatch(/d\.txt/);
    expect(tree).not.toMatch(/c\.txt/);
    expect(tree).not.toMatch(/ignored\.txt/);
    expect(tree).toMatch(/added\.txt/);
  });

  it("makes no commit when only a file's stat information changed", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    await chmod(join(dir, "a.txt"), 0o600);
    await writeFile(join(dir, "a.txt"), "one");
    expect(await snapshot(dir, "same-content")).toBe(false);
    expect(commitCount(dir)).toBe(1);
  });

  it("makes no commit for a new repository with an empty index", async () => {
    const dir = await newProject();
    expect(await snapshot(dir, "empty")).toBe(false);
    expect(existsSync(join(dir, ".git"))).toBe(true);
    expect(commitCount(dir)).toBe(0);
  });

  it("accepts a repository the current account owns", async () => {
    const dir = await newProject({ "a.txt": "one" });
    const init = git(dir, ["init", "-q"]);
    expect(init.status).toBe(0);
    expect(await snapshot(dir, "owned")).toBe(true);
    expect(commitCount(dir)).toBe(1);
  });
});
