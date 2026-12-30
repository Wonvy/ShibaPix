import { create } from "zustand";
import { persist } from "zustand/middleware";
import { DEFAULT_ACCENT, PAPER_DEFAULT_ACCENT } from "./accent";

export type ThemePref = "system" | "dark" | "light" | "paper";
export type LangPref = "system" | "zh" | "en" | `pack:${string}`;
export type ActiveView =
  | "timeline"
  | "albums"
  | "people"
  | "map"
  | "favorites"
  | "videos"
  | "compress"
  | "duplicates"
  | "storage";

export type GridMode = "justified" | "square";
export type MediaSort = "taken_desc" | "taken_asc" | "size_desc" | "name_asc";
export type SettingsTab = "appearance" | "language" | "media" | "faces" | "cache" | "about";

interface UiState {
  theme: ThemePref;
  paperGrain: boolean;
  accent: string;
  lang: LangPref;
  sidebarCollapsed: boolean;
  gridMode: GridMode;
  gridSize: number; // 130..320 px target row/cell size
  activeView: ActiveView;
  activeStorageId: string | null;
  activeAlbumId: string | null;
  activePersonId: string | null;
  mediaTypeFilter: "all" | "image" | "video";
  formatFilter: "all" | "heic" | "raw" | "jpeg" | "png";
  sort: MediaSort;
  searchQuery: string;
  selectedIds: string[];
  inspectorOpen: boolean;
  inspectorMediaId: string | null;
  lightboxMediaId: string | null;
  lightboxCompare: boolean;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  addStorageOpen: boolean;
  taskDrawerOpen: boolean;

  setTheme: (theme: ThemePref) => void;
  setPaperGrain: (on: boolean) => void;
  setAccent: (accent: string) => void;
  setLang: (lang: LangPref) => void;
  toggleSidebar: () => void;
  setGridMode: (mode: GridMode) => void;
  setGridSize: (size: number) => void;
  navigate: (view: ActiveView, opts?: { storageId?: string | null; albumId?: string | null; personId?: string | null }) => void;
  setMediaTypeFilter: (f: "all" | "image" | "video") => void;
  setFormatFilter: (f: "all" | "heic" | "raw" | "jpeg" | "png") => void;
  setSort: (sort: MediaSort) => void;
  setSearchQuery: (q: string) => void;
  setSelectedIds: (ids: string[]) => void;
  toggleSelect: (id: string) => void;
  clearSelection: () => void;
  setInspectorOpen: (open: boolean, mediaId?: string | null) => void;
  openLightbox: (mediaId: string | null, compare?: boolean) => void;
  openSettings: (open: boolean, tab?: SettingsTab) => void;
  setAddStorageOpen: (open: boolean) => void;
  setTaskDrawerOpen: (open: boolean) => void;
}

export const useUi = create<UiState>()(
  persist(
    (set) => ({
      theme: "dark",
      paperGrain: true,
      accent: DEFAULT_ACCENT,
      lang: "system",
      sidebarCollapsed: false,
      gridMode: "justified",
      gridSize: 210,
      activeView: "timeline",
      activeStorageId: null,
      activeAlbumId: null,
      activePersonId: null,
      mediaTypeFilter: "all",
      formatFilter: "all",
      sort: "taken_desc",
      searchQuery: "",
      selectedIds: [],
      inspectorOpen: false,
      inspectorMediaId: null,
      lightboxMediaId: null,
      lightboxCompare: false,
      settingsOpen: false,
      settingsTab: "appearance",
      addStorageOpen: false,
      taskDrawerOpen: false,

      setTheme: (theme) =>
        set((s) => ({
          theme,
          accent:
            theme === "paper" && s.accent === DEFAULT_ACCENT
              ? PAPER_DEFAULT_ACCENT
              : theme !== "paper" && s.accent === PAPER_DEFAULT_ACCENT
                ? DEFAULT_ACCENT
                : s.accent,
        })),
      setPaperGrain: (paperGrain) => set({ paperGrain }),
      setAccent: (accent) => set({ accent }),
      setLang: (lang) => set({ lang }),
      toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
      setGridMode: (gridMode) => set({ gridMode }),
      setGridSize: (gridSize) => set({ gridSize: Math.max(120, Math.min(340, gridSize)) }),
      navigate: (activeView, opts) =>
        set({
          activeView,
          activeStorageId: opts?.storageId ?? null,
          activeAlbumId: opts?.albumId ?? null,
          activePersonId: opts?.personId ?? null,
          selectedIds: [],
        }),
      setMediaTypeFilter: (mediaTypeFilter) => set({ mediaTypeFilter }),
      setFormatFilter: (formatFilter) => set({ formatFilter }),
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
      openSettings: (settingsOpen, tab) =>
        set((s) => ({ settingsOpen, settingsTab: tab ?? s.settingsTab })),
      setAddStorageOpen: (addStorageOpen) => set({ addStorageOpen }),
      setTaskDrawerOpen: (taskDrawerOpen) => set({ taskDrawerOpen }),
    }),
    {
      name: "shibapix.ui",
      partialize: (s) => ({
        theme: s.theme,
        paperGrain: s.paperGrain,
        accent: s.accent,
        lang: s.lang,
        sidebarCollapsed: s.sidebarCollapsed,
        gridMode: s.gridMode,
        gridSize: s.gridSize,
        sort: s.sort,
      }),
    },
  ),
);
