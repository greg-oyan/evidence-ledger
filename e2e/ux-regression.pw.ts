import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import fixture from "../src/lib/fixtures/sample-audit.json";
import { SAMPLE_DOCUMENT } from "../src/lib/sample";

async function expectNoSeriousAccessibilityViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.filter(({ impact }) => impact === "serious" || impact === "critical")).toEqual([]);
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test.describe(`${viewport.width}×${viewport.height}`, () => {
    const isMobile = viewport.width === 390;
    test.use({ viewport, isMobile, hasTouch: isMobile });

    test("landing offers the free demo, document editor, and rubric", async ({ page }) => {
      await page.goto("/");
      const main = page.getByRole("main");
      await expect(main.getByRole("heading", { level: 1, name: "Before you approve it, verify it." })).toBeVisible();
      await expect(main.getByRole("button", { name: "Watch the free demo", exact: true })).toBeEnabled();
      const audit = main.getByRole("button", { name: /^Audit your document/ });
      await expect(audit).toBeVisible();
      const editor = main.getByRole("textbox", { name: "Audit a document", exact: true });
      await expect(editor).toBeVisible();

      const rubric = main.getByRole("button", { name: "Rubric v1.0", exact: true }).first();
      await rubric.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Rubric v1.0" });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(rubric).toBeFocused();

      await audit.press("Enter");
      await expect(editor).toBeFocused();
      await expectNoSeriousAccessibilityViolations(page);
    });

    test("free demo replays and a claim exposes its verified source sentence", async ({ page }) => {
      await page.goto("/");
      await page.getByRole("button", { name: "Watch the free demo", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Decision risk summary" })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText(/stored result of a real audit of the synthetic sample memo/)).toBeVisible();

      const ledger = page.getByRole("region", { name: "Audit claims" });
      await expect(ledger.getByRole("row").filter({ has: page.getByRole("cell") })).toHaveCount(fixture.claims.length);
      const firstClaim = fixture.claims[0];
      const claim = ledger.getByRole("button", { name: firstClaim.text, exact: true });
      const quote = ledger.getByText(`“${firstClaim.sourceSentence}”`, { exact: true }).first();
      await expect(claim).toHaveAttribute("aria-expanded", "false");
      await expect(quote).toBeHidden();
      await claim.press("Enter");
      await expect(claim).toHaveAttribute("aria-expanded", "true");
      expect(SAMPLE_DOCUMENT).toContain(firstClaim.sourceSentence);
      await expect(quote).toBeVisible();
      await expectNoSeriousAccessibilityViolations(page);
    });

    test("accuracy presents evaluation sections and links back to the ledger", async ({ page }) => {
      await page.goto("/accuracy");
      const main = page.getByRole("main");
      await expect(main.getByRole("heading", { level: 1, name: "Accuracy" })).toBeVisible();
      for (const name of ["Evaluation results", "Misses & Failure Modes", "Model Comparison"]) {
        await expect(main.getByRole("heading", { level: 2, name, exact: true })).toBeVisible();
      }
      const back = main.getByRole("link", { name: "Back to Evidence Ledger", exact: true });
      await expect(back).toBeVisible();
      await expectNoSeriousAccessibilityViolations(page);
      await back.press("Enter");
      await expect(page).toHaveURL("/");
    });
  });
}
