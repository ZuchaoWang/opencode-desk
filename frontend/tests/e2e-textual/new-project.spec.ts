import { deskEnv } from "./fixtures";
import { CONSOLE_RESOURCE, expect, login, test } from "./helpers";

test.describe("new project", () => {
  test("the button stays disabled while the name is empty", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await page.getByRole("link", { name: "New project" }).click();
    await expect(page).toHaveURL(/#\/new-project/);
    await expect(page.getByRole("button", { name: "Create project" })).toBeDisabled();
  });

  test("structural problems are explained and block the submit", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await page.getByRole("link", { name: "New project" }).click();
    const name = page.getByLabel("Project name");
    const create = page.getByRole("button", { name: "Create project" });

    // Validated locally, so a structurally invalid name can never be sent.
    await name.fill("a/b");
    await expect(
      page.getByText("Enter a simple project name without path separators."),
    ).toBeVisible();
    await expect(create).toBeDisabled();

    await name.fill(".hidden");
    await expect(page.getByText("A project name cannot start with a dot.")).toBeVisible();
    await expect(create).toBeDisabled();
  });

  test("a valid name creates the project and opens its overview", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await page.getByRole("link", { name: "New project" }).click();
    await page.getByLabel("Project name").fill("Coastal survey");
    await page.getByRole("button", { name: "Create project" }).click();
    await expect(page).toHaveURL(/#\/projects\/Coastal%20survey$/);
    // The content heading (the header repeats the same name).
    await expect(page.locator('h1[class*="name"]')).toHaveText("Coastal survey");
    await expect(page.getByText("No conversations yet.")).toBeVisible();
  });
});

test.describe("new project: duplicate name", () => {
  // The conflict answers 409 on purpose; the browser logs the failed request.
  test.use({ allowedConsole: [CONSOLE_RESOURCE] });

  test("a duplicate name answers with the conflict sentence", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await page.getByRole("link", { name: "New project" }).click();
    await page.getByLabel("Project name").fill(env.projects.diabetes);
    await page.getByRole("button", { name: "Create project" }).click();
    await expect(page.getByText("A project with this name already exists.")).toBeVisible();
    await expect(page).toHaveURL(/#\/new-project/);
  });
});
