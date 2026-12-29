// Seeding and cleanup for the transcript specs' own conversations: each test
// gets a conversation of its own in Diabetes research, seeded through the
// mock and removed after the test, because the sidebar specs pin that
// project's conversation count and its five newest links.
import type { DeskEnv } from "./fixtures";
import { control } from "./helpers";

export interface TranscriptSeed {
  id: string;
  title: string;
  project: string;
}

/** Creates the session in the mock (idempotent) and returns its seed. */
export async function seedTranscriptSession(
  env: DeskEnv,
  id: string,
  title = "Transcript check",
): Promise<TranscriptSeed> {
  const seed: TranscriptSeed = { id, title, project: env.projects.diabetes };
  const existing = await control<{ id: string } | null>(env.mocks.demo, "session", { id });
  if (existing === null) {
    await control(env.mocks.demo, "seed", {
      id,
      directory: env.dirOf("demo", seed.project),
      title,
    });
  }
  return seed;
}

/**
 * Appends native messages to a seeded session. The mock's control endpoint
 * takes at most 1 MB per call, so the list goes in chunks under that.
 */
export async function seedTranscriptMessages(
  env: DeskEnv,
  sessionId: string,
  messages: readonly unknown[],
): Promise<void> {
  let chunk: unknown[] = [];
  let bytes = 2;
  for (const message of messages) {
    const size = Buffer.byteLength(JSON.stringify(message)) + 1;
    if (chunk.length > 0 && bytes + size > 900_000) {
      await control(env.mocks.demo, "seedMessages", { sessionId, messages: chunk });
      chunk = [];
      bytes = 2;
    }
    chunk.push(message);
    bytes += size;
  }
  if (chunk.length > 0) {
    await control(env.mocks.demo, "seedMessages", { sessionId, messages: chunk });
  }
}

/** Waits until a session's last record is idle, so no event follows its deletion. */
export async function awaitTranscriptQuiet(env: DeskEnv, id: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const session = await control<{ messages: Array<{ type: string }> } | null>(
      env.mocks.demo,
      "session",
      { id },
    );
    if (session === null || session.messages.at(-1)?.type === "idle") return;
    if (Date.now() > deadline) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Removes one of the spec's own sessions from the mock. */
export async function removeTranscriptSession(env: DeskEnv, id: string): Promise<void> {
  await awaitTranscriptQuiet(env, id);
  const existing = await control<{ id: string } | null>(env.mocks.demo, "session", { id });
  if (existing !== null) await control(env.mocks.demo, "deleteSession", { id });
}
