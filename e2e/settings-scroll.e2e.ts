import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 590, height: 800 } });

test("Settings scrolls inside the app without scrolling the document", async ({ context, page, baseURL }) => {
    await context.addCookies([{ name: "pc_guest_app_shell", value: "1", url: baseURL! }]);
    await page.goto("/settings");
    await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();

    const addConnection = page.getByRole("button", { name: /Add connection/ });
    await expect(addConnection).not.toBeInViewport();
    expect(await page.locator("html").evaluate((root) => root.scrollHeight - root.clientHeight)).toBe(0);

    await page.getByRole("link", { name: "AI", exact: true }).click();
    await expect(addConnection).toBeInViewport();
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
});
