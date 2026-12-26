import { deskEnv } from "./fixtures";
import { control, expect, login, openConversation, sendDraft, sentPrompt, test } from "./helpers";

test.describe("sending while a turn runs", () => {
  test("shows the notice, joins the message at the next step, and keeps the turn going", async ({
    page,
  }) => {
    const env = await deskEnv();
    const seed = env.conversations.streamer;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    // A turn with real steps: a tool call, a wait, then the closing text.
    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [
        { type: "tool", name: "read", durationMs: 2000 },
        { type: "wait", ms: 400 },
        { type: "text", text: "The steered answer is ready." },
      ],
    });

    await sendDraft(page, "First question");
    await expect(page.locator('[data-status="running"]').first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();

    // The second send goes out while the turn runs; the interface says the
    // message applies at the agent's next step and shows it at once as a
    // pending message while it waits in the inbox.
    await sendDraft(page, "Second message, please");
    await expect(page.getByText("Sent — applied at the next step")).toBeVisible();
    const pending = page.locator('[class*="userMessage"][data-pending]');
    await expect(pending).toBeVisible();
    await expect(pending).toHaveText("Second message, please");
    await expect(sentPrompt(page, "Second message, please")).toHaveCount(1);

    // When the step boundary delivers it, the pending bubble leaves and the
    // delivered message takes its place, without a duplicate.
    await expect(pending).toHaveCount(0, { timeout: 10_000 });
    await expect(sentPrompt(page, "Second message, please")).toHaveCount(1);
    await expect(page.getByText("Sent — applied at the next step")).toBeHidden({
      timeout: 10_000,
    });
    await expect(page.getByText("The steered answer is ready.")).toBeVisible({
      timeout: 15_000,
    });

    // The turn ends and the interface returns to idle.
    await expect(page.getByRole("button", { name: "Stop" })).toBeHidden({ timeout: 15_000 });
  });
});
