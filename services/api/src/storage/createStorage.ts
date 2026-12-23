import Database from "better-sqlite3";
import { createClient } from "@libsql/client";
import { createInMemoryPreferenceRepository } from "../preferences/preferenceMemory.js";
import { createSqlitePreferenceRepository } from "../preferences/sqlitePreferenceRepository.js";
import { POSTGRES_REMOVED_MESSAGE, TURSO_SYNC_ASYNC_MESSAGE } from "../preferences/preferenceRepository.js";
import { createInMemoryUserRepository, createSqliteUserRepository } from "../auth/userRepository.js";
import { createInMemoryInviteRepository, createSqliteInviteRepository } from "../auth/inviteRepository.js";
import { createInMemoryChatSessionRepository, createSqliteChatSessionRepository } from "../sessions/chatSessionRepository.js";
import { createSqliteUserDataStore } from "../privacy/userDataStore.js";
import { createInMemoryFeedbackRepository, createSqliteFeedbackRepository } from "../feedback/feedbackRepository.js";
import {
  createInMemoryEvalRepository,
  createNoOpEvalRepository,
  createSqliteEvalRepository,
  type EvalRepository,
} from "../eval/evalRepository.js";
import { createRetiredEvalRepository } from "../eval/retiredEvalRepository.js";
import { createTursoSyncRepositories } from "../turso/tursoSyncRepositories.js";
import { createTursoRepositories, type StorageRepositories } from "./storageRepositories.js";

export type StorageConfig = {
  /** Chooses the database for every account repository, not only preferences. */
  preferenceStore?: string;
  databasePath?: string;
  tursoDatabaseUrl?: string;
  tursoAuthToken?: string;
  tursoSyncPath?: string;
  /** Live evaluation records and scores searches. */
  evalEnabled?: boolean;
  /** The dashboard reads the records, also those from before evaluation was switched off. */
  evalDashboardEnabled?: boolean;
};

export type StorageOverrides = Partial<StorageRepositories> & { evalRepository?: EvalRepository };

/**
 * Every store the API uses. Account repositories share one backend. Eval
 * telemetry is operator data and never lives on Turso: a local SQLite file
 * (or memory on a memory install) while live evaluation or the dashboard is
 * enabled. Otherwise it records nothing and only purges what an earlier run
 * left in that file. Whether searches are recorded is createApp's decision.
 */
export type Storage = StorageRepositories & {
  evalRepository: EvalRepository;
  close(): Promise<void>;
  /** Aborted by close(), so scheduled work on these stores can end with them. */
  closeSignal: AbortSignal;
};

const DEFAULT_TURSO_SYNC_PATH = "bandsearch-sync.db";

/**
 * DATABASE_PATH as better-sqlite3 opens it, so that every check looks at the
 * file that is then opened. The driver trims names, and depending on
 * SQLITE_USE_URI it reads "file:" names as URIs. Those are refused: file checks
 * would take them literally and examine another file. The Turso driver takes
 * tursoSyncPath as it is, so none of this applies to it.
 */
function resolveDatabasePath(config: StorageConfig): string {
  const databasePath = config.databasePath?.trim() || ":memory:";
  if (/^file:/i.test(databasePath)) {
    throw new Error('DATABASE_PATH must be a plain file path, without a "file:" prefix');
  }
  return databasePath;
}

/**
 * Select defaults once. Overrides replace only the named repository; they never
 * influence the backend of the remaining defaults. Callers supplying custom
 * repositories are responsible for their compatibility with account erasure.
 * Opening a selected backend fails at startup rather than swapping databases.
 */
export function createStorage(
  config: StorageConfig = {},
  overrides: StorageOverrides = {},
): Storage {
  const store = config.preferenceStore ?? "sqlite";
  if (store === "postgres") throw new Error(POSTGRES_REMOVED_MESSAGE);
  if (!["sqlite", "memory", "turso", "turso-sync"].includes(store)) {
    throw new Error(`unsupported PREFERENCE_STORE=${store}`);
  }

  const databasePath = store === "memory" ? ":memory:" : resolveDatabasePath(config);
  let database: Database.Database | undefined;
  let client: ReturnType<typeof createClient> | undefined;
  const sqlite = () => {
    if (!database) {
      database = new Database(databasePath);
      database.pragma("foreign_keys = ON");
    }
    return database;
  };
  // Eval keeps its own connection even when it shares the file with the
  // account repositories: it is operator data with its own settings. Foreign
  // keys are enforced here too, which is better-sqlite3's default.
  let evalDatabase: Database.Database | undefined;
  let tursoRepositories: StorageRepositories | undefined;
  const turso = () => {
    if (!tursoRepositories) {
      client = createClient({ url: config.tursoDatabaseUrl ?? "", authToken: config.tursoAuthToken });
      tursoRepositories = createTursoRepositories(client);
    }
    return tursoRepositories;
  };
  const closing = new AbortController();
  async function close() {
    closing.abort();
    evalDatabase?.close();
    database?.close();
    client?.close();
  }
  const selectEvalRepository = (): EvalRepository => {
    if (overrides.evalRepository) return overrides.evalRepository;
    if (!config.evalEnabled && !config.evalDashboardEnabled) {
      // A memory install touches no file, not even one an earlier setup left.
      return databasePath === ":memory:"
        ? createNoOpEvalRepository()
        : createRetiredEvalRepository({
            databasePath,
            replicaPath: store === "turso-sync" ? config.tursoSyncPath ?? DEFAULT_TURSO_SYNC_PATH : undefined,
            closeSignal: closing.signal,
          });
    }
    if (store === "memory") return createInMemoryEvalRepository();
    evalDatabase = new Database(databasePath);
    return createSqliteEvalRepository({ db: evalDatabase });
  };

  try {
    if (store === "turso-sync" && (
      !overrides.preferenceRepository || !overrides.userRepository || !overrides.inviteRepository
      || !overrides.chatSessionRepository || !overrides.recommendationFeedbackRepository
      || overrides.userDataStore === undefined
    )) {
      throw new Error(TURSO_SYNC_ASYNC_MESSAGE);
    }
    return {
      preferenceRepository: overrides.preferenceRepository ?? (
        store === "turso" ? turso().preferenceRepository
          : store === "memory" ? createInMemoryPreferenceRepository()
            : createSqlitePreferenceRepository({ db: sqlite() })
      ),
      userRepository: overrides.userRepository ?? (
        store === "turso" ? turso().userRepository
          : store === "memory" ? createInMemoryUserRepository()
            : createSqliteUserRepository({ db: sqlite() })
      ),
      inviteRepository: overrides.inviteRepository ?? (
        store === "turso" ? turso().inviteRepository
          : store === "memory" ? createInMemoryInviteRepository()
            : createSqliteInviteRepository({ db: sqlite() })
      ),
      chatSessionRepository: overrides.chatSessionRepository ?? (
        store === "turso" ? turso().chatSessionRepository
          : store === "memory" ? createInMemoryChatSessionRepository()
            : createSqliteChatSessionRepository({ db: sqlite() })
      ),
      recommendationFeedbackRepository: overrides.recommendationFeedbackRepository ?? (
        store === "turso" ? turso().recommendationFeedbackRepository
          : store === "memory" ? createInMemoryFeedbackRepository()
            : createSqliteFeedbackRepository({ db: sqlite() })
      ),
      userDataStore: overrides.userDataStore !== undefined ? overrides.userDataStore : (
        store === "turso" ? turso().userDataStore
          : store === "memory" ? null
            : createSqliteUserDataStore({ db: sqlite() })
      ),
      evalRepository: selectEvalRepository(),
      close,
      closeSignal: closing.signal,
    };
  } catch (error) {
    void close();
    throw error;
  }
}

/** Startup also owns the asynchronous local replica and its sync loop. */
export async function openStorage(config: StorageConfig = {}): Promise<Storage> {
  if (config.preferenceStore !== "turso-sync") return createStorage(config);
  resolveDatabasePath(config); // Refuses a bad path before the replica is opened.
  const { client, ...repositories } = await createTursoSyncRepositories({
    ...config,
    tursoSyncPath: config.tursoSyncPath ?? DEFAULT_TURSO_SYNC_PATH,
  });
  try {
    const storage = createStorage(config, repositories);
    return {
      ...storage,
      async close() {
        await storage.close();
        await client.close();
      },
    };
  } catch (error) {
    await client.close();
    throw error;
  }
}

/**
 * The stores as an operator's CLI sees them. Under turso-sync it talks to the
 * cloud database directly: that is the source of truth, and opening a second
 * replica beside a running server would mean a second sync loop. A memory
 * store has nothing an operator could administer.
 */
export function openAdminStorage(config: StorageConfig = {}): Storage {
  if (config.preferenceStore === "memory") {
    throw new Error("admin commands need a durable database; PREFERENCE_STORE=memory has none");
  }
  return createStorage({
    ...config,
    preferenceStore: config.preferenceStore === "turso-sync" ? "turso" : config.preferenceStore,
    evalEnabled: false,
    evalDashboardEnabled: false,
  });
}
