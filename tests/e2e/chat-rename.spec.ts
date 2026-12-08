import { expect, test, type Page } from "@playwright/test";
import { AUTH_TOKEN_STORAGE_KEY, E2E_API_BASE_URL } from "./constants.js";

/**
 * Renaming a chat (#374) from its row on the Chats screen, at phone width.
 * Most tests answer the chat endpoints here, so the list is the same on every
 * run; the last one renames a chat on the real API and reads it back.
 */

test.setTimeout(30_000);

type Chat = { id: string; title: string; updatedAt: string };

const initial: Chat[] = [
  { id: "chat-new", title: "Shoegaze with drum machines", updatedAt: "2026-12-08T10:00:00Z" },
  { id: "chat-old", title: "Sparse slowcore", updatedAt: "2026-12-01T09:30:00Z" },
];

async function serveChats(page: Page, { rename = "ok" }: { rename?: "ok" | "fail" | "offline" | "gone" } = {}) {
  const chats = initial.map((chat) => ({ ...chat }));
  const renames: Array<{ id: string; title: unknown }> = [];
  await page.route("**/preferences", (route) => route.fulfill({ json: { savedBands: [] } }));
  await page.route("**/sessions", (route) => route.fulfill({ json: { sessions: chats } }));
  await page.route("**/sessions/*", (route) => {
    const id = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    const chat = chats.find((c) => c.id === id);
    if (route.request().method() === "PATCH") {
      const { title } = route.request().postDataJSON() as { title: unknown };
      renames.push({ id, title });
      if (rename === "offline") return route.abort("internetdisconnected");
      if (rename === "fail") return route.fulfill({ status: 500, json: { error: { code: "internal_error", message: "down" } } });
      if (rename === "gone" || !chat) {
        chats.splice(chats.findIndex((c) => c.id === id), 1);
        return route.fulfill({ status: 404, json: { error: { code: "not_found", message: "session not found" } } });
      }
      chat.title = String(title).trim();
      return route.fulfill({ json: { session: chat } });
    }
    if (!chat) return route.fulfill({ status: 404, json: { error: { code: "not_found", message: "session not found" } } });
    return route.fulfill({ json: { session: chat, messages: [{ id: `${id}-q`, role: "user", content: chat.title, createdAt: "" }] } });
  });
  return { renames };
}

async function openChats(page: Page) {
  await page.getByRole("button", { name: "Chats", exact: true }).click();
  await expect(page).toHaveURL(/#\/chats$/);
  await expect(page.locator(".chats-item")).toHaveCount(2);
}

test("at 360 px a chat is renamed on its row, keeps its place, and every control is at least 44 px", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const { renames } = await serveChats(page);
  await page.goto("/");
  await openChats(page);

  for (const control of await page.locator(".chats-item button").all()) {
    const box = await control.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
  }

  await page.getByRole("button", { name: "Rename the chat “Sparse slowcore”" }).click();
  const input = page.getByRole("textbox", { name: "Name of the chat" });
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Sparse slowcore");
  for (const control of [input, page.getByRole("button", { name: "Save" }), page.getByRole("button", { name: "Cancel" })]) {
    const box = await control.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

  await input.fill("Rainy Sunday");
  await input.press("Enter");
  const titles = page.locator(".chats-title");
  await expect(titles).toHaveText(["Shoegaze with drum machines", "Rainy Sunday"]);
  expect(renames).toEqual([{ id: "chat-old", title: "Rainy Sunday" }]);
  await expect(page.getByRole("button", { name: "Rename the chat “Rainy Sunday”" })).toBeFocused();
  await expect(page).toHaveURL(/#\/chats$/);
});

test("Escape and Cancel leave the name as it was and ask the server nothing", async ({ page }) => {
  const { renames } = await serveChats(page);
  await page.goto("/");
  await openChats(page);
  await page.getByRole("button", { name: "Rename the chat “Sparse slowcore”" }).click();
  await page.getByRole("textbox", { name: "Name of the chat" }).fill("Something else");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("textbox", { name: "Name of the chat" })).toHaveCount(0);
  await page.getByRole("button", { name: "Rename the chat “Sparse slowcore”" }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator(".chats-title")).toHaveText(["Shoegaze with drum machines", "Sparse slowcore"]);
  expect(renames).toEqual([]);
});

test("60 characters fit, counted as characters, and a 61st or an empty name cannot be saved", async ({ page }) => {
  const { renames } = await serveChats(page);
  await page.goto("/");
  await openChats(page);
  await page.getByRole("button", { name: "Rename the chat “Sparse slowcore”" }).click();
  const input = page.getByRole("textbox", { name: "Name of the chat" });
  const save = page.getByRole("button", { name: "Save" });

  await input.fill("🎸".repeat(61));
  await expect(page.getByText("A name can have at most 60 characters. This one has 61.")).toBeVisible();
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(save).toBeDisabled();
  await input.fill("   ");
  await expect(page.getByText("Give the chat a name.")).toBeVisible();
  await expect(save).toBeDisabled();
  await input.press("Enter");
  expect(renames).toEqual([]);

  await input.fill("🎸".repeat(60));
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.locator(".chats-title").nth(1)).toHaveText("🎸".repeat(60));
});

for (const failure of ["fail", "offline"] as const) {
  test(`a rename that ${failure === "fail" ? "the server refuses" : "cannot reach the server"} says so and keeps the typed name to try again`, async ({ page }) => {
    await serveChats(page, { rename: failure });
    await page.goto("/");
    await openChats(page);
    await page.getByRole("button", { name: "Rename the chat “Sparse slowcore”" }).click();
    const input = page.getByRole("textbox", { name: "Name of the chat" });
    await input.fill("Rainy Sunday");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("alert")).toContainText("Could not rename the chat. Check your connection and try again.");
    await expect(input).toHaveValue("Rainy Sunday");
    await expect(page.getByRole("button", { name: "Save" })).toBeEnabled();
    await expect(page.locator(".chats-title")).toHaveText(["Shoegaze with drum machines"]);
  });
}

test("renaming a chat deleted on another device says it is gone and refreshes the list", async ({ page }) => {
  await serveChats(page, { rename: "gone" });
  await page.goto("/");
  await openChats(page);
  await page.getByRole("button", { name: "Rename the chat “Sparse slowcore”" }).click();
  await page.getByRole("textbox", { name: "Name of the chat" }).fill("Rainy Sunday");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("alert")).toContainText("This chat no longer exists.");
  await expect(page.locator(".chats-title")).toHaveText(["Shoegaze with drum machines"]);
});

test("moving the form to another chat puts the keyboard in that chat's name", async ({ page }) => {
  await serveChats(page);
  await page.goto("/");
  await openChats(page);

  await page.getByRole("button", { name: "Rename the chat “Shoegaze with drum machines”" }).click();
  await page.getByRole("button", { name: "Rename the chat “Sparse slowcore”" }).click();

  const input = page.getByRole("textbox", { name: "Name of the chat" });
  await expect(input).toHaveValue("Sparse slowcore");
  await expect(input).toBeFocused();
});

test("an Escape that only ends an input method's composition keeps the form open", async ({ page }) => {
  await serveChats(page);
  await page.goto("/");
  await openChats(page);

  await page.getByRole("button", { name: "Rename the chat “Sparse slowcore”" }).click();
  const input = page.getByRole("textbox", { name: "Name of the chat" });
  await input.dispatchEvent("keydown", { key: "Escape", isComposing: true });

  await expect(input).toBeVisible();
});

test("leaving the Chats screen closes the rename form", async ({ page }) => {
  await serveChats(page);
  await page.goto("/");
  await openChats(page);

  await page.getByRole("button", { name: "Rename the chat “Sparse slowcore”" }).click();
  await page.getByRole("button", { name: "Back to the chat" }).click();
  await openChats(page);

  await expect(page.getByRole("textbox", { name: "Name of the chat" })).toHaveCount(0);
});

test("the name is kept on the server, so it is there after a reload and on any device", async ({ page }) => {
  await page.goto("/");
  const token = await page.evaluate((key) => localStorage.getItem(key), AUTH_TOKEN_STORAGE_KEY);
  const headers = { authorization: `Bearer ${token}` };
  const question = `Rename me ${Date.now()}`;
  const created = await page.request.post(`${E2E_API_BASE_URL}/sessions`, { headers, data: {} });
  const id = (await created.json()).session.id as string;
  try {
    await page.request.post(`${E2E_API_BASE_URL}/sessions/${id}/messages`, { headers, data: { role: "user", content: question } });
    await page.reload();
    await page.getByRole("button", { name: "Chats", exact: true }).click();
    await page.getByRole("button", { name: `Rename the chat “${question}”` }).click();
    const name = `Kept ${Date.now()}`;
    await page.getByRole("textbox", { name: "Name of the chat" }).fill(name);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.locator(".chats-title", { hasText: name })).toHaveCount(1);

    const listed = await (await page.request.get(`${E2E_API_BASE_URL}/sessions`, { headers })).json() as { sessions: Chat[] };
    expect(listed.sessions.find((chat) => chat.id === id)?.title).toBe(name);
    // A fresh start on the Chats screen reads the list from the server again.
    await page.reload();
    await expect(page).toHaveURL(/#\/chats$/);
    await expect(page.locator(".chats-title", { hasText: name })).toHaveCount(1);
  } finally {
    await page.request.delete(`${E2E_API_BASE_URL}/sessions/${id}`, { headers });
  }
});
