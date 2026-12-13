import { type AnswerProgress, type RecommendationFeedbackSubmission } from "../../../shared/schemas/src/contracts.js";
import type { OpenChatResult, RecommendationResponse, SavedBand } from "./domain.js";
import { getChatSessionId } from "./chatSessionStore.js";
import type { ChatMessage, FollowedSearch } from "./chatClient.js";
import {
  BandsearchHttpError,
  createChatClient,
  createInitialChatState,
  applyAssistantMessage,
  buildLocalAssistantFallback,
} from "./chatClient.js";
import { createSavedBandActions } from "./savedBandActions.js";
import { createPendingSearchStore, keptAtLaunch, keptForChat, type PendingSearchStore, type PendingSearch } from "./pendingSearchStore.js";
import { createChatDeletions, CHAT_DELETION_UNDO_MS } from "./chatDeletions.js";
import type { AnswerEvent } from "../../../shared/schemas/src/contracts.js";

type DesktopAppState = {
  messages: ChatMessage[];
  showRestoreBar: boolean;
  restoredFeedback: { eventId: string; context: Omit<RecommendationFeedbackSubmission, "feedbackType"> } | null;
  savedBands: SavedBand[];
  mode: string;
  referenceArtistIds?: string[];
  selectedArtistIds: string[];
  currentSessionId: string | null;
  /** The answer being made; null when there is none. */
  pending: PendingAnswer | null;
};

/** What is known of an answer before it is complete. */
export type PendingAnswer = { progress: AnswerProgress | null; reply: string };

function newConversationId(): string {
  // randomUUID exists only in secure contexts; this id needs to be unlikely to repeat, not secret.
  return globalThis.crypto?.randomUUID?.() ?? `chat-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export type BootstrapDesktopAppOptions = {
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  getToken?: (() => string | null) | null;
  onSessionResolved?: ((sessionId: string) => void) | null;
  /** Where the searches being waited for are kept across restarts, one per chat; local storage by default. */
  pendingSearch?: PendingSearchStore;
  /** How long a deleted chat can be brought back; tests shorten it. */
  chatDeletionUndoMs?: number;
  /** Waits between attempts to re-attach to a search; tests pass one that does not wait. */
  sleep?: (ms: number) => Promise<void>;
};

/** The search being waited for: its job once started, how to stop it, and its connection. */
type CurrentSearch = { jobId: string | null; controller: AbortController; follow: FollowedSearch | null };

export function bootstrapDesktopApp({
  apiBaseUrl = "http://localhost:3001",
  fetchImpl,
  getToken = null,
  onSessionResolved = null,
  pendingSearch = createPendingSearchStore(),
  sleep,
  chatDeletionUndoMs = CHAT_DELETION_UNDO_MS,
}: BootstrapDesktopAppOptions = {}) {
  const chatClient = createChatClient({ apiBaseUrl, fetchImpl: fetchImpl ?? fetch, getToken, sleep });
  let state: DesktopAppState = {
    ...createInitialChatState(),
    showRestoreBar: false, restoredFeedback: null,
    savedBands: [],
    mode: "fresh", selectedArtistIds: [],
    currentSessionId: null,
    pending: null,
  };
  const listeners = new Set<() => void>();
  function setPending(pending: PendingAnswer | null) {
    state = { ...state, pending };
    for (const listener of listeners) listener();
  }

  let pendingSelectedArtistIds: string[] = [];
  let currentSearch: CurrentSearch | null = null;
  let revision = 0;
  let turnOverride: string[] = [];
  // Keep the draft with outgoing questions until a job confirms the chat exists.
  // A failed POST can leave a local chat id without a corresponding server row.
  let initialReferences: string[] | undefined;
  let accountRevision = 0;
  let unansweredTurn: string | null = null;

  // Deleting a chat (#373): it is out of view at once and deleted on the
  // server after the undo window. Its kept search goes with it.
  const chatDeletions = createChatDeletions({
    undoMs: chatDeletionUndoMs,
    deleteChat: async (id) => {
      await chatClient.deleteSession(id);
      pendingSearch.removeChat(id);
    },
  });

  /**
   * An empty chat. The search of the chat on screen is left running and stays
   * kept for its chat, to be picked up when that chat is opened again (#373):
   * only Stop, or deleting the chat, ends it.
   */
  function newChat() {
    revision++;
    const old = currentSearch;
    currentSearch = null;
    // Detach the follower. Only the explicit Stop action cancels a server job.
    if (old?.jobId) old.controller.abort();
    unansweredTurn = null;
    turnOverride = [];
    initialReferences = undefined;
    pendingSelectedArtistIds = [];
    state = { ...state, currentSessionId: null, messages: [], pending: null,
      showRestoreBar: false, restoredFeedback: null, referenceArtistIds: undefined, mode: "fresh", selectedArtistIds: [] };
  }

  /** A chat as the server stores it, ready to show; null when the server does not have it. */
  async function loadChat(sessionId: string) {
    const existing = await chatClient.getSession(sessionId);
    if (!existing) return null;
    const messages: ChatMessage[] = existing.messages.map((m, i) => ({
      id: m.id, role: m.role === "assistant" ? "assistant" : "user", content: m.role === "assistant" && !m.content.trim() && m.recommendations
        ? buildLocalAssistantFallback(m.recommendations, existing.messages[i - 1]?.content) : m.content,
      ...(m.recommendations && { recommendations: m.recommendations }),
    }));
    const last = messages.at(-1);
    const prefix = sessionId + ":";
    const unanswered = last?.role === "user" && last.id?.startsWith(prefix) && last.id.endsWith(":user")
      ? last.id.slice(prefix.length, -":user".length) : null;
    // Feedback only on the newest batch, and only while the server keeps its record.
    const index = existing.feedbackEventId ? existing.messages.findIndex((m) => m.eventId === existing.feedbackEventId) : -1;
    const batch = existing.messages[index];
    const query = existing.messages[index - 1]?.content;
    const restoredFeedback: DesktopAppState["restoredFeedback"] = batch?.eventId && query ? { eventId: batch.eventId, context: {
      query, mode: batch.mode === "preference-aware" ? "preference-aware" : "fresh",
      obscurityTarget: batch.obscurityTarget ?? null, bandNames: (batch.recommendations ?? []).map((r) => r.artist),
    } } : null;
    const lastAnswer = [...existing.messages].reverse().find(m =>
      m.role === "assistant" && (m.mode === "fresh" || m.mode === "preference-aware"));
    const mode = lastAnswer?.resumeMode ?? lastAnswer?.mode ??
      (existing.session.referenceArtistIds?.length ? "preference-aware" : "fresh");
    return { mode, referenceArtistIds: existing.session.referenceArtistIds, id: existing.session.id, messages, unanswered, restoredFeedback };
  }

  function showChat(chat: NonNullable<Awaited<ReturnType<typeof loadChat>>>, showBar: boolean) {
    unansweredTurn = chat.unanswered;
    state = { ...state, currentSessionId: chat.id, referenceArtistIds: chat.referenceArtistIds, mode: chat.mode, messages: chat.messages,
      showRestoreBar: showBar && chat.messages.length > 0, restoredFeedback: chat.restoredFeedback };
    // A kept search whose answer the chat already holds finished while nobody followed it.
    const kept = keptForChat(pendingSearch, chat.id, getChatSessionId());
    if (kept?.turnId && chat.messages.some((m) => m.id === `${chat.id}:${kept.turnId}:assistant`)) {
      pendingSearch.remove(kept.jobId);
    }
  }

  async function resumeSession(sessionId: string, showBar = false) {
    const expected = revision;
    const chat = await loadChat(sessionId);
    if (!chat || expected !== revision) return false;
    showChat(chat, showBar);
    return true;
  }

  function showProgress(event: AnswerEvent) {
    // Each stage starts its own reply: one that led nowhere must not stay on screen.
    if (event.type === "progress") setPending({ progress: event.progress, reply: "" });
    if (event.type === "reply") setPending({ progress: state.pending?.progress ?? null, reply: event.text });
  }

  /**
   * Starts (or, for a resumed search, finds) the job, follows it and shows its
   * answer. The question is the last message while it runs. The stored job is
   * forgotten once its answer or error was shown, or it was stopped; a
   * connection that did not come back keeps it, since the job runs on.
   */
  async function runSearch(start: (signal: AbortSignal) => Promise<string>, pending?: Omit<PendingSearch, "jobId">): Promise<RecommendationResponse> {
    const controller = new AbortController();
    const search: CurrentSearch = { jobId: null, controller, follow: null };
    currentSearch = search;
    state = { ...state, pending: { progress: null, reply: "" } };
    try {
      search.jobId = await start(controller.signal);
      // Stopped while the job was being started: it exists now, so stop it there too.
      if (controller.signal.aborted) void chatClient.stopSearch(search.jobId).catch(() => {});
      // Kept even when the user has moved to another chat meanwhile: the job
      // runs on, and opening its chat again picks it up (#373).
      if (pending && !controller.signal.aborted) pendingSearch.add({ ...pending, jobId: search.jobId });
      if (currentSearch !== search) throw new DOMException("Chat changed", "AbortError");
      search.follow = chatClient.followSearch(search.jobId, { signal: controller.signal, onEvent: (event) => { if (currentSearch === search) showProgress(event); } });
      const result = await search.follow.result;
      if (currentSearch !== search) throw new DOMException("Chat changed", "AbortError");
      initialReferences = undefined;
      state = applyAssistantMessage(state, result);
      unansweredTurn = null;
      pendingSearch.remove(search.jobId);
      return result;
    } catch (error) {
      if (currentSearch !== search) throw new DOMException("Chat changed", "AbortError");
      if ((error as Error).name === "AbortError") {
        state = { ...state, messages: (state.messages || []).slice(0, -1) };
      }
      if (search.jobId && !(error instanceof BandsearchHttpError && error.code === "search_disconnected")) {
        pendingSearch.remove(search.jobId);
      }
      throw error;
    } finally {
      if (currentSearch === search) {
        currentSearch = null;
        state = { ...state, pending: null };
      }
    }
  }

  function questionMode(query?: string) {
    const retry = unansweredTurn && state.messages.at(-1)?.content === query;
    return pendingSelectedArtistIds.length || (retry && turnOverride.length) ? "preference-aware" : state.mode;
  }

  const savedBandActions = createSavedBandActions({
    client: chatClient,
    getSavedBands: () => state.savedBands,
    setSavedBands: (savedBands) => { state = { ...state, savedBands }; },
  });

  return {
    ...savedBandActions,
    getState() { return state; },
    /** Calls `listener` when an answer makes progress. Returns an unsubscribe. */
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setPendingStyleRef(ids: string[]) {
      if (!state.currentSessionId) {
        revision++;
        initialReferences = [...ids];
        state = { ...state, referenceArtistIds: initialReferences, mode: ids.length ? "preference-aware" : "fresh" };
      } else {
        pendingSelectedArtistIds = [...ids];
      }
    },
    questionMode,
    setMode(mode: string) {
      if (mode === "fresh") {
        pendingSelectedArtistIds = [];
        turnOverride = [];
        if (!state.currentSessionId) {
          initialReferences = undefined;
          state = { ...state, referenceArtistIds: undefined };
        }
      }
      state = { ...state, mode };
    },
    async startSession(title = "Untitled") {
      const result = await chatClient.createSession(title);
      state = { ...state, currentSessionId: result.session.id };
      revision++;
      return result.session;
    },
    /** The user's past chats with something in them, newest first (#373). */
    async listSessions() {
      const result = await chatClient.listSessions();
      return result.sessions;
    },
    /** Names a chat as the user chose (#374); null when the server no longer has it. */
    renameSession(id: string, title: string) {
      return chatClient.renameSession(id, title);
    },
    resumeSession,
    newChat,
    /**
     * Shows a past chat with its messages and cards, and the current saved
     * state of its artists (#373). The chat on screen is left as `newChat`
     * leaves it, its search kept; that chat stays on screen when the opened
     * one does not exist, or a later choice overtook this one.
     */
    async openChat(sessionId: string): Promise<OpenChatResult> {
      if (sessionId === state.currentSessionId) {
        state = { ...state, showRestoreBar: false };
        return "opened";
      }
      const expected = ++revision;
      const [bands, chat] = await Promise.all([
        // Without the library the cards still show, only without their saved state.
        chatClient.listPreferences().catch(() => state.savedBands),
        loadChat(sessionId),
      ]);
      if (expected !== revision) return "overtaken";
      if (!chat) return "missing";
      newChat();
      state = { ...state, savedBands: bands };
      showChat(chat, false);
      return "opened";
    },
    /** Pending deletions of chats, with their undo window (#373). */
    chatDeletions,
    /** Signed out or another account: nothing of this one may remain, not even a deletion still to be sent. */
    clearAccountState() {
      accountRevision++;
      newChat();
      pendingSearch.clear();
      chatDeletions.clear();
      state = { ...state, savedBands: [] };
    },
    continueChat() { state = { ...state, showRestoreBar: false }; },
    /**
     * At launch: the chat of the user's newest kept search, else the chat
     * updated last on the server. A search a newer one replaced never decides,
     * and a chat being deleted is never reopened.
     */
    async restoreLastChat() {
      if (state.currentSessionId || currentSearch || state.referenceArtistIds) return;
      const expected = revision;
      const newest = keptAtLaunch(pendingSearch);
      const kept = newest?.chatId && chatDeletions.isPending(newest.chatId) ? null : newest;
      // Pre-upgrade jobs kept their chat id separately on this device.
      const sessionId = kept
        ? kept.chatId ?? getChatSessionId()
        : (await chatClient.listSessions()).sessions.find((chat) => !chatDeletions.isPending(chat.id))?.id;
      if (!sessionId || expected !== revision) return;
      const bands = await chatClient.listPreferences();
      if (expected !== revision) return;
      state = { ...state, savedBands: bands };
      await resumeSession(sessionId, !kept);
    },
    async requestRecommendations(query: string, mode = questionMode(query), obscurityTarget?: string) {
      // Retrying a failed question re-runs it: the unanswered message is reused,
      // not shown twice or sent again as history.
      const messages = state.messages || [];
      const last = messages[messages.length - 1];
      const earlier = last?.role === "user" && last.content === query ? messages.slice(0, -1) : messages;
      const conversationHistory = earlier.flatMap((m) => {
        if (m.role === "user") return [{ role: "user", content: m.content }];
        if (m.role === "assistant") {
          const text =
            typeof m.content === "string" && m.content.trim()
              ? m.content
              : m.recommendations
                ? m.recommendations.map((r) => r.artist).join(", ")
                : "";
          return [{ role: "assistant", content: text }];
        }
        return [];
      });
      revision++;
      const chatId = state.currentSessionId ?? newConversationId();
      const turnId = earlier !== messages && unansweredTurn ? unansweredTurn : newConversationId();
      if (turnId !== unansweredTurn || pendingSelectedArtistIds.length) turnOverride = pendingSelectedArtistIds;
      pendingSelectedArtistIds = [];
      unansweredTurn = turnId;
      state = { ...state, currentSessionId: chatId, showRestoreBar: false, restoredFeedback: null,
        messages: [...earlier, { role: "user", content: query }] };
      onSessionResolved?.(chatId);
      return runSearch((signal) => chatClient.startSearch({
        query, mode, messages: conversationHistory, selectedArtistIds: turnOverride,
        referenceArtistIds: initialReferences,
        resumeMode: turnOverride.length && mode !== state.mode ? state.mode : undefined,
        obscurityTarget, chatId, turnId, signal,
      }), { chatId, turnId, query, mode, ...(obscurityTarget && { obscurityTarget }) });
    },
    /**
     * Reconnects an active follower, or picks up the job kept for the chat on
     * screen and its original question together. Another chat's job waits
     * until that chat is opened (#373).
     */
    resumeSearch() {
      if (currentSearch) {
        currentSearch.follow?.reconnect();
        return null;
      }
      const kept = keptForChat(pendingSearch, state.currentSessionId, getChatSessionId());
      if (!kept) return null;
      const { jobId, query, mode, obscurityTarget } = kept;
      unansweredTurn = kept.turnId ?? null;
      if (kept.chatId) state = { ...state, currentSessionId: kept.chatId };
      const messages = state.messages || [];
      const last = messages[messages.length - 1];
      if (last?.role !== "user" || last.content !== query) {
        state = { ...state, messages: [...messages, { role: "user", content: query }] };
      }
      const result = runSearch(async () => jobId).catch((error: unknown) => {
        // A newer search replaced this one on the server: it was stopped, even
        // when the server has forgotten it by now.
        if (kept.superseded && error instanceof BandsearchHttpError && error.code === "search_lost") {
          throw new BandsearchHttpError("the search was stopped", { code: "search_cancelled" });
        }
        throw error;
      });
      return { query, mode, obscurityTarget, result };
    },
    async sendFeedback(eventId: string, submission: RecommendationFeedbackSubmission) {
      return chatClient.sendFeedback(eventId, submission);
    },
    /** Stop: the job is cancelled on the API too, and forgotten here. */
    cancelSearch() {
      const search = currentSearch;
      if (!search) return;
      if (search.jobId) {
        void chatClient.stopSearch(search.jobId).catch(() => {});
        pendingSearch.remove(search.jobId);
      }
      search.controller.abort();
    },
    toggleArtistSelection(id: string) {
      const ids: string[] = state.selectedArtistIds;
      if (ids.includes(id)) {
        state = { ...state, selectedArtistIds: ids.filter((x) => x !== id) };
      } else {
        state = { ...state, selectedArtistIds: [...ids, id] };
      }
    },
    clearArtistSelection() {
      state = { ...state, selectedArtistIds: [] };
    },
    async listSavedBands() {
      const account = accountRevision;
      const bands = await chatClient.listPreferences();
      if (account !== accountRevision) return [];
      state = { ...state, savedBands: bands };
      return bands;
    },
    async searchArtists(query: string) {
      const result = await chatClient.searchArtists(query);
      return result.artists || [];
    },
    async exportPreferences() {
      return chatClient.exportPreferences();
    },
    async importPreferences(bands: unknown[]) {
      return chatClient.importPreferences(bands);
    },
    async listGroups() {
      return chatClient.listGroups();
    },
    async createGroup(name: string) {
      return chatClient.createGroup(name);
    },
    async deleteGroup(id: string) {
      return chatClient.deleteGroup(id);
    },
    async autoGroup() {
      return chatClient.autoGroup();
    },
  };
}
