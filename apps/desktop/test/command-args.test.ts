// Tauri deserialises a command's arguments by the Rust parameter names, in
// camelCase: `fn save_llm_api_key(req: SaveLlmApiKeyRequest)` wants
// `{ req: { apiKey } }`. A flat `{ apiKey }` fails at runtime with "missing
// required key req" (#386), and nothing else notices: CI does not build the
// Rust crate, and the settings tests used a fake invoke that accepted anything.
// So this reads the shape from the Rust sources (src/*.rs) and checks what the
// settings controller actually sends against it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createDesktopSettingsController } from "../src/desktopSettings.js";

const rustSrc = path.resolve(path.dirname(process.argv[1]), "..", "src-tauri", "src");
// The commands live in lib.rs (shared) and desktop.rs (desktop-only); the request
// structs sit next to them. Reading every source keeps the test indifferent to which.
const mainRs = fs
  .readdirSync(rustSrc)
  .filter((file) => file.endsWith(".rs"))
  .sort()
  .map((file) => fs.readFileSync(path.join(rustSrc, file), "utf8"))
  .join("\n");

function camel(snake: string): string {
  return snake.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

/** Field names of a `#[serde(rename_all = "camelCase")]` request struct, as JSON keys. */
function structKeys(name: string): string[] {
  const body = mainRs.match(new RegExp(`#\\[serde\\(rename_all = "camelCase"\\)\\]\\s*(?:pub(?:\\(crate\\))? )?struct ${name} \\{([^}]*)\\}`));
  assert.ok(body, `src/*.rs must define ${name} with rename_all = "camelCase"`);
  return [...body[1].matchAll(/(\w+)\s*:/g)].map((m) => camel(m[1])).sort();
}

/**
 * The argument object Tauri expects for a command: one key per parameter the
 * frontend supplies (State and AppHandle are injected), each holding the keys
 * of its request struct.
 */
function expectedArgs(command: string): Record<string, string[]> {
  const signature = mainRs.match(new RegExp(`#\\[tauri::command\\]\\s*(?:pub(?:\\(crate\\))? )?(?:async )?fn ${command}\\(([^)]*)\\)`));
  assert.ok(signature, `src/*.rs must define the command ${command}`);
  const shape: Record<string, string[]> = {};
  for (const [, param, type] of signature[1].matchAll(/(\w+)\s*:\s*([\w:]+)/g)) {
    if (type === "State" || type === "AppHandle" || type.startsWith("tauri::")) continue;
    shape[camel(param)] = structKeys(type);
  }
  return shape;
}

function shapeOf(args: Record<string, unknown> | undefined): Record<string, string[]> {
  const shape: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(args ?? {})) {
    assert.ok(value && typeof value === "object", `argument ${key} must be an object`);
    shape[key] = Object.keys(value).sort();
  }
  return shape;
}

async function sentArgs(
  command: string,
  act: (ctrl: ReturnType<typeof createDesktopSettingsController>) => Promise<void>,
): Promise<Record<string, unknown> | undefined> {
  const calls: { cmd: string; args?: Record<string, unknown> }[] = [];
  const ctrl = createDesktopSettingsController({
    invokeTauri: async (cmd, args) => {
      calls.push({ cmd, args });
      return {};
    },
    probeTursoConnection: async () => ({ ok: true }),
  });
  await act(ctrl);
  const call = calls.find((c) => c.cmd === command);
  assert.ok(call, `the controller must invoke ${command}`);
  return call.args;
}

const saves: [string, (ctrl: ReturnType<typeof createDesktopSettingsController>) => Promise<void>][] = [
  ["save_llm_api_key", (ctrl) => ctrl.saveLlmApiKey("scw-key")],
  ["save_brave_api_key", (ctrl) => ctrl.saveBraveApiKey("brave-key")],
  ["save_turso_config", (ctrl) => ctrl.saveTursoConfig("libsql://db.example", "token")],
  ["save_api_endpoint_url", (ctrl) => ctrl.saveApiEndpointUrl("https://api.example")],
];

for (const [command, act] of saves) {
  test(`${command} is sent the argument shape its Rust signature takes`, async () => {
    assert.deepEqual(shapeOf(await sentArgs(command, act)), expectedArgs(command));
  });
}

test("the values reach the request struct's fields", async () => {
  assert.deepEqual(await sentArgs("save_llm_api_key", (ctrl) => ctrl.saveLlmApiKey("  scw-key ")), {
    req: { apiKey: "scw-key" },
  });
  assert.deepEqual(
    await sentArgs("save_turso_config", (ctrl) => ctrl.saveTursoConfig("libsql://db.example", "token")),
    { req: { databaseUrl: "libsql://db.example", authToken: "token" } },
  );
});
