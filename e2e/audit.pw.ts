import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import fixture from "../src/lib/fixtures/sample-audit.json";
import { SAMPLE_DOCUMENT } from "../src/lib/sample";
import type { AuditEvent, LedgerReport } from "../src/lib/schemas";

const pastedDocument = SAMPLE_DOCUMENT + "\n";
const checkoutSessionId = "test-checkout";
const report = fixture as LedgerReport;
const resultEvents: AuditEvent[] = [
  { type: "pass", pass: 1, name: "Extract claims", state: "start" },
  { type: "pass", pass: 1, name: "Extract claims", state: "done" },
  { type: "result", report },
];

async function stubPaidAudit(page: Page, getEvents = async () => resultEvents) {
  await page.route("**/api/checkout", async (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({
      docHash: createHash("sha256").update(pastedDocument).digest("hex"),
      docChars: pastedDocument.length,
    });
    await route.fulfill({ json: { url: `/?cs=${checkoutSessionId}` } });
  });
  await page.route("**/api/audit", async (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({
      document: pastedDocument,
      checkoutSessionId,
    });
    await route.fulfill({
      contentType: "application/x-ndjson",
      body: (await getEvents()).map((event) => JSON.stringify(event) + "\n").join(""),
    });
  });
}

async function submitDocument(page: Page) {
  await page.getByRole("textbox").fill(pastedDocument);
  await page.getByRole("button", { name: /^Audit —/ }).click();
}

test("replays the free synthetic audit without starting checkout", async ({ page }) => {
  await page.route("**/api/{audit,checkout}", () => {
    throw new Error("The free demo should not call the paid audit or checkout API.");
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Watch the free demo" }).click();
  await expect(page.getByRole("heading", { name: "Decision risk summary" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/stored result of a real audit of the synthetic sample memo/)).toBeVisible();
  await expect(page.getByRole("button", { name: /net revenue retention is 124%/ })).toBeVisible();
});

test("pastes a document, returns from checkout, and renders the audit report", async ({ page }) => {
  await stubPaidAudit(page);
  await page.goto("/");
  await submitDocument(page);
  await expect(page.getByRole("heading", { name: "Decision risk summary" })).toBeVisible();
  await expect(page.getByText(report.fragilitySummary)).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveValue(pastedDocument);
  const firstClaim = report.claims[0];
  await page.getByRole("row").filter({ hasText: firstClaim.text }).click();
  await expect(page.getByText(`“${firstClaim.sourceSentence}”`, { exact: true }).first()).toBeVisible();
});

async function checkAccessibility(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.filter(({ impact }) => impact === "serious" || impact === "critical")).toEqual([]);
}

test("input and expanded report pass axe and support keyboard operation", async ({ page }) => {
  await stubPaidAudit(page);
  await page.goto("/");
  const rubric = page.getByRole("button", { name: "Rubric v1.0" }).first();
  await page.keyboard.press("Tab");
  await expect(rubric).toBeFocused();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Rubric v1.0" });
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(rubric).toBeFocused();
  const editor = page.getByRole("textbox", { name: "Audit a document" });
  const jump = page.getByRole("button", { name: /^Audit your document/ });
  await jump.focus();
  await page.keyboard.press("Enter");
  await expect(editor).toBeFocused();
  await editor.fill(pastedDocument);
  await checkAccessibility(page);
  await page.keyboard.press("Tab");
  const audit = page.getByRole("button", { name: /^Audit —/ });
  await expect(audit).toBeFocused();
  await page.keyboard.press("Enter");
  const claim = page.getByRole("button", { name: report.claims[0].text, exact: true });
  await claim.focus();
  await page.keyboard.press("Enter");
  await expect(claim).toHaveAttribute("aria-expanded", "true");
  await checkAccessibility(page);
  await page.keyboard.press("Space");
  await expect(claim).toHaveAttribute("aria-expanded", "false");
});

test("shows empty and loading states and exports the completed report", async ({ page }) => {
  let finishAudit!: () => void;
  const pendingAudit = new Promise<void>((resolve) => { finishAudit = resolve; });
  await stubPaidAudit(page, async () => {
    await pendingAudit;
    return resultEvents;
  });
  await page.goto("/");
  const audit = page.getByRole("button", { name: /^Audit —/ });
  await expect(audit).toBeDisabled();
  await expect(page.getByText("Paste a document to start an audit", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Download report (JSON)" })).toHaveCount(0);
  await submitDocument(page);
  try {
    await expect(page.getByRole("heading", { name: "Running audit" })).toBeVisible();
    await expect(page.getByText("Pass 1: Extract claims")).toBeVisible();
    await expect(audit).toBeDisabled();
  } finally {
    finishAudit();
  }

  const downloadButton = page.getByRole("button", { name: "Download report (JSON)" });
  await downloadButton.focus();
  const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Enter")]);
  expect(download.suggestedFilename()).toBe("evidence-ledger-report.json");
  expect(JSON.parse(await readFile(await download.path(), "utf8"))).toEqual(fixture);
});

test("failed checkout gives a clear error without echoing the document", async ({ page }) => {
  await page.route("**/api/checkout", (route) => route.abort("failed"));
  await page.goto("/");
  await submitDocument(page);
  const error = page.getByRole("main").getByRole("alert");
  await expect(error).toContainText("We couldn't start checkout.");
  await expect(error).not.toContainText(pastedDocument.trim().split("\n")[0]);
  await expect(page.getByRole("textbox", { name: "Audit a document" })).toHaveValue(pastedDocument);
  await expect(page.getByRole("button", { name: /^Audit —/ })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Download report (JSON)" })).toHaveCount(0);
});

test("offline blocks paid checkout, but not the free synthetic demo", async ({ page, context }) => {
  await page.goto("/");
  await page.getByRole("textbox", { name: "Audit a document" }).fill(pastedDocument);
  const audit = page.getByRole("button", { name: /^Audit —/ });
  await context.setOffline(true);
  await expect(page.getByText("You’re offline.", { exact: false })).toBeVisible();
  await expect(audit).toBeDisabled();
  await context.setOffline(false);
  await expect(page.getByText("You’re offline.", { exact: false })).toHaveCount(0);
  await expect(audit).toBeEnabled();
  await context.setOffline(true);
  await page.getByRole("button", { name: "Watch the free demo" }).click();
  await expect(page.getByRole("heading", { name: "Replaying precomputed audit" })).toBeVisible();
  await expect(page.getByText("Precomputed demonstration.", { exact: true })).toBeVisible({ timeout: 12_000 });
});
