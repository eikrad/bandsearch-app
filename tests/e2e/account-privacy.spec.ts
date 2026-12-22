import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { AUTH_TOKEN_STORAGE_KEY, E2E_API_BASE_URL } from "./constants.js";

/**
 * Browser coverage for the GDPR controls in Settings.
 *
 * The unit suite proves every seam in the chain — the client calls the endpoint,
 * the app passes the handler, the view receives it — and still could not prove
 * the user gets a file. That gap is exactly how #175 shipped: each part was
 * fine, nothing joined them, and the privacy policy promised Art. 15/20 anyway.
 *
 * These specs run the real API against a real SQLite database with a real
 * registered user, so they exercise the whole path including the download the
 * unit tests cannot reach.
 *
 * What they still do not cover: Tauri's webview. Playwright drives Chromium,
 * which matches WebView2 on Windows but not WebKitGTK on Linux.
 */
async function seedArtist(page: Page, request: APIRequestContext, name: string) {
  await page.goto("/");
  const token = await page.evaluate((key) => localStorage.getItem(key), AUTH_TOKEN_STORAGE_KEY);
  await request.post(`${E2E_API_BASE_URL}/preferences`, {
    headers: { authorization: `Bearer ${token}` },
    data: { musicbrainzArtistId: `mb-${name}`, name, categories: [], note: "" },
  });
}

test("the settings screen offers the export control the privacy policy promises", async ({ page }) => {
  await page.goto("/#/settings");

  // Rendered only when a handler exists (UI_GUIDELINES: no control without an
  // action behind it), so its presence proves the wiring, not just the markup.
  await expect(page.locator("button:has-text('Export my data')")).toBeVisible();
});

test("exporting account data downloads a file", async ({ page }) => {
  await page.goto("/#/settings");

  const download = page.waitForEvent("download", { timeout: 15000 });
  await page.click("button:has-text('Export my data')");

  expect((await download).suggestedFilename()).toBe("bandsearch-account-data.json");
});

test("the exported file contains the user's own saved artists", async ({ page, request }) => {
  await seedArtist(page, request, "Codeine");
  await page.goto("/#/settings");

  const download = page.waitForEvent("download", { timeout: 15000 });
  await page.click("button:has-text('Export my data')");
  const path = await (await download).path();
  const bundle = JSON.parse(await readFile(path, "utf8")) as { savedBands?: { name: string }[] };

  // Art. 15 is about the data actually being there, not about a file arriving.
  expect(bundle.savedBands?.map((b) => b.name)).toContain("Codeine");
});

test("an unrated saved artist survives the export without gaining a rating", async ({ page, request }) => {
  // #164 made an unrated band storable; #167 fixed Number(null) becoming 0 in
  // this very export. A zero here would be a judgement the user never made,
  // handed back to them as their own data.
  await seedArtist(page, request, "Bedhead");
  await page.goto("/#/settings");

  const download = page.waitForEvent("download", { timeout: 15000 });
  await page.click("button:has-text('Export my data')");
  const path = await (await download).path();
  const bundle = JSON.parse(await readFile(path, "utf8")) as { savedBands?: { name: string; rating: number | null }[] };

  const bedhead = bundle.savedBands?.find((b) => b.name === "Bedhead");
  expect(bedhead?.rating ?? null).toBeNull();
});

test("automatic quality checks can be switched off by keyboard and restored after a reload", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/#/settings");
  const checkbox = page.getByRole("checkbox", { name: "Allow automatic quality checks" });
  await expect(checkbox).toBeChecked();
  await expect(checkbox).toBeEnabled();
  const token = await page.evaluate(key => localStorage.getItem(key), AUTH_TOKEN_STORAGE_KEY);
  try {
    await checkbox.press("Space");
    await expect(checkbox).not.toBeChecked();
    await page.reload();
    await expect(checkbox).toBeEnabled();
    await expect(checkbox).not.toBeChecked();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export my data" }).click();
    const bundle = JSON.parse(await readFile(await (await download).path(), "utf8")) as { user: { evalOptedOutAt: string } };
    expect(bundle.user.evalOptedOutAt).toBeTruthy();
    await checkbox.click();
    await expect(checkbox).toBeChecked();
  } finally {
    // The test database survives a failed run and is shared by the suite.
    await page.request.put(`${E2E_API_BASE_URL}/account/eval-telemetry`, {
      headers: { authorization: `Bearer ${token}` }, data: { allowed: true },
    });
  }
});

test("automatic quality checks wait for the server without blocking Settings and retry a failed change", async ({ page }) => {
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  let saves = 0;
  await page.route("**/account/eval-telemetry", async route => {
    const request = route.request();
    expect(request.headers().authorization).toMatch(/^Bearer /);
    if (request.method() === "GET") {
      await waiting;
      await route.fulfill({ json: { allowed: true } });
    } else {
      expect(request.method()).toBe("PUT");
      expect(request.postDataJSON()).toEqual({ allowed: false });
      if (++saves === 1) await route.fulfill({ status: 503, json: {} });
      else await route.fulfill({ json: { allowed: false } });
    }
  });
  await page.goto("/#/settings");
  const checkbox = page.getByRole("checkbox", { name: "Allow automatic quality checks" });
  await expect(page.getByRole("button", { name: "Export my data" })).toBeEnabled();
  await expect(checkbox).toBeDisabled();
  release();
  await expect(checkbox).toBeChecked();
  await checkbox.click();
  await expect(page.getByRole("alert")).toContainText("Could not confirm your change");
  await expect(checkbox).toBeChecked();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(checkbox).not.toBeChecked();
  await expect(checkbox).toBeEnabled();
  expect(saves).toBe(2);
});

test("automatic quality checks recover from a failed load and fit translated labels at 360 px", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.route("**/account/eval-telemetry", route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.goto("/#/settings");
  const checkbox = page.getByRole("checkbox");
  await expect(page.getByRole("alert")).toContainText("Could not load your quality check setting");
  await expect(checkbox).toBeDisabled();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(checkbox).toBeEnabled();
  for (const language of ["Deutsch", "Dansk"]) {
    const button = page.getByRole("button", { name: language });
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    const label = page.locator("label").filter({ has: checkbox });
    const bounds = await label.boundingBox();
    expect(bounds?.height).toBeGreaterThanOrEqual(44);
    expect(await label.evaluate(node => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= 360)).toBe(true);
  }
});
