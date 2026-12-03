import { deskEnv } from "./fixtures";
import {
  CONSOLE_REQUEST_FAILED,
  CONSOLE_RESOURCE,
  composer,
  control,
  expect,
  login,
  openConversation,
  test,
} from "./helpers";

test.describe("an uncertain first send", () => {
  // The dropped prompt answers 502 `uncertain` and the app logs it for a
  // developer; the dropped probe is a failed connection the browser logs.
  test.use({ allowedConsole: [CONSOLE_REQUEST_FAILED, CONSOLE_RESOURCE] });

  test("the draft stays, the interface says the result is uncertain, and the second Send works", async ({
    page,
  }) => {
    const env = await deskEnv();
    const seed = env.conversations.glucose;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    // The next prompt connection is dropped before an answer, so the send's
    // fate cannot be confirmed.
    await control(env.mocks.demo, "failNext", {
      match: { method: "POST", pathPart: "/prompt" },
      failure: { drop: true },
    });

    const draft = "A message with an uncertain fate";
    await composer(page).fill(draft);
    await composer(page).press("Enter");

    await expect(
      page.getByText("The result is uncertain. Check the conversation before sending again."),
    ).toBeVisible({
      timeout: 15_000,
    });
    // The draft is kept: the send is not proven delivered, so it is not cleared.
    await expect(composer(page)).toHaveValue(draft);
    // The draft lives in the composer only; it did not join the transcript.
    const thread = page.locator('[class*="thread"], [class*="transcript"]').first();
    await expect(thread.getByText(draft)).toHaveCount(0);

    // The second Send goes through with the same ids and the reply streams.
    await composer(page).press("Enter");
    await expect(thread.getByText(draft)).toBeVisible({ timeout: 15_000 });
    await expect(composer(page)).toHaveValue("");
    // The seeded conversation already carries a reply with this text, so a
    // page-wide match proves nothing and even strict-violates once the new
    // reply finishes streaming. The retry's reply is the transcript's last
    // agent block: one block added, and it carries the reply in full.
    const agentBlocks = thread.locator('[class*="agentMessage"]');
    await expect(agentBlocks).toHaveCount(2, { timeout: 15_000 });
    await expect(agentBlocks.last()).toContainText("Mock reply from the scripted turn.");
  });
});
