import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initProject } from "../../src/cli/init-project.js";
import { GIT_CONFIG_CONTENT } from "../../src/git/env.js";

// The container entrypoint's repository bootstrap for the permanent project.

describe("initProject", () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });
  async function workspace(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "desk-init-project-"));
    roots.push(root);
    return root;
  }

  it("creates the repository and writes the fixed config", async () => {
    const projectDir = join(await workspace(), "default");
    await mkdir(projectDir, { mode: 0o2770 });
    await initProject(projectDir);
    expect(await readFile(join(projectDir, ".git", "config"), "utf8")).toBe(GIT_CONFIG_CONTENT);
  });

  it("leaves an existing repository and its files alone", async () => {
    const projectDir = join(await workspace(), "default");
    await mkdir(join(projectDir, ".git"), { recursive: true });
    const planted = "[core]\n\thooksPath = .git/hooks\n";
    await writeFile(join(projectDir, ".git", "config"), planted);
    await writeFile(join(projectDir, "notes.txt"), "keep me");
    await initProject(projectDir);
    // The backend never reads or rewrites the project's own configuration.
    expect(await readFile(join(projectDir, ".git", "config"), "utf8")).toBe(planted);
    expect(await readFile(join(projectDir, "notes.txt"), "utf8")).toBe("keep me");
  });

  it("fails for a directory that does not exist", async () => {
    const projectDir = join(await workspace(), "missing");
    await expect(initProject(projectDir)).rejects.toThrow();
  });
});
