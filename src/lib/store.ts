import type { Species } from "./api";
import type { MoreFilters } from "./filters";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { DEFAULT_ACCENT } from "./accent";

export type ThemePref = "system" | "dark" | "light" | "paper";
export type CloseBehavior = "tray" | "quit" | "ask";
export type LangPref = "system" | "zh" | "en" | `pack:${string}`;
export type ActiveView =
  | "timeline"
  | "albums"
  | "people"
  | "pets"
  | "map"
  | "favorites"
  | "videos"
  | "audio"
  | "compress"
  | "duplicates"
  | "trash"
  | "vlog"
  | "storage";

export type GridMode = "justified" | "masonry" | "square";
export type GridFit = "cover" | "contain";
export type GridAspect = "1:1" | "4:3" | "3:2" | "3:4" | "16:9";
export type GroupOverride = "auto" | "flat" | "day";
export type MediaSort = "taken_desc" | "taken_asc" | "size_desc" | "name_asc" | "text_desc";
/** Where a picture came from, as guessed by the indexer. */
export type CategoryFilter = "all" | "screenshot" | "chat_screenshot" | "chat_media";
export type SettingsTab = "appearance" | "language" | "media" | "faces" | "ai" | "backup" | "cache" | "logs" | "about";

export const MIN_GRID_SIZE = 44;
export const MAX_GRID_SIZE = 360;

export function clampGridSize(size: number): number {
  return Math.max(MIN_GRID_SIZE, Math.min(MAX_GRID_SIZE, Math.round(size)));
}

/** Perceptual zoom step so shrinking down to micro cards (44px) stays smooth and fine-grained. */
export function stepGridSize(current: number, direction: 1 | -1): number {
  const step = current < 76 ? 8 : current < 130 ? 12 : 20;
  return clampGridSize(current + direction * step);
}

interface UiState {
  theme: ThemePref;
  paperGrain: boolean;
  accent: string;
  lang: LangPref;
  closeBehavior: CloseBehavior;
  closePrompted: boolean;
  closePromptOpen: boolean;
  sidebarCollapsed: boolean;
  gridMode: GridMode;
  gridFit: GridFit;
  gridAspect: GridAspect;
  gridSize: number; // 44..360 px target row/cell size
  groupOverride: GroupOverride;
  quickSelect: boolean;
  semanticSearchMode: boolean;
  activeView: ActiveView;
  activeStorageId: string | null;
  activeAlbumId: string | null;
  activePersonId: string | null;
  activePetId: string | null;
  activeSpecies: Species | null;
  /** The draft being edited. */
  activeVlogId: string | null;
  mediaTypeFilter: "all" | "image" | "video" | "audio";
  formatFilter: "all" | "heic" | "raw" | "jpeg" | "png";
  categoryFilter: CategoryFilter;
  /** Show items with at least this many stars; 0 shows all. */
  ratingFilter: number;
  moreFilters: MoreFilters;
  sort: MediaSort;
  searchQuery: string;
  selectedIds: string[];
  inspectorOpen: boolean;
  inspectorMediaId: string | null;
  lightboxMediaId: string | null;
  lightboxCompare: boolean;
  /** Another full-window dark preview (e.g. Trash) is visible under WindowControls. */
  darkOverlay: boolean;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  addStorageOpen: boolean;
  taskDrawerOpen: boolean;
  /** Shooting data panel in the viewer, and whether it shows everything. */
  infoOpen: boolean;
  infoAdvanced: boolean;
  /** `ids: null` plays the whole current list. */
  slideshow: { ids: string[] | null; startId: string | null } | null;
  slideshowSeconds: number;
  slideshowShuffle: boolean;
  fullscreen: boolean;
  studio: { ids: string[] } | null;
  /** Files and folders the user wants to import, until they confirm it. */
  importPaths: string[] | null;
  /** The photo being edited. */
  editing: string | null;
  shortcutsOpen: boolean;
  phoneOpen: boolean;
  /** Phones on the local network can currently read the library. */
  phoneRunning: boolean;

  setTheme: (theme: ThemePref) => void;
  setPaperGrain: (on: boolean) => void;
  setAccent: (accent: string) => void;
  setLang: (lang: LangPref) => void;
  toggleSidebar: () => void;
  setGridMode: (mode: GridMode) => void;
  setGridFit: (fit: GridFit) => void;
  setGridAspect: (aspect: GridAspect) => void;
  setGridSize: (size: number) => void;
  setGroupOverride: (mode: GroupOverride) => void;
  setQuickSelect: (on: boolean) => void;
  setSemanticSearchMode: (on: boolean) => void;
  navigate: (view: ActiveView, opts?: { storageId?: string | null; albumId?: string | null; personId?: string | null; petId?: string | null; species?: Species | null }) => void;
  openVlog: (id: string | null) => void;
  setMediaTypeFilter: (f: "all" | "image" | "video" | "audio") => void;
  setFormatFilter: (f: "all" | "heic" | "raw" | "jpeg" | "png") => void;
  setCategoryFilter: (f: CategoryFilter) => void;
  setRatingFilter: (min: number) => void;
  /** Changes only the given ones; `undefined` removes one. */
  setMoreFilters: (patch: MoreFilters) => void;
  clearFilters: () => void;
  setImportPaths: (paths: string[] | null) => void;
  /** Shows only these photos, all selected. */
  showPhotos: (ids: string[]) => void;
  setSort: (sort: MediaSort) => void;
  setSearchQuery: (q: string) => void;
  setSelectedIds: (ids: string[]) => void;
  toggleSelect: (id: string) => void;
  clearSelection: () => void;
  setInspectorOpen: (open: boolean, mediaId?: string | null) => void;
  openLightbox: (mediaId: string | null, compare?: boolean) => void;
  setDarkOverlay: (open: boolean) => void;
  openSettings: (open: boolean, tab?: SettingsTab) => void;
  setAddStorageOpen: (open: boolean) => void;
  setTaskDrawerOpen: (open: boolean) => void;
  setInfoOpen: (open: boolean) => void;
  setInfoAdvanced: (on: boolean) => void;
  startSlideshow: (ids: string[] | null, startId?: string | null) => void;
  /** Returns to the viewer at `lastId` if playback was started from there. */
  stopSlideshow: (lastId?: string) => void;
  setSlideshowSeconds: (seconds: number) => void;
  setSlideshowShuffle: (on: boolean) => void;
  openStudio: (ids: string[]) => void;
  closeStudio: () => void;
  openEditor: (id: string) => void;
  closeEditor: () => void;
  setShortcutsOpen: (open: boolean) => void;
  setPhoneOpen: (open: boolean) => void;
  setPhoneRunning: (running: boolean) => void;
  setCloseBehavior: (behavior: CloseBehavior) => void;
  applyCloseChoice: (choice: "tray" | "quit", remember: boolean) => void;
  setClosePromptOpen: (open: boolean) => void;
}

export const useUi = create<UiState>()(
  persist(
    (set) => ({
      theme: "dark",
      paperGrain: true,
      accent: DEFAULT_ACCENT,
      lang: "system",
      closeBehavior: "tray",
      closePrompted: false,
      closePromptOpen: false,
      sidebarCollapsed: false,
      gridMode: "justified",
      gridFit: "cover",
      gridAspect: "1:1",
      gridSize: 210,
      groupOverride: "auto",
      quickSelect: false,
      semanticSearchMode: false,
      activeView: "timeline",
      activeStorageId: null,
      activeAlbumId: null,
      activePersonId: null,
      activePetId: null,
      activeSpecies: null,
      activeVlogId: null,
      mediaTypeFilter: "all",
      formatFilter: "all",
      categoryFilter: "all",
      ratingFilter: 0,
      moreFilters: {},
      sort: "taken_desc",
      searchQuery: "",
      selectedIds: [],
      inspectorOpen: false,
      inspectorMediaId: null,
      lightboxMediaId: null,
      lightboxCompare: false,
      darkOverlay: false,
      settingsOpen: false,
      settingsTab: "appearance",
      addStorageOpen: false,
      taskDrawerOpen: false,
      infoOpen: false,
      infoAdvanced: false,
      slideshow: null,
      importPaths: null,
      slideshowSeconds: 3,
      slideshowShuffle: false,
      fullscreen: false,
      studio: null,
      editing: null,
      shortcutsOpen: false,
      phoneOpen: false,
      phoneRunning: false,

      setTheme: (theme) => set({ theme }),
      setPaperGrain: (paperGrain) => set({ paperGrain }),
      setAccent: (accent) => set({ accent }),
      setLang: (lang) => set({ lang }),
      toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
      setGridMode: (gridMode) => set({ gridMode }),
      setGridFit: (gridFit) => set({ gridFit }),
      setGridAspect: (gridAspect) => set({ gridAspect }),
      setGridSize: (gridSize) => set({ gridSize: clampGridSize(gridSize) }),
      setGroupOverride: (groupOverride) => set({ groupOverride }),
      setQuickSelect: (quickSelect) => set({ quickSelect }),
      setSemanticSearchMode: (semanticSearchMode) => set({ semanticSearchMode }),
      navigate: (activeView, opts) =>
        set({
          activeView,
          activeStorageId: opts?.storageId ?? null,
          activeAlbumId: opts?.albumId ?? null,
          activePersonId: opts?.personId ?? null,
          activePetId: opts?.petId ?? null,
          activeSpecies: opts?.species ?? null,
          activeVlogId: null,
          selectedIds: [],
          quickSelect: false,
        }),
      openVlog: (activeVlogId) =>
        set({
          activeView: "vlog",
          activeStorageId: null,
          activeAlbumId: null,
          activePersonId: null,
          activePetId: null,
          activeSpecies: null,
          activeVlogId,
          selectedIds: [],
        }),
      setMediaTypeFilter: (mediaTypeFilter) => set({ mediaTypeFilter }),
      setFormatFilter: (formatFilter) => set({ formatFilter }),
      setCategoryFilter: (categoryFilter) => set({ categoryFilter, selectedIds: [] }),
      setRatingFilter: (ratingFilter) => set({ ratingFilter, selectedIds: [] }),
      setMoreFilters: (patch) =>
        set((s) => ({ moreFilters: { ...s.moreFilters, ...patch }, selectedIds: [] })),
      clearFilters: () =>
        set({ searchQuery: "", mediaTypeFilter: "all", formatFilter: "all", categoryFilter: "all", ratingFilter: 0, moreFilters: {} }),
      setImportPaths: (importPaths) => set({ importPaths }),
      showPhotos: (ids) =>
        set({
          activeView: "timeline",
          activeStorageId: null,
          activeAlbumId: null,
          activePersonId: null,
          activePetId: null,
          activeSpecies: null,
          searchQuery: "",
          mediaTypeFilter: "all",
          formatFilter: "all",
          categoryFilter: "all",
          ratingFilter: 0,
          moreFilters: { ids },
          selectedIds: ids,
          // Whatever covers the photos.
          lightboxMediaId: null,
          slideshow: null,
          importPaths: null,
          settingsOpen: false,
          phoneOpen: false,
          shortcutsOpen: false,
        }),
      setSort: (sort) => set({ sort }),
      setSearchQuery: (searchQuery) => set({ searchQuery }),
      setSelectedIds: (selectedIds) => set({ selectedIds }),
      toggleSelect: (id) =>
        set((s) => ({
          selectedIds: s.selectedIds.includes(id)
            ? s.selectedIds.filter((x) => x !== id)
            : [...s.selectedIds, id],
        })),
      clearSelection: () => set({ selectedIds: [] }),
      setInspectorOpen: (inspectorOpen, mediaId) =>
        set((s) => ({
          inspectorOpen,
          inspectorMediaId: mediaId !== undefined ? mediaId : s.inspectorMediaId,
        })),
      openLightbox: (lightboxMediaId, compare = false) =>
        set({ lightboxMediaId, lightboxCompare: compare }),
      setDarkOverlay: (darkOverlay) => set({ darkOverlay }),
      openSettings: (settingsOpen, tab) =>
        set((s) => ({ settingsOpen, settingsTab: tab ?? s.settingsTab })),
      setAddStorageOpen: (addStorageOpen) => set({ addStorageOpen }),
      setTaskDrawerOpen: (taskDrawerOpen) => set({ taskDrawerOpen }),
      setInfoOpen: (infoOpen) => set({ infoOpen }),
      setInfoAdvanced: (infoAdvanced) => set({ infoAdvanced }),
      startSlideshow: (ids, startId = null) => set({ slideshow: { ids, startId } }),
      stopSlideshow: (lastId) =>
        set((s) => ({ slideshow: null, lightboxMediaId: s.lightboxMediaId && lastId ? lastId : s.lightboxMediaId })),
      setSlideshowSeconds: (slideshowSeconds) => set({ slideshowSeconds }),
      setSlideshowShuffle: (slideshowShuffle) => set({ slideshowShuffle }),
      openStudio: (ids) => set({ studio: { ids } }),
      closeStudio: () => set({ studio: null }),
      openEditor: (id) => set({ editing: id }),
      closeEditor: () => set({ editing: null }),
      setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
      setPhoneOpen: (phoneOpen) => set({ phoneOpen }),
      setPhoneRunning: (phoneRunning) => set({ phoneRunning }),
      setCloseBehavior: (closeBehavior) => set({ closeBehavior, closePrompted: true }),
      applyCloseChoice: (choice, remember) =>
        set({
          closeBehavior: remember ? choice : "ask",
          closePrompted: true,
          closePromptOpen: false,
        }),
      setClosePromptOpen: (closePromptOpen) => set({ closePromptOpen }),
    }),
    {
      name: "shibapix.ui",
      version: 1,
      // v0 persisted the old defaults (indigo, or sky on paper); move those to the new brand accent.
      migrate: (persisted, version) => {
        const s = persisted as Partial<UiState>;
        const oldDefault = s.accent === "linear" || s.accent === "rose" || (s.theme === "paper" && s.accent === "sky");
        return (version < 1 && oldDefault ? { ...s, accent: DEFAULT_ACCENT } : s) as UiState;
      },
      partialize: (s) => ({
        theme: s.theme,
        paperGrain: s.paperGrain,
        accent: s.accent,
        lang: s.lang,
        closeBehavior: s.closeBehavior,
        closePrompted: s.closePrompted,
        sidebarCollapsed: s.sidebarCollapsed,
        gridMode: s.gridMode,
        gridFit: s.gridFit,
        gridAspect: s.gridAspect,
        gridSize: s.gridSize,
        sort: s.sort,
        infoOpen: s.infoOpen,
        infoAdvanced: s.infoAdvanced,
        slideshowSeconds: s.slideshowSeconds,
        slideshowShuffle: s.slideshowShuffle,
      }),
    },
  ),
);

/**
 * Transient background scan & download activity state kept outside `<App />` and outside
 * `localStorage` persistence so high-frequency progress events only re-render the status pill
 * or active scan progress bar — never the main photo gallery.
 */
export interface ActivityState {
  scan: { storageId: string; phase: "list" | "metadata"; scanned: number; total: number } | null;
  thumbs: { processed: number; total: number } | null;
  faceScan: { active: boolean; processed: number; total: number; facesFound: number };
  petScan: { processed: number; total: number; found: number } | null;
  semanticScan: { processed: number; total: number } | null;
  modelDownload: { active: boolean; model: string; percent: number };
  petsVersion: number;
  /** Incremented as FFmpeg installs or background thumbnail warming finishes so placeholder tiles auto-reload. */
  thumbEpoch: number;
}

export const useActivityStore = create<ActivityState>()(() => ({
  scan: null,
  thumbs: null,
  faceScan: { active: false, processed: 0, total: 0, facesFound: 0 },
  petScan: null,
  semanticScan: null,
  modelDownload: { active: false, model: "", percent: 0 },
  petsVersion: 0,
  thumbEpoch: 0,
}));

export function bumpThumbEpoch(): void {
  useActivityStore.setState((s) => ({ thumbEpoch: s.thumbEpoch + 1 }));
}
