import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The configuration Desk writes into `.git/config` before every Git command.
// Hooks are disabled and no project-controlled configuration survives.
export const GIT_CONFIG_CONTENT =
  "[core]\n" +
  "\trepositoryformatversion = 0\n" +
  "\tfilemode = true\n" +
  "\tbare = false\n" +
  "\thooksPath = /dev/null\n";

// One private empty home for the whole process. Git never sees the real HOME,
// the system configuration, or a global configuration file.
let privateHome: string | undefined;

// A scrubbed environment for every Git invocation. Built from scratch so
// GIT_DIR, GIT_WORK_TREE, and any inherited Git configuration cannot leak in.
export function gitEnvironment(): Record<string, string> {
  privateHome ??= mkdtempSync(join(tmpdir(), "desk-git-home-"));
  return {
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
    GIT_AUTHOR_NAME: "OpenCode Desk",
    GIT_AUTHOR_EMAIL: "desk@localhost",
    GIT_COMMITTER_NAME: "OpenCode Desk",
    GIT_COMMITTER_EMAIL: "desk@localhost",
    LC_ALL: "C",
    TZ: "UTC",
  };
}
