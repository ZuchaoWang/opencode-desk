import { deskEnv } from "./fixtures";
import { apiGet, apiLogin, expect, login, test } from "./helpers";

test.describe("privacy between accounts", () => {
  test("other sees only its own workspace", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env, env.users.other);
    const sidebar = page.getByRole("complementary", { name: "Projects" });
    await expect(sidebar.getByRole("link", { name: "default" })).toBeVisible();
    await expect(sidebar.getByRole("link", { name: "Diabetes research" })).toHaveCount(0);
    await expect(sidebar.getByRole("link", { name: "statistics" })).toHaveCount(0);
  });

  test("other's default project has no conversations", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env, env.users.other);
    await page.goto(`${env.baseUrl}#/projects/default`);
    await expect(page.locator('h1[class*="name"]')).toHaveText("default");
    await expect(page.getByText("No conversations yet.")).toBeVisible();
    await expect(page.locator('a[href*="/chats/"]')).toHaveCount(0);
  });

  test("a direct request for a demo conversation answers 404 for other", async () => {
    const env = await deskEnv();
    const token = await apiLogin(env, env.users.other);
    const response = await apiGet(
      env,
      token,
      `projects/${encodeURIComponent(env.projects.diabetes)}/conversations/${env.conversations.glucose.id}`,
    );
    expect(response.status).toBe(404);
    const body = (await response.json()) as { error: string };
    expect(body.error).toBe("not_found");
  });

  test("a direct request for a demo project's file answers 404 for other", async () => {
    const env = await deskEnv();
    const token = await apiLogin(env, env.users.other);
    const response = await apiGet(
      env,
      token,
      `projects/${encodeURIComponent(env.projects.diabetes)}/files`,
    );
    expect(response.status).toBe(404);
  });
});
