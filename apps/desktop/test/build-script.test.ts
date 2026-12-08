import test from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();

test("build script produces dist/bundle.js and dist/index.html", () => {
  execSync("npx tsx scripts/build.ts", { cwd: root, stdio: "pipe" });

  assert.ok(
    fs.existsSync(path.join(root, "dist/bundle.js")),
    "dist/bundle.js must exist after build",
  );
  assert.ok(
    fs.existsSync(path.join(root, "dist/index.html")),
    "dist/index.html must exist after build",
  );
});

test("the build ships the app icon as the page's favicon", () => {
  execSync("npx tsx scripts/build.ts", { cwd: root, stdio: "pipe" });

  const html = fs.readFileSync(path.join(root, "dist/index.html"), "utf8");
  assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="\.\/favicon\.svg"/);
  const favicon = path.join(root, "dist/favicon.svg");
  assert.ok(fs.existsSync(favicon), "dist/favicon.svg must exist after build");
  assert.equal(
    fs.readFileSync(favicon, "utf8"),
    fs.readFileSync(path.join(root, "src-tauri/icons/icon.svg"), "utf8"),
    "the favicon is the same drawing as the app icon source",
  );
});
