import { deskEnv } from "./fixtures";
import {
  apiGet,
  composer,
  control,
  expect,
  login,
  openConversation,
  sendDraft,
  test,
} from "./helpers";

test.describe("the server's readiness", () => {
  test("a starting server shows the badge, disables Send, and recovers", async ({ page }) => {
    const env = await deskEnv();
    const seed = env.conversations.streamer;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    // Empty the model catalog, then close the backend's upstream event
    // stream: the hub reconnects and its readiness refresh sees the empty
    // catalog (a `failNext` drop would only arm the NEXT request; the open
    // stream never re-requests).
    await control(env.mocks.demo, "setReady", { ready: false });
    await control(env.mocks.demo, "closeStreams", {});

    await expect(page.getByText("Starting…")).toBeVisible({ timeout: 20_000 });
    const draft = "Hold this until the server is back";
    await composer(page).fill(draft);
    await expect(page.getByRole("button", { name: "Send message" })).toBeDisabled();

    // The catalog fills again; the readiness poll brings the state back.
    await control(env.mocks.demo, "setReady", { ready: true });
    await expect(page.getByText("Starting…")).toBeHidden({ timeout: 20_000 });
    await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();

    await sendDraft(page, draft);
    // The reply is the transcript's last agent block: scoped to it, so no
    // reply an earlier spec left in this shared seeded conversation can
    // match instead.
    await expect(page.locator('[class*="agentMessage"]').last()).toContainText(
      "Mock reply from the scripted turn.",
      { timeout: 15_000 },
    );
    await expect
      .poll(async () => {
        const response = await apiGet(env, env.tokens.demo, "me");
        return ((await response.json()) as { opencode: { state: string } }).opencode.state;
      })
      .toBe("ready");
  });
});
