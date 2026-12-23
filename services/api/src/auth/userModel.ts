import type { User, PublicUser } from "./userRepository.js";

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function publicUser({ id, email, displayName, createdAt }: User): PublicUser {
  return { id, email, displayName, createdAt };
}

// A repeated opt-out keeps the date of the original objection.
export const SET_EVAL_OPT_OUT = `UPDATE users SET eval_opted_out_at =
  CASE WHEN ? THEN COALESCE(eval_opted_out_at, ?) ELSE NULL END WHERE id = ?`;

export function rowToUser(row: Record<string, unknown>): User {
  return {
    id: row.id as string,
    email: row.email as string,
    displayName: row.display_name as string,
    passwordHash: row.password_hash as string,
    recoveryCodeHash: row.recovery_code_hash as string,
    createdAt: row.created_at as string,
    // Not "?? null": null means "allowed", and a missing column says nothing.
    evalOptedOutAt: row.eval_opted_out_at as string | null | undefined,
    disabledAt: (row.disabled_at as string | null | undefined) ?? null,
  };
}
