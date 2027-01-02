import * as Tooltip from "@radix-ui/react-tooltip";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import pkg from "../package.json";
import { AddStorageDialog } from "./components/AddStorageDialog";
import { AlbumsView } from "./components/AlbumsView";
import { AudioView } from "./components/AudioView";
import { BatchDialogs, type BatchModalState } from "./components/BatchDialogs";
import { CloseConfirmDialog } from "./components/CloseConfirmDialog";
import {
  FirstRunStorageModal,
  shouldPromptFirstRunStorage,
  STORAGE_ONBOARDING_KEY,
  STORAGE_ONBOARDING_SETTING,
} from "./components/FirstRunStorageModal";
import { ImportDialog } from "./components/ImportDialog";
import { InspectorDrawer } from "./components/InspectorDrawer";
import { Lightbox } from "./components/Lightbox";
import { NavRail } from "./components/NavRail";
import { PeopleView } from "./components/PeopleView";
import { PetsView } from "./components/PetsView";
import { PhoneDialog } from "./components/PhoneDialog";
import { Slideshow } from "./components/Slideshow";
import { TaskQueueDrawer } from "./components/TaskQueueDrawer";
import { TimelineView } from "./components/TimelineView";
import { toast, ToastHost } from "./components/Toast";
import { TopBar } from "./components/TopBar";
import { isPageShortcut, Spinner } from "./components/ui";
import { UpdateDialog, UpdateNotice } from "./components/UpdateDialog";
import { WindowControls } from "./components/WindowControls";

// Lazy-load secondary views & heavy dialogs (Leaflet map, Vlog editor, Studio, Editor, Settings)
// to keep the initial gallery bundle lean and fast on cold start.
const MapView = lazy(() => import("./components/MapView").then((m) => ({ default: m.MapView })));
const VlogView = lazy(() => import("./components/VlogView").then((m) => ({ default: m.VlogView })));
const VlogTargetDialog = lazy(() => import("./components/VlogView").then((m) => ({ default: m.VlogTargetDialog })));
const CompressView = lazy(() => import("./components/CompressView").then((m) => ({ default: m.CompressView })));
const DuplicatesView = lazy(() => import("./components/DuplicatesView").then((m) => ({ default: m.DuplicatesView })));
const TrashView = lazy(() => import("./components/TrashView").then((m) => ({ default: m.TrashView })));
const StorageView = lazy(() => import("./components/StorageView").then((m) => ({ default: m.StorageView })));
const StudioDialog = lazy(() => import("./components/StudioDialog").then((m) => ({ default: m.StudioDialog })));
const EditDialog = lazy(() => import("./components/EditDialog").then((m) => ({ default: m.EditDialog })));
const VideoTrimDialog = lazy(() =>
  import("./components/VideoTrimDialog").then((m) => ({ default: m.VideoTrimDialog })),
);
const CompareView = lazy(() => import("./components/CompareView").then((m) => ({ default: m.CompareView })));
const SettingsDialog = lazy(() => import("./components/SettingsDialog").then((m) => ({ default: m.SettingsDialog })));
const ShortcutsDialog = lazy(() => import("./components/ShortcutsDialog").then((m) => ({ default: m.ShortcutsDialog })));
const ReassignPersonModal = lazy(() =>
  import("./components/ReassignPersonModal").then((m) => ({ default: m.ReassignPersonModal })),
);

const ViewFallback = (
  <div className="flex flex-1 items-center justify-center text-fg-3">
    <Spinner size={18} />
  </div>
);
import { accentVars, type ResolvedTheme } from "./lib/accent";
import {
  type Album,
  api,
  type AppStatus,
  type CategoryCounts,
  type DirsInfo,
  type GeoMediaPoint,
  type GridItem,
  type Job,
  type Person,
  type PersonGroup,
  type SpaceStats,
  type StorageLocation,
  subscribeEvents,
} from "./lib/api";
import { currentFilter } from "./lib/filters";
import { useLang, useT } from "./lib/i18n";
import { jobMessage, justOver } from "./lib/jobs";
import {
  listenCloseRequested,
  pickDirectory,
  pickMediaFiles,
  syncAppIdentity,
  syncClosePolicy,
} from "./lib/platform";
import { useAudioPlayback } from "./lib/audioPlayback";
import { bumpThumbEpoch, useActivityStore, useUi } from "./lib/store";
import { initUpdater } from "./lib/updater";

/** Run at most once per `ms`, always once more after the last call. */
function useThrottled(fn: () => void, ms: number): () => void {
  const latest = useRef(fn);
  latest.current = fn;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return useCallback(() => {
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      latest.current();
    }, ms);
  }, [ms]);
}

export function App() {
  const t = useT();
  const baseLang = useLang();
  const theme = useUi((s) => s.theme);
  const paperGrain = useUi((s) => s.paperGrain);
  const accent = useUi((s) => s.accent);
  const closeBehavior = useUi((s) => s.closeBehavior);
  const closePrompted = useUi((s) => s.closePrompted);
  const activeView = useUi((s) => s.activeView);
  const activeStorageId = useUi((s) => s.activeStorageId);
  const activeAlbumId = useUi((s) => s.activeAlbumId);
  const activePersonId = useUi((s) => s.activePersonId);
  const activePetId = useUi((s) => s.activePetId);
  const activeSpecies = useUi((s) => s.activeSpecies);
  const mediaTypeFilter = useUi((s) => s.mediaTypeFilter);
  const formatFilter = useUi((s) => s.formatFilter);
  const categoryFilter = useUi((s) => s.categoryFilter);
  const ratingFilter = useUi((s) => s.ratingFilter);
  const moreFilters = useUi((s) => s.moreFilters);
  const sort = useUi((s) => s.sort);
  const searchQuery = useUi((s) => s.searchQuery);
  const semanticSearchMode = useUi((s) => s.semanticSearchMode);
  const navigate = useUi((s) => s.navigate);
  const openLightbox = useUi((s) => s.openLightbox);
  const addStorageOpen = useUi((s) => s.addStorageOpen);
  const setAddStorageOpen = useUi((s) => s.setAddStorageOpen);
  const taskDrawerOpen = useUi((s) => s.taskDrawerOpen);
  const setTaskDrawerOpen = useUi((s) => s.setTaskDrawerOpen);
  const clearSelection = useUi((s) => s.clearSelection);
  const lightboxMediaId = useUi((s) => s.lightboxMediaId);
  const slideshow = useUi((s) => s.slideshow);
  const startSlideshow = useUi((s) => s.startSlideshow);
  const studio = useUi((s) => s.studio);
  const editing = useUi((s) => s.editing);
  const trimmingVideoId = useUi((s) => s.trimmingVideoId);
  const compareIds = useUi((s) => s.compareIds);
  const openStudio = useUi((s) => s.openStudio);
  const settingsOpen = useUi((s) => s.settingsOpen);
  const shortcutsOpen = useUi((s) => s.shortcutsOpen);
  const phoneOpen = useUi((s) => s.phoneOpen);

  const [status, setStatus] = useState<AppStatus | null>(null);
  const [storages, setStorages] = useState<StorageLocation[]>([]);
  const [stats, setStats] = useState<SpaceStats | null>(null);
  const [items, setItems] = useState<GridItem[]>([]);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [persons, setPersons] = useState<Person[]>([]);
  const [personGroups, setPersonGroups] = useState<PersonGroup[]>([]);
  const activePersons = useMemo(() => persons.filter((p) => !p.is_hidden), [persons]);
  const [geoPoints, setGeoPoints] = useState<GeoMediaPoint[]>([]);
  const [mapFocus, setMapFocus] = useState<{ lat: number; lon: number; mediaId?: string } | null>(null);
  const [mapScopeIds, setMapScopeIds] = useState<string[] | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  /** As of the last look, to notice what ended since. */
  const jobsRef = useRef<Job[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [categoryCounts, setCategoryCounts] = useState<CategoryCounts>({});
  const [semanticRankIds, setSemanticRankIds] = useState<string[] | null>(null);
  const [semanticSearching, setSemanticSearching] = useState(false);
  const [libraryVersion, setLibraryVersion] = useState(0);
  const [vlogIds, setVlogIds] = useState<string[] | null>(null);
  const [batchModal, setBatchModal] = useState<BatchModalState>(null);
  const [reassignIds, setReassignIds] = useState<string[] | null>(null);
  const [firstRunDirs, setFirstRunDirs] = useState<DirsInfo | null>(null);

  // Sync ShibaPost theme, paper grain, and contrast-safe accent tokens to <html>
  useEffect(() => {
    const apply = () => {
      const resolved: ResolvedTheme =
        theme === "system"
          ? window.matchMedia("(prefers-color-scheme: light)").matches
            ? "light"
            : "dark"
          : theme;
      document.documentElement.dataset.theme = resolved;
      document.documentElement.dataset.grain = paperGrain ? "on" : "off";
      const vars = accentVars(accent, resolved);
      document.documentElement.style.setProperty("--accent", vars.accent);
      document.documentElement.style.setProperty("--accent-strong", vars.strong);
      document.documentElement.style.setProperty("--accent-soft", vars.soft);
    };
    apply();
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [theme, paperGrain, accent]);

  // Sync window title, HTML lang, tray labels, and Windows Desktop/Start Menu shortcut name with UI language.
  const appName = t("app.name");
  useEffect(() => {
    void syncAppIdentity(baseLang === "zh", appName);
  }, [baseLang, appName]);

  // Sync window close behavior with Tauri (first close prompts the user; defaults to minimizing to tray).
  useEffect(() => {
    void syncClosePolicy(closePrompted ? closeBehavior : "ask");
  }, [closeBehavior, closePrompted]);

  useEffect(() => {
    return listenCloseRequested(() => {
      useUi.getState().setClosePromptOpen(true);
    });
  }, []);

  // First-run data storage location setup: prompt brand-new installs to pick a spacious (non-C) drive
  // before thumbnails, SQLite index, and offline AI models accumulate on the OS drive.
  useEffect(() => {
    const forcePreview =
      typeof window !== "undefined" && new URLSearchParams(window.location.search).has("setup");
    const localDone = !forcePreview && localStorage.getItem(STORAGE_ONBOARDING_KEY) === "1";
    if (localDone) return;

    let alive = true;
    void Promise.all([api.dirsInfo(), api.getSettings(), api.listStorages(), api.spaceStats()])
      .then(([dirsInfo, settings, sts, sp]) => {
        if (!alive) return;
        if (forcePreview) {
          setFirstRunDirs(dirsInfo);
          return;
        }
        const settingDone = String(settings?.[STORAGE_ONBOARDING_SETTING] ?? "") === "1";
        if (
          shouldPromptFirstRunStorage({
            localDone,
            settingDone,
            storageCount: sts.length,
            itemCount: sp?.total_items ?? 0,
            dirsInfo,
          })
        ) {
          setFirstRunDirs(dirsInfo);
        } else {
          // Existing user or already customized: mark locally so future launches skip this check.
          localStorage.setItem(STORAGE_ONBOARDING_KEY, "1");
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // Looks for ffmpeg & co. on every call, so only on start and when settings or the queue change.
  const refreshStatus = useCallback(() => {
    void api.status().then(setStatus).catch(console.error);
  }, []);

  const refreshGeo = useCallback(() => {
    void api.listGeoPoints().then(setGeoPoints).catch(console.error);
  }, []);

  const refreshMetadata = useCallback(async () => {
    try {
      const [sts, sp, alb, prs, grps, jbs, counts] = await Promise.all([
        api.listStorages(),
        api.spaceStats(),
        api.listAlbums(),
        api.listPersons(true),
        api.listPersonGroups(),
        api.listJobs(200),
        api.categoryCounts(activeStorageId),
      ]);
      setStorages(sts);
      setStats(sp);
      setAlbums(alb);
      setPersons(prs);
      setPersonGroups(grps);
      jobsRef.current ??= jbs;
      setJobs(jbs);
      setCategoryCounts(counts);
    } catch (err) {
      console.error(err);
    }
  }, [activeStorageId]);

  const filterState = useMemo(
    () => ({
      activeView,
      activeStorageId,
      activeAlbumId,
      activePersonId,
      activePetId,
      activeSpecies,
      mediaTypeFilter,
      formatFilter,
      categoryFilter,
      ratingFilter,
      moreFilters,
      searchQuery: semanticSearchMode ? "" : searchQuery,
    }),
    [
      activeView,
      activeStorageId,
      activeAlbumId,
      activePersonId,
      activePetId,
      activeSpecies,
      mediaTypeFilter,
      formatFilter,
      categoryFilter,
      ratingFilter,
      moreFilters,
      searchQuery,
      semanticSearchMode,
    ],
  );
  const lastRaw = useRef<string | undefined>(undefined);
  const lastRequest = useRef(0);
  const refreshMedia = useCallback(async () => {
    const request = ++lastRequest.current;
    try {
      const result = await api.listGrid(
        { ...currentFilter(filterState), sort },
        lastRaw.current,
      );
      // A slower answer to an older question must not replace the current one.
      if (request !== lastRequest.current) return;
      if (result) {
        lastRaw.current = result.raw;
        setItems(result.items);
      }
    } catch (err) {
      console.error(err);
    }
    if (request === lastRequest.current) setLoading(false);
  }, [filterState, sort]);

  const refreshAll = useCallback(() => {
    void refreshMetadata();
    void refreshMedia();
  }, [refreshMetadata, refreshMedia]);

  // For messages from outside of drawing, in the language that is set then.
  const textRef = useRef(t);
  textRef.current = t;
  useEffect(() => {
    void api
      .backupStatus()
      .then((s) => {
        if (s.recovered !== null) toast(textRef.current(s.recovered ? "backup.recovered" : "backup.lost"), "error");
      })
      .catch(console.error);
  }, []);

  useEffect(() => {
    void initUpdater();
    refreshStatus();
    refreshGeo();
  }, [refreshStatus, refreshGeo]);

  useEffect(() => {
    void refreshMetadata();
  }, [refreshMetadata]);

  // Typing in the search box should not query once per key.
  const firstLoad = useRef(true);
  useEffect(() => {
    const delay = firstLoad.current || !searchQuery ? 0 : 180;
    firstLoad.current = false;
    const timer = setTimeout(() => void refreshMedia(), delay);
    return () => clearTimeout(timer);
  }, [refreshMedia, searchQuery]);

  const onLibraryChanged = useThrottled(() => {
    refreshAll();
    setLibraryVersion((n) => n + 1);
    if (activeView === "map") refreshGeo();
  }, 400);
  const onFacesUpdated = useThrottled(() => {
    void api.listPersons(true).then(setPersons).catch(console.error);
    const ui = useUi.getState();
    if (ui.activeView === "people" && ui.activePersonId) void refreshMedia();
  }, 1500);
  const onPetsUpdated = useThrottled(() => {
    useActivityStore.setState((s) => ({ petsVersion: s.petsVersion + 1 }));
    const ui = useUi.getState();
    if (ui.activeView === "pets" && (ui.activePetId || ui.activeSpecies)) void refreshMedia();
  }, 2000);
  const onThumbWarmTick = useThrottled(() => {
    bumpThumbEpoch();
  }, 3500);
  const onJobUpdated = useThrottled(() => {
    void api.listJobs(200).then((list) => {
      for (const job of justOver(jobsRef.current, list)) {
        const message = jobMessage(job, textRef.current);
        if (message) toast(message, job.status === "failed" ? "error" : "normal");
      }
      jobsRef.current = list;
      setJobs(list);
    });
    void api.spaceStats().then(setStats);
  }, 500);
  useEffect(() => {
    if (lightboxMediaId || slideshow) {
      useAudioPlayback.getState().pause();
    }
  }, [lightboxMediaId, slideshow]);

  useEffect(() => {
    if (activeView === "map") refreshGeo();
    else setMapScopeIds(null);
  }, [activeView, refreshGeo]);

  // Debounced offline semantic search (Chinese-CLIP text -> image similarity ranking)
  useEffect(() => {
    const q = searchQuery.trim();
    if (!semanticSearchMode || !q) {
      setSemanticRankIds(null);
      setSemanticSearching(false);
      return;
    }
    let alive = true;
    setSemanticSearching(true);
    const timer = setTimeout(() => {
      void api
        .semanticSearch(q, 200, 0.2)
        .then((hits) => {
          if (!alive) return;
          setSemanticRankIds(hits.map((h) => h.id));
        })
        .catch((err) => {
          if (!alive) return;
          setSemanticRankIds([]);
          toast(String(err), "error");
        })
        .finally(() => {
          if (alive) setSemanticSearching(false);
        });
    }, 280);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [semanticSearchMode, searchQuery]);

  // Subscribe to real-time Rust Core events.
  // High-frequency scan progress goes directly into `useActivityStore` so `<App />` and
  // `<TimelineView />` do zero React re-renders while background scanners work.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let alive = true;
    void subscribeEvents((ev) => {
      if (ev.type === "library_changed") {
        onLibraryChanged();
      } else if (ev.type === "faces_updated") {
        onFacesUpdated();
      } else if (ev.type === "pets_updated") {
        onPetsUpdated();
      } else if (ev.type === "show_photos") {
        useUi.getState().showPhotos(ev.ids);
        toast(textRef.current("ai.shown", { n: ev.ids.length }));
      } else if (ev.type === "job_updated") {
        onJobUpdated();
      } else if (ev.type === "scan_progress") {
        useActivityStore.setState({
          scan: ev.done
            ? null
            : { storageId: ev.storage_id, phase: ev.phase, scanned: ev.scanned, total: ev.total },
        });
        if (ev.done) refreshGeo();
      } else if (ev.type === "scan_failed") {
        toast(ev.error, "error");
      } else if (ev.type === "thumb_warm_progress") {
        useActivityStore.setState({
          thumbs: ev.done ? null : { processed: ev.processed, total: ev.total },
        });
        if (ev.done) bumpThumbEpoch();
        else onThumbWarmTick();
      } else if (ev.type === "face_scan_progress") {
        useActivityStore.setState({
          faceScan: {
            active: !ev.done,
            processed: ev.processed,
            total: ev.total,
            facesFound: ev.faces_found,
          },
        });
        if (ev.error) toast(ev.error, "error");
        if (ev.done) onLibraryChanged();
      } else if (ev.type === "videos_unreadable") {
        toast(textRef.current("scan.videosUnreadable", { n: ev.count }), "error");
      } else if (ev.type === "pet_scan_progress") {
        useActivityStore.setState({
          petScan: ev.done ? null : { processed: ev.processed, total: ev.total, found: ev.found },
        });
        if (ev.error) toast(ev.error, "error");
        if (ev.done) onLibraryChanged();
      } else if (ev.type === "semantic_scan_progress") {
        useActivityStore.setState({
          semanticScan: ev.done ? null : { processed: ev.processed, total: ev.total },
        });
        if (ev.error) toast(ev.error, "error");
        if (ev.done) onLibraryChanged();
      } else if (ev.type === "model_download_progress") {
        const pct = ev.total ? Math.min(100, Math.round((ev.downloaded / ev.total) * 100)) : 0;
        useActivityStore.setState({
          modelDownload: { active: pct < 100, model: ev.model, percent: pct },
        });
        if (pct >= 100) {
          refreshStatus();
          if (ev.model === "ffmpeg") bumpThumbEpoch();
        }
      } else if (ev.type === "speech_model_progress") {
        useActivityStore.setState((s) => ({
          speechDownloads: {
            ...s.speechDownloads,
            [ev.id]: {
              received: ev.received,
              total: ev.total,
              state: ev.state,
              error: ev.error,
            },
          },
        }));
        if (ev.state === "installed") {
          refreshStatus();
          toast(textRef.current("speech.installedToast", { name: ev.id }));
        } else if (ev.state === "failed" && ev.error) {
          toast(ev.error, "error");
        }
      } else if (ev.type === "audio_transcript_update") {
        useActivityStore.setState((s) => ({
          audioTranscripts: {
            ...s.audioTranscripts,
            [ev.media_id]: {
              media_id: ev.media_id,
              state: ev.state,
              model: ev.model,
              full_text: ev.full_text,
              cues: ev.cues,
              progress: ev.progress,
              error: ev.error,
            },
          },
        }));
        if (ev.state === "failed" && ev.error) {
          toast(ev.error, "error");
        }
      } else if (ev.type === "audio_batch_progress") {
        useActivityStore.setState({
          audioBatch: ev.done
            ? null
            : { processed: ev.processed, total: ev.total, currentMediaId: ev.current_media_id },
        });
        if (ev.error) {
          toast(ev.error, "error");
        } else if (ev.done && ev.total > 0) {
          toast(textRef.current("audio.batchDone", { n: ev.processed }));
        }
      }
    }).then((fn) => {
      if (alive) unlisten = fn;
      else fn();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [onLibraryChanged, onFacesUpdated, onPetsUpdated, onThumbWarmTick, onJobUpdated, refreshGeo, refreshStatus]);

  // Quick Add Local Folder (Reference mode — one click!)
  const handleQuickAddLocalFolder = async () => {
    const picked = await pickDirectory();
    if (!picked) {
      setAddStorageOpen(true);
      return;
    }
    const name = picked.split(/[\\/]/).filter(Boolean).pop() || "Photos";
    try {
      await api.addStorage({ name, kind: "local", root_path: picked, config: {} });
      toast(t("storage.addedToast", { name }));
      refreshAll();
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const handleToggleFavorite = async (ids: string[], favorite: boolean) => {
    // Show it at once; the reload after the backend's change event settles filtered views.
    const changed = new Set(ids);
    lastRaw.current = undefined;
    setItems((list) => list.map((m) => (changed.has(m.id) ? { ...m, is_favorite: favorite } : m)));
    try {
      await api.setFavorite(ids, favorite);
    } catch (err) {
      toast(String(err), "error");
    }
    refreshAll();
  };

  const handleRate = async (ids: string[], rating: number) => {
    const changed = new Set(ids);
    const prevRatings = new Map<number, string[]>();
    for (const m of items) {
      if (!changed.has(m.id)) continue;
      const arr = prevRatings.get(m.rating) ?? [];
      arr.push(m.id);
      prevRatings.set(m.rating, arr);
    }
    lastRaw.current = undefined;
    setItems((list) => list.map((m) => (changed.has(m.id) ? { ...m, rating } : m)));
    try {
      await api.setRating(ids, rating);
      if (ids.length > 1) {
        toast(t("rating.set", { n: rating }), "normal", {
          label: t("toast.undo"),
          onClick: async () => {
            for (const [oldRating, groupIds] of prevRatings.entries()) {
              await api.setRating(groupIds, oldRating);
            }
            toast(t("toast.undone"));
            refreshAll();
          },
        });
      }
    } catch (err) {
      toast(String(err), "error");
    }
    refreshAll();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ui = useUi.getState();
      if (ui.slideshow || !isPageShortcut(e)) return;
      if (e.key === "?" || e.key === "？") ui.setShortcutsOpen(true);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const handleBatchAction = async (
    action: "album" | "compress" | "transfer" | "rename" | "move" | "copy" | "delete" | "tags" | "vlog" | "time" | "gps",
    ids: string[],
  ) => {
    if (ids.length === 0) return;
    if (action === "compress") {
      const compressible = new Set(items.filter((m) => m.media_type !== "audio").map((m) => m.id));
      const targets = ids.filter((id) => compressible.has(id));
      if (targets.length === 0) {
        toast(t("empty.noMatches"));
        return;
      }
      try {
        await api.enqueueCompress(
          targets,
          { jpeg_quality: 92, convert_heic_to_jpeg: true, png_lossless: true, max_dimension: 0 },
          { codec: "h265", max_height: 1080, crf: 21, audio_bitrate_kbps: 192, hardware_accel: true },
        );
        toast(t("compress.queuedCount", { n: targets.length }));
        clearSelection();
        void api.listJobs(200).then(setJobs);
      } catch (err) {
        toast(String(err), "error");
      }
      return;
    }
    if (action === "vlog") {
      setVlogIds(ids);
      return;
    }
    if (action === "copy") {
      setBatchModal({ kind: "export", ids });
      return;
    }
    if (action === "move") {
      const target = await pickDirectory();
      if (!target) return;
      try {
        const res = await api.batchMove(ids, target);
        toast(t("batch.movedDone", { n: res.succeeded }));
        clearSelection();
        refreshAll();
      } catch (err) {
        toast(String(err), "error");
      }
      return;
    }
    setBatchModal({ kind: action, ids });
  };

  const handleConfirmCleanOriginal = async (mediaId: string) => {
    try {
      await api.confirmCleanOriginal(mediaId);
      toast(t("compress.originalCleaned"));
      refreshAll();
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const activeAlbumObj = useMemo(
    () => (activeView === "albums" && activeAlbumId ? albums.find((a) => a.id === activeAlbumId) ?? null : null),
    [activeView, activeAlbumId, albums],
  );
  const activePersonObj = useMemo(
    () => (activeView === "people" && activePersonId ? persons.find((p) => p.id === activePersonId) ?? null : null),
    [activeView, activePersonId, persons],
  );

  const handleRemoveFromAlbum = async (ids: string[]) => {
    if (!activeAlbumObj || ids.length === 0) return;
    try {
      await api.removeFromAlbum(activeAlbumObj.id, ids);
      toast(t("albums.removedDone", { n: ids.length }));
      clearSelection();
      refreshAll();
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const handleSetAlbumCover = async (mediaId: string) => {
    if (!activeAlbumObj) return;
    try {
      await api.setAlbumCover(activeAlbumObj.id, mediaId);
      toast(t("albums.coverUpdated"));
      refreshMetadata();
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const handleUnassignPersonMedia = async (ids: string[]) => {
    if (!activePersonObj || ids.length === 0) return;
    try {
      await api.unassignPersonMedia(activePersonObj.id, ids);
      toast(t("people.unassignDone", { n: ids.length }));
      clearSelection();
      refreshAll();
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const handleFindSimilar = async (mediaId: string) => {
    if (!status?.semantic_models?.visual_ready) {
      toast(t("semantic.needModels"));
      useUi.getState().openSettings(true, "faces");
      return;
    }
    try {
      const hits = await api.semanticSimilar(mediaId, 60, 0.55);
      if (hits.length === 0) {
        toast(t("semantic.noSimilar"));
        return;
      }
      useUi.getState().showPhotos([mediaId, ...hits.map((h) => h.id)]);
      toast(t("semantic.similarFound", { n: hits.length }));
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const showGalleryControls =
    activeView === "timeline" ||
    activeView === "favorites" ||
    activeView === "videos" ||
    activeView === "audio" ||
    (activeView === "albums" && Boolean(activeAlbumId)) ||
    (activeView === "people" && Boolean(activePersonId)) ||
    (activeView === "pets" && Boolean(activePetId || activeSpecies));

  const topTitle = useMemo(() => {
    if (activeStorageId) {
      return storages.find((s) => s.id === activeStorageId)?.name ?? t("nav.photos");
    }
    switch (activeView) {
      case "timeline":
        return t("nav.photos");
      case "albums":
        return t("nav.albums");
      case "people":
        return t("nav.people");
      case "pets":
        return t("nav.pets");
      case "map":
        return t("map.title");
      case "favorites":
        return t("nav.favorites");
      case "videos":
        return t("nav.videos");
      case "audio":
        return t("nav.audio");
      case "vlog":
        return t("vlog.nav");
      case "compress":
        return t("nav.compress");
      case "duplicates":
        return t("nav.duplicates");
      case "storage":
        return t("nav.storage");
      case "trash":
        return t("trash.title");
    }
  }, [activeView, activeStorageId, storages, t]);

  const displayedItems = useMemo(() => {
    if (!semanticSearchMode || semanticRankIds === null) return items;
    if (semanticRankIds.length === 0) return [];
    const byId = new Map(items.map((m) => [m.id, m]));
    return semanticRankIds.map((id) => byId.get(id)).filter((m): m is GridItem => Boolean(m));
  }, [items, semanticSearchMode, semanticRankIds]);

  const editedItem = useMemo(() => (editing ? items.find((m) => m.id === editing) : undefined), [editing, items]);
  const trimmingVideoItem = useMemo(
    () => (trimmingVideoId ? items.find((m) => m.id === trimmingVideoId) : undefined),
    [trimmingVideoId, items],
  );

  const lightboxItems = useMemo(() => {
    if (activeView !== "map" || !mapScopeIds || mapScopeIds.length === 0) return displayedItems;
    const byId = new Map(items.map((m) => [m.id, m]));
    const scoped = mapScopeIds.map((id) => byId.get(id)).filter((m): m is GridItem => Boolean(m));
    return scoped.length > 0 ? scoped : displayedItems;
  }, [activeView, mapScopeIds, items, displayedItems]);

  const actionsRef = useRef({
    quickAddLocalFolder: handleQuickAddLocalFolder,
    toggleFavorite: handleToggleFavorite,
    batchAction: handleBatchAction,
    rate: handleRate,
    removeFromAlbum: handleRemoveFromAlbum,
    setAlbumCover: handleSetAlbumCover,
    unassignPersonMedia: handleUnassignPersonMedia,
    findSimilar: handleFindSimilar,
    refreshAll,
  });
  actionsRef.current = {
    quickAddLocalFolder: handleQuickAddLocalFolder,
    toggleFavorite: handleToggleFavorite,
    batchAction: handleBatchAction,
    rate: handleRate,
    removeFromAlbum: handleRemoveFromAlbum,
    setAlbumCover: handleSetAlbumCover,
    unassignPersonMedia: handleUnassignPersonMedia,
    findSimilar: handleFindSimilar,
    refreshAll,
  };

  const stableActions = useMemo(
    () => ({
      quickAddLocal: () => void actionsRef.current.quickAddLocalFolder(),
      refresh: () => actionsRef.current.refreshAll(),
      openAddStorage: () => useUi.getState().setAddStorageOpen(true),
      toggleFavorite: (ids: string[], fav: boolean) => void actionsRef.current.toggleFavorite(ids, fav),
      batchAction: (
        act: "album" | "compress" | "transfer" | "rename" | "move" | "copy" | "delete" | "tags" | "vlog" | "time" | "gps",
        ids: string[],
      ) => void actionsRef.current.batchAction(act, ids),
      rate: (ids: string[], rating: number) => void actionsRef.current.rate(ids, rating),
      playSelection: (ids: string[] | null) => useUi.getState().startSlideshow(ids),
      playTopBar: () => {
        const { selectedIds, startSlideshow: play } = useUi.getState();
        play(selectedIds.length > 1 ? selectedIds : null);
      },
      rescan: () => {
        const { activeStorageId: sid } = useUi.getState();
        if (sid) void api.scanStorage(sid);
        else void api.scanAllStorages();
      },
      importFiles: () =>
        void pickMediaFiles(textRef.current("import.filter")).then((paths) => {
          if (paths.length > 0) useUi.getState().setImportPaths(paths);
        }),
      removeFromAlbum: (ids: string[]) => void actionsRef.current.removeFromAlbum(ids),
      setAlbumCover: (id: string) => void actionsRef.current.setAlbumCover(id),
      unassignPersonMedia: (ids: string[]) => void actionsRef.current.unassignPersonMedia(ids),
      reassignPersonMedia: (ids: string[]) => setReassignIds(ids),
      findSimilar: (id: string) => void actionsRef.current.findSimilar(id),
    }),
    [],
  );

  const galleryElement = (
    <TimelineView
      items={displayedItems}
      loading={loading}
      hasStorages={storages.length > 0}
      activeAlbum={activeAlbumObj}
      activePerson={activePersonObj}
      persons={persons}
      onQuickAddLocal={stableActions.quickAddLocal}
      onOpenAddStorage={stableActions.openAddStorage}
      onToggleFavorite={stableActions.toggleFavorite}
      onBatchAction={stableActions.batchAction}
      onRate={stableActions.rate}
      onOpenStudio={openStudio}
      onPlay={stableActions.playSelection}
      onRemoveFromAlbum={stableActions.removeFromAlbum}
      onSetAlbumCover={stableActions.setAlbumCover}
      onUnassignPersonMedia={stableActions.unassignPersonMedia}
      onReassignPersonMedia={stableActions.reassignPersonMedia}
      onFindSimilar={stableActions.findSimilar}
      ffmpegMissing={status !== null && !status.tools.ffmpeg_path}
      onFfmpegInstalled={refreshStatus}
    />
  );

  const appVersion = status?.version ?? pkg.version;

  return (
    <Tooltip.Provider delayDuration={320}>
      <div className="flex h-full w-full overflow-hidden bg-bg text-fg">
        <WindowControls />

        {/* Left Slim Navigation Rail */}
        <NavRail
          appVersion={appVersion}
          storages={storages}
          stats={stats}
          geoCount={geoPoints.length}
          jobs={jobs}
          onQuickAddLocalFolder={stableActions.quickAddLocal}
          onRefresh={stableActions.refresh}
        />

        {/* Right Photo-First Main Workspace */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <TopBar
            title={topTitle}
            count={showGalleryControls ? displayedItems.length : undefined}
            showGalleryControls={showGalleryControls}
            categoryCounts={categoryCounts}
            semanticReady={Boolean(status?.semantic_models?.ready)}
            semanticSearching={semanticSearching}
            onPlay={stableActions.playTopBar}
            canPlay={displayedItems.length > 0}
            onRescan={stableActions.rescan}
            onQuickAddFolder={stableActions.quickAddLocal}
            onImport={stableActions.importFiles}
          />

          <div className="flex min-h-0 flex-1 overflow-hidden">
            {activeView === "albums" ? (
              <AlbumsView
                albums={albums}
                persons={persons}
                activeAlbumId={activeAlbumId}
                onSelectAlbum={(id) => navigate("albums", { albumId: id })}
                onOpenPerson={(id) => navigate("people", { personId: id })}
                onRefresh={refreshAll}
              >
                {galleryElement}
              </AlbumsView>
            ) : activeView === "people" ? (
              <PeopleView
                persons={persons}
                groups={personGroups}
                albums={albums}
                activePersonId={activePersonId}
                modelStatus={status?.face_models ?? null}
                onSelectPerson={(id) => navigate("people", { personId: id })}
                onOpenAlbum={(id) => navigate("albums", { albumId: id })}
                onRefresh={() => {
                  refreshAll();
                  refreshStatus();
                }}
              >
                {galleryElement}
              </PeopleView>
            ) : activeView === "pets" ? (
              <PetsView
                petId={activePetId}
                species={activeSpecies}
                version={libraryVersion}
                onNavigate={(to) => navigate("pets", to)}
              >
                {galleryElement}
              </PetsView>
            ) : activeView === "audio" ? (
              <AudioView
                items={displayedItems}
                loading={loading}
                hasStorages={storages.length > 0}
                storages={storages}
                speechReady={Boolean(status?.speech_ready)}
                speechSelected={status?.speech_selected ?? null}
                onQuickAddLocal={stableActions.quickAddLocal}
                onOpenAddStorage={stableActions.openAddStorage}
                onToggleFavorite={stableActions.toggleFavorite}
                onBatchAction={stableActions.batchAction}
                onRate={stableActions.rate}
              />
            ) : activeView === "map" ? (
              <Suspense fallback={ViewFallback}>
                <MapView
                  points={geoPoints}
                  focusCoord={mapFocus}
                  onClearFocus={() => setMapFocus(null)}
                  onOpenLightbox={(id, scope) => {
                    setMapScopeIds(scope ?? null);
                    openLightbox(id);
                  }}
                  onRefresh={() => {
                    refreshGeo();
                    refreshAll();
                  }}
                />
              </Suspense>
            ) : activeView === "vlog" ? (
              <Suspense fallback={ViewFallback}>
                <VlogView jobs={jobs} version={libraryVersion} />
              </Suspense>
            ) : activeView === "compress" ? (
              <Suspense fallback={ViewFallback}>
                <CompressView
                  items={items}
                  jobs={jobs}
                  status={status}
                  categoryCounts={categoryCounts}
                  onRefresh={refreshAll}
                  onOpenCompare={(id) => openLightbox(id, true)}
                />
              </Suspense>
            ) : activeView === "duplicates" ? (
              <Suspense fallback={ViewFallback}>
                <DuplicatesView onRefreshLibrary={refreshAll} />
              </Suspense>
            ) : activeView === "trash" ? (
              <Suspense fallback={ViewFallback}>
                <TrashView onRefreshLibrary={refreshAll} />
              </Suspense>
            ) : activeView === "storage" ? (
              <Suspense fallback={ViewFallback}>
                <StorageView
                  stats={stats}
                  onAddStorage={() => setAddStorageOpen(true)}
                  onRefresh={refreshAll}
                  onOpenPhoto={(id) => {
                    navigate("timeline");
                    openLightbox(id);
                  }}
                />
              </Suspense>
            ) : (
              galleryElement
            )}

            {/* On-demand Slide-over Inspector Drawer */}
            {(showGalleryControls || activeView === "map") && (
              <InspectorDrawer
                storages={storages}
                version={libraryVersion}
                onOpenCompare={(id) => openLightbox(id, true)}
                onConfirmCleanOriginal={(id) => void handleConfirmCleanOriginal(id)}
                onSelectPerson={(pid) => navigate("people", { personId: pid })}
                onSelectPet={(petId) => navigate("pets", { petId })}
                onViewOnMap={(lat, lon, mid) => {
                  setMapFocus({ lat, lon, mediaId: mid });
                  navigate("map");
                }}
                onEditTime={(id, ts) => setBatchModal({ kind: "time", ids: [id], initialTs: ts })}
                onEditLocation={(id, lat, lon, place) =>
                  setBatchModal({
                    kind: "gps",
                    ids: [id],
                    initialLat: lat,
                    initialLon: lon,
                    initialPlace: place,
                  })
                }
                onMatchGpx={(id) => setBatchModal({ kind: "gpx", ids: [id] })}
              />
            )}
          </div>
        </div>

        {/* Full-screen Immersive Lightbox */}
        <Lightbox
          items={lightboxItems}
          persons={activePersons}
          onToggleFavorite={(ids, fav) => void handleToggleFavorite(ids, fav)}
          onRate={(ids, rating) => void handleRate(ids, rating)}
          onDelete={(ids) => void handleBatchAction("delete", ids)}
          onRefresh={refreshAll}
          onFfmpegInstalled={refreshStatus}
          onViewOnMap={(lat, lon, mid) => {
            openLightbox(null);
            setMapFocus({ lat, lon, mediaId: mid });
            navigate("map");
          }}
          onEditTime={(id, ts) => setBatchModal({ kind: "time", ids: [id], initialTs: ts })}
          onEditLocation={(id, lat, lon, place) =>
            setBatchModal({
              kind: "gps",
              ids: [id],
              initialLat: lat,
              initialLon: lon,
              initialPlace: place,
            })
          }
        />

        {slideshow && items.length > 0 && <Slideshow items={items} />}
        <Suspense fallback={null}>
          {studio && <StudioDialog items={items} />}
          {editedItem && (
            <EditDialog
              key={editedItem.id}
              item={editedItem}
              onSaved={() => {
                // Draw everything anew, since an edited photo keeps its id.
                lastRaw.current = undefined;
                refreshAll();
              }}
            />
          )}
          {trimmingVideoItem && (
            <VideoTrimDialog
              key={trimmingVideoItem.id}
              item={trimmingVideoItem}
              onSaved={() => {
                lastRaw.current = undefined;
                refreshAll();
              }}
            />
          )}
          {compareIds && compareIds.length >= 2 && (
            <CompareView
              items={items}
              onToggleFavorite={(ids, fav) => void handleToggleFavorite(ids, fav)}
              onRate={(ids, rating) => void handleRate(ids, rating)}
              onDelete={(ids) => void handleBatchAction("delete", ids)}
            />
          )}
          {vlogIds && <VlogTargetDialog ids={vlogIds} onClose={() => setVlogIds(null)} />}
          {settingsOpen && (
            <SettingsDialog status={status} onRefreshStatus={refreshStatus} />
          )}
          {shortcutsOpen && <ShortcutsDialog />}
          {phoneOpen && <PhoneDialog />}
          {reassignIds && activePersonObj && (
            <ReassignPersonModal
              open
              fromPerson={activePersonObj}
              mediaIds={reassignIds}
              persons={persons}
              onClose={() => setReassignIds(null)}
              onDone={() => {
                clearSelection();
                refreshAll();
              }}
            />
          )}
        </Suspense>

        {/* Dialogs & Overlays */}
        <AddStorageDialog
          open={addStorageOpen}
          onClose={() => setAddStorageOpen(false)}
          onAdded={refreshAll}
        />
        <BatchDialogs
          modal={batchModal}
          items={items}
          albums={albums}
          storages={storages}
          onClose={() => setBatchModal(null)}
          onDone={() => {
            clearSelection();
            refreshGeo();
            refreshAll();
          }}
        />
        <ImportDialog albums={albums} storages={storages} />
        <TaskQueueDrawer
          open={taskDrawerOpen}
          onClose={() => setTaskDrawerOpen(false)}
          jobs={jobs}
          paused={Boolean(status?.queue_paused)}
          onRefresh={() => {
            refreshAll();
            refreshStatus();
          }}
        />
        <UpdateNotice currentVersion={appVersion} />
        <UpdateDialog currentVersion={appVersion} />
        <CloseConfirmDialog />
        <FirstRunStorageModal
          open={firstRunDirs !== null}
          dirsInfo={firstRunDirs}
          onDone={() => {
            setFirstRunDirs(null);
            refreshStatus();
          }}
        />
        <ToastHost />
      </div>
    </Tooltip.Provider>
  );
}
