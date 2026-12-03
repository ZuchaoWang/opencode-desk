import { deskEnv } from "./fixtures";
import { control, expect, login, openConversation, test } from "./helpers";

test.describe("the question form", () => {
  test("renders every control, submits exactly once, and the reply continues", async ({ page }) => {
    const env = await deskEnv();
    const seed = env.conversations.question;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    // The four native controls the mock's ASK_QUESTION scenario creates.
    await expect(page.getByText("Pick one")).toBeVisible();

    // Select: open the dropdown and pick an option label. The Mantine widget
    // is a combobox input, not a native select.
    await page.getByRole("combobox", { name: "Mode" }).click();
    await page.getByRole("option", { name: "B" }).click();
    await expect(page.getByRole("combobox", { name: "Mode" })).toHaveValue("B");

    // Integer, boolean, multiselect: each answers.
    await page.getByLabel("Count").fill("3");
    await expect(page.getByRole("checkbox", { name: "Confirm" })).toBeChecked();
    // The MultiSelect's inner input is covered by its own pills wrapper, so
    // the click must skip the wrapper's hit test.
    await page.getByRole("combobox", { name: "Tags" }).click({ force: true });
    await page.getByRole("option", { name: "Y" }).click();
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Send answer" }).click();

    // Exactly one reply request reached OpenCode.
    await expect
      .poll(async () => {
        const requests = await control<{ method: string; path: string }[]>(
          env.mocks.demo,
          "requests",
        );
        return requests.filter((r) => r.method === "POST" && r.path.includes("/form/")).length;
      })
      .toBe(1);

    // The server removed the form from the turn, and the scripted reply that
    // waits behind it continues.
    await expect(page.getByText("Pick one")).toBeHidden({ timeout: 15_000 });
    await expect(page.getByText("Question answered.")).toBeVisible({ timeout: 15_000 });
  });
});
