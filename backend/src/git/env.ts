import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The configuration Desk writes into `.git/config` before every Git command.
// Hooks are disabled and no project-controlled configuration survives. The
// plumbing commands a snapshot runs need no conversion, so the file is a
// stable, minimal configuration rather than the guard against filters.
export const GIT_CONFIG_CONTENT =
  "[core]\n" +
  "\trepositoryformatversion = 0\n" +
  "\tfilemode = true\n" +
  "\tbare = false\n" +
  "\thooksPath = /dev/null\n";

// The repository a command runs against, resolved once. The environment and
// the command line both name it, so a configuration file cannot redirect the
// common directory or the object store.
export interface GitRepositoryPaths {
  gitDir: string;
  workTree: string;
  // The index and the object store, when they belong to another repository
  // than `gitDir`: the stat refresh runs from a private repository directory
  // while it reads the project's own index and objects.
  indexFile?: string;
  objectsDir?: string;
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
    // The repository's own directories, named here as well as on the command
    // line: a `.git/commondir` file cannot move the common directory, and no
    // missing object is fetched from a remote.
    environment.GIT_COMMON_DIR = paths.gitDir;
    environment.GIT_OBJECT_DIRECTORY = paths.objectsDir ?? join(paths.gitDir, "objects");
    if (paths.indexFile !== undefined) environment.GIT_INDEX_FILE = paths.indexFile;
    environment.GIT_NO_LAZY_FETCH = "1";
  }
  return environment;
}
