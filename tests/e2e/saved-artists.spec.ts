import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { AUTH_TOKEN_STORAGE_KEY, E2E_API_BASE_URL } from "./constants.js";

/**
 * Browser coverage for the saved-artists screen.
 *
 * The unit suite drives this screen through the real shell and the real view, but
 * it cannot catch a screen that is unreachable — which is what happened: `#/saved`
 * threw on render while the chat "Saved" button quietly served a second, less
 * capable implementation. These specs assert the screen is reachable and that its
 * controls reach the API.
 *
 * Artists are seeded over HTTP rather than added through the in-app MusicBrainz
 * search, so a run never depends on MusicBrainz being responsive — it throttles at
 * roughly one request per second, and the `@live` specs already pay that cost.
 */
async function seedArtist(page: Page, request: APIRequestContext, name: string) {
  await page.goto("/");
  const token = await page.evaluate((key) => localStorage.getItem(key), AUTH_TOKEN_STORAGE_KEY);
  const response = await request.post(`${E2E_API_BASE_URL}/preferences`, {
    headers: { authorization: `Bearer ${token}` },
    data: { musicbrainzArtistId: `seed-${name}`, name, rating: 4, categories: [], note: "seeded" },
  });
  expect(response.status(), `seeding ${name} failed`).toBe(201);
}

test("navigates from chat to the saved screen", async ({ page, request }) => {
  await seedArtist(page, request, "Codeine");
  await page.goto("/");
  await page.getByRole("button", { name: "Saved", exact: true }).click();
  await expect(page.locator("h1")).toContainText("Saved Artists");
  expect(await page.evaluate(() => location.hash)).toBe("#/saved");
  await expect(page.locator("li", { hasText: "Codeine" }).first()).toBeVisible({ timeout: 15000 });
});

test("loads data on a direct reload of the saved route", async ({ page, request }) => {
  await seedArtist(page, request, "Duster");
  await page.goto("/#/saved");
  await page.reload();
  await expect(page.locator("li", { hasText: "Duster" }).first()).toBeVisible({ timeout: 15000 });
});

test("selects an artist and activates it as a style reference", async ({ page, request }) => {
  await seedArtist(page, request, "Bedhead");
  await page.goto("/#/saved");
  await page.locator("button.tick-btn").first().click();
  await expect(page.locator("text=/\\d+ selected/")).toBeVisible();
  await page.click("button:has-text('Use as style reference')");
  await expect(page.locator("input[name=query]")).toBeVisible();
});

test("creates and deletes a group", async ({ page, request }) => {
  await seedArtist(page, request, "Low");
  await page.goto("/#/saved");
  await page.fill("input[name=create-group]", "Slowcore");
  await page.click("button:has-text('Create')");
  await expect(page.locator("p", { hasText: "Slowcore" }).first()).toBeVisible({ timeout: 15000 });
  // The outer GroupsSection also contains this text, so target the group's own
  // header delete button (×) rather than the first button in any matching section.
  await page.locator("section").filter({ hasText: "Slowcore" }).last().locator("button", { hasText: "×" }).first().click();
  await expect(page.locator("p", { hasText: "Slowcore" })).toHaveCount(0, { timeout: 15000 });
});

test("exports the saved artists", async ({ page, request }) => {
  await seedArtist(page, request, "Bark Psychosis");
  await page.goto("/#/saved");
  const download = page.waitForEvent("download", { timeout: 15000 });
  await page.click("button:has-text('Export')");
  expect((await download).suggestedFilename()).toBe("bandsearch-artists.json");
});

test("edits a saved artist's category and note without a chat card (#380)", async ({ page, request }) => {
  const artist = `Mogwai ${Date.now()}`;
  await seedArtist(page, request, artist);
  await page.goto("/#/saved");
  const row = page.locator("li", { hasText: artist }).first();
  await expect(row).toBeVisible({ timeout: 15000 });

  await row.getByRole("button", { name: `Edit category and note of ${artist}` }).click();
  const editor = row.locator(".category-note-sheet");
  await expect(editor.locator("textarea")).toHaveValue("seeded");
  await editor.getByLabel("Category (comma-separated)").fill("post-rock, instrumental");
  const patched = page.waitForResponse((response) =>
    response.url().includes("/preferences/") && response.request().method() === "PATCH");
  await editor.getByRole("button", { name: "Save", exact: true }).click();

  // Only the touched field goes out; the note keeps its provenance.
  expect(JSON.parse((await patched).request().postData() ?? "{}")).toEqual({ categories: ["post-rock", "instrumental"] });
  await expect(editor).toHaveCount(0);
  await expect(row).toContainText("post-rock, instrumental");
  await expect(page.getByText(`Saved changes to ${artist}.`)).toBeVisible();

  await row.getByRole("button", { name: `Edit category and note of ${artist}` }).click();
  await row.locator("textarea").fill("Mine now");
  const notePatched = page.waitForResponse((response) =>
    response.url().includes("/preferences/") && response.request().method() === "PATCH");
  await row.getByRole("button", { name: "Save", exact: true }).click();
  const body = (await notePatched).request().postData() ?? "{}";
  expect(JSON.parse(body)).toEqual({ note: "Mine now" });
});

test("deletes a saved artist", async ({ page, request }) => {
  // A name no other spec seeds, so the count assertion below cannot see a duplicate.
  await seedArtist(page, request, "Slint");
  await page.goto("/#/saved");
  const row = page.locator("li", { hasText: "Slint" }).first();
  await expect(row).toBeVisible({ timeout: 15000 });

  // Each row renders the style-reference tick first and the delete control last.
  await row.locator("button").last().click();

  await expect(page.locator("li", { hasText: "Slint" })).toHaveCount(0, { timeout: 15000 });
});

test("exported artists can be imported back", async ({ page, request }) => {
  // Unique per run: importing re-adds the artist under a fresh id, so a fixed
  // name would accumulate duplicates and make the delete assertion below fail on
  // the second run against the same database.
  const artist = `Codeine ${Date.now()}`;
  const rows = page.locator("li", { hasText: artist });

  await seedArtist(page, request, artist);
  await page.goto("/#/saved");
  await expect(rows.first()).toBeVisible({ timeout: 15000 });

  // Export, then delete, then import the exported file: a round trip proves the
  // two halves agree on a format, which a hand-written fixture would not.
  const download = page.waitForEvent("download", { timeout: 15000 });
  await page.click("button:has-text('Export')");
  const exported = await (await download).path();
  expect(exported, "export produced no file").toBeTruthy();

  await rows.first().locator("button").last().click();
  await expect(rows).toHaveCount(0, { timeout: 15000 });

  await page.locator("input[type=file]").setInputFiles(exported as string);

  await expect(rows.first()).toBeVisible({ timeout: 15000 });
});

for (const width of [360, 1280]) {
  test(`at ${width}px the empty composer can start from saved bands or clean`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.route("**/sessions", route => route.fulfill({ json: { sessions: [] } }));
    await page.route("**/preferences", route => route.fulfill({ json: { savedBands: [
      { id: "fen", name: "Fen", rating: 4, categories: [], note: "" },
    ] } }));
    await page.goto("/");
    const choose = page.getByRole("button", { name: "Choose saved bands" });
    await choose.click();
    await page.locator("li", { hasText: "Fen" }).getByRole("button").first().click();
    const confirm = page.getByRole("button", { name: "Use as style reference", exact: true });
    await expect(confirm).toBeInViewport();
    await confirm.click();
    await expect(page.locator(".bandsearch-chat-composer")).toContainText("Fen");
    await expect(page.locator(".mode-pill .active-warm")).toBeVisible();
    await page.getByRole("button", { name: "Start clean" }).click();
    await expect(page.locator(".mode-pill .active-fresh")).toBeVisible();
    await expect(page.locator(".bandsearch-chat-composer")).not.toContainText("Fen");
    await expect(choose).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test("reopening a chat shows its surviving reference names from the current library", async ({ page }) => {
  const session = { id: "restored", title: "Shoegaze", referenceArtistIds: ["fen"] };
  await page.route("**/sessions", route => route.fulfill({ json: { sessions: [session] } }));
  await page.route("**/sessions/restored", route => route.fulfill({ json: {
    session, messages: [{ role: "user", content: "Try shoegaze", id: "question" }],
  } }));
  await page.route("**/preferences", route => route.fulfill({ json: { savedBands: [
    { id: "fen", name: "Fen", rating: 4 }, { id: "low", name: "Low", rating: 5 },
  ] } }));
  await page.goto("/");
  await expect(page.locator(".chat-reference-names")).toHaveText("Chat references: Fen");
  await expect(page.locator(".mode-pill .active-warm")).toBeVisible();
  await expect(page.getByRole("button", { name: "Choose saved bands" })).toHaveCount(0);
});
