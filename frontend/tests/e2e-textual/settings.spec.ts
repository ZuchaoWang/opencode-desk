import { deskEnv } from "./fixtures";
import { expect, login, test } from "./helpers";

test.describe("settings", () => {
  test("the language switch updates labels and persists across a reload", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await page.goto(`${env.baseUrl}#/settings`);
    // The content heading (the header carries the same word).
    await expect(page.locator('h1[class*="title"]')).toHaveText("Settings");

    await page.getByRole("combobox", { name: "Language" }).click();
    await page.getByRole("option", { name: "简体中文" }).click();
    // The content title (the header crumb carries the same word).
    await expect(page.locator('h1[class*="title"]')).toHaveText("设置");
    await expect(page.getByText("界面偏好")).toBeVisible();

    // The choice survives a reload.
    await page.reload();
    await expect(page).toHaveURL(/#\/settings/);
    await expect(page.locator('h1[class*="title"]')).toHaveText("设置");
    // The Select input shows the chosen option's label.
    await expect(page.getByRole("combobox", { name: "语言" })).toHaveValue("简体中文");
  });

  test("logging out returns to Login", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await page.goto(`${env.baseUrl}#/settings`);
    await page.getByRole("button", { name: "Log out" }).click();
    await expect(page).toHaveURL(/#\/login/);
    await expect(page.getByRole("button", { name: "Log in" })).toBeVisible();
    // The signed-out browser cannot open a protected page.
    await page.goto(`${env.baseUrl}#/`);
    await expect(page).toHaveURL(/#\/login/);
  });
});
