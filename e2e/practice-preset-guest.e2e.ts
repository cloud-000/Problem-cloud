import { expect, test } from "@playwright/test";

test("a first-time guest can open and start an editable Practice preset", async ({ page }) => {
    await page.goto("/practice?create=practice&v=1&topic=geometry&name=Geometry+drill");
    const dialog = page.getByRole("dialog", { name: "Start a new session" });
    await expect(dialog.getByText("Geometry", { exact: true })).toBeVisible();
    const name = dialog.getByPlaceholder("e.g. Friday drill");
    await expect(name).toHaveValue("Geometry drill");
    await name.fill("Guest drill");
    await expect(page).toHaveURL(/name=Guest\+drill/);
    await dialog.getByRole("button", { name: "Start", exact: true }).click();
    await expect(page).toHaveURL(/\/practice\?session=guest:\d+$/);

    await page.goto("/practice");
    await expect(page.getByText("Guest drill", { exact: true })).toBeVisible();
});

test("guests can edit account-only presets before following sign-in", async ({ page }) => {
    await page.goto("/practice?create=timed&v=1&count=8&minutes=25");
    const dialog = page.getByRole("dialog", { name: "Start a new session" });
    await expect(dialog.getByText("Problems (8)", { exact: true })).toBeVisible();
    await dialog.getByPlaceholder("e.g. Friday drill").fill("Eight problems");
    await expect(dialog.getByRole("button", { name: "Start", exact: true })).toHaveCount(0);
    await dialog.getByRole("link", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/auth\/login\?next=/);
    const next = new URL(page.url()).searchParams.get("next");
    expect(next).toContain("create=timed");
    expect(next).toContain("count=8");
    expect(next).toContain("name=Eight+problems");
});

test("a guest can open a Mock Test draft before choosing a test", async ({ page }) => {
    await page.goto("/practice?create=mock&v=1&time=unlimited&pause=1");
    const dialog = page.getByRole("dialog", { name: "Start a new session" });
    await expect(dialog.getByRole("radio", { name: "Mock test", exact: true })).toHaveAttribute("aria-checked", "true");
    await expect(dialog.getByRole("combobox", { name: "Series", exact: true })).toBeEnabled();
    await expect(dialog.getByRole("link", { name: "Sign in", exact: true })).toBeEnabled();
    const href = await dialog.getByRole("link", { name: "Sign in", exact: true }).getAttribute("href");
    const next = new URL(href ?? "", page.url()).searchParams.get("next");
    expect(next).toContain("time=unlimited");
    expect(next).toContain("pause=1");
});
