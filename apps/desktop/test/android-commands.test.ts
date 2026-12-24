// Android has no menu, updater or local API, so its shell registers two commands
// and Tauri rejects every other one. The names are written out here on purpose:
// derived from the Rust list, this test would agree with any mistake in it.
import test from "node:test";
import assert from "node:assert/strict";
import { createDesktopSettingsController } from "../src/desktopSettings.js";

const ANDROID_COMMANDS = ["llm_config_status", "save_api_endpoint_url"];

/** What the Android shell answers on a fresh install. */
const androidStatus = {
  apiBaseUrl: "https://bandsearch-api.onrender.com",
  defaultApiEndpointUrl: "https://bandsearch-api.onrender.com",
  apiEndpointUrl: "",
  usesLocalApi: false,
  localApiAvailable: false,
  localApiStartFailed: false,
  onboardingComplete: false,
  hasStoredKey: false,
  hasBraveKey: false,
  hasTursoConfig: false,
};

test("on Android the app calls no command that only the desktop shell has", async () => {
  const calls: string[] = [];
  const settings = createDesktopSettingsController({
    invokeTauri: async (command) => {
      calls.push(command);
      return androidStatus;
    },
    probeTursoConnection: async () => ({ ok: true }),
  });

  await settings.getBootstrapGate();
  await settings.getSettingsViewProps();
  await settings.completeOnboarding();
  await settings.saveLlmApiKey("key");
  await settings.saveBraveApiKey("key");
  await settings.saveTursoConfig("libsql://db.example", "token");
  await settings.clearTursoConfig();
  await settings.saveApiEndpointUrl("https://api.example");

  assert.deepEqual([...new Set(calls)].sort(), ANDROID_COMMANDS);
});
