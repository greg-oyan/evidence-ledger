import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("accuracy exposes its evaluation status and a keyboard-accessible way home", async ({ page }) => {
  await page.goto("/accuracy");
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { level: 1, name: "Accuracy" })).toBeVisible();
  await expect(main.getByRole("heading", { name: "Misses & Failure Modes" })).toBeVisible();
  await expect(main.getByRole("heading", { name: "Model Comparison" })).toBeVisible();
  const pending = main.getByRole("heading", { name: "Pending", exact: true });
  const precision = main.getByText("Precision", { exact: true }).first();
  await expect(pending.or(precision)).toBeVisible();
  if (await pending.isVisible()) {
    await expect(main.getByText("npm run eval:metrics", { exact: true })).toBeVisible();
  } else {
    await expect(main.getByText("Docs evaluated", { exact: true })).toBeVisible();
    await expect(main.locator("time")).toBeVisible();
  }
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.filter(({ impact }) => impact === "serious" || impact === "critical")).toEqual([]);
  await page.keyboard.press("Tab");
  await expect(main.getByRole("link", { name: "Back to Evidence Ledger" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("link", { name: "Accuracy", exact: true })).toHaveAttribute("href", "/accuracy");
});
