import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import JSZip from "jszip";
import { BACKGROUND_JOB_THRESHOLD_CHARS } from "../src/lib/config";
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

async function stubPaidAudit(page: Page, getEvents = async () => resultEvents, document = pastedDocument) {
  await page.route("**/api/checkout", async (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({
      docHash: createHash("sha256").update(document).digest("hex"),
      docChars: document.length,
    });
    await route.fulfill({ json: { url: `/?cs=${checkoutSessionId}` } });
  });
  await page.route("**/api/audit", async (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({
      document,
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

test("uploads Word text, preserves page locations through checkout, and highlights a citation", async ({ page }) => {
  const firstPage = "Synthetic test document.";
  const source = `${firstPage}\n\n${SAMPLE_DOCUMENT.trim()}`;
  const escapeXml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const office = new JSZip();
  office.file("word/document.xml", `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
    <w:p><w:r><w:t>${firstPage}</w:t></w:r><w:r><w:br w:type="page"/><w:t>${escapeXml(SAMPLE_DOCUMENT.trim())}</w:t></w:r></w:p>
  </w:body></w:document>`);
  const buffer = await office.generateAsync({ type: "nodebuffer" });
  await stubPaidAudit(page, async () => resultEvents, source);
  await page.goto("/");
  const upload = page.getByLabel("Upload document");
  await upload.setInputFiles({
    name: "synthetic-example.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer,
  });
  await expect(page.getByText("synthetic-example.docx · DOCX · 2 segments")).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveValue(source);
  await page.getByRole("button", { name: /^Audit —/ }).click();
  await expect(page.getByRole("heading", { name: "Decision risk summary" })).toBeVisible();
  const claim = report.claims[0];
  await page.getByRole("button", { name: claim.text, exact: true }).click();
  const citation = page.getByRole("button", { name: `View citation in source: ${claim.sourceSentence}` }).first();
  await citation.focus();
  await page.keyboard.press("Enter");
  const viewer = page.getByRole("dialog", { name: "Source Viewer" });
  await expect(viewer.getByRole("heading", { name: "Page 2" })).toBeVisible();
  await expect(viewer.locator("mark")).toHaveText(claim.sourceSentence);
  await checkAccessibility(page);
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await expect(citation).toBeFocused();
  await page.getByRole("textbox").fill(`${source}\nAdded by reviewer.`);
  await expect(page.getByText("synthetic-example.docx · DOCX · 2 segments")).toHaveCount(0);
});

test("shows an upload error for unreadable text without replacing the editor", async ({ page }) => {
  await page.goto("/");
  const editor = page.getByRole("textbox");
  await editor.fill(pastedDocument);
  await page.getByLabel("Upload document").setInputFiles({ name: "empty.txt", mimeType: "text/plain", buffer: Buffer.from(" \n") });
  await expect(page.getByRole("main").getByRole("alert")).toContainText("No readable text was found");
  await expect(editor).toHaveValue(pastedDocument);
});

test("parse route does not cache documents and rejects both size limits", async ({ request }) => {
  const upload = (buffer: Buffer) => request.post("/api/parse", {
    multipart: { file: { name: "example.txt", mimeType: "text/plain", buffer } },
  });
  const ok = await upload(Buffer.from("Synthetic text."));
  expect(ok.status()).toBe(200);
  expect(ok.headers()["cache-control"]).toBe("no-store");
  expect(await ok.json()).toMatchObject({ text: "Synthetic text.", format: "txt" });
  const tooLong = await upload(Buffer.alloc(60_001, "a"));
  expect(tooLong.status()).toBe(400);
  expect(await tooLong.json()).toMatchObject({ message: expect.stringContaining("60,000-character limit") });
  const tooBig = await upload(Buffer.alloc(15 * 1024 * 1024 + 1, "a"));
  expect(tooBig.status()).toBe(400);
  expect(await tooBig.json()).toMatchObject({ message: expect.stringContaining("up to 15 MB") });
});

test("exports reports locally and compares the last audit or an imported JSON draft", async ({ page }) => {
  let runs = 0;
  const updated: LedgerReport = { ...report, claims: [{ ...report.claims[0], status: "Supported" }, ...report.claims.slice(1)] };
  await stubPaidAudit(page, async () => runs++ === 0 ? resultEvents : [{ type: "result", report: updated }]);
  await page.goto("/");
  await submitDocument(page);
  const exports = page.getByRole("group", { name: "Export report" });
  const comparison = page.getByRole("region", { name: "What changed since the last draft?" });
  await expect(comparison).toContainText("Run another audit");
  for (const [label, extension, prefix] of [
    ["Export Word (.docx)", "docx", "PK"],
    ["Export PDF", "pdf", "%PDF-"],
    ["Export CSV", "csv", "Claim ID,"],
  ]) {
    const [download] = await Promise.all([page.waitForEvent("download"), exports.getByRole("button", { name: label }).click()]);
    expect(download.suggestedFilename()).toBe(`evidence-ledger-report.${extension}`);
    expect((await readFile(await download.path())).subarray(0, prefix.length).toString()).toBe(prefix);
  }
  await submitDocument(page);
  await expect(comparison).toContainText("Comparing with the last completed audit in this tab.");
  await expect(comparison).toContainText("1 status changed");
  await expect(comparison).toContainText("Contradicted → Supported");
  const previous = comparison.getByLabel("Compare with previous draft (.json)");
  await previous.setInputFiles({ name: "invalid.json", mimeType: "application/json", buffer: Buffer.from("{}") });
  await expect(comparison.getByRole("alert")).toContainText("isn't a readable Evidence Ledger JSON report");
  await previous.setInputFiles({ name: "prior.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(updated)) });
  await expect(comparison).toContainText("Comparing with the imported draft.");
  await expect(comparison).toContainText("No claim changes found.");
  const withDifferentEvidence = { ...updated, claims: [{ ...updated.claims[0], supportPassages: ["Example test passage."] }, ...updated.claims.slice(1)] };
  await previous.setInputFiles({ name: "different-evidence.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(withDifferentEvidence)) });
  await expect(comparison).toContainText("Verified evidence changed.");
  await checkAccessibility(page);
});

test("deletes the current report, comparison, upload, checkout keys, and URL parameters", async ({ page }) => {
  await stubPaidAudit(page);
  await page.goto("/");
  await submitDocument(page);
  const comparison = page.getByRole("region", { name: "What changed since the last draft?" });
  await comparison.getByLabel("Compare with previous draft (.json)").setInputFiles({
    name: "prior.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(report)),
  });
  await expect(comparison).toContainText("No claim changes found.");
  await page.getByLabel("Upload document").setInputFiles({ name: "synthetic.txt", mimeType: "text/plain", buffer: Buffer.from("Synthetic text.") });
  await expect(page.getByText("synthetic.txt · TXT · 1 segment")).toBeVisible();
  const keys = ["el-pending-document", "el-pending-session", "el-checkout-return"];
  await page.evaluate((appKeys) => {
    for (const storage of [sessionStorage, localStorage]) {
      for (const key of appKeys) storage.setItem(key, "synthetic");
      storage.setItem("unrelated", "keep");
    }
    history.replaceState(null, "", "/?synthetic=query#anchor");
  }, keys);
  await page.getByRole("button", { name: "Delete my data" }).click();
  await expect(page.getByText("Your document, reports, and checkout recovery data were cleared", { exact: false })).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveValue("");
  await expect(comparison).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Decision risk summary" })).toHaveCount(0);
  await expect(page.getByText("synthetic.txt · TXT · 1 segment")).toHaveCount(0);
  await expect(page).toHaveURL(/\/#anchor$/);
  expect(await page.evaluate((appKeys) => [sessionStorage, localStorage].map((storage) =>
    [...appKeys, "unrelated"].map((key) => storage.getItem(key))), keys)).toEqual([
    [null, null, null, "keep"], [null, null, null, "keep"],
  ]);
  await submitDocument(page);
  await expect(comparison).toContainText("Run another audit");
});

test("reconnects to a long paid audit after reload using only the opaque job ID", async ({ page }) => {
  const document = pastedDocument.padEnd(BACKGROUND_JOB_THRESHOLD_CHARS, "x");
  const jobId = "6b662db5-af98-4ad3-903f-ad431b409fec";
  const job = { jobId, status: "running", attempt: 1, currentPass: 3, currentPassName: "Support search", createdAt: 0, updatedAt: 0 };
  let completed = false;
  let submitted = 0;
  let deleted = false;
  await page.route("**/api/checkout", (route) => route.fulfill({ json: { url: `/?cs=${checkoutSessionId}` } }));
  await page.route("**/api/audit", () => { throw new Error("A registered background job must not stream another audit."); });
  await page.route("**/api/jobs", async (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({ document, checkoutSessionId });
    submitted++;
    await route.fulfill({ status: 202, json: job });
  });
  await page.route(`**/api/jobs/${jobId}`, async (route) => {
    if (route.request().method() === "DELETE") {
      deleted = true;
      await route.fulfill({ status: 204 });
    } else {
      await route.fulfill({ json: completed ? { ...job, status: "completed", report } : job });
    }
  });
  await page.goto("/");
  await page.getByRole("textbox").fill(document);
  await page.getByRole("button", { name: /^Audit —/ }).click();
  await expect(page.getByRole("heading", { name: "Running background audit" })).toBeVisible();
  expect(await page.evaluate(() => ({
    local: { ...localStorage }, document: sessionStorage.getItem("el-pending-document"), payment: sessionStorage.getItem("el-pending-session"),
  }))).toEqual({ local: { "el-background-job": jobId }, document: null, payment: null });
  const otherTab = await page.context().newPage();
  const otherTabJobRequests: string[] = [];
  await otherTab.route(`**/api/jobs/${jobId}`, async (route) => {
    otherTabJobRequests.push(route.request().method());
    await route.fulfill(route.request().method() === "DELETE" ? { status: 204 } : { json: job });
  });
  await otherTab.goto("/");
  await otherTab.getByRole("button", { name: "Delete my data" }).click();
  expect(await otherTab.evaluate(() => localStorage.getItem("el-background-job"))).toBe(jobId);
  expect(otherTabJobRequests).toEqual([]);
  await otherTab.close();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Resumed background audit..." })).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveValue("");
  await expect(page.getByText(/Pass 3: Support search A/)).toBeVisible();
  await page.getByRole("link", { name: "Accuracy" }).click();
  await expect(page.getByRole("heading", { name: "Accuracy" })).toBeVisible();
  completed = true;
  await expect.poll(() => page.evaluate((id) => navigator.locks.query().then(({ held }) =>
    held?.some(({ name }) => name === `el-background-job:${id}`)), jobId)).toBe(false);
  expect(await page.evaluate(() => localStorage.getItem("el-background-job"))).toBe(jobId);
  await page.getByRole("link", { name: "Back to Evidence Ledger" }).click();
  await expect(page.getByRole("heading", { name: "Decision risk summary" })).toBeVisible();
  await expect(page.getByText(/Verified excerpts are available/)).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("el-background-job"))).toBeNull();
  expect(submitted).toBe(1);
  await page.getByRole("button", { name: "Delete my data" }).click();
  await expect.poll(() => deleted).toBe(true);
});

test("keeps the streaming flow when the server disables background execution", async ({ page }) => {
  const document = pastedDocument.padEnd(BACKGROUND_JOB_THRESHOLD_CHARS, "x");
  await stubPaidAudit(page, async () => resultEvents, document);
  await page.route("**/api/jobs", (route) => route.fulfill({ status: 503, json: { backgroundUnavailable: true } }));
  await page.goto("/");
  await page.getByRole("textbox").fill(document);
  await page.getByRole("button", { name: /^Audit —/ }).click();
  await expect(page.getByRole("heading", { name: "Decision risk summary" })).toBeVisible();
  await expect(page.getByText("Background audits aren't available on this server.", { exact: false })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("el-background-job"))).toBeNull();
});
