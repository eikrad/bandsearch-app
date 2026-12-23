// server.ts lives at services/api/src/ — workspace root is three levels up.
import { config as dotenvConfig } from "dotenv";
import { resolve } from "node:path";

dotenvConfig({ path: resolve(__dirname, "../../../.env") });

import { createApp } from "./app.js";
import { validateRuntimeEnv } from "./config/env.js";
import { splitPreferenceRepository } from "./preferences/preferenceRepository.js";
import { openStorage } from "./storage/createStorage.js";
import { createRecommendationPipeline } from "./recommendationPipeline.js";
import { openExtractFile } from "./integrations/musicbrainzExtract.js";

async function start() {
  const runtimeConfig = validateRuntimeEnv();
  for (const warning of runtimeConfig.llm.warnings) {
    console.warn(JSON.stringify({ level: "warn", component: "llm_config", message: warning }));
  }

  for (const warning of runtimeConfig.promptWarnings) {
    console.warn(JSON.stringify({ level: "warn", component: "llm_prompts", message: warning }));
  }

  for (const warning of runtimeConfig.evalWarnings) {
    console.warn(JSON.stringify({ level: "warn", component: "eval_config", message: warning }));
  }

  const storage = await openStorage(runtimeConfig);

  // Configured but missing is an error: falling back to the web service would
  // hide a broken deploy behind slow searches.
  const musicBrainzExtract = runtimeConfig.musicBrainzExtractPath
    ? openExtractFile(runtimeConfig.musicBrainzExtractPath)
    : undefined;
  console.log(JSON.stringify({
    level: "info",
    message: musicBrainzExtract ? "MusicBrainz extract opened" : "MusicBrainz extract not configured; web service only",
    ...(musicBrainzExtract ? { path: runtimeConfig.musicBrainzExtractPath, ...musicBrainzExtract.meta() } : {}),
  }));

  const recommendationPipeline = createRecommendationPipeline({
    runtimeConfig,
    // The pipeline only reads saved bands to build prompt context; it has no
    // business with groups, so it is handed the band half explicitly.
    preferenceRepository: splitPreferenceRepository(storage.preferenceRepository).bands,
    musicBrainzExtract,
  });

  await Promise.race([
    recommendationPipeline.whenReady(),
    new Promise((resolve) => setTimeout(resolve, runtimeConfig.pipelineReadyTimeoutMs)),
  ]);

  const app = createApp({
    runtimeConfig,
    storage,
    recommendationPipeline,
    musicBrainzExtract,
  });
  app.listen(runtimeConfig.port, (error?: Error) => {
    // Express reports a failed listen here. Staying alive without the port
    // would leave another process answering in our place.
    if (error) {
      console.error(JSON.stringify({ level: "error", message: "server failed to listen", error: error.message }));
      process.exit(1);
    }
    console.log(JSON.stringify({ level: "info", message: "Bandsearch API listening", port: runtimeConfig.port }));
  });
}

start().catch((e: unknown) => {
  const message = e instanceof Error ? e.message : String(e);
  console.error(JSON.stringify({ level: "error", message: "server failed to start", error: message }));
  process.exit(1);
});
