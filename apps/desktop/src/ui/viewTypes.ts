// Callback surface the React views are handed, plus the prop shapes they render.
//
// Required entries are always wired by createDesktopReactShell; the optional
// ones are called with `?.` in the views because not every host provides them
// (the browser shell wires fewer than the Tauri one).

import type { SavedBandTarget, CategoryNoteUpdates } from "../savedBandActions.js";
import type { ArtistGroup, ArtistSearchResult } from "../domain.js";
import type { StatusMessage } from "../statusMessage.js";

export type ChatHandlers = {
  onNewChat?(): unknown;
  onContinueChat?(): unknown;
  onModeChange(mode: string): unknown;
  onQuerySubmit(query: string): unknown;
  onSave(target: SavedBandTarget): unknown;
  // null clears an existing rating without unsaving the band — see
  // cardActionLogic.ts's nextRatingForStarTap.
  onRate(target: SavedBandTarget, rating: number | null): unknown;
  onObscurityTargetChange?(target: string | undefined): unknown;
  onCopyCard?(title: string, why: string): unknown;
  onCopyAll?(text: string): unknown;
  onFeedback?(feedbackType: string): unknown;
  onFeedbackDismiss?(): unknown;
  onNavigateSaved?(): unknown;
  onNavigateSettings?(): unknown;
  /** Opens the list of past chats (#373). */
  onNavigateChats?(): unknown;
  onStop?(): unknown;
  onRetry?(): unknown;
  onOpenLink?(url: string): unknown;
  /** Save toggled off — removes the band entirely (not the same as clearing a rating). */
  onUnsave?(savedBandId: string, artistName: string): unknown;
  /** Editing implies saving; identity is resolved against current saved bands. */
  onSaveCategoryNote?(target: SavedBandTarget, updates: CategoryNoteUpdates): unknown;
};

/** One saved artist as the saved-artists screen renders it. */
export type SavedArtistItemProps = {
  id: string;
  name: string;
  rating?: number | null;
  categoryTags: string[];
  note: string;
  /** False while the note is still the model's own explanation (ADR 0002). */
  noteEdited: boolean;
  isSelected: boolean;
};

/**
 * Everything SavedArtistsView renders.
 *
 * Declared here rather than derived from whichever module happens to supply it.
 * When this type was `ReturnType<typeof someModel.getScreenState>` the screen was
 * coupled to one of two competing suppliers, and the other one — the one the
 * `#/saved` route actually used — could return a different shape without anything
 * failing to compile. It did, and the screen threw on `header.title`.
 */
export type SavedArtistsViewProps = {
  header: { title: string; subtitle: string };
  isLoading: boolean;
  artists: SavedArtistItemProps[];
  selectedCount: number;
  searchResults: ArtistSearchResult[];
  isSearching: boolean;
  groups: ArtistGroup[];
  /** The outcome of the last action on this screen; clears itself (UI_GUIDELINES). */
  statusMessage?: StatusMessage | null;
};

export type SavedArtistsHandlers = {
  onNavigate?(view: string): unknown;
  onSearch?(query: string): unknown;
  onAddArtist?(artist: { id: string; name: string; disambiguation?: string }): unknown;
  onDelete?(id: string): unknown;
  /** Resolves `true` once the edit is saved; `false` keeps the editor open with what was typed. */
  onSaveCategoryNote?(id: string, updates: CategoryNoteUpdates): Promise<boolean> | boolean;
  onToggleSelection?(id: string): unknown;
  onActivateStyleRef?(): unknown;
  onCreateGroup?(name: string): unknown;
  onDeleteGroup?(id: string): unknown;
  onAutoGroup?(): unknown;
  onExport?(): unknown;
  onImportFile?(file: File): unknown;
};

/** Everything the Chats screen renders (#373). Titles are the user's own text. */
export type ChatsViewProps = {
  /** `loading` until the list arrived, `failed` when it could not be loaded. */
  state: "loading" | "ready" | "failed";
  /** Newest first; chats being deleted are left out. `updatedAt` is an ISO timestamp. */
  chats: Array<{ id: string; title: string; updatedAt: string }>;
  /** Chats deleted within their undo window, newest first. */
  pendingDeletions: Array<{ id: string; title: string }>;
  /** The chat being opened, while it loads. */
  openingId: string | null;
  /** The chat whose rename form is open (#374), and whether its name is being saved. */
  renaming: { id: string; saving: boolean } | null;
  statusMessage?: StatusMessage | null;
};

export type ChatsHandlers = {
  onBack?(): unknown;
  onOpen?(id: string): unknown;
  onDelete?(id: string): unknown;
  onRename?(id: string): unknown;
  onRenameSave?(id: string, title: string): unknown;
  onRenameCancel?(): unknown;
  onUndo?(id: string): unknown;
  onRetry?(): unknown;
};

export type WelcomeHandlers = {
  onGoToSettings?(): unknown;
  onSkip?(): unknown;
};

export type UpdateBannerHandlers = {
  onInstall?(): unknown;
  onDismiss?(): unknown;
};

export type ConnectingHandlers = {
  onNavigateSettings?(): unknown;
  onRetry?(): unknown;
};

/**
 * `waiting` while the API is being polled, `failed` once the retry budget is
 * spent. `attempt` lets the view acknowledge a long wait instead of showing a
 * spinner that looks identical at second 1 and second 60.
 */
export type ConnectingViewProps = {
  state: "waiting" | "failed" | "config-error";
  attempt?: number;
};
