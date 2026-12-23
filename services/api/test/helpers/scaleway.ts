import { createServer, type ServerResponse } from "node:http";
import type { TestContext } from "node:test";
import { resolveLlmConfig, type LlmConfig } from "../../src/config/models.js";

/** What the judge's model answers, as Scaleway's Chat Completions API wraps it. */
export function answer(response: ServerResponse, content: string) {
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify({
    id: "c", object: "chat.completion", created: 0, model: "judge",
    choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }],
  }));
}

/**
 * Scaleway on a local port, so tests see what really leaves the process: each
 * request's body, and whether the client hung up before it was answered.
 */
export async function startScaleway(t: TestContext, respond: (response: ServerResponse) => void) {
  const requests: { body: string; hungUp: Promise<void> }[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += String(chunk); });
    request.on("end", () => {
      requests.push({
        body,
        hungUp: new Promise((resolve) => response.on("close", () => { if (!response.writableFinished) resolve(); })),
      });
      respond(response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;
  const llm: LlmConfig = resolveLlmConfig({ SCW_SECRET_KEY: "scw", SCW_BASE_URL: baseUrl });
  return { baseUrl, llm, requests };
}
