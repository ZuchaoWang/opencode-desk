import { deskEnv } from "./fixtures";
import { control, expect, login, openConversation, sendDraft, test } from "./helpers";

// A provider failure is classified on the server and shown as Desk's own
// sentence. The provider's text — recognizable in the first case, carrying a
// synthetic credential in the second — never reaches the page.

const RATE_LIMITED_SENTENCE =
  "Turn failed: OpenCode is rate limited. Wait a moment, then send again.";
const CREDENTIAL_SENTENCE =
  "Turn failed: OpenCode's model credential was refused. Tell the operator.";

const CREDENTIAL = "sk-ant-api03-SyntheticE2eCredential1234567890";

test.describe("a provider failure", () => {
  test("shows the catalog sentence for a rate limit, not the provider's text", async ({ page }) => {
    const env = await deskEnv();
    const seed = env.conversations.streamer;
    const providerText =
      "provider error: rate limit reached (429 too many requests) marker-zq-rate-limit";
    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [{ type: "end", outcome: "failed", error: providerText }],
    });

    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    await sendDraft(page, "Run the analysis.");

    await expect(page.getByText(RATE_LIMITED_SENTENCE)).toBeVisible({ timeout: 15_000 });
    const content = await page.content();
    expect(content).not.toContain("marker-zq-rate-limit");
    expect(content).not.toContain(providerText);
  });

  test("never puts a credential from the failure text into the page", async ({ page }) => {
    const env = await deskEnv();
    const seed = env.conversations.streamer;
    const providerText = `provider error: invalid api key ${CREDENTIAL} at https://provider.test/v1?key=${CREDENTIAL}`;
    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [{ type: "end", outcome: "failed", error: providerText }],
    });

    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    await sendDraft(page, "Run it again.");

    await expect(page.getByText(CREDENTIAL_SENTENCE)).toBeVisible({ timeout: 15_000 });
    expect(await page.content()).not.toContain(CREDENTIAL);
  });
});
