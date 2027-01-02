import type { Species, TranscriptState, WeatherUnit } from "./api";
import type { Edit } from "./edit";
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

export type LibrarySubView =
  | "albums"
  | "people"
  | "pets"
  | "map"
  | "favorites"
  | "videos"
  | "audio";

export const DEFAULT_LIBRARY_NAV_ORDER: LibrarySubView[] = [
  "albums",
  "people",
  "pets",
  "map",
  "favorites",
  "videos",
  "audio",
];

export type GridMode = "justified" | "masonry" | "square";
export type AudioLayoutMode = "list" | "cards";
export type GridFit = "cover" | "contain";
export type GridAspect = "1:1" | "4:3" | "3:2" | "3:4" | "16:9";
export type GroupOverride = "auto" | "flat" | "day";
export type MediaSort = "taken_desc" | "taken_asc" | "size_desc" | "name_asc" | "text_desc";
/** Where a picture came from, as guessed by the indexer. */
export type CategoryFilter = "all" | "screenshot" | "chat_screenshot" | "chat_media";
export type SettingsTab = "appearance" | "language" | "media" | "weather" | "faces" | "speech" | "ai" | "backup" | "cache" | "logs" | "about";

export const MIN_GRID_SIZE = 44;
export const MAX_GRID_SIZE = 360;
export const MIN_AUDIO_CARD_WIDTH = 210;
export const MAX_AUDIO_CARD_WIDTH = 520;

export function clampGridSize(size: number): number {
  return Math.max(MIN_GRID_SIZE, Math.min(MAX_GRID_SIZE, Math.round(size)));
}

export function clampAudioCardWidth(width: number): number {
  return Math.max(MIN_AUDIO_CARD_WIDTH, Math.min(MAX_AUDIO_CARD_WIDTH, Math.round(width)));
}

/** Perceptual zoom step so shrinking down to micro cards (44px) stays smooth and fine-grained. */
export function stepGridSize(current: number, direction: 1 | -1): number {
  const step = current < 76 ? 8 : current < 130 ? 12 : 20;
  return clampGridSize(current + direction * step);
}

export function stepAudioCardWidth(current: number, direction: 1 | -1): number {
  const step = current < 260 ? 18 : current < 380 ? 24 : 32;
  return clampAudioCardWidth(current + direction * step);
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
  toolsCollapsed: boolean;
  foldersCollapsed: boolean;
  libraryNavOrder: LibrarySubView[];
  hiddenLibraryViews: LibrarySubView[];
  /** People explicitly tucked into the default-collapsed "Unimportant / Folded" drawer. */
  foldedPersonIds: string[];
  /** Auto-named people explicitly promoted to stay visible in the main People section. */
  shownPersonIds: string[];
  gridMode: GridMode;
  audioLayout: AudioLayoutMode;
  audioCardWidth: number;
  gridFit: GridFit;
  gridAspect: GridAspect;
  gridSize: number; // 44..360 px target row/cell size
  groupOverride: GroupOverride;
  quickSelect: boolean;
  /** Fold RAW+JPEG pairs and rapid burst shots into collapsible stacks in Timeline. */
  stackSimilar: boolean;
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
  /** Whether camera exposure parameters are shown as visual optical gauges (`true`) or compact text (`false`). */
  infoVisual: boolean;
  /** Whether to overlay live animated shooting-weather effects on the Spacebar preview stage (on by default). */
  weatherVisual: boolean;
  /** Whether to display the 24-hour capture-time ruler above the Spacebar preview stage (hidden by default). */
  timeRuler: boolean;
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
  /** The video being trimmed. */
  trimmingVideoId: string | null;
  /** Copied parametric light & color adjustments for pasting across photos. */
  copiedEdit: Edit | null;
  /** Multi-photo synchronized Compare / Light Table view (2-4 photo IDs). */
  compareIds: string[] | null;
  shortcutsOpen: boolean;
  phoneOpen: boolean;
  /** Phones on the local network can currently read the library. */
  phoneRunning: boolean;
  /** Bumped whenever weather provider/endpoint settings change so open previews refresh. */
  weatherConfigVersion: number;
  weatherUnit: WeatherUnit;

  setTheme: (theme: ThemePref) => void;
  setPaperGrain: (on: boolean) => void;
  setAccent: (accent: string) => void;
  setLang: (lang: LangPref) => void;
  toggleSidebar: () => void;
  toggleToolsCollapsed: () => void;
  toggleFoldersCollapsed: () => void;
  setLibraryNavOrder: (order: LibrarySubView[]) => void;
  toggleLibraryViewVisible: (view: LibrarySubView) => void;
  resetLibraryNav: () => void;
  setPeopleFolded: (ids: string[], folded: boolean) => void;
  setGridMode: (mode: GridMode) => void;
  setAudioLayout: (mode: AudioLayoutMode) => void;
  setAudioCardWidth: (width: number) => void;
  setGridFit: (fit: GridFit) => void;
  setGridAspect: (aspect: GridAspect) => void;
  setGridSize: (size: number) => void;
  setGroupOverride: (mode: GroupOverride) => void;
  setQuickSelect: (on: boolean) => void;
  setStackSimilar: (on: boolean) => void;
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
  setInfoVisual: (on: boolean) => void;
  setWeatherVisual: (on: boolean) => void;
  setTimeRuler: (on: boolean) => void;
  startSlideshow: (ids: string[] | null, startId?: string | null) => void;
  /** Returns to the viewer at `lastId` if playback was started from there. */
  stopSlideshow: (lastId?: string) => void;
  setSlideshowSeconds: (seconds: number) => void;
  setSlideshowShuffle: (on: boolean) => void;
  openStudio: (ids: string[]) => void;
  closeStudio: () => void;
  openEditor: (id: string) => void;
  closeEditor: () => void;
  openVideoTrimmer: (id: string | null) => void;
  setCopiedEdit: (edit: Edit | null) => void;
  openCompareView: (ids: string[] | null) => void;
  setShortcutsOpen: (open: boolean) => void;
  setPhoneOpen: (open: boolean) => void;
  setPhoneRunning: (running: boolean) => void;
  bumpWeatherConfigVersion: () => void;
  setWeatherUnit: (unit: WeatherUnit) => void;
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
      toolsCollapsed: false,
      foldersCollapsed: false,
      libraryNavOrder: DEFAULT_LIBRARY_NAV_ORDER,
      hiddenLibraryViews: [],
      foldedPersonIds: [],
      shownPersonIds: [],
      gridMode: "justified",
      audioLayout: "list",
      audioCardWidth: 300,
      gridFit: "cover",
      gridAspect: "1:1",
      gridSize: 210,
      groupOverride: "auto",
      quickSelect: false,
      stackSimilar: true,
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
      infoVisual: true,
      weatherVisual: true,
      timeRuler: false,
      slideshow: null,
      importPaths: null,
      slideshowSeconds: 3,
      slideshowShuffle: false,
      fullscreen: false,
      studio: null,
      editing: null,
      trimmingVideoId: null,
      copiedEdit: null,
      compareIds: null,
      shortcutsOpen: false,
      phoneOpen: false,
      phoneRunning: false,
      weatherConfigVersion: 0,
      weatherUnit: "c",

      setTheme: (theme) => set({ theme }),
      setPaperGrain: (paperGrain) => set({ paperGrain }),
      setAccent: (accent) => set({ accent }),
      setLang: (lang) => set({ lang }),
      toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
      toggleToolsCollapsed: () => set((s) => ({ toolsCollapsed: !s.toolsCollapsed })),
      toggleFoldersCollapsed: () => set((s) => ({ foldersCollapsed: !s.foldersCollapsed })),
      setLibraryNavOrder: (libraryNavOrder) => set({ libraryNavOrder }),
      toggleLibraryViewVisible: (view) =>
        set((s) => {
          const isHidden = s.hiddenLibraryViews.includes(view);
          const hiddenLibraryViews = isHidden
            ? s.hiddenLibraryViews.filter((v) => v !== view)
            : [...s.hiddenLibraryViews, view];
          const nextActive = !isHidden && s.activeView === view ? "timeline" : s.activeView;
          return { hiddenLibraryViews, activeView: nextActive };
        }),
      resetLibraryNav: () =>
        set({
          libraryNavOrder: DEFAULT_LIBRARY_NAV_ORDER,
          hiddenLibraryViews: [],
        }),
      setPeopleFolded: (ids, folded) =>
        set((s) => {
          if (ids.length === 0) return s;
          const idSet = new Set(ids);
          if (folded) {
            return {
              foldedPersonIds: Array.from(new Set([...s.foldedPersonIds, ...ids])),
              shownPersonIds: s.shownPersonIds.filter((id) => !idSet.has(id)),
            };
          }
          return {
            shownPersonIds: Array.from(new Set([...s.shownPersonIds, ...ids])),
            foldedPersonIds: s.foldedPersonIds.filter((id) => !idSet.has(id)),
          };
        }),
      setGridMode: (gridMode) => set({ gridMode }),
      setAudioLayout: (audioLayout) => set({ audioLayout }),
      setAudioCardWidth: (audioCardWidth) => set({ audioCardWidth: clampAudioCardWidth(audioCardWidth) }),
      setGridFit: (gridFit) => set({ gridFit }),
      setGridAspect: (gridAspect) => set({ gridAspect }),
      setGridSize: (gridSize) => set({ gridSize: clampGridSize(gridSize) }),
      setGroupOverride: (groupOverride) => set({ groupOverride }),
      setQuickSelect: (quickSelect) => set({ quickSelect }),
      setStackSimilar: (stackSimilar) => set({ stackSimilar }),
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
      setInfoVisual: (infoVisual) => set({ infoVisual }),
      setWeatherVisual: (weatherVisual) => set({ weatherVisual }),
      setTimeRuler: (timeRuler) => set({ timeRuler }),
      startSlideshow: (ids, startId = null) => set({ slideshow: { ids, startId } }),
      stopSlideshow: (lastId) =>
        set((s) => ({ slideshow: null, lightboxMediaId: s.lightboxMediaId && lastId ? lastId : s.lightboxMediaId })),
      setSlideshowSeconds: (slideshowSeconds) => set({ slideshowSeconds }),
      setSlideshowShuffle: (slideshowShuffle) => set({ slideshowShuffle }),
      openStudio: (ids) => set({ studio: { ids } }),
      closeStudio: () => set({ studio: null }),
      openEditor: (id) => set({ editing: id }),
      closeEditor: () => set({ editing: null }),
      openVideoTrimmer: (trimmingVideoId) => set({ trimmingVideoId }),
      setCopiedEdit: (copiedEdit) => set({ copiedEdit }),
      openCompareView: (compareIds) =>
        set({ compareIds: compareIds && compareIds.length >= 2 ? compareIds.slice(0, 4) : null }),
      setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
      setPhoneOpen: (phoneOpen) => set({ phoneOpen }),
      setPhoneRunning: (phoneRunning) => set({ phoneRunning }),
      bumpWeatherConfigVersion: () => set((s) => ({ weatherConfigVersion: s.weatherConfigVersion + 1 })),
      setWeatherUnit: (weatherUnit) => set({ weatherUnit }),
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
      version: 2,
      // v0 -> v1 moved legacy accents to the brand accent; v1 -> v2 enables Weather View by default.
      migrate: (persisted, version) => {
        const s = { ...(persisted as Partial<UiState>) };
        const oldDefault = s.accent === "linear" || s.accent === "rose" || (s.theme === "paper" && s.accent === "sky");
        if (version < 1 && oldDefault) s.accent = DEFAULT_ACCENT;
        if (version < 2) s.weatherVisual = true;
        return s as UiState;
      },
      partialize: (s) => ({
        theme: s.theme,
        paperGrain: s.paperGrain,
        accent: s.accent,
        lang: s.lang,
        closeBehavior: s.closeBehavior,
        closePrompted: s.closePrompted,
        sidebarCollapsed: s.sidebarCollapsed,
        toolsCollapsed: s.toolsCollapsed,
        foldersCollapsed: s.foldersCollapsed,
        libraryNavOrder: s.libraryNavOrder,
        hiddenLibraryViews: s.hiddenLibraryViews,
        foldedPersonIds: s.foldedPersonIds,
        shownPersonIds: s.shownPersonIds,
        gridMode: s.gridMode,
        audioLayout: s.audioLayout,
        audioCardWidth: s.audioCardWidth,
        gridFit: s.gridFit,
        gridAspect: s.gridAspect,
        gridSize: s.gridSize,
        stackSimilar: s.stackSimilar,
        sort: s.sort,
        infoOpen: s.infoOpen,
        infoAdvanced: s.infoAdvanced,
        infoVisual: s.infoVisual,
        weatherVisual: s.weatherVisual,
        timeRuler: s.timeRuler,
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
export interface SpeechDownloadProgress {
  received: number;
  total: number;
  state: "downloading" | "installed" | "failed";
  error?: string | null;
}

export interface ActivityState {
  scan: { storageId: string; phase: "list" | "metadata"; scanned: number; total: number } | null;
  thumbs: { processed: number; total: number } | null;
  faceScan: { active: boolean; processed: number; total: number; facesFound: number };
  petScan: { processed: number; total: number; found: number } | null;
  semanticScan: { processed: number; total: number } | null;
  modelDownload: { active: boolean; model: string; percent: number };
  speechDownloads: Record<string, SpeechDownloadProgress>;
  audioTranscripts: Record<string, TranscriptState>;
  audioBatch: { processed: number; total: number; currentMediaId: string | null } | null;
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
  speechDownloads: {},
  audioTranscripts: {},
  audioBatch: null,
  petsVersion: 0,
  thumbEpoch: 0,
}));

export function bumpThumbEpoch(): void {
  useActivityStore.setState((s) => ({ thumbEpoch: s.thumbEpoch + 1 }));
}
