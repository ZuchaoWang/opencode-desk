import { clearStatusAutomations, deskEnv, seedStatusAutomations } from "../fixtures";
import { expect, login, openConversation, test } from "../helpers";

test("Status sections stack and expanded automations fit the phone", async ({ page }) => {
  const env = await deskEnv();
  const seed = env.conversations.glucose;
  await seedStatusAutomations(env);
  try {
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    await page
      .getByRole("navigation", { name: "Conversation views" })
      .getByRole("link", { name: "Status" })
      .click();
    const panel = page.getByRole("tabpanel");
    await expect(panel.getByRole("heading")).toHaveText([
      "Activity",
      "Git repository",
      "Primary agent",
      "Automations · 4",
    ]);
    await panel.getByRole("button", { name: /Morning review/ }).click();
    await expect(panel.getByRole("link", { name: seed.title })).toBeVisible();
    await expect(panel).not.toContainText("Loading…");
    const fits = await panel.evaluate((node) => {
      const boxes = Array.from(node.querySelectorAll("section"), (section) =>
        section.getBoundingClientRect(),
      );
      return (
        node.scrollWidth <= node.clientWidth &&
        node.getBoundingClientRect().right <= window.innerWidth &&
        boxes.every((box, index) => box.top >= (boxes[index - 1]?.bottom ?? -Infinity))
      );
    });
    expect(fits).toBe(true);
  } finally {
    await clearStatusAutomations(env);
  }
});
