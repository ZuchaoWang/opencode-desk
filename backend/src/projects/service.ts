import type { Dirent } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import { errorCodes, type ProjectSummary } from "@desk/contract";
import type { UserContext } from "../common/config.js";
import { DeskError } from "../common/errors.js";
import { closeDescriptor, fdPath, openDirectoryNoFollow, realPathOfFd } from "../common/fds.js";
import { ensureRepo } from "../git/snapshot.js";
import { validateProjectName } from "./names.js";

// Project access over the filesystem. OpenCode owns conversations, so the
// service itself never counts them: the caller can supply a counter callback
// (built on the conversation service's cached list) when it needs counts.
export type ConversationCount = (projectId: string) => Promise<number>;

// One open project directory. `openProject` decides what a project is: the
// workspace entry and the project entry are each opened as directories
// without following a link, so the handle pins the directory itself, whatever
// later happens to the names. `path` addresses entries below it through
// `/proc/self/fd/<fd>/`; `realPath` is the kernel's answer for what the
// descriptor pins and never changes.
export type ProjectHandle = {
  fd: number;
  path: string;
  realPath: string;
  // The account that opened the project; a fallback reader acts as its own
  // OpenCode server, which runs with that account's access.
  user: UserContext;
};

// The only way a project directory is opened. A link at the workspace entry
// or at the project entry is not a project — any failure answers `null`. The
// listing keeps the permanent project visible while its entry is a link (the
// permanent project is pushed unconditionally, and a count it cannot open
// answers 0, so it stays listed first at 0 conversations; its detail, its
// conversations, and its files answer 404 until its entry is a directory
// again). The workspace descriptor is closed before the handle is returned;
// only the project's stays open, and `closeProject` closes it.
export function openProject(user: UserContext, projectId: string): ProjectHandle | null {
  // Structural validation also refuses traversal ("..") and hidden names
  // before any path is built; `default` passes.
  if (validateProjectName(projectId, []) !== null) return null;
  const workspace = openDirectoryNoFollow(user.workspace);
  if (workspace === null) return null;
  const fd = openDirectoryNoFollow(fdPath(workspace, projectId));
  closeDescriptor(workspace);
  if (fd === null) return null;
  let realPath: string;
  try {
    realPath = realPathOfFd(fd);
  } catch {
    closeDescriptor(fd);
    return null;
  }
  return { fd, path: fdPath(fd), realPath, user };
}

// Closes a handle `openProject` returned. Idempotent enough for tests: a
// second close of the same descriptor throws, so callers close exactly once.
export function closeProject(handle: ProjectHandle): void {
  closeDescriptor(handle.fd);
}

export type ProjectService = {
  list(user: UserContext, conversationCount?: ConversationCount): Promise<ProjectSummary[]>;
  create(user: UserContext, name: string): Promise<ProjectSummary>;
  // Absolute project directory for a valid, existing project, else null.
  // Implemented on the opener: the comparison sites only need the string.
  resolveDir(user: UserContext, projectId: string): string | null;
};

export const PROJECT_MODE = 0o2775;

// Opens the workspace entry as a directory, creating it when missing (the
// automatic `default` project needs a workspace to sit in). A link at the
// entry — or any other non-directory — answers null.
async function openWorkspace(user: UserContext): Promise<number | null> {
  const existing = openDirectoryNoFollow(user.workspace);
  if (existing !== null) return existing;
  try {
    await mkdir(user.workspace, { recursive: true, mode: PROJECT_MODE });
  } catch {
    return null;
  }
  return openDirectoryNoFollow(user.workspace);
}

// The project directory names under the workspace, read through the
// workspace descriptor. Directories only; hidden entries are not projects.
async function projectNames(user: UserContext): Promise<string[]> {
  const workspace = await openWorkspace(user);
  if (workspace === null) return [];
  try {
    const entries: Dirent[] = await readdir(fdPath(workspace), { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name);
  } finally {
    closeDescriptor(workspace);
  }
}

// A listed project that cannot be opened has no conversations to count: the
// counter's 404 — the opener's answer for a project whose entry is not a
// directory — becomes 0, for that project alone, so the permanent project
// stays listed at 0 conversations while its entry is a link. Every other
// error propagates as before.
async function countOrZero(count: ConversationCount, projectId: string): Promise<number> {
  try {
    return await count(projectId);
  } catch (error) {
    if (error instanceof DeskError && error.status === 404) return 0;
    throw error;
  }
}

export function createProjectService(): ProjectService {
  return {
    async list(user, conversationCount) {
      const workspace = await openWorkspace(user);
      // A link at the workspace entry: no projects.
      if (workspace === null) return [];
      let names: string[];
      try {
        const entries: Dirent[] = await readdir(fdPath(workspace), { withFileTypes: true });
        names = entries
          .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
          .map((entry) => entry.name);
        if (!names.includes("default")) {
          // The permanent project exists in every workspace; create it on
          // demand so a fresh workspace is usable without provisioning steps.
          try {
            await mkdir(fdPath(workspace, "default"), { mode: PROJECT_MODE });
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          }
          names.push("default");
        }
      } finally {
        closeDescriptor(workspace);
      }
      const summaries = names
        .map(
          (name): ProjectSummary => ({
            id: name,
            name,
            permanent: name === "default",
            conversationCount: 0,
          }),
        )
        .sort((a, b) => {
          if (a.permanent !== b.permanent) return a.permanent ? -1 : 1;
          return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
        });
      if (conversationCount === undefined) return summaries;
      return Promise.all(
        summaries.map(async (project) => ({
          ...project,
          conversationCount: await countOrZero(conversationCount, project.id),
        })),
      );
    },

    async create(user, name) {
      const problem = validateProjectName(name, await projectNames(user));
      if (problem === "exists") {
        throw new DeskError(409, errorCodes.conflict, "a project with this name already exists");
      }
      if (problem !== null) {
        throw new DeskError(
          400,
          errorCodes.invalidRequest,
          `this project name cannot be used (${problem})`,
        );
      }
      // The workspace must be a directory Desk opened itself: a missing one
      // is created, a link at the entry refuses the whole request.
      const workspace = await openWorkspace(user);
      if (workspace === null) {
        throw new DeskError(
          409,
          errorCodes.conflict,
          "the workspace is not a folder; no project can be created",
        );
      }
      try {
        try {
          await mkdir(fdPath(workspace, name), { mode: PROJECT_MODE });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") {
            throw new DeskError(
              409,
              errorCodes.conflict,
              "a project with this name already exists",
            );
          }
          throw error;
        }
        // Git owns local history: every project is a repository from the
        // start. The skeleton is created below the workspace descriptor that
        // is open in this scope — not through the name, which the account
        // could have swapped for a link between the mkdir and this call; if
        // the fresh entry was replaced, the refusal is right and the first
        // snapshot creates the repository instead.
        try {
          await ensureRepo(fdPath(workspace, name));
        } catch {
          // The next snapshot creates the skeleton.
        }
        return { id: name, name, permanent: false, conversationCount: 0 };
      } finally {
        closeDescriptor(workspace);
      }
    },

    resolveDir(user, projectId) {
      const handle = openProject(user, projectId);
      if (handle === null) return null;
      closeProject(handle);
      return user.projectDir(projectId);
    },
  };
}
