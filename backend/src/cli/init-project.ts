// Creates the permanent project's Git repository when it does not exist yet.
// An existing repository is left exactly as its owner wrote it. The container
// entrypoint runs it as `desk` for each provisioned account, right after the
// home is created, so the project is a repository before the first snapshot.
// Exits 0 on success or 1 on failure. The message never contains a secret.
// Usage: node dist/cli/init-project.js <projectDir>

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureRepo } from "../git/snapshot.js";

export async function initProject(projectDir: string): Promise<void> {
  await ensureRepo(resolve(projectDir));
}

async function main(argv: string[]): Promise<number> {
  const projectDir = argv[0];
  if (!projectDir) {
    console.error("usage: init-project <projectDir>");
    return 2;
  }
  try {
    await initProject(projectDir);
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
