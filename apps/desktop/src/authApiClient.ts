export type AuthUser = { id: string; email: string; displayName: string; createdAt: string };

/**
 * What `/auth/status` told us — or that it told us nothing.
 *
 * A union rather than a flag, because "unreachable" and "auth is disabled" are
 * not two values of one property: only a 2xx answer says anything about auth at
 * all. Modelling them separately makes the contradictory state unrepresentable
 * and forces every caller to handle the third case, which is what went wrong
 * before: an unreachable API collapsed into `{ enabled: false }`, and the
 * startup gate read that as "no auth needed" and waved the user through.
 */
export type AuthStatus =
  | { reachable: true; enabled: boolean; userCount: number; inviteRequired: boolean }
  | { reachable: false; reason: AuthStatusUnreachableReason };

/** `http_<status>` for an answer we cannot use, `network_error` for no answer. */
export type AuthStatusUnreachableReason = `http_${number}` | "network_error";

export type RegisterResult =
  | { ok: true; user: AuthUser; token: string; recoveryCode: string }
  | { ok: false; error: string };

export type LoginResult =
  | { ok: true; user: AuthUser; token: string }
  | { ok: false; error: string };

export type ResetPasswordResult =
  | { ok: true; newRecoveryCode: string }
  | { ok: false; error: string };

export type ExportAccountDataResult =
  | { ok: true; bundle: Record<string, unknown> }
  | { ok: false; error: string };

export type DeleteAccountResult =
  | { ok: true; erased: Record<string, number> }
  | { ok: false; error: string };

export type EvalTelemetryClient = {
  load(): Promise<boolean>;
  save(allowed: boolean): Promise<boolean>;
};

export type AuthApiClient = {
  evalTelemetry: EvalTelemetryClient;
  getAuthStatus(): Promise<AuthStatus>;
  register(input: { email: string; displayName: string; password: string; inviteCode?: string }): Promise<RegisterResult>;
  login(input: { email: string; password: string }): Promise<LoginResult>;
  resetPassword(input: { email: string; recoveryCode: string; newPassword: string }): Promise<ResetPasswordResult>;
  exportAccountData(): Promise<ExportAccountDataResult>;
  deleteAccount(input: { password: string }): Promise<DeleteAccountResult>;
};

type ApiErrorBody = { message?: string };

export function createAuthApiClient({
  apiBaseUrl,
  fetchImpl = fetch,
  getToken = null,
}: {
  apiBaseUrl: string;
  fetchImpl?: typeof fetch;
  /** Supplies the bearer token for the routes that identify the caller. */
  getToken?: (() => string | null) | null;
}): AuthApiClient {
  const base = apiBaseUrl.endsWith("/") ? apiBaseUrl.slice(0, -1) : apiBaseUrl;

  function accountHeaders(): Record<string, string> {
    const token = getToken?.();
    return token ? { authorization: `Bearer ${token}` } : {};
  }

  async function post(path: string, body: Record<string, string>) {
    const headers = { "content-type": "application/json", ...(path.startsWith("/account/") ? accountHeaders() : {}) };
    const res = await fetchImpl(`${base}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    const data = (await res.json()) as Record<string, unknown>;
    return { ok: res.ok, data };
  }

  function extractError(data: Record<string, unknown>, fallback: string): string {
    const err = data.error as ApiErrorBody | undefined;
    return err?.message ?? fallback;
  }

  let pendingSave: Promise<unknown> = Promise.resolve();

  async function evalTelemetry(allowed?: boolean): Promise<boolean> {
    const response = await fetchImpl(`${base}/account/eval-telemetry`, allowed === undefined
      ? { method: "GET", headers: accountHeaders() }
      : {
          method: "PUT",
          headers: { ...accountHeaders(), "content-type": "application/json" },
          body: JSON.stringify({ allowed }),
        });
    if (!response.ok) throw new Error("eval_telemetry_unavailable");
    const data = await response.json() as { allowed?: unknown };
    if (typeof data?.allowed !== "boolean") throw new Error("invalid_eval_telemetry_response");
    return data.allowed;
  }

  return {
    evalTelemetry: {
      // Settings may be reopened while a save is still on its way.
      load: () => pendingSave.then(() => evalTelemetry()),
      save(allowed) {
        const saved = evalTelemetry(allowed);
        pendingSave = saved.catch(() => {});
        return saved;
      },
    },

    async getAuthStatus(): Promise<AuthStatus> {
      try {
        const res = await fetchImpl(`${base}/auth/status`, { method: "GET", signal: AbortSignal.timeout(15_000) });
        // Render serves 502/503 while a spun-down instance wakes, so a non-2xx
        // is "ask again", never an answer about auth.
        if (!res.ok) return { reachable: false, reason: `http_${res.status}` };
        const data = (await res.json()) as { enabled?: unknown; userCount?: unknown; inviteRequired?: unknown };
        if (typeof data?.enabled !== "boolean") return { reachable: false, reason: "network_error" };
        return {
          reachable: true,
          enabled: data.enabled,
          userCount: Number(data.userCount) || 0,
          // Absent on an API from before closed beta: nothing to ask for.
          inviteRequired: data.inviteRequired === true,
        };
      } catch {
        return { reachable: false, reason: "network_error" };
      }
    },

    async register({ email, displayName, password, inviteCode }): Promise<RegisterResult> {
      const { ok, data } = await post("/auth/register", {
        email,
        displayName,
        password,
        ...(inviteCode ? { inviteCode } : {}),
      });
      if (!ok) return { ok: false, error: extractError(data, "registration failed") };
      return { ok: true, user: data.user as AuthUser, token: data.token as string, recoveryCode: data.recoveryCode as string };
    },

    async login({ email, password }): Promise<LoginResult> {
      const { ok, data } = await post("/auth/login", { email, password });
      if (!ok) return { ok: false, error: extractError(data, "login failed") };
      return { ok: true, user: data.user as AuthUser, token: data.token as string };
    },

    async resetPassword({ email, recoveryCode, newPassword }): Promise<ResetPasswordResult> {
      const { ok, data } = await post("/auth/reset-password", { email, recoveryCode, newPassword });
      if (!ok) return { ok: false, error: extractError(data, "reset failed") };
      return { ok: true, newRecoveryCode: data.newRecoveryCode as string };
    },

    async exportAccountData(): Promise<ExportAccountDataResult> {
      try {
        const res = await fetchImpl(`${base}/account/export`, { method: "GET", headers: accountHeaders() });
        const data = (await res.json()) as Record<string, unknown>;
        // A failed export must not be handed to the download path: the user
        // would get a file named like their data containing an error body.
        if (!res.ok) return { ok: false, error: extractError(data, "export failed") };
        return { ok: true, bundle: data };
      } catch {
        return { ok: false, error: "could not reach the server" };
      }
    },

    async deleteAccount({ password }): Promise<DeleteAccountResult> {
      const { ok, data } = await post("/account/delete", { password });
      if (!ok) return { ok: false, error: extractError(data, "account deletion failed") };
      return { ok: true, erased: (data.erased as Record<string, number>) ?? {} };
    },
  };
}
