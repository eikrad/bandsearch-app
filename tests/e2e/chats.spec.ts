import { expect, test, type Page } from "@playwright/test";

/**
 * The Chats screen (#373) at phone width: the list of past chats, opening
 * one, and deleting with undo. The API's chat endpoints are answered here, so
 * the list is the same on every run.
 */

test.setTimeout(30_000);

type Chat = { id: string; title: string; updatedAt: string; question: string; artist: string };

const chats: Chat[] = [
  { id: "chat-new", title: "Shoegaze with drum machines", updatedAt: "2026-12-08T10:00:00Z", question: "Shoegaze with drum machines", artist: "Alcest" },
  { id: "chat-old", title: "<img src=x onerror=alert(1)> slowcore", updatedAt: "2026-12-01T09:30:00Z", question: "Sparse slowcore", artist: "Bedhead" },
];

async function serveChats(page: Page, { list = () => chats, deleteStatus = 204 }: { list?: () => Chat[]; deleteStatus?: number } = {}) {
  const deleted: string[] = [];
  const gone = new Set<string>();
  await page.route("**/preferences", (route) => route.fulfill({ json: { savedBands: [] } }));
  await page.route("**/sessions", (route) => route.fulfill({
    json: { sessions: list().filter((c) => !gone.has(c.id)).map(({ id, title, updatedAt }) => ({ id, title, updatedAt })) },
  }));
  await page.route("**/sessions/*", (route) => {
    const id = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    if (route.request().method() === "DELETE") {
      deleted.push(id);
      if (deleteStatus === 204) gone.add(id);
      return deleteStatus === 204
        ? route.fulfill({ status: 204 })
        : route.fulfill({ status: deleteStatus, json: { error: { code: "internal_error", message: "failed" } } });
    }
    const chat = chats.find((c) => c.id === id);
    if (!chat || gone.has(id)) return route.fulfill({ status: 404, json: { error: { code: "not_found", message: "session not found" } } });
    return route.fulfill({ json: {
      session: { id, title: chat.title },
      messages: [
        { id: `${id}-q`, role: "user", content: chat.question, createdAt: "" },
        { id: `${id}-a`, role: "assistant", content: `Try ${chat.artist}.`, recommendations: [{ artist: chat.artist, why: "Fits" }], createdAt: "" },
      ],
    } });
  });
  return { deleted };
}

async function openChats(page: Page) {
  await page.getByRole("button", { name: "Chats", exact: true }).click();
  await expect(page).toHaveURL(/#\/chats$/);
}

test("at 360 px the list shows every chat newest first, names as text, 44 px controls and no sideways scroll", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await serveChats(page);
  await page.goto("/");
  await openChats(page);
  const items = page.locator(".chats-item");
  await expect(items).toHaveCount(2);
  await expect(items.nth(0).locator(".chats-title")).toHaveText("Shoegaze with drum machines");
  await expect(items.nth(1).locator(".chats-title")).toHaveText("<img src=x onerror=alert(1)> slowcore");
  await expect(page.locator(".chats-list img")).toHaveCount(0);
  await expect(items.nth(0).locator("time")).toHaveAttribute("datetime", "2026-12-08T10:00:00Z");
  await expect(items.nth(0).locator("time")).not.toHaveText("");

  for (const control of await page.locator(".bandsearch-chats-view button").all()) {
    const box = await control.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

  await page.getByRole("button", { name: "Back to the chat" }).click();
  await expect(page).toHaveURL(/#\/$/);
});

test("opening an earlier chat shows its question and card", async ({ page }) => {
  await serveChats(page);
  await page.goto("/");
  await expect(page.locator(".message-user")).toHaveText("Shoegaze with drum machines");
  await openChats(page);
  await page.locator(".chats-open", { hasText: "slowcore" }).click();
  await expect(page).toHaveURL(/#\/$/);
  await expect(page.locator(".message-user")).toHaveText("Sparse slowcore");
  await expect(page.locator("article")).toContainText("Bedhead");
});

test("a deleted chat leaves the list at once, undo brings it back, and the server hears only after 8 seconds, wherever the user is", async ({ page }) => {
  await page.clock.install();
  const { deleted } = await serveChats(page);
  await page.goto("/");
  await openChats(page);
  const older = page.locator(".chats-item", { hasText: "slowcore" });

  await page.getByRole("button", { name: "Delete the chat “<img src=x onerror=alert(1)> slowcore”" }).click();
  await expect(older).toHaveCount(0);
  await page.getByRole("button", { name: "Undo deleting “<img src=x onerror=alert(1)> slowcore”" }).click();
  await expect(older).toHaveCount(1);
  await page.clock.runFor(9000);
  expect(deleted).toEqual([]);

  await page.getByRole("button", { name: /^Delete the chat “Shoegaze/ }).click();
  await expect(page.getByText("Deleted “Shoegaze with drum machines”.")).toBeVisible();
  await page.getByRole("button", { name: "Back to the chat" }).click();
  // It was the open chat: the chat screen is empty now.
  await expect(page.locator(".message-user")).toHaveCount(0);
  await page.clock.runFor(7000);
  expect(deleted).toEqual([]);
  await page.clock.runFor(1500);
  await expect.poll(() => deleted).toEqual(["chat-new"]);
  await openChats(page);
  await expect(page.locator(".chats-item")).toHaveCount(1);
});

test("a deletion the server refuses brings the chat back with an error", async ({ page }) => {
  await page.clock.install();
  await serveChats(page, { deleteStatus: 500 });
  await page.goto("/");
  await openChats(page);
  await page.getByRole("button", { name: /^Delete the chat “Shoegaze/ }).click();
  await expect(page.locator(".chats-item")).toHaveCount(1);
  await page.clock.runFor(8500);
  await expect(page.getByRole("alert")).toContainText("“Shoegaze with drum machines” could not be deleted");
  await expect(page.locator(".chats-item")).toHaveCount(2);
});

test("no chats, and a list that could not be loaded, each say so", async ({ page }) => {
  let failing = true;
  await page.route("**/preferences", (route) => route.fulfill({ json: { savedBands: [] } }));
  await page.route("**/sessions", (route) => failing
    ? route.fulfill({ status: 500, json: { error: { code: "internal_error", message: "down" } } })
    : route.fulfill({ json: { sessions: [] } }));
  await page.goto("/");
  await openChats(page);
  await expect(page.getByRole("alert")).toHaveText("Your chats could not be loaded.");
  failing = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("No chats yet. Your first question in the chat starts one.")).toBeVisible();
});
