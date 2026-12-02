import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AppConfig, appConfigSchema } from "@desk/contract";
import { afterEach, describe, expect, it } from "vitest";
import { type UserContext, userContext } from "../../src/common/config.js";
import { createProjectService } from "../../src/projects/service.js";

// resolveDir is the path authority later tasks build on: it may only return
// directories that really live inside the user's workspace, so a workspace
// entry that is a symlink to anywhere else must resolve to null.

const service = createProjectService();
const homeRoots: string[] = [];
const outsideDirs: string[] = [];

afterEach(async () => {
  while (homeRoots.length > 0) {
    const dir = homeRoots.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
  while (outsideDirs.length > 0) {
    const dir = outsideDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

async function context(): Promise<{ user: UserContext; outside: string }> {
  const homeRoot = await mkdtemp(join(tmpdir(), "desk-service-"));
  homeRoots.push(homeRoot);
  const outside = await mkdtemp(join(tmpdir(), "desk-service-outside-"));
  outsideDirs.push(outside);
  const config: AppConfig = appConfigSchema.parse({
    homeRoot,
    users: [
      {
        username: "alice",
        id: "01",
        passwordHash: "scrypt$32768$8$1$c2FsdA$c2FsdA",
        uid: 1001,
        gid: 2001,
        opencodeUrl: "http://127.0.0.1:4096",
      },
    ],
  });
  const user = userContext(config, config.users[0]);
  await mkdir(user.workspace, { recursive: true, mode: 0o2775 });
  await mkdir(user.projectDir("default"), { mode: 0o2775 });
  return { user, outside };
}

describe("resolveDir", () => {
  it("resolves a real project directory inside the workspace", async () => {
    const { user } = await context();
    await mkdir(user.projectDir("Analysis"), { mode: 0o2775 });
    expect(service.resolveDir(user, "Analysis")).toBe(join(user.workspace, "Analysis"));
    expect(service.resolveDir(user, "default")).toBe(join(user.workspace, "default"));
  });

  it("returns null for a workspace entry that is a symlink outside the workspace", async () => {
    const { user, outside } = await context();
    await symlink(outside, join(user.workspace, "link"));
    expect(service.resolveDir(user, "link")).toBeNull();
  });

  it("returns null for a symlink pointing at a file, even inside the workspace", async () => {
    const { user } = await context();
    await writeFile(join(user.projectDir("default"), "notes.txt"), "text");
    await symlink(user.projectDir("default/notes.txt"), join(user.workspace, "filelink"));
    expect(service.resolveDir(user, "filelink")).toBeNull();
  });

  it("returns null for unknown and structurally invalid names", async () => {
    const { user } = await context();
    expect(service.resolveDir(user, "nowhere")).toBeNull();
    expect(service.resolveDir(user, "..")).toBeNull();
    expect(service.resolveDir(user, ".hidden")).toBeNull();
  });
});
