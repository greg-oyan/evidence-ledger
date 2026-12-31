import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import fixture from "../src/lib/fixtures/sample-audit.json";
import { SAMPLE_DOCUMENT } from "../src/lib/sample";
import { normalizeForMatch, verifyCitation } from "../src/lib/verifier";

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test.describe(`${viewport.width}×${viewport.height}`, () => {
    const isMobile = viewport.width === 390;
    test.use({ viewport, isMobile, hasTouch: isMobile, reducedMotion: "reduce" });

    test("uses synthetic examples, tracks live search progress, and opens verified sources", async ({ page }) => {
      await page.goto("/");
      const editor = page.getByRole("textbox", { name: "Audit a document", exact: true });
      const findings = page.getByRole("region", { name: "What it found in the sample memo" });
      await expect(findings.locator("blockquote")).toHaveCount(3);
      for (const quote of await findings.locator("blockquote").allTextContents()) {
        expect(SAMPLE_DOCUMENT).toContain(quote.slice(1, -1));
      }
      await page.getByRole("button", { name: /^Audit your document/ }).click();
      await expect(editor).toBeFocused();
      await page.getByRole("button", { name: "Synthetic · Short excerpt (3 sections)", exact: true }).click();
      const paragraphs = SAMPLE_DOCUMENT.split("\n\n");
      await expect(editor).toHaveValue(
        [
          ...["Summary", "Traction", "Financials and Ask"].flatMap((heading) => {
            const index = paragraphs.indexOf(heading);
            return [heading, paragraphs[index + 1]];
          }),
          paragraphs[paragraphs.length - 1],
        ].join("\n\n"),
      );
      await page.getByRole("button", { name: "Synthetic · Meridian Analytics memo (full)", exact: true }).click();
      await expect(editor).toHaveValue(SAMPLE_DOCUMENT);
      await page.getByRole("button", { name: "Synthetic · Watch free demo replay", exact: true }).click();

      const progress = page.getByRole("progressbar", { name: "Audit progress" });
      await expect(progress).toHaveAttribute("aria-valuemax", "7");
      await expect(progress).toHaveAttribute("aria-valuemin", "0");
      await expect(progress).toHaveAttribute("aria-valuenow", "0");
      await expect(page.locator('[aria-live="polite"]').filter({ hasText: /^Pass 1 in progress: Extract claims\.$/ })).toBeAttached();
      await expect(page.locator('[aria-live="polite"]').filter({ hasText: /in progress: Support search A/ })).toBeAttached();
      await expect(page.getByText("Support search: 3 / 3 passes", { exact: true })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Decision risk summary" })).toBeVisible({ timeout: 15_000 });
      const ledger = page.getByRole("region", { name: "Audit claims" });
      const claim = fixture.claims[0];
      const claimToggle = ledger.getByRole("button", { name: claim.text, exact: true });
      const row = ledger.getByRole("row").filter({ has: page.getByRole("button", { name: claim.text, exact: true }) });
      const marker = row.getByRole("button", { name: /^Citation 1: Source sentence/ });
      const card = page.getByRole("region", { name: "Source Card · [1]", exact: true });
      await expect(marker).toBeVisible();
      if (!isMobile) {
        await marker.hover();
        await expect(card).toBeVisible();
        await page.getByRole("heading", { name: "Decision risk summary" }).hover();
        await expect(card).toBeHidden();
      }
      if (isMobile) await marker.tap();
      else await marker.press("Space");
      await expect(card).toBeVisible();
      await expect(claimToggle).toHaveAttribute("aria-expanded", "false");
      await expect(card.getByText(`“${claim.sourceSentence}”`, { exact: true })).toBeVisible();
      await expect(card.getByText(/^Paragraph \d+$/)).toBeVisible();
      await card.getByRole("button", { name: "Open in Source Viewer", exact: true }).click();
      const viewer = page.getByRole("dialog", { name: "Source Viewer" });
      await expect(viewer.locator("mark")).toHaveText(claim.sourceSentence);
      await page.keyboard.press("Escape");
      await expect(viewer).toBeHidden();
      await expect(card).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(card).toBeHidden();
      await expect(marker).toBeFocused();
      await marker.press("Enter");
      await card.getByRole("button", { name: "Close", exact: true }).click();
      await expect(card).toBeHidden();

      const allSources = page.locator("details").filter({ has: page.getByText(/^All verified sources \(/) });
      await expect(allSources.locator("ol")).toBeHidden();
      await allSources.locator("summary").click();
      const quotes = await allSources.locator("blockquote").allTextContents();
      const expectedPassages = new Set(fixture.claims.flatMap(({ sourceSentence, supportPassages, contradiction }) => [
        sourceSentence, ...supportPassages, ...(contradiction ? [contradiction.passageA, contradiction.passageB] : []),
      ]).filter((passage) => verifyCitation(passage, SAMPLE_DOCUMENT)).map(normalizeForMatch));
      expect(quotes).toContain(`“${claim.sourceSentence}”`);
      expect(quotes.map((quote) => normalizeForMatch(quote.slice(1, -1))).sort()).toEqual([...expectedPassages].sort());
      await expect(allSources.getByRole("button", { name: "Open in Source Viewer", exact: true })).toHaveCount(quotes.length);
      expect(await ledger.evaluate((element) => element.scrollWidth)).toBe(await ledger.evaluate((element) => element.clientWidth));
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.filter(({ impact }) => impact === "serious" || impact === "critical")).toEqual([]);
    });

    test("filters, sorts, and jumps to a hidden claim from the keyboard palette", async ({ page }) => {
      await page.goto("/");
      await page.getByRole("button", { name: "Watch the free demo", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Decision risk summary" })).toBeVisible({ timeout: 15_000 });
      const ledger = page.getByRole("region", { name: "Audit claims" });
      const count = page.getByText(/^Showing \d+ of \d+ claims$/);
      const firstClaim = fixture.claims[0];
      const rowToggle = ledger.getByRole("button", { name: firstClaim.text, exact: true });
      await page.getByRole("button", { name: /^Opinion · / }).click();
      await expect(count).toHaveText(`Showing 0 of ${fixture.claims.length} claims`);
      await expect(ledger.getByText("No claims match these filters.")).toBeVisible();
      await page.getByRole("button", { name: "Reset filters" }).click();
      await expect(rowToggle).toBeVisible();
      const sort = page.getByRole("combobox", { name: "Sort by" });
      await sort.selectOption("impact-asc");
      await expect(ledger.getByRole("row").nth(1)).toContainText(fixture.claims.find(({ rubric }) => rubric.decisionImpact === "low")!.text);
      await sort.selectOption("severity");
      await expect(ledger.getByRole("row").nth(1)).toContainText(firstClaim.text);
      if (!isMobile) {
        await ledger.getByRole("button", { name: /^Impact/ }).click();
        await expect(sort).toHaveValue("impact-desc");
      }
      await page.getByRole("combobox", { name: "Claim Type" }).selectOption("Forecast");
      await page.getByRole("combobox", { name: "Decision Impact" }).selectOption("low");
      await expect(count).toHaveText(`Showing 1 of ${fixture.claims.length} claims`);
      await expect(rowToggle).toBeHidden();

      await page.keyboard.press("Control+k");
      const palette = page.getByRole("dialog", { name: "Command palette" });
      const query = palette.getByRole("combobox", { name: "Search actions and claims" });
      const options = palette.getByRole("listbox", { name: "Matching actions and claims" });
      await expect(query).toBeFocused();
      await expect(query).toHaveAttribute("aria-controls", (await options.getAttribute("id"))!);
      await expect(query).toHaveAttribute("aria-expanded", "true");
      const demo = options.getByRole("option", { name: /Watch the free demo/ });
      const sample = options.getByRole("option", { name: /Load synthetic sample/ });
      await expect(demo).toHaveAttribute("aria-selected", "true");
      await query.press("ArrowDown");
      await expect(sample).toHaveAttribute("aria-selected", "true");
      await expect(query).toHaveAttribute("aria-activedescendant", (await sample.getAttribute("id"))!);
      await query.press("ArrowUp");
      await expect(demo).toHaveAttribute("aria-selected", "true");
      await expect(query).toHaveAttribute("aria-activedescendant", (await demo.getAttribute("id"))!);
      await expect(query).toBeFocused();
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.filter(({ impact }) => impact === "serious" || impact === "critical")).toEqual([]);
      await query.fill("zzzzzzzz");
      await expect(palette.getByRole("status")).toContainText("No matching actions or claims");
      await expect(query).toHaveAttribute("aria-expanded", "false");
      await expect(query).not.toHaveAttribute("aria-activedescendant");
      await query.fill("cstmr acqstn stedy");
      await expect(options.getByRole("option", { name: /Customer acquisition cost has held steady/ })).toBeVisible();
      await query.dispatchEvent("keydown", { key: "Enter", isComposing: true });
      await expect(palette).toBeVisible();
      await query.dispatchEvent("keydown", { key: "Enter", keyCode: 229 });
      await expect(palette).toBeVisible();
      await query.press("Enter");
      await expect(palette).toBeHidden();
      await expect(rowToggle).toBeFocused();
      await expect(rowToggle).toBeInViewport();
      await expect(rowToggle).toHaveAttribute("aria-expanded", "true");
      await expect(count).toHaveText(`Showing ${fixture.claims.length} of ${fixture.claims.length} claims`);

      await page.keyboard.press("?");
      const shortcuts = page.getByRole("dialog", { name: "Keyboard shortcuts" });
      if (!isMobile) {
        await expect(shortcuts.getByText("Ctrl/Cmd+K", { exact: true })).toBeVisible();
        await page.keyboard.press("Escape");
      }
      await expect(shortcuts).toBeHidden();
      await expect(rowToggle).toBeFocused();

      await page.goto("/accuracy");
      await expect(async () => {
        await page.keyboard.press("Meta+k");
        await expect(palette).toBeVisible({ timeout: 400 });
      }).toPass({ timeout: 5_000 });
      await query.fill("jump to document editor");
      const jumpToEditor = options.getByRole("option", { name: /Jump to document editor/ });
      if (isMobile) await jumpToEditor.tap();
      else await query.press("Enter");
      await expect(page).toHaveURL("/");
      await expect(page.getByRole("textbox", { name: "Audit a document" })).toBeFocused();
    });

    test("does not offer navigation to Accuracy while checkout is in flight", async ({ page }) => {
      let finishCheckout!: () => void;
      const checkoutPending = new Promise<void>((resolve) => { finishCheckout = resolve; });
      await page.route("**/api/checkout", async (route) => {
        await checkoutPending;
        await route.fulfill({ status: 503, json: { message: "Checkout is temporarily unavailable." } });
      });
      await page.goto("/");
      const palette = page.getByRole("dialog", { name: "Command palette" });
      const accuracy = palette.getByText("View Accuracy page", { exact: true });
      try {
        await page.locator("header").getByRole("button", { name: "Search", exact: true }).click();
        await expect(accuracy).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(palette).toBeHidden();
        await page.getByRole("textbox", { name: "Audit a document", exact: true }).fill(SAMPLE_DOCUMENT + "\n");
        await page.getByRole("button", { name: /^Audit —/ }).click();
        await expect(page.getByRole("button", { name: "Opening checkout…" })).toBeDisabled();
        await page.keyboard.press("Control+k");
        await expect(palette).toBeVisible();
        await expect(accuracy).toHaveCount(0);
      } finally {
        finishCheckout();
      }
      await expect(accuracy).toBeVisible();
      await expect(page).toHaveURL("/");
    });

    test("retries checkout errors without changing the pasted document and can dismiss the error", async ({ page }) => {
      let attempts = 0;
      let audits = 0;
      await page.addInitScript(() => {
        sessionStorage.setItem("el-pending-document", "An earlier document with a pending payment.");
        sessionStorage.setItem("el-pending-session", "previous-document-session");
      });
      await page.route("**/api/audit", (route) => {
        audits++;
        return route.fulfill({ contentType: "application/x-ndjson", body: '{"type":"error","message":"Payment is for a different document."}\n' });
      });
      await page.route("**/api/checkout", async (route) => {
        attempts++;
        await route.fulfill({ status: 503, json: { message: "Checkout is temporarily unavailable." } });
      });
      await page.goto("/");
      const editor = page.getByRole("textbox", { name: "Audit a document", exact: true });
      const input = SAMPLE_DOCUMENT + "\n";
      await expect(editor).toHaveValue("An earlier document with a pending payment.");
      await editor.fill(input);
      await page.getByRole("button", { name: /^Audit —/ }).click();
      const error = page.getByRole("main").getByRole("alert");
      await expect(error.getByText("Your text is still in the editor.", { exact: true })).toBeVisible();
      await expect(editor).toHaveValue(input);
      await error.getByRole("button", { name: "Retry", exact: true }).click();
      await expect.poll(() => attempts).toBe(2);
      expect(audits).toBe(0);
      await error.getByRole("button", { name: "Dismiss", exact: true }).click();
      await expect(error).toBeHidden();
      await expect(editor).toBeFocused();
      await expect(editor).toHaveValue(input);
      await editor.press("?");
      await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeHidden();
    });

    test("reuses a paid session and never displays passages that fail document verification", async ({ page }) => {
      let checkouts = 0;
      let audits = 0;
      await page.route("**/api/checkout", (route) => {
        checkouts++;
        return route.fulfill({ json: { url: "/?cs=test-ux-retry" } });
      });
      const missing = "Synthetic test passage not present in the pasted document.";
      const claim = { ...fixture.claims[0], sourceSentence: missing, supportPassages: [missing], contradiction: undefined };
      await page.route("**/api/audit", (route) => {
        const event = ++audits === 1
          ? { type: "error", message: "Retry using the existing payment.", canRetryPayment: true }
          : { type: "result", report: { ...fixture, claims: [claim] } };
        return route.fulfill({ contentType: "application/x-ndjson", body: JSON.stringify(event) + "\n" });
      });
      await page.goto("/");
      const editor = page.getByRole("textbox", { name: "Audit a document", exact: true });
      const input = SAMPLE_DOCUMENT + "\n";
      await editor.fill(input);
      await page.getByRole("button", { name: /^Audit —/ }).click();
      await page.getByRole("alert").getByRole("button", { name: "Retry", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Decision risk summary" })).toBeVisible();
      expect(checkouts).toBe(1);
      expect(audits).toBe(2);
      await expect(editor).toHaveValue(input);
      const ledger = page.getByRole("region", { name: "Audit claims" });
      await ledger.getByRole("button", { name: claim.text, exact: true }).press("Enter");
      await expect(ledger.getByRole("button", { name: /^Citation \d+:/ })).toHaveCount(0);
      await expect(page.getByText(missing, { exact: false })).toHaveCount(0);
      await page.getByText("All verified sources (0)", { exact: true }).click();
      await expect(page.getByText("There are no verified passages to show.", { exact: true })).toBeVisible();
    });

    test("never stacks a keyboard dialog over the rubric", async ({ page }) => {
      await page.goto("/");
      await page.locator("header").getByRole("button", { name: "Rubric v1.0", exact: true }).click();
      const rubric = page.getByRole("dialog", { name: "Rubric v1.0" });
      await expect(rubric).toBeVisible();
      await page.keyboard.press("Control+k");
      await page.keyboard.press("?");
      await expect(page.locator("dialog[open]")).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(rubric).toBeHidden();
      await page.keyboard.press("?");
      await page.keyboard.press("Control+k");
      await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
      await expect(page.locator("dialog[open]")).toHaveCount(1);
    });

    test("keeps the claim summary and header from crowding the screen or covering focus", async ({ page }) => {
      await page.goto("/");
      const brand = await page.locator("header span").first().boundingBox();
      expect(brand!.height).toBeLessThan(30);
      const tops = await page.locator("header button").evaluateAll((buttons) => buttons.map((b) => b.getBoundingClientRect().top));
      expect(new Set(tops).size).toBe(1);
      const search = await page.locator("header").getByRole("button", { name: "Search", exact: true }).boundingBox();
      expect(Math.abs(brand!.y + brand!.height / 2 - (search!.y + search!.height / 2))).toBeLessThan(2);
      await page.getByRole("button", { name: "Watch the free demo", exact: true }).click();
      const summary = page.getByRole("region", { name: "Claim summary" });
      await expect(summary).toHaveCSS("position", isMobile ? "static" : "sticky", { timeout: 15_000 });
      if (isMobile) return;
      const toggles = page.getByRole("region", { name: "Audit claims" }).locator('button[id^="claim-toggle-"]');
      await toggles.last().focus();
      for (let step = 0; step < 50; step++) {
        await page.keyboard.press("Shift+Tab");
        const covered = await summary.evaluate((bar) => {
          const focused = document.activeElement!;
          if (bar.contains(focused) || !(bar.compareDocumentPosition(focused) & Node.DOCUMENT_POSITION_FOLLOWING)) return false;
          return focused.getBoundingClientRect().top < bar.getBoundingClientRect().bottom;
        });
        expect(covered).toBe(false);
      }
    });

    test("gives controls 44px touch targets on narrow screens", async ({ page }) => {
      test.skip(!isMobile, "narrow screens only");
      await page.goto("/");
      await page.getByRole("button", { name: "Watch the free demo", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Decision risk summary" })).toBeVisible({ timeout: 15_000 });
      const small = await page.locator("button:visible:not(p button), select:visible, summary:visible").evaluateAll((elements) =>
        elements.filter((element) => {
          const { width, height } = element.getBoundingClientRect();
          return width < 44 || height < 44;
        }).map((element) => element.textContent));
      expect(small).toEqual([]);
    });

    test("omits Retry when there is nothing to retry", async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem("el-background-job", "expired-job"));
      await page.route("**/api/jobs/**", (route) => route.fulfill({ status: 404, json: {} }));
      await page.goto("/");
      const error = page.getByRole("main").getByRole("alert");
      await expect(error).toContainText("was not found or has expired");
      await expect(error.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
      await expect(error.getByRole("button", { name: "Dismiss", exact: true })).toBeVisible();
    });
  });
}

for (const [width, hasTouch, showHints] of [
  [1440, false, true],
  [390, false, false],
  [1440, true, false],
] as const) {
  test.describe(`keyboard hints at ${width}px with ${hasTouch ? "touch" : "mouse"}`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch });

    test("limits shortcut help to a wide screen with a pointer", async ({ page }) => {
      await page.goto("/");
      const header = page.locator("header");
      const search = header.getByRole("button", { name: "Search", exact: true });
      await expect(header.getByRole("button")).toHaveCount(2);
      await expect(header.getByRole("button", { name: /keyboard shortcuts|\?/i })).toHaveCount(0);
      if (showHints) await expect(search).toHaveAttribute("title", "Search (Ctrl+K / Cmd+K)");
      else await expect(search).not.toHaveAttribute("title");

      const help = page.locator("footer").getByRole("button", { name: "Keyboard shortcuts", exact: true });
      const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
      if (showHints) {
        await help.click();
        await expect(sheet.getByText("Ctrl/Cmd+K", { exact: true })).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(sheet).toBeHidden();
        await expect(help).toBeFocused();
      } else {
        await expect(help).toBeHidden();
      }

      await search.click();
      const palette = page.getByRole("dialog", { name: "Command palette" });
      await expect(palette).toBeVisible();
      if (showHints) await expect(palette.locator("kbd:visible").first()).toBeVisible();
      else await expect(palette.locator("kbd:visible")).toHaveCount(0);

      await page.goto("/accuracy");
      await expect(header.getByRole("button")).toHaveCount(0);
      await expect(async () => {
        await page.keyboard.press("Control+k");
        await expect(palette).toBeVisible({ timeout: 400 });
      }).toPass({ timeout: 5_000 });
      const shortcutEntry = palette.getByRole("option", { name: /Keyboard shortcuts/ });
      if (showHints) await expect(shortcutEntry).toBeVisible();
      else {
        await expect(shortcutEntry).toHaveCount(0);
        await expect(palette.locator("kbd:visible")).toHaveCount(0);
      }
    });
  });
}
