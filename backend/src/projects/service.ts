import { type Dirent, realpathSync, statSync } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import { isAbsolute, relative } from "node:path";
import { errorCodes, type ProjectSummary } from "@desk/contract";
import type { UserContext } from "../common/config.js";
import { DeskError } from "../common/errors.js";
import { ensureRepo } from "../git/snapshot.js";
import { validateProjectName } from "./names.js";

// Project access over the filesystem. OpenCode owns conversations, so the
// service itself never counts them: the caller can supply a counter callback
// (built on the conversation service's cached list) when it needs counts.
export type ConversationCount = (projectId: string) => Promise<number>;

export type ProjectService = {
  list(user: UserContext, conversationCount?: ConversationCount): Promise<ProjectSummary[]>;
  create(user: UserContext, name: string): Promise<ProjectSummary>;
  // Absolute project directory for a valid, existing project, else null.
  resolveDir(user: UserContext, projectId: string): string | null;
};

export const PROJECT_MODE = 0o2775;

async function projectNames(user: UserContext): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(user.workspace, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name);
}

export function createProjectService(): ProjectService {
  return {
    async list(user, conversationCount) {
      const names = await projectNames(user);
      if (!names.includes("default")) {
        // The permanent project exists in every workspace; create it on demand
        // so a fresh workspace is usable without provisioning steps.
        await mkdir(user.projectDir("default"), { recursive: true, mode: PROJECT_MODE });
        names.push("default");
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
          conversationCount: await conversationCount(project.id),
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
      await mkdir(user.workspace, { recursive: true, mode: PROJECT_MODE });
      try {
        await mkdir(user.projectDir(name), { mode: PROJECT_MODE });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          throw new DeskError(409, errorCodes.conflict, "a project with this name already exists");
        }
        throw error;
      }
      // Git owns local history: every project is a repository from the start.
      await ensureRepo(user.projectDir(name));
      return { id: name, name, permanent: false, conversationCount: 0 };
    },

    resolveDir(user, projectId) {
      // Structural validation also refuses traversal ("..") before any path is
      // built; `default` passes, so the permanent project resolves normally.
      if (validateProjectName(projectId, []) !== null) return null;
      const dir = user.projectDir(projectId);
      try {
        // Symlinks are resolved before the containment check, so an entry that
        // points outside the workspace never counts as a project directory.
        const real = realpathSync(dir);
        const realWorkspace = realpathSync(user.workspace);
        const rel = relative(realWorkspace, real);
        if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
        if (!statSync(real).isDirectory()) return null;
        return dir;
      } catch {
        return null;
      }
    },
  };
}
