import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The configuration Desk writes into a repository it creates. It is never read
// from the project's own repository; every Git command runs with the private
// copy of this file as its configuration.
export const GIT_CONFIG_CONTENT =
  "[core]\n" +
  "\trepositoryformatversion = 0\n" +
  "\tfilemode = true\n" +
  "\tbare = false\n" +
  "\thooksPath = /dev/null\n";

// The directories one command uses. A snapshot always passes the private
// repository it created; the project's own object store is named only as an
// alternate, so the parent commit is readable and nothing is written there by
// Git.
export interface GitRepositoryPaths {
  gitDir: string;
  workTree: string;
  indexFile?: string;
  objectsDir?: string;
  alternateObjectsDir?: string;
}

// One private empty home for the whole process. Git never sees the real HOME,
// the system configuration, or a global configuration file.
let privateHome: string | undefined;

// A scrubbed environment for every Git invocation. Built from scratch so
// GIT_DIR, GIT_WORK_TREE, and any inherited Git configuration cannot leak in.
export function gitEnvironment(paths?: GitRepositoryPaths): Record<string, string> {
  privateHome ??= mkdtempSync(join(tmpdir(), "desk-git-home-"));
  const environment: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: privateHome,
    TMPDIR: tmpdir(),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    // No project-controlled command may be launched for output: a pager only
    // runs on a terminal, but neither variable is inherited from the backend.
    GIT_PAGER: "cat",
    GIT_EDITOR: ":",
    // Read-only commands do not take the optional index lock; the writing
    // commands take the lock they need.
    GIT_OPTIONAL_LOCKS: "0",
    GIT_AUTHOR_NAME: "OpenCode Desk",
    GIT_AUTHOR_EMAIL: "desk@localhost",
    GIT_COMMITTER_NAME: "OpenCode Desk",
    GIT_COMMITTER_EMAIL: "desk@localhost",
    LC_ALL: "C",
    TZ: "UTC",
  };
  if (paths !== undefined) {
    environment.GIT_DIR = paths.gitDir;
    // The private directory is now the common directory too. It holds no
    // `commondir` file, so this pins nothing that matters; it is set for
    // symmetry and to keep a project's `commondir` out of every command.
    environment.GIT_COMMON_DIR = paths.gitDir;
    environment.GIT_OBJECT_DIRECTORY = paths.objectsDir ?? join(paths.gitDir, "objects");
    if (paths.indexFile !== undefined) environment.GIT_INDEX_FILE = paths.indexFile;
    if (paths.alternateObjectsDir !== undefined) {
      environment.GIT_ALTERNATE_OBJECT_DIRECTORIES = paths.alternateObjectsDir;
    }
    environment.GIT_NO_LAZY_FETCH = "1";
  }
  return environment;
}
