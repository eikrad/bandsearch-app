import { BandsearchHttpError } from "./chatClient.js";
import { t } from "./i18n/i18n.js";
import type { CategoryNoteUpdates, SavedBandTarget } from "./savedBandActions.js";
import type { ArtistGroup, ArtistSearchResult, SavedBand } from "./domain.js";
import type { SavedArtistsViewProps } from "./ui/viewTypes.js";
import { createStatusMessage, type StatusMessage, type StatusMessageOptions } from "./statusMessage.js";

export type ImportOutcome = { imported: number; skipped: number; failed: number };

/** The slice of the bootstrapped app this shell drives. */
export type SavedArtistsShellCollaborator = {
  listSavedBands(): Promise<SavedBand[]>;
  listGroups(): Promise<ArtistGroup[]>;
  getState(): { selectedArtistIds: string[] };
  toggleArtistSelection(id: string): void;
  clearArtistSelection(): void;
  setPendingStyleRef(ids: string[]): void;
  searchArtists(query: string): Promise<ArtistSearchResult[]>;
  saveBand(target: SavedBandTarget): Promise<unknown>;
  deleteSavedBand(id: string): Promise<unknown>;
  updateSavedBand(id: string, updates: CategoryNoteUpdates): Promise<unknown>;
  exportPreferences(): Promise<unknown[]>;
  importPreferences(bands: unknown[]): Promise<ImportOutcome>;
  createGroup(name: string): Promise<unknown>;
  deleteGroup(id: string): Promise<unknown>;
  autoGroup(): Promise<unknown>;
};

/** What an import did, in one line. Artists the API refused make it an error. */
export function describeImport({ imported, skipped, failed }: ImportOutcome): StatusMessage {
  if (failed > 0) {
    return { type: "error", message: t("savedArtists.status.importedFailed", { count: imported, failed }) };
  }
  return skipped > 0
    ? { type: "success", message: t("savedArtists.status.importedSkipped", { count: imported, skipped }) }
    : { type: "success", message: t("savedArtists.status.imported", { count: imported }) };
}

/** Built when shown, so it is in the language of that moment. */
const notAnExport = (): StatusMessage => ({ type: "error", message: t("savedArtists.status.notAnExport") });

export function createSavedArtistsShell({
  app,
  status: statusOptions,
}: {
  app: SavedArtistsShellCollaborator;
  status?: StatusMessageOptions;
}) {
  // Every action reports its outcome here rather than throwing into a click
  // handler, where a failure used to vanish without a word (#313).
  const status = createStatusMessage(statusOptions);
  const initialState: {
    savedArtists: SavedBand[];
    groups: ArtistGroup[];
    selectedIds: string[];
    searchQuery: string;
    searchResults: ArtistSearchResult[];
    isSearching: boolean;
    isLoading: boolean;
  } = {
    savedArtists: [],
    groups: [],
    selectedIds: [],
    searchQuery: "",
    searchResults: [],
    isSearching: false,
    isLoading: false,
  };

  let state = initialState;
  let generation = 0;

  async function reloadAll() {
    const expected = ++generation;
    state = { ...state, isLoading: true };
    try {
      const [bands, groups] = await Promise.all([app.listSavedBands(), app.listGroups()]);
      if (expected !== generation) return;
      const appSelectedIds = app.getState().selectedArtistIds;
      state = { ...state, savedArtists: bands, groups, selectedIds: appSelectedIds };
    } catch {
      if (expected === generation) status.show({ type: "error", message: t("savedArtists.status.loadFailed") });
    } finally {
      if (expected === generation) state = { ...state, isLoading: false };
    }
  }

  return {
    reset() {
      generation++;
      state = initialState;
      status.clear();
    },
    // Projects internal state into the shape the screen renders. The two are
    // deliberately not the same object: `searchQuery` is shell bookkeeping the
    // view has no use for, and the view wants artists pre-marked as selected.
    getViewProps(): SavedArtistsViewProps {
      return {
        header: { title: t("savedArtists.title"), subtitle: t("savedArtists.subtitle") },
        isLoading: state.isLoading,
        artists: state.savedArtists.map((band) => ({
          id: band.id,
          name: band.name,
          rating: band.rating,
          categoryTags: band.categories || [],
          note: band.note || "",
          noteEdited: band.noteEdited ?? false,
          isSelected: state.selectedIds.includes(band.id),
        })),
        selectedCount: state.selectedIds.length,
        searchResults: state.searchResults,
        isSearching: state.isSearching,
        groups: state.groups,
        statusMessage: status.get(),
      };
    },
    /** Calls `listener` when the status line clears itself. Returns an unsubscribe. */
    subscribe(listener: () => void) {
      return status.subscribe(listener);
    },
    async loadSavedArtists() {
      await reloadAll();
    },
    toggleArtistSelection(id: string) {
      app.toggleArtistSelection(id);
      const appSelectedIds = app.getState().selectedArtistIds;
      state = { ...state, selectedIds: appSelectedIds };
    },
    async activateStyleRef() {
      const ids = app.getState().selectedArtistIds;
      app.setPendingStyleRef(ids);
      app.clearArtistSelection();
      state = { ...state, selectedIds: [] };
    },
    setSearchQuery(query: string) {
      state = { ...state, searchQuery: query };
    },
    async searchArtists() {
      const query = state.searchQuery.trim();
      if (!query) return;
      state = { ...state, isSearching: true, searchResults: [] };
      try {
        const results = await app.searchArtists(query);
        state = { ...state, searchResults: results, isSearching: false };
      } catch {
        state = { ...state, isSearching: false };
        status.show({ type: "error", message: t("savedArtists.status.searchFailed") });
      }
    },
    async addArtist(mbArtist: ArtistSearchResult) {
      try {
        await app.saveBand({
          name: mbArtist.name,
          musicbrainzArtistId: mbArtist.id,
          suggestedNote: mbArtist.disambiguation || t("savedArtists.addedViaSearch"),
        });
      } catch {
        status.show({ type: "error", message: t("savedArtists.status.addFailed", { name: mbArtist.name }) });
        return;
      }
      status.show({ type: "success", message: t("savedArtists.status.added", { name: mbArtist.name }) });
      await reloadAll();
    },
    async deleteSavedArtist(id: string) {
      const name = state.savedArtists.find((band) => band.id === id)?.name ?? "the artist";
      try {
        await app.deleteSavedBand(id);
      } catch {
        status.show({ type: "error", message: t("savedArtists.status.removeFailed", { name }) });
        return;
      }
      status.show({ type: "success", message: t("savedArtists.status.removed", { name }) });
      await reloadAll();
    },
    /**
     * Saves the fields of a band's Category/Note editor the user touched.
     * Resolves whether it worked: on failure nothing reloads, and the caller
     * keeps the editor open so the typed text is not lost.
     */
    async editArtist(id: string, updates: CategoryNoteUpdates): Promise<boolean> {
      // Nothing was touched: there is nothing to save, and nothing to say.
      if (updates.categories === undefined && updates.note === undefined) return true;
      const name = state.savedArtists.find((band) => band.id === id)?.name ?? "the artist";
      try {
        await app.updateSavedBand(id, updates);
      } catch {
        status.show({ type: "error", message: t("savedArtists.status.editFailed", { name }) });
        return false;
      }
      status.show({ type: "success", message: t("savedArtists.status.edited", { name }) });
      await reloadAll();
      return true;
    },
    /** The saved artists to download, or undefined when there is nothing to save. */
    async exportArtists(): Promise<unknown[] | undefined> {
      try {
        return await app.exportPreferences();
      } catch {
        status.show({ type: "error", message: t("savedArtists.status.exportFailed") });
        return undefined;
      }
    },
    /** Imports the text of a file the user picked; anything but an export is refused here. */
    async importFile(text: string) {
      let bands: unknown;
      try {
        bands = JSON.parse(text);
      } catch {
        status.show(notAnExport());
        return;
      }
      if (!Array.isArray(bands)) {
        status.show(notAnExport());
        return;
      }
      try {
        status.show(describeImport(await app.importPreferences(bands)));
      } catch (error) {
        const tooLarge = error instanceof BandsearchHttpError && error.status === 413;
        status.show({ type: "error", message: tooLarge ? t("savedArtists.status.importTooLarge") : t("savedArtists.status.importFailed") });
        return;
      }
      await reloadAll();
    },
    async createGroup(name: string) {
      try {
        await app.createGroup(name);
      } catch {
        status.show({ type: "error", message: t("savedArtists.status.createGroupFailed", { name }) });
        return;
      }
      await reloadAll();
    },
    async deleteGroup(id: string) {
      try {
        await app.deleteGroup(id);
      } catch {
        status.show({ type: "error", message: t("savedArtists.status.deleteGroupFailed") });
        return;
      }
      await reloadAll();
    },
    async autoGroup() {
      try {
        await app.autoGroup();
      } catch {
        status.show({ type: "error", message: t("savedArtists.status.autoGroupFailed") });
        return;
      }
      await reloadAll();
    },
  };
}
