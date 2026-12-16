#!/usr/bin/env tsx
// Creates a user directly in the database (SQLite or Turso).
// Usage:
//   tsx scripts/create-user.ts --email user@example.com --name "Max" --password "secret"
// For Turso:
//   PREFERENCE_STORE=turso TURSO_DATABASE_URL=... TURSO_AUTH_TOKEN=... tsx scripts/create-user.ts ...

import "dotenv/config";
import { randomBytes } from "node:crypto";
import { createSqliteUserRepository, type UserRepository } from "../src/auth/userRepository.js";
import { createTursoUserRepository } from "../src/auth/tursoUserRepository.js";
import bcrypt from "bcryptjs";

function parseArgs(): { email?: string; name?: string; password?: string } {
  const args = process.argv.slice(2);
  const result: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--email") result.email = args[++i];
    else if (args[i] === "--name") result.name = args[++i];
    else if (args[i] === "--password") result.password = args[++i];
  }
  return result;
}

function generateRecoveryCode(): string {
  const hex = randomBytes(20).toString("hex");
  return (hex.match(/.{1,5}/g) ?? []).join("-");
}

type Account = { email: string; name: string; password: string };

async function createAccount(repo: UserRepository, { email, name, password }: Account) {
  const recoveryCode = generateRecoveryCode();
  const passwordHash = await bcrypt.hash(password, 10);
  const recoveryCodeHash = await bcrypt.hash(recoveryCode, 10);
  const user = await repo.create({ email, displayName: name, passwordHash, recoveryCodeHash });
  return { id: user.id, email: user.email, recoveryCode };
}

async function createUserSqlite(account: Account) {
  const Database = (await import("better-sqlite3")).default;
  const path = await import("node:path");
  const dbPath = process.env.SQLITE_PATH ?? path.join(__dirname, "..", "bandsearch.db");
  const db = new Database(dbPath);
  try {
    return await createAccount(createSqliteUserRepository({ db }), account);
  } finally {
    db.close();
  }
}

async function createUserTurso(account: Account) {
  const { createClient } = await import("@libsql/client");
  const client = createClient({
    url: process.env.TURSO_DATABASE_URL ?? "",
    authToken: process.env.TURSO_AUTH_TOKEN ?? "",
  });
  try {
    return await createAccount(createTursoUserRepository({ client }), account);
  } finally {
    client.close();
  }
}

async function main(): Promise<void> {
  const { email, name, password } = parseArgs();

  if (!email || !name || !password) {
    console.error("Usage: tsx scripts/create-user.ts --email <email> --name <name> --password <password>");
    process.exitCode = 1;
    return;
  }

  const store = process.env.PREFERENCE_STORE ?? "sqlite";
  const createUser = store === "turso" ? createUserTurso : createUserSqlite;

  try {
    const user = await createUser({ email, name, password });
    console.log(`\nUser created successfully!`);
    console.log(`  ID:    ${user.id}`);
    console.log(`  Email: ${user.email}`);
    console.log(`\nRecovery code (save this — it won't be shown again):`);
    console.log(`  ${user.recoveryCode}\n`);
  } catch (err) {
    console.error("Error:", err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

main();
