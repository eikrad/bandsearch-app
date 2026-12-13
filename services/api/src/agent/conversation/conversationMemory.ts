import { mayBeSameArtist, type ArtistRef } from "../../../../../shared/schemas/src/artistIdentity.js";
import { CONVERSATION_MEMORY_HOURS, validateRecommendation } from "../../../../../shared/schemas/src/contracts.js";
import { createTtlCache } from "../../integrations/ttlCache.js";
import type { VerifiedCandidate } from "../research/candidateVerifier.js";
import type { PipelineDiagnostics } from "../research/researchGraph.js";

/** The answers the router and the answer writer are shown; `seen` keeps every band. */
export const MAX_REMEMBERED_ANSWERS = 20;

/** Reads every card answer in display order. An unreadable batch has no reliable card positions. */
export function shownFromStoredMessages(messages: Record<string, unknown>[]): VerifiedCandidate[][] {
  const shown: VerifiedCandidate[][] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const row = messages[i]!;
    if (row.role !== "assistant" || typeof row.batch_json !== "string") continue;
    let batch: unknown;
    try {
      batch = JSON.parse(row.batch_json);
    } catch {
      continue;
    }
    if (!batch || typeof batch !== "object" || !("recommendations" in batch)) continue;
    const cards = batch.recommendations;
    if (!Array.isArray(cards) || !cards.length) continue;
    // Older cards can lack search-owned evidence fields.
    const recommendations: unknown[] = cards.map(card => ({ evidenceUrls: [], listenerCount: null, ...card }));
    if (!recommendations.every(validateRecommendation)) continue;
    shown.push(recommendations.map(card => ({
      name: card.artist, mbid: card.musicbrainzArtistId ?? undefined, verified: Boolean(card.musicbrainzArtistId),
      evidenceUrls: card.evidenceUrls, evidenceSnippets: [], sourceQueries: [], listenerCount: card.listenerCount,
    })));
  }
  return shown.reverse();
}

/** What a conversation has found and shown so far. */
export type Conversation = {
  /** Every candidate of the latest search, with its evidence. */
  candidates: VerifiedCandidate[];
  /** The bands of each of the latest MAX_REMEMBERED_ANSWERS answers, oldest first: what the prompts see. */
  shown: VerifiedCandidate[][];
  /** Every band the conversation has shown, however long ago: the search never shows them again. */
  seen: ArtistRef[];
  /** The target the latest search looked for. */
  obscurityTarget: string | undefined;
  diagnostics: PipelineDiagnostics | null;
};

export type ConversationMemory = {
  get(key: string): Conversation | undefined;
  set(key: string, conversation: Conversation): void;
  forgetChat(userId: string | undefined, chatId: string): void;
  /** Drops everything remembered for a user, when their account is deleted. */
  forgetUser(userId: string): void;
};

/**
 * Remembers a search pool and its shown answers for CONVERSATION_MEMORY_HOURS.
 * When a saved chat resumes after expiry or restart, its cards can restore the
 * shown answers. Only a new search can supply another pool of unseen bands.
 */
export function createConversationMemory(): ConversationMemory {
  const cache = createTtlCache<Conversation>({ ttlMs: CONVERSATION_MEMORY_HOURS * 60 * 60 * 1000, maxEntries: 300 });
  return {
    get: cache.get,
    set: cache.set,
    forgetChat(userId, chatId) {
      const key = conversationKey(userId, chatId);
      cache.deleteWhere(candidate => candidate === key);
    },
    forgetUser(userId) {
      cache.deleteWhere((key) => (JSON.parse(key) as [string | null, string])[0] === userId);
    },
  };
}

/** Bands known to one user's conversation only: the user comes from authentication, never from the request body. */
export function conversationKey(userId: string | undefined, conversationId: string | undefined): string | null {
  return conversationId ? JSON.stringify([userId ?? null, conversationId]) : null;
}

export const bandName = (c: VerifiedCandidate) => c.canonicalName || c.name;

/** The identity of a shown band, all `seen` keeps of it. */
export function artistRef({ name, canonicalName, mbid }: VerifiedCandidate): ArtistRef {
  return { name, canonicalName, mbid };
}

/** Shown already, under this or any other spelling: the search treats a possible match as the same band. */
export function isShown(candidate: VerifiedCandidate, conversation: Conversation): boolean {
  return conversation.seen.some((band) => mayBeSameArtist(band, candidate));
}
