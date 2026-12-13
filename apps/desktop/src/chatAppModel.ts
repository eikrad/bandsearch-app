import type {
  OpenChatResult,
  RecommendationItem,
  RecommendationMeta,
  RecommendationResponse,
  SavedBand,
  ChatStateMessage,
} from "./domain.js";
import { findSavedBand, type SavedBandTarget } from "./savedBandActions.js";
import {
  validateFeedbackType,
  type AnswerProgress,
  type RecommendationFeedbackSubmission,
} from "../../../shared/schemas/src/contracts.js";

export type { RecommendationItem, RecommendationMeta, SavedBand, ChatStateMessage };

export type RenderableRecommendation = {
  target: SavedBandTarget;
  title: string;
  why: string;
  country: string;
  genres: string[];
  signals: string[];
  connection: string;
  imageUrl: string | null;
  saved: boolean;
  rating: number | null;
  savedBandId: string | null;
  categories: string[];
  note: string;
  noteEdited: boolean;
};

export type ConversationMessage =
  | { id: string; role: "user"; content: string }
  | { id: string; role: "assistant"; content: string; cards: RenderableRecommendation[] };

export type ChatAppModel = ReturnType<typeof createChatAppModel>;

/** The slice of the bootstrapped app this model drives. */
export type ChatAppCollaborator = {
  requestRecommendations(
    query: string,
    mode: string,
    obscurityTarget: string | undefined,
  ): Promise<RecommendationResponse>;
  sendFeedback?(eventId: string, submission: RecommendationFeedbackSubmission): Promise<unknown>;
  getState(): {
    messages?: ChatStateMessage[];
    mode?: string;
    referenceArtistIds?: string[];
    currentSessionId?: string | null;
    showRestoreBar?: boolean;
    restoredFeedback?: { eventId: string; context: Omit<RecommendationFeedbackSubmission, "feedbackType"> } | null;
    savedBands?: SavedBand[];
    pending?: { progress: AnswerProgress | null; reply: string } | null;
  };
  subscribe?(listener: () => void): () => void;
  questionMode?(query?: string): string;
  setMode?(mode: string): void;
  newChat?(): void;
  /** Shows a past chat (#373). */
  openChat?(chatId: string): Promise<OpenChatResult>;
  continueChat?(): void;
  cancelSearch?(): void;
  /** Returns a result to present only when picking up a saved job (ADR 0006). */
  resumeSearch?(): {
    query: string;
    mode: string;
    obscurityTarget?: string;
    result: Promise<RecommendationResponse>;
  } | null;
};

function toRenderableRecommendation(
  item: RecommendationItem,
  savedBands: SavedBand[],
): RenderableRecommendation {
  const target: SavedBandTarget = {
    name: item.artist,
    musicbrainzArtistId: item.musicbrainzArtistId,
    suggestedNote: item.why,
  };
  const savedBand = findSavedBand(target, savedBands);
  return {
    target,
    title: item.artist,
    why: item.why || "",
    country: item.country || "",
    genres: Array.isArray(item.genres) ? item.genres : [],
    signals: Array.isArray(item.sourceSignals) ? item.sourceSignals : [],
    connection: item.connection || "",
    imageUrl: item.imageUrl ?? null,
    saved: savedBand !== undefined,
    rating: savedBand?.rating ?? null,
    savedBandId: savedBand?.id ?? null,
    categories: savedBand?.categories ?? [],
    note: savedBand?.note ?? item.why ?? "",
    noteEdited: savedBand?.noteEdited ?? false,
  };
}

export function createChatAppModel({ app }: { app: ChatAppCollaborator }) {
  let mode = "fresh";
  let obscurityTarget: string | undefined = "underground";
  let generation = 0;
  let loadingState = false;
  let lastQuery = "";
  let lastMeta: RecommendationMeta = {
    modeUsed: "fresh",
    usedPreferenceContext: false,
  };
  // feedbackDismissed tracks user dismissal; cleared on next query so the bar
  // re-appears after each new recommendation batch.
  let feedbackDismissed = false;
  // The batch the feedback bar judges, captured as it was asked: changing the
  // mode or target afterwards must not rewrite what the verdict was about.
  let lastBatch: { eventId: string; context: Omit<RecommendationFeedbackSubmission, "feedbackType"> } | null = null;
  // The last search ended in an error: its Retry stays in view.
  let searchFailed = false;

  async function runSubmitQuery(query: string) {
    const askedMode = app.questionMode?.(query) ?? app.getState().mode ?? mode;
    const askedTarget = obscurityTarget;
    return runSearch(query, askedMode, askedTarget, () => app.requestRecommendations(query, askedMode, askedTarget));
  }

  async function runSearch(
    query: string,
    askedMode: string,
    askedTarget: string | undefined,
    request: () => Promise<RecommendationResponse>,
  ) {
    const started = generation;
    lastQuery = query;
    feedbackDismissed = false;
    searchFailed = false;
    loadingState = true;
    try {
      const response = await request();
      if (started !== generation) return;
      lastMeta = response.meta ?? lastMeta;
      lastBatch = response.meta?.eventId
        ? {
            eventId: response.meta.eventId,
            context: {
              query,
              mode: askedMode,
              obscurityTarget: askedTarget ?? null,
              bandNames: (response.recommendations ?? []).map((item) => item.artist),
            },
          }
        : null;
      return response;
    } catch (error) {
      if (started !== generation || (error as Error).name === "AbortError") {
        return; // silent cancel — loadingState reset by finally
      }
      searchFailed = true;
      throw error;
    } finally {
      if (started === generation) loadingState = false;
    }
  }

  /** What this model knows of the chat on screen goes with it: a late answer from it is ignored. */
  function leaveChat() {
    generation++;
    loadingState = false;
    lastQuery = "";
    lastBatch = null;
    lastMeta = { modeUsed: mode, usedPreferenceContext: false };
    searchFailed = false;
    feedbackDismissed = false;
  }

  return {
    showRestoreBar() { return !!app.getState().showRestoreBar; },
    continueChat() { app.continueChat?.(); },
    newChat() {
      leaveChat();
      mode = "fresh";
      app.newChat?.();
    },
    /**
     * Shows a past chat (#373). The chat on screen stays as it is when the
     * other one cannot be shown; the chat already on screen is not loaded again.
     */
    async openChat(chatId: string): Promise<OpenChatResult> {
      if (app.getState().currentSessionId === chatId) {
        app.continueChat?.();
        return "opened";
      }
      const result = await app.openChat?.(chatId) ?? "missing";
      if (result === "opened") leaveChat();
      return result;
    },
    setMode(next: string) {
      mode = next === "preference-aware" ? "preference-aware" : "fresh";
      app.setMode?.(mode);
    },
    referenceNames() {
      const { savedBands, referenceArtistIds } = app.getState();
      return savedBands?.filter(b => referenceArtistIds?.includes(b.id)).map(b => b.name) ?? [];
    },
    getMode() {
      return app.questionMode?.(searchFailed || loadingState ? lastQuery : undefined) ?? app.getState().mode ?? mode;
    },
    setObscurityTarget(next: string | undefined) {
      obscurityTarget = next;
    },
    getObscurityTarget(): string | undefined {
      return obscurityTarget;
    },
    isLoading() {
      return loadingState;
    },
    /** The last search failed (or was lost): its Retry stays in view. */
    isSearchFailed() {
      return searchFailed;
    },
    /** What the assistant is doing while a message is answered. */
    getProgress(): AnswerProgress | null {
      return app.getState().pending?.progress ?? null;
    },
    /** Calls `listener` when an answer makes progress. Returns an unsubscribe. */
    subscribe(listener: () => void): () => void {
      return app.subscribe?.(listener) ?? (() => {});
    },
    getLastMeta() {
      return lastMeta;
    },
    isShowFeedbackBar() {
      return !!(lastBatch ?? app.getState().restoredFeedback) && !feedbackDismissed;
    },
    dismissFeedbackBar() {
      feedbackDismissed = true;
    },
    async submitQuery(query: string) {
      return runSubmitQuery(query);
    },
    async retryLastSearch() {
      if (!lastQuery || loadingState) return;
      return runSubmitQuery(lastQuery);
    },
    cancelSearch() {
      app.cancelSearch?.();
    },
    /**
     * Back in the app (launch, or the window shown again): a search being
     * followed re-attaches at once; one kept from before is picked up and
     * ends like any search, in its answer or an error with Retry.
     */
    async resumeSearch() {
      const resumed = app.resumeSearch?.();
      if (!resumed) return;
      return runSearch(resumed.query, resumed.mode, resumed.obscurityTarget, () => resumed.result);
    },
    /** Closes the bar and sends the verdict; a refusal reaches the caller. */
    async submitFeedback(feedbackType: string) {
      feedbackDismissed = true;
      const verdict = validateFeedbackType(feedbackType);
      const batch = lastBatch ?? app.getState().restoredFeedback;
      if (!batch || !verdict) return;
      await app.sendFeedback?.(batch.eventId, { feedbackType: verdict, ...batch.context });
    },
    getConversation(): ConversationMessage[] | null {
      const appState = app.getState();
      const messages: ChatStateMessage[] = appState.messages || [];
      const savedBands: SavedBand[] = appState.savedBands || [];
      if (messages.length === 0) return null;

      const conversation: ConversationMessage[] = [];
      for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        if (msg.role === "user") {
          conversation.push({ id: `user-${i}`, role: "user", content: msg.content || "" });
        } else if (msg.role === "assistant") {
          const cards = (Array.isArray(msg.recommendations) ? msg.recommendations : []).map(
            (item) => toRenderableRecommendation(item, savedBands),
          );
          conversation.push({
            id: `assistant-${i}`,
            role: "assistant",
            content: typeof msg.content === "string" ? msg.content : "",
            cards,
          });
        }
      }
      // The reply is shown while it is written; its cards come with the answer.
      if (appState.pending?.reply) {
        conversation.push({ id: `assistant-${messages.length}`, role: "assistant", content: appState.pending.reply, cards: [] });
      }
      return conversation.length > 0 ? conversation : null;
    },
  };
}
