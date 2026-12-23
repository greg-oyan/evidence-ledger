import { devices, expect, test } from "@playwright/test";

test.use({ ...devices["Pixel 5"] });

test("reports mobile readability under 4× CPU and Slow 4G throttling", async ({ page, context }) => {
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 150,
    downloadThroughput: 1_600_000 / 8,
    uploadThroughput: 750_000 / 8,
    connectionType: "cellular4g",
  });
  await page.addInitScript(() => {
    new PerformanceObserver((list) => {
      performance.clearMarks("mobile-lcp");
      const latest = list.getEntries().at(-1);
      if (latest) performance.mark("mobile-lcp", { startTime: latest.startTime });
    }).observe({ type: "largest-contentful-paint", buffered: true });
  });

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForFunction(() => performance.getEntriesByName("mobile-lcp").length > 0);
  const ms = await page.evaluate(() => Math.round(performance.getEntriesByName("mobile-lcp")[0].startTime));
  console.log(`Mobile readability (LCP; 4× CPU, Slow 4G): ${ms} ms (target ≈2500 ms)`);
  expect(ms).toBeGreaterThan(0);
  expect(ms).toBeLessThanOrEqual(2500);
});
