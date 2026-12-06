import { deskEnv } from "./fixtures";
import { expect, login, openConversation, sendDraft, sentPrompt, test } from "./helpers";

test.describe("the first send from New Chat", () => {
  test("creates the conversation, navigates, and streams the reply", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await page.goto(`${env.baseUrl}#/projects/default/new-chat`);
    await expect(page.getByRole("heading", { name: "New conversation" })).toBeVisible();
    await expect(page.getByText("How can I help?")).toBeVisible();

    await sendDraft(page, "Summarize the glucose log");
    // The client id becomes the conversation route; the page moves there.
    await expect(page).toHaveURL(/#\/projects\/default\/chats\/ses_[A-Za-z0-9]{8,64}$/);
    await expect(sentPrompt(page, "Summarize the glucose log")).toBeVisible();
    // The scripted reply streams in.
    await expect(page.getByText("Mock reply from the scripted turn.")).toBeVisible({
      timeout: 15_000,
    });
  });

  test("tool rows show name, status, and duration only", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.diabetes, env.conversations.toolrun.id);

    const rows = page.locator('[data-status="completed"], [data-status="error"]');
    await expect(rows).toHaveCount(2);
    const first = rows.nth(0);
    await expect(first).toContainText("read");
    await expect(first).toContainText("0.0s");
    const second = rows.nth(1);
    await expect(second).toContainText("bash");
    await expect(second).toContainText("Failed");
    // No raw arguments, no tool output, no reasoning text.
    for (const row of await rows.all()) {
      for (const banned of ["input", "output", "content", "{}"]) {
        await expect(row).not.toContainText(banned, { ignoreCase: true });
      }
    }
  });
});
