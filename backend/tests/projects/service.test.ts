// The workspace anchor in the project service: a project is a directory Desk
// opened itself, never a name under the home. The user's account owns the
// workspace entry, so it can rename the workspace or a project and leave a
// link in its place — and nothing may then resolve, list, or create through
// that link.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AppConfig, appConfigSchema } from "@desk/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type UserContext, userContext } from "../../src/common/config.js";
import { DeskError } from "../../src/common/errors.js";
import {
  closeProject,
  createProjectService,
  openProject,
  type ProjectHandle,
  type ProjectService,
} from "../../src/projects/service.js";

let homeRoot: string;
let alice: UserContext;
let bob: UserContext;
let projects: ProjectService;

beforeAll(async () => {
  homeRoot = await mkdtemp(join(tmpdir(), "desk-anchor-projects-"));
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
      {
        username: "bob",
        id: "02",
        passwordHash: "scrypt$32768$8$1$c2FsdA==$aGFzaA==",
        uid: 1002,
        gid: 2002,
        opencodeUrl: "http://127.0.0.1:4097",
      },
    ],
  });
  alice = userContext(config, config.users[0] as (typeof config.users)[number]);
  bob = userContext(config, config.users[1] as (typeof config.users)[number]);
  projects = createProjectService();
  // Each user has a real workspace with a real project and a file in it.
  for (const user of [alice, bob]) {
    await mkdir(user.workspace, { recursive: true });
    await mkdir(user.projectDir("default"), { recursive: true });
    await writeFile(join(user.projectDir("default"), "note.txt"), `${user.config.id}\n`);
  }
});

afterAll(async () => {
  await rm(homeRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

// Renames Alice's workspace aside and leaves a link to Bob's at its name, the
// swap her own account can make. `undo` puts the real workspace back.
async function swapWorkspace(): Promise<void> {
  await rename(alice.workspace, `${alice.workspace}.real`);
  await symlink(bob.workspace, alice.workspace);
}

async function unswapWorkspace(): Promise<void> {
  await rm(alice.workspace, { force: true, recursive: true });
  await rename(`${alice.workspace}.real`, alice.workspace);
}

describe("a link at the workspace entry", () => {
  it("resolveDir answers null", async () => {
    await swapWorkspace();
    try {
      expect(projects.resolveDir(alice, "default")).toBeNull();
    } finally {
      await unswapWorkspace();
    }
  });

  it("openProject answers null and closeProject is safe", async () => {
    await swapWorkspace();
    try {
      const handle = openProject(alice, "default");
      expect(handle).toBeNull();
      // A missing project is not a project either, whatever the shape.
      expect(openProject(alice, "missing")).toBeNull();
    } finally {
      await unswapWorkspace();
    }
  });

  it("list answers no projects", async () => {
    await swapWorkspace();
    try {
      expect(await projects.list(alice)).toEqual([]);
    } finally {
      await unswapWorkspace();
    }
  });

  it("create refuses with 409 and lands nothing in the target", async () => {
    await swapWorkspace();
    try {
      const failure = await projects.create(alice, "stolen").catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(DeskError);
      expect((failure as DeskError).status).toBe(409);
      expect((failure as DeskError).code).toBe("conflict");
      // Bob's workspace gained nothing.
      expect(existsSync(join(bob.projectDir("stolen")))).toBe(false);
    } finally {
      await unswapWorkspace();
      await rm(bob.projectDir("stolen"), { force: true, recursive: true });
    }
  });

  it("a missing workspace is created, never reached through a name", async () => {
    // The workspace entry removed entirely: the automatic default project
    // gets its workspace back, created exactly at the configured path.
    await rename(alice.workspace, `${alice.workspace}.real`);
    try {
      const listed = await projects.list(alice);
      expect(listed.map((project) => project.id)).toEqual(["default"]);
      expect(existsSync(alice.projectDir("default"))).toBe(true);
      // Nothing landed anywhere else, and the real workspace kept its file.
      expect(existsSync(join(bob.projectDir("default"), "note.txt"))).toBe(true);
    } finally {
      // Whatever a failing implementation created under the name, the real
      // workspace goes back under its own name.
      await rm(alice.workspace, { force: true, recursive: true });
      await rename(`${alice.workspace}.real`, alice.workspace);
    }
  });
});

describe("a link at a project entry", () => {
  it("openProject and resolveDir answer null, inside or outside the workspace", async () => {
    const inside = join(alice.workspace, "sibling");
    const outside = join(homeRoot, "user-02", "elsewhere");
    await mkdir(inside, { recursive: true });
    await mkdir(outside, { recursive: true });

    await rename(alice.projectDir("default"), `${alice.projectDir("default")}.real`);
    await symlink(inside, alice.projectDir("default"));
    try {
      expect(openProject(alice, "default")).toBeNull();
      expect(projects.resolveDir(alice, "default")).toBeNull();
    } finally {
      await rm(alice.projectDir("default"), { force: true });
      await rename(`${alice.projectDir("default")}.real`, alice.projectDir("default"));
    }

    await rename(alice.projectDir("default"), `${alice.projectDir("default")}.real`);
    await symlink(outside, alice.projectDir("default"));
    try {
      expect(openProject(alice, "default")).toBeNull();
      expect(projects.resolveDir(alice, "default")).toBeNull();
      // The outside directory was never entered.
      expect(existsSync(join(outside, "note.txt"))).toBe(false);
    } finally {
      await rm(alice.projectDir("default"), { force: true });
      await rename(`${alice.projectDir("default")}.real`, alice.projectDir("default"));
    }
  });

  it("traversal names are not projects", () => {
    expect(openProject(alice, "..")).toBeNull();
    expect(openProject(alice, ".hidden")).toBeNull();
    expect(projects.resolveDir(alice, "..")).toBeNull();
  });

  it("a discovered project whose entry is not a directory leaves the listing", async () => {
    // The listing keeps the permanent project and discovers the rest from
    // the workspace's directories; a link at a discovered entry is not a
    // directory, so that project leaves the listing until the entry is a
    // directory again. Catch-up warns about the same entry by name at each
    // start (workspace-anchor.test.ts pins the warning).
    const elsewhere = join(homeRoot, "listing-elsewhere");
    await mkdir(elsewhere, { recursive: true });
    const sibling = join(alice.workspace, "sibling");
    await mkdir(sibling, { recursive: true });
    let listed = await projects.list(alice);
    expect(listed.map((project) => project.id)).toContain("sibling");

    await rename(sibling, `${sibling}.real`);
    await symlink(elsewhere, sibling);
    try {
      listed = await projects.list(alice);
      expect(listed.map((project) => project.id)).not.toContain("sibling");
      // The permanent project stays listed regardless.
      expect(listed.map((project) => project.id)).toContain("default");
      // Nothing of the link's target was entered.
      expect(existsSync(join(elsewhere, "note.txt"))).toBe(false);
    } finally {
      await rm(sibling, { force: true });
      await rename(`${sibling}.real`, sibling);
    }
    listed = await projects.list(alice);
    expect(listed.map((project) => project.id)).toContain("sibling");
    await rm(sibling, { recursive: true, force: true });
    await rm(elsewhere, { recursive: true, force: true });
  });

  it("the permanent project stays listed while its entry is a link", async () => {
    // Old behaviour, kept: the permanent project is pushed unconditionally,
    // so the listing still shows it and every request on it answers 404
    // until its entry is a directory again.
    const inside = join(alice.workspace, "sibling");
    await mkdir(inside, { recursive: true });
    await rename(alice.projectDir("default"), `${alice.projectDir("default")}.real`);
    await symlink(inside, alice.projectDir("default"));
    try {
      const listed = await projects.list(alice);
      const ids = listed.map((project) => project.id);
      expect(ids[0]).toBe("default");
      expect(ids).toContain("default.real");
      // Every request on it still refuses.
      expect(openProject(alice, "default")).toBeNull();
    } finally {
      await rm(alice.projectDir("default"), { force: true });
      await rename(`${alice.projectDir("default")}.real`, alice.projectDir("default"));
    }
    await rm(join(alice.workspace, "sibling"), { recursive: true, force: true });
    const restored = await projects.list(alice);
    expect(restored.map((project) => project.id)).toEqual(["default"]);
  });

  it("create against a linked permanent-project entry answers the name's 409", async () => {
    // The permanent project's entry is a link: the listing still shows the
    // project and every request on it answers 404, but a creation is not
    // answered as if absent — the name's 409 refuses it while the entry is
    // not a directory. The answer predates this round and does not change
    // with it, so the row is green on the base — there is no red to show.
    const inside = join(alice.workspace, "sibling");
    await mkdir(inside, { recursive: true });
    await rename(alice.projectDir("default"), `${alice.projectDir("default")}.real`);
    await symlink(inside, alice.projectDir("default"));
    try {
      const failure = await projects.create(alice, "default").catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(DeskError);
      expect((failure as DeskError).status).toBe(409);
      expect((failure as DeskError).code).toBe("conflict");
      expect((failure as DeskError).message).toBe("a project with this name already exists");
      // Nothing was created in the link's target or under the real name.
      expect(existsSync(join(inside, "default"))).toBe(false);
      expect(existsSync(join(`${alice.projectDir("default")}.real`, "default"))).toBe(false);
    } finally {
      await rm(alice.projectDir("default"), { force: true });
      await rename(`${alice.projectDir("default")}.real`, alice.projectDir("default"));
    }
    await rm(join(alice.workspace, "sibling"), { recursive: true, force: true });
  });
});

describe("a handle pins the directory it opened", () => {
  it("still lists and creates in the real directory after the workspace is swapped", async () => {
    const handle: ProjectHandle | null = openProject(alice, "default");
    expect(handle).not.toBeNull();
    if (handle === null) return;
    try {
      // The handle's real path is the kernel's answer for the directory as it
      // was opened; the descriptor keeps that identity whatever happens to
      // the names afterwards.
      const realPathAtOpen = realpathSync(alice.projectDir("default"));
      expect(handle.realPath).toBe(realPathAtOpen);
      expect(handle.path).toBe(`/proc/self/fd/${handle.fd}`);

      await swapWorkspace();
      try {
        const realDir = join(`${alice.workspace}.real`, "default");
        const outsideReal = realpathSync(bob.projectDir("default"));
        // The descriptor still reads the directory it opened: the pinned
        // name serves the project's own file through the link's name too.
        expect(statSync(`${handle.path}/note.txt`).isFile()).toBe(true);
        expect(readFileSync(`${handle.path}/note.txt`, "utf8")).toBe("01\n");

        // A directory created through the handle lands in the real project,
        // never in the link's target.
        await mkdir(`${handle.path}/made-later`, { mode: 0o2775 });
        expect(existsSync(join(realDir, "made-later"))).toBe(true);
        expect(existsSync(join(outsideReal, "made-later"))).toBe(false);
        expect(handle.realPath).toBe(realPathAtOpen);
      } finally {
        await unswapWorkspace();
      }
    } finally {
      closeProject(handle);
    }
    // A closed handle's descriptor is gone.
    expect(existsSync(handle.path)).toBe(false);
  });
});
