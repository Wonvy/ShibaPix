import * as Tooltip from "@radix-ui/react-tooltip";
import { useCallback, useEffect, useMemo, useState } from "react";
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
import { SettingsDialog } from "./components/SettingsDialog";
import { StorageView } from "./components/StorageView";
import { TaskQueueDrawer } from "./components/TaskQueueDrawer";
import { TimelineView } from "./components/TimelineView";
import { toast, ToastHost } from "./components/Toast";
import { TopBar } from "./components/TopBar";
import { UpdateDialog, UpdateNotice } from "./components/UpdateDialog";
import { WindowControls } from "./components/WindowControls";
import { accentVars, type ResolvedTheme } from "./lib/accent";
import {
  type Album,
  api,
  type AppStatus,
  type GeoMediaPoint,
  type Job,
  type MediaItem,
  type Person,
  type SpaceStats,
  type StorageLocation,
  subscribeEvents,
} from "./lib/api";
import { useT } from "./lib/i18n";
import { pickDirectory } from "./lib/platform";
import { useUi } from "./lib/store";
import { initUpdater } from "./lib/updater";

export function App() {
  const t = useT();
  const theme = useUi((s) => s.theme);
  const paperGrain = useUi((s) => s.paperGrain);
  const accent = useUi((s) => s.accent);
  const activeView = useUi((s) => s.activeView);
  const activeStorageId = useUi((s) => s.activeStorageId);
  const activeAlbumId = useUi((s) => s.activeAlbumId);
  const activePersonId = useUi((s) => s.activePersonId);
  const mediaTypeFilter = useUi((s) => s.mediaTypeFilter);
  const formatFilter = useUi((s) => s.formatFilter);
  const sort = useUi((s) => s.sort);
  const searchQuery = useUi((s) => s.searchQuery);
  const navigate = useUi((s) => s.navigate);
  const openLightbox = useUi((s) => s.openLightbox);
  const addStorageOpen = useUi((s) => s.addStorageOpen);
  const setAddStorageOpen = useUi((s) => s.setAddStorageOpen);
  const taskDrawerOpen = useUi((s) => s.taskDrawerOpen);
  const setTaskDrawerOpen = useUi((s) => s.setTaskDrawerOpen);
  const clearSelection = useUi((s) => s.clearSelection);

  const [status, setStatus] = useState<AppStatus | null>(null);
  const [storages, setStorages] = useState<StorageLocation[]>([]);
  const [stats, setStats] = useState<SpaceStats | null>(null);
  const [items, setItems] = useState<MediaItem[]>([]);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [persons, setPersons] = useState<Person[]>([]);
  const [geoPoints, setGeoPoints] = useState<GeoMediaPoint[]>([]);
  const [mapFocus, setMapFocus] = useState<{ lat: number; lon: number; mediaId?: string } | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(true);
  const [scanningStorageId, setScanningStorageId] = useState<string | null>(null);
  const [faceScan, setFaceScan] = useState({
    active: false,
    processed: 0,
    total: 0,
    facesFound: 0,
  });
  const [modelDownload, setModelDownload] = useState({
    active: false,
    model: "",
    percent: 0,
  });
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

  const refreshMetadata = useCallback(async () => {
    try {
      const [st, sts, sp, alb, prs, jbs, geo] = await Promise.all([
        api.status(),
        api.listStorages(),
        api.spaceStats(),
        api.listAlbums(),
        api.listPersons(),
        api.listJobs(200),
        api.listGeoPoints(),
      ]);
      setStatus(st);
      setStorages(sts);
      setStats(sp);
      setAlbums(alb);
      setPersons(prs);
      setJobs(jbs);
      setGeoPoints(geo);
    } catch (err) {
      console.error(err);
    }
  }, []);

  const refreshMedia = useCallback(async () => {
    setLoading(true);
    try {
      const isMap = activeView === "map";
      const list = await api.listMedia({
        storage_id: isMap ? null : activeStorageId,
        album_id: activeView === "albums" ? activeAlbumId : null,
        person_id: activeView === "people" ? activePersonId : null,
        media_type:
          isMap
            ? null
            : activeView === "videos"
              ? "video"
              : mediaTypeFilter === "all"
                ? null
                : mediaTypeFilter,
        format: isMap || formatFilter === "all" ? null : formatFilter,
        favorites_only: activeView === "favorites" ? true : undefined,
        query: isMap ? undefined : searchQuery.trim() || undefined,
        sort,
        limit: 10000,
      });
      setItems(list);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }, [
    activeView,
    activeStorageId,
    activeAlbumId,
    activePersonId,
    mediaTypeFilter,
    formatFilter,
    searchQuery,
    sort,
  ]);

  const refreshAll = useCallback(() => {
    void refreshMetadata();
    void refreshMedia();
  }, [refreshMetadata, refreshMedia]);

  useEffect(() => {
    void initUpdater();
    void refreshMetadata();
  }, [refreshMetadata]);

  useEffect(() => {
    void refreshMedia();
  }, [refreshMedia]);

  // Subscribe to real-time Rust Core events
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void subscribeEvents((ev) => {
      if (ev.type === "library_changed") {
        refreshAll();
      } else if (ev.type === "job_updated") {
        void api.listJobs(200).then(setJobs);
        void api.spaceStats().then(setStats);
      } else if (ev.type === "scan_progress") {
        setScanningStorageId(ev.done ? null : ev.storage_id);
        if (ev.done) {
          refreshAll();
        }
      } else if (ev.type === "face_scan_progress") {
        setFaceScan({
          active: !ev.done,
          processed: ev.processed,
          total: ev.total,
          facesFound: ev.faces_found,
        });
        if (ev.error) toast(ev.error, "error");
        if (ev.done) refreshAll();
      } else if (ev.type === "model_download_progress") {
        const pct = ev.total ? Math.min(100, Math.round((ev.downloaded / ev.total) * 100)) : 0;
        setModelDownload({ active: pct < 100, model: ev.model, percent: pct });
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, [refreshAll]);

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
    try {
      await api.setFavorite(ids, favorite);
      refreshAll();
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const handleBatchAction = async (
    action: "album" | "compress" | "transfer" | "rename" | "move" | "copy" | "delete",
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
    if (action === "move" || action === "copy") {
      const target = await pickDirectory();
      if (!target) return;
      try {
        const res =
          action === "move"
            ? await api.batchMove(ids, target)
            : await api.batchCopy(ids, target);
        toast(`${action === "move" ? "Moved" : "Copied"} ${res.succeeded} files`);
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
    (activeView === "people" && Boolean(activePersonId));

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
      case "map":
        return t("map.title");
      case "favorites":
        return t("nav.favorites");
      case "videos":
        return t("nav.videos");
      case "compress":
        return t("nav.compress");
      case "duplicates":
        return t("nav.duplicates");
      case "storage":
        return t("nav.storage");
    }
  }, [activeView, activeStorageId, storages, t]);

  const galleryElement = (
    <TimelineView
      items={items}
      loading={loading}
      hasStorages={storages.length > 0}
      onQuickAddLocal={() => void handleQuickAddLocalFolder()}
      onOpenAddStorage={() => setAddStorageOpen(true)}
      onToggleFavorite={(ids, fav) => void handleToggleFavorite(ids, fav)}
      onBatchAction={(act, ids) => void handleBatchAction(act, ids)}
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
            scanning={Boolean(scanningStorageId)}
            onRescan={() => {
              if (activeStorageId) void api.scanStorage(activeStorageId);
              else void api.scanAllStorages();
            }}
            onQuickAddFolder={() => void handleQuickAddLocalFolder()}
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
                onRefresh={refreshAll}
              >
                {galleryElement}
              </PeopleView>
            ) : activeView === "map" ? (
              <MapView
                points={geoPoints}
                focusCoord={mapFocus}
                onClearFocus={() => setMapFocus(null)}
                onOpenLightbox={(id) => openLightbox(id)}
              />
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
          onRefresh={refreshAll}
        />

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
            refreshAll();
          }}
        />
        <TaskQueueDrawer
          open={taskDrawerOpen}
          onClose={() => setTaskDrawerOpen(false)}
          jobs={jobs}
          paused={Boolean(status?.queue_paused)}
          onRefresh={refreshAll}
        />
        <SettingsDialog status={status} onRefreshStatus={() => void refreshMetadata()} />
        <UpdateNotice currentVersion={status?.version} />
        <UpdateDialog currentVersion={status?.version} />
        <ToastHost />
      </div>
    </Tooltip.Provider>
  );
}
