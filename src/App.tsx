import * as Tooltip from "@radix-ui/react-tooltip";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AddStorageDialog } from "./components/AddStorageDialog";
import { AlbumsView } from "./components/AlbumsView";
import { BatchDialogs, type BatchModalState } from "./components/BatchDialogs";
import { CompressView } from "./components/CompressView";
import { DuplicatesView } from "./components/DuplicatesView";
import { InspectorDrawer } from "./components/InspectorDrawer";
import { Lightbox } from "./components/Lightbox";
import { MapView } from "./components/MapView";
import { NavRail } from "./components/NavRail";
import { PeopleView } from "./components/PeopleView";
import { type PetScan, PetsView } from "./components/PetsView";
import { PhoneDialog } from "./components/PhoneDialog";
import { SettingsDialog } from "./components/SettingsDialog";
import { ShortcutsDialog } from "./components/ShortcutsDialog";
import { Slideshow } from "./components/Slideshow";
import { StorageView } from "./components/StorageView";
import { EditDialog } from "./components/EditDialog";
import { StudioDialog } from "./components/StudioDialog";
import { ImportDialog } from "./components/ImportDialog";
import { TaskQueueDrawer } from "./components/TaskQueueDrawer";
import { TimelineView } from "./components/TimelineView";
import { toast, ToastHost } from "./components/Toast";
import { TrashView } from "./components/TrashView";
import { TopBar } from "./components/TopBar";
import { isPageShortcut } from "./components/ui";
import { UpdateDialog, UpdateNotice } from "./components/UpdateDialog";
import { VlogTargetDialog, VlogView } from "./components/VlogView";
import { WindowControls } from "./components/WindowControls";
import { accentVars, type ResolvedTheme } from "./lib/accent";
import {
  type Album,
  api,
  type AppStatus,
  type CategoryCounts,
  type GeoMediaPoint,
  type GridItem,
  type Job,
  type Person,
  type SpaceStats,
  type StorageLocation,
  subscribeEvents,
} from "./lib/api";
import { currentFilter } from "./lib/filters";
import { useT } from "./lib/i18n";
import { jobMessage, justOver } from "./lib/jobs";
import { pickDirectory, pickMediaFiles } from "./lib/platform";
import { useUi } from "./lib/store";
import { initUpdater } from "./lib/updater";

interface ScanState {
  storageId: string;
  phase: "list" | "metadata";
  scanned: number;
  total: number;
}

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
  const theme = useUi((s) => s.theme);
  const paperGrain = useUi((s) => s.paperGrain);
  const accent = useUi((s) => s.accent);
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
  const navigate = useUi((s) => s.navigate);
  const openLightbox = useUi((s) => s.openLightbox);
  const addStorageOpen = useUi((s) => s.addStorageOpen);
  const setAddStorageOpen = useUi((s) => s.setAddStorageOpen);
  const taskDrawerOpen = useUi((s) => s.taskDrawerOpen);
  const setTaskDrawerOpen = useUi((s) => s.setTaskDrawerOpen);
  const clearSelection = useUi((s) => s.clearSelection);
  const slideshow = useUi((s) => s.slideshow);
  const startSlideshow = useUi((s) => s.startSlideshow);
  const studio = useUi((s) => s.studio);
  const editing = useUi((s) => s.editing);
  const openStudio = useUi((s) => s.openStudio);

  const [status, setStatus] = useState<AppStatus | null>(null);
  const [storages, setStorages] = useState<StorageLocation[]>([]);
  const [stats, setStats] = useState<SpaceStats | null>(null);
  const [items, setItems] = useState<GridItem[]>([]);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [persons, setPersons] = useState<Person[]>([]);
  const [geoPoints, setGeoPoints] = useState<GeoMediaPoint[]>([]);
  const [mapFocus, setMapFocus] = useState<{ lat: number; lon: number; mediaId?: string } | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  /** As of the last look, to notice what ended since. */
  const jobsRef = useRef<Job[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [categoryCounts, setCategoryCounts] = useState<CategoryCounts>({});
  const [scan, setScan] = useState<ScanState | null>(null);
  const [thumbs, setThumbs] = useState<{ processed: number; total: number } | null>(null);
  const scanningStorageId = scan?.storageId ?? null;
  const [faceScan, setFaceScan] = useState({
    active: false,
    processed: 0,
    total: 0,
    facesFound: 0,
  });
  const [petScan, setPetScan] = useState<PetScan | null>(null);
  const [libraryVersion, setLibraryVersion] = useState(0);
  const [modelDownload, setModelDownload] = useState({
    active: false,
    model: "",
    percent: 0,
  });
  const [vlogIds, setVlogIds] = useState<string[] | null>(null);
  const [batchModal, setBatchModal] = useState<BatchModalState>(null);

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

  // Looks for ffmpeg & co. on every call, so only on start and when settings or the queue change.
  const refreshStatus = useCallback(() => {
    void api.status().then(setStatus).catch(console.error);
  }, []);

  const refreshGeo = useCallback(() => {
    void api.listGeoPoints().then(setGeoPoints).catch(console.error);
  }, []);

  const refreshMetadata = useCallback(async () => {
    try {
      const [sts, sp, alb, prs, jbs, counts] = await Promise.all([
        api.listStorages(),
        api.spaceStats(),
        api.listAlbums(),
        api.listPersons(),
        api.listJobs(200),
        api.categoryCounts(activeStorageId),
      ]);
      setStorages(sts);
      setStats(sp);
      setAlbums(alb);
      setPersons(prs);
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
      searchQuery,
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
    if (activeView === "map") refreshGeo();
  }, [activeView, refreshGeo]);

  // Subscribe to real-time Rust Core events
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let alive = true;
    void subscribeEvents((ev) => {
      if (ev.type === "library_changed") {
        onLibraryChanged();
      } else if (ev.type === "show_photos") {
        useUi.getState().showPhotos(ev.ids);
        toast(textRef.current("ai.shown", { n: ev.ids.length }));
      } else if (ev.type === "job_updated") {
        onJobUpdated();
      } else if (ev.type === "scan_progress") {
        setScan(
          ev.done ? null : { storageId: ev.storage_id, phase: ev.phase, scanned: ev.scanned, total: ev.total },
        );
        if (ev.done) refreshGeo();
      } else if (ev.type === "scan_failed") {
        toast(ev.error, "error");
      } else if (ev.type === "thumb_warm_progress") {
        setThumbs(ev.done ? null : { processed: ev.processed, total: ev.total });
      } else if (ev.type === "face_scan_progress") {
        setFaceScan({
          active: !ev.done,
          processed: ev.processed,
          total: ev.total,
          facesFound: ev.faces_found,
        });
        if (ev.error) toast(ev.error, "error");
        if (ev.done) onLibraryChanged();
      } else if (ev.type === "videos_unreadable") {
        toast(textRef.current("scan.videosUnreadable", { n: ev.count }), "error");
      } else if (ev.type === "pet_scan_progress") {
        setPetScan(ev.done ? null : { processed: ev.processed, total: ev.total, found: ev.found });
        if (ev.error) toast(ev.error, "error");
        if (ev.done) onLibraryChanged();
      } else if (ev.type === "model_download_progress") {
        const pct = ev.total ? Math.min(100, Math.round((ev.downloaded / ev.total) * 100)) : 0;
        setModelDownload({ active: pct < 100, model: ev.model, percent: pct });
        if (pct >= 100) refreshStatus();
      }
    }).then((fn) => {
      if (alive) unlisten = fn;
      else fn();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [onLibraryChanged, onJobUpdated, refreshGeo, refreshStatus]);

  const activity = scan
    ? scan.phase === "list"
      ? t("scan.listing", { n: scan.scanned })
      : t("scan.metadata", { n: scan.scanned, total: scan.total })
    : thumbs && thumbs.total > 0
      ? t("scan.thumbs", { n: thumbs.processed, total: thumbs.total })
      : faceScan.active && faceScan.total > 0
        ? t("scan.faces", { n: faceScan.processed, total: faceScan.total })
        : petScan && petScan.total > 0
          ? t("scan.pets", { n: petScan.processed, total: petScan.total })
          : null;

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
      toast(`${name} added (Reference Mode)`);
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
    lastRaw.current = undefined;
    setItems((list) => list.map((m) => (changed.has(m.id) ? { ...m, rating } : m)));
    try {
      await api.setRating(ids, rating);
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
    action: "album" | "compress" | "transfer" | "rename" | "move" | "copy" | "delete" | "tags" | "vlog",
    ids: string[],
  ) => {
    if (ids.length === 0) return;
    if (action === "compress") {
      try {
        await api.enqueueCompress(
          ids,
          { jpeg_quality: 92, convert_heic_to_jpeg: true, png_lossless: true, max_dimension: 0 },
          { codec: "h265", max_height: 1080, crf: 21, audio_bitrate_kbps: 192 },
        );
        toast(`${ids.length} items queued for compression`);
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
        toast(`Moved ${res.succeeded} files`);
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

  const showGalleryControls =
    activeView === "timeline" ||
    activeView === "favorites" ||
    activeView === "videos" ||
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

  const editedItem = useMemo(() => (editing ? items.find((m) => m.id === editing) : undefined), [editing, items]);

  const galleryElement = (
    <TimelineView
      items={items}
      loading={loading}
      hasStorages={storages.length > 0}
      onQuickAddLocal={() => void handleQuickAddLocalFolder()}
      onOpenAddStorage={() => setAddStorageOpen(true)}
      onToggleFavorite={(ids, fav) => void handleToggleFavorite(ids, fav)}
      onBatchAction={(act, ids) => void handleBatchAction(act, ids)}
      onRate={(ids, rating) => void handleRate(ids, rating)}
      onOpenStudio={openStudio}
      onPlay={(ids) => startSlideshow(ids)}
    />
  );

  return (
    <Tooltip.Provider delayDuration={320}>
      <div className="flex h-full w-full overflow-hidden bg-bg text-fg">
        <WindowControls />

        {/* Left Slim Navigation Rail */}
        <NavRail
          storages={storages}
          stats={stats}
          geoCount={geoPoints.length}
          jobs={jobs}
          scanningStorageId={scanningStorageId}
          onQuickAddLocalFolder={() => void handleQuickAddLocalFolder()}
        />

        {/* Right Photo-First Main Workspace */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <TopBar
            title={topTitle}
            count={showGalleryControls ? items.length : undefined}
            showGalleryControls={showGalleryControls}
            scanning={scan !== null}
            activity={activity}
            categoryCounts={categoryCounts}
            onPlay={() => {
              const { selectedIds } = useUi.getState();
              startSlideshow(selectedIds.length > 1 ? selectedIds : null);
            }}
            canPlay={items.length > 0}
            onRescan={() => {
              if (activeStorageId) void api.scanStorage(activeStorageId);
              else void api.scanAllStorages();
            }}
            onQuickAddFolder={() => void handleQuickAddLocalFolder()}
            onImport={() =>
              void pickMediaFiles(t("import.filter")).then((paths) => {
                if (paths.length > 0) useUi.getState().setImportPaths(paths);
              })
            }
          />

          <div className="flex min-h-0 flex-1 overflow-hidden">
            {activeView === "albums" ? (
              <AlbumsView
                albums={albums}
                activeAlbumId={activeAlbumId}
                onSelectAlbum={(id) => navigate("albums", { albumId: id })}
                onRefresh={refreshAll}
              >
                {galleryElement}
              </AlbumsView>
            ) : activeView === "people" ? (
              <PeopleView
                persons={persons}
                activePersonId={activePersonId}
                modelStatus={status?.face_models ?? null}
                faceScan={faceScan}
                modelDownload={modelDownload}
                onSelectPerson={(id) => navigate("people", { personId: id })}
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
                scan={petScan}
                version={libraryVersion}
                modelDownload={modelDownload}
                onNavigate={(to) => navigate("pets", to)}
              >
                {galleryElement}
              </PetsView>
            ) : activeView === "map" ? (
              <MapView
                points={geoPoints}
                focusCoord={mapFocus}
                onClearFocus={() => setMapFocus(null)}
                onOpenLightbox={(id) => openLightbox(id)}
              />
            ) : activeView === "vlog" ? (
              <VlogView jobs={jobs} version={libraryVersion} />
            ) : activeView === "compress" ? (
              <CompressView
                items={items}
                jobs={jobs}
                status={status}
                onRefresh={refreshAll}
                onOpenCompare={(id) => openLightbox(id, true)}
              />
            ) : activeView === "duplicates" ? (
              <DuplicatesView onRefreshLibrary={refreshAll} />
            ) : activeView === "trash" ? (
              <TrashView onRefreshLibrary={refreshAll} />
            ) : activeView === "storage" ? (
              <StorageView
                stats={stats}
                onAddStorage={() => setAddStorageOpen(true)}
                onRefresh={refreshAll}
              />
            ) : (
              galleryElement
            )}

            {/* On-demand Slide-over Inspector Drawer */}
            {(showGalleryControls || activeView === "map") && (
              <InspectorDrawer
                storages={storages}
                onOpenCompare={(id) => openLightbox(id, true)}
                onConfirmCleanOriginal={(id) => void handleConfirmCleanOriginal(id)}
                onSelectPerson={(pid) => navigate("people", { personId: pid })}
                onSelectPet={(petId) => navigate("pets", { petId })}
                onViewOnMap={(lat, lon, mid) => {
                  setMapFocus({ lat, lon, mediaId: mid });
                  navigate("map");
                }}
              />
            )}
          </div>
        </div>

        {/* Full-screen Immersive Lightbox */}
        <Lightbox
          items={items}
          persons={persons}
          onToggleFavorite={(ids, fav) => void handleToggleFavorite(ids, fav)}
          onRate={(ids, rating) => void handleRate(ids, rating)}
          onDelete={(ids) => void handleBatchAction("delete", ids)}
          onRefresh={refreshAll}
        />

        {slideshow && items.length > 0 && <Slideshow items={items} />}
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

        {/* Dialogs & Overlays */}
        <AddStorageDialog
          open={addStorageOpen}
          onClose={() => setAddStorageOpen(false)}
          onAdded={refreshAll}
        />
        {vlogIds && <VlogTargetDialog ids={vlogIds} onClose={() => setVlogIds(null)} />}
        <BatchDialogs
          modal={batchModal}
          items={items}
          albums={albums}
          storages={storages}
          onClose={() => setBatchModal(null)}
          onDone={() => {
            clearSelection();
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
        <SettingsDialog status={status} onRefreshStatus={refreshStatus} />
        <ShortcutsDialog />
        <PhoneDialog />
        <UpdateNotice currentVersion={status?.version} />
        <UpdateDialog currentVersion={status?.version} />
        <ToastHost />
      </div>
    </Tooltip.Provider>
  );
}
