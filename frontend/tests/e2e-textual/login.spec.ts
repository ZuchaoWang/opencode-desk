import { deskEnv } from "./fixtures";
import { CONSOLE_RESOURCE, expect, login, test } from "./helpers";

test.describe("login", () => {
  // The rejected requests answer 401 on purpose; the browser logs each as a
  // failed resource. Only these two tests accept that prefix.
  test.describe("a rejected login", () => {
    test.use({ allowedConsole: [CONSOLE_RESOURCE] });

    test("a wrong password shows the error and stays on Login", async ({ page }) => {
      const env = await deskEnv();
      await page.goto(`${env.baseUrl}#/login`);
      await page.getByRole("textbox", { name: "Username" }).fill(env.users.demo.username);
      await page.getByRole("textbox", { name: "Password" }).fill("not the password");
      await page.getByRole("button", { name: "Log in" }).click();
      await expect(page.getByRole("alert")).toContainText("The username or password is incorrect.");
      await expect(page).toHaveURL(/#\/login/);
    });

    test("a wrong username shows the same error", async ({ page }) => {
      const env = await deskEnv();
      await page.goto(`${env.baseUrl}#/login`);
      await page.getByRole("textbox", { name: "Username" }).fill("nobody");
      await page.getByRole("textbox", { name: "Password" }).fill("whatever");
      await page.getByRole("button", { name: "Log in" }).click();
      await expect(page.getByRole("alert")).toContainText("The username or password is incorrect.");
    });
  });

  test("the right password opens Home", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await expect(
      page.getByRole("heading", { name: "Select or create a project to continue." }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Diabetes research" })).toBeVisible();
  });
});
