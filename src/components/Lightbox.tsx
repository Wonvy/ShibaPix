import {
  ArrowLeft,
  Camera,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  ClipboardPaste,
  Clock,
  CloudSun,
  Columns2,
  Copy,
  Eye,
  FolderOpen,
  Heart,
  ImagePlus,
  Info,
  Maximize2,
  Play,
  RotateCcw,
  Scissors,
  SlidersHorizontal,
  ScanFace,
  Trash2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  api,
  compressedUrl,
  type FaceDetection,
  type GridItem,
  type MediaItem,
  mediaUrl,
  type Person,
  type PhotoInfo,
  renewPhoto,
  thumbUrl,
} from "../lib/api";
import { normalizeEdit } from "../lib/edit";
import { formatDateTime } from "../lib/format";
import { useLang, useT } from "../lib/i18n";
import { formatDuration, formatSize, hasInsetTitlebar, hasWindowControls, WINDOW_CONTROLS_WIDTH } from "../lib/platform";
import { revealMediaWithFeedback } from "../lib/reveal";
import { beginPointerFileDrag } from "../lib/useNativeDrag";
import { usePhotoWeather } from "../lib/usePhotoWeather";
import { useUi } from "../lib/store";
import { AudioPlayer } from "./AudioCard";
import { CaptureTimeRuler } from "./CaptureTimeRuler";
import { LiveClip } from "./LivePhoto";
import { MediaPlaceholder, SmartThumb } from "./MediaThumb";
import {
  getCachedPhotoMeta,
  patchPhotoMetaCache,
  PhotoInfoPanel,
  prefetchPhotoMeta,
} from "./PhotoInfoPanel";
import { SmartVideoPlayer } from "./SmartVideoPlayer";
import { toast } from "./Toast";
import { WeatherVisualOverlay } from "./WeatherVisualOverlay";
import {
  Button,
  ContextItem,
  ContextMenu,
  ContextSeparator,
  cx,
  IconButton,
  isPageShortcut,
  Modal,
  Select,
  StarRating,
  TextInput,
  Tip,
} from "./ui";

interface LightboxProps {
  items: GridItem[];
  persons: Person[];
  onToggleFavorite: (ids: string[], fav: boolean) => void;
  onRate: (ids: string[], rating: number) => void;
  onDelete: (ids: string[]) => void;
  onRefresh: () => void;
  onFfmpegInstalled?: () => void;
  onViewOnMap?: (lat: number, lon: number, mediaId: string) => void;
  onEditTime?: (mediaId: string, currentTs: number) => void;
  onEditLocation?: (
    mediaId: string,
    lat: number | null,
    lon: number | null,
    place: string | null,
  ) => void;
}

export function Lightbox({
  items,
  persons,
  onToggleFavorite,
  onRate,
  onDelete,
  onRefresh,
  onFfmpegInstalled,
  onViewOnMap,
  onEditTime,
  onEditLocation,
}: LightboxProps) {
  const t = useT();
  const lang = useLang();
  const mediaId = useUi((s) => s.lightboxMediaId);
  const initialCompare = useUi((s) => s.lightboxCompare);
  const openLightbox = useUi((s) => s.openLightbox);
  const setInspectorOpen = useUi((s) => s.setInspectorOpen);
  const infoOpen = useUi((s) => s.infoOpen);
  const setInfoOpen = useUi((s) => s.setInfoOpen);
  const weatherVisual = useUi((s) => s.weatherVisual);
  const setWeatherVisual = useUi((s) => s.setWeatherVisual);
  const timeRuler = useUi((s) => s.timeRuler);
  const setTimeRuler = useUi((s) => s.setTimeRuler);
  const startSlideshow = useUi((s) => s.startSlideshow);
  const openStudio = useUi((s) => s.openStudio);
  const openEditor = useUi((s) => s.openEditor);
  const openVideoTrimmer = useUi((s) => s.openVideoTrimmer);
  const copiedEdit = useUi((s) => s.copiedEdit);
  const setCopiedEdit = useUi((s) => s.setCopiedEdit);
  const covered = useUi(
    (s) =>
      s.slideshow !== null ||
      s.studio !== null ||
      s.editing !== null ||
      s.trimmingVideoId !== null ||
      s.compareIds !== null ||
      s.settingsOpen,
  );

  const index = useMemo(() => items.findIndex((x) => x.id === mediaId), [items, mediaId]);
  const item = index >= 0 ? items[index] : null;

  // The photo left the list (deleted, or no longer matches the filter): go on with the one after it.
  const lastIndex = useRef(-1);
  useEffect(() => {
    if (index >= 0) lastIndex.current = index;
    else if (mediaId) openLightbox(items[Math.min(lastIndex.current, items.length - 1)]?.id ?? null);
    else lastIndex.current = -1;
  }, [index, mediaId, items, openLightbox]);

  const [live, setLive] = useState(false);
  const [livePlaying, setLivePlaying] = useState(false);
  useEffect(() => {
    setLivePlaying(false);
    setLive(Boolean(item?.live));
    if (!item || item.live || (item.format !== "jpeg" && item.format !== "heic")) return;
    // Photos read by an older version may have a clip nobody looked for yet.
    let alive = true;
    void api
      .checkLive(item.id)
      .then((r) => alive && setLive(r.live))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [item?.id, item?.live, item?.format]);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const [showFaces, setShowFaces] = useState(true);
  const [compareMode, setCompareMode] = useState(false);
  const [splitPct, setSplitPct] = useState(50);
  const [faces, setFaces] = useState<FaceDetection[]>([]);
  const [detail, setDetail] = useState<MediaItem | null>(null);
  const [photoInfo, setPhotoInfo] = useState<PhotoInfo | null>(null);
  const { weather: photoWeather, canShowWeather } = usePhotoWeather({
    mediaId: item?.id ?? null,
    gpsLat: detail?.gps_lat ?? photoInfo?.gps_lat,
    gpsLon: detail?.gps_lon ?? photoInfo?.gps_lon,
    takenAt: detail?.taken_at ?? item?.taken_at,
    active: Boolean(item && item.media_type !== "audio" && (weatherVisual || infoOpen)),
  });
  const [contextTarget, setContextTarget] = useState<GridItem | null>(null);
  const suppressFilmstripClickRef = useRef(false);
  const [editingFace, setEditingFace] = useState<FaceDetection | null>(null);
  const [personNameInput, setPersonNameInput] = useState("");
  const [selectedPersonId, setSelectedPersonId] = useState<string>("");
  const [photoError, setPhotoError] = useState(false);
  const [capturingFrame, setCapturingFrame] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const [hudHidden, setHudHidden] = useState(false);
  const hudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const filmstripRef = useRef<HTMLDivElement>(null);
  const preloadCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const wheelNavRef = useRef({ acc: 0, lastNavAt: 0, lastEventAt: 0 });
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const panRef = useRef(pan);
  panRef.current = pan;

  // Smooth directional slide + crossfade state when stepping between photos
  const pendingDirRef = useRef<1 | -1 | null>(null);
  const transitionSeqRef = useRef(0);
  const prevItemRef = useRef<{ item: GridItem; index: number; showOriginal: boolean } | null>(null);
  const navDirRef = useRef<-1 | 0 | 1>(0);
  const [outgoing, setOutgoing] = useState<{
    id: string;
    src: string;
    thumb: string;
    width: number;
    height: number;
    dir: 1 | -1;
    seq: number;
  } | null>(null);
  const outgoingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Derive enter direction synchronously so the incoming frame starts gliding on frame 0
  if (item && prevItemRef.current && prevItemRef.current.item.id !== item.id) {
    const prevIdx = prevItemRef.current.index;
    const explicit = pendingDirRef.current;
    if (explicit) {
      navDirRef.current = explicit;
    } else if (items.length > 1 && prevIdx >= 0 && index >= 0) {
      if (index === 0 && prevIdx === items.length - 1) navDirRef.current = 1;
      else if (index === items.length - 1 && prevIdx === 0) navDirRef.current = -1;
      else navDirRef.current = index > prevIdx ? 1 : -1;
    } else {
      navDirRef.current = 0;
    }
  } else if (!item) {
    navDirRef.current = 0;
  }

  const stepPhoto = (dir: 1 | -1) => {
    if (items.length <= 1 || index < 0) return;
    const nextItem = items[(index + dir + items.length) % items.length];
    if (!nextItem) return;
    pendingDirRef.current = dir;
    openLightbox(nextItem.id);
  };

  useLayoutEffect(() => {
    const prev = prevItemRef.current;
    if (!item) {
      prevItemRef.current = null;
      pendingDirRef.current = null;
      setOutgoing(null);
      if (outgoingTimerRef.current) clearTimeout(outgoingTimerRef.current);
      return;
    }
    if (prev && prev.item.id !== item.id) {
      const dir: 1 | -1 = navDirRef.current === -1 ? -1 : 1;
      pendingDirRef.current = null;
      if (prev.item.media_type === "image" && !compareMode) {
        const seq = ++transitionSeqRef.current;
        setOutgoing({
          id: prev.item.id,
          src: mediaUrl(prev.item.id, prev.showOriginal),
          thumb: thumbUrl(prev.item.id),
          width: prev.item.width,
          height: prev.item.height,
          dir,
          seq,
        });
        if (outgoingTimerRef.current) clearTimeout(outgoingTimerRef.current);
        outgoingTimerRef.current = setTimeout(() => setOutgoing(null), 140);
      } else {
        setOutgoing(null);
      }
    }
    prevItemRef.current = { item, index, showOriginal };
  }, [item?.id, index, compareMode]);

  useEffect(() => {
    if (prevItemRef.current && item && prevItemRef.current.item.id === item.id) {
      prevItemRef.current.showOriginal = showOriginal;
    }
  }, [showOriginal, item?.id]);

  // Gently keep the active thumbnail centered in the bottom filmstrip
  useEffect(() => {
    if (!item?.id || !filmstripRef.current) return;
    const activeBtn = filmstripRef.current.querySelector<HTMLElement>(
      `[data-filmstrip-id="${CSS.escape(item.id)}"]`,
    );
    activeBtn?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
  }, [item?.id]);

  const wakeHud = () => {
    setHudHidden(false);
    if (hudTimerRef.current) clearTimeout(hudTimerRef.current);
    if (item?.media_type === "image" && !infoOpen && !compareMode && !editingFace && !covered) {
      hudTimerRef.current = setTimeout(() => setHudHidden(true), 2600);
    }
  };

  useEffect(() => {
    setHudHidden(false);
    if (hudTimerRef.current) clearTimeout(hudTimerRef.current);
    if (item?.media_type === "image" && !infoOpen && !compareMode && !editingFace && !covered) {
      hudTimerRef.current = setTimeout(() => setHudHidden(true), 2600);
    }
    return () => {
      if (hudTimerRef.current) clearTimeout(hudTimerRef.current);
    };
  }, [item?.id, item?.media_type, infoOpen, compareMode, editingFace, covered]);

  const zoomAroundPoint = (nextZoom: number, clientX: number, clientY: number, el: HTMLElement | null) => {
    const curZoom = zoomRef.current;
    const curPan = panRef.current;
    const clamped = Math.max(1, Math.min(5, +nextZoom.toFixed(2)));
    if (clamped === 1 || !el) {
      zoomRef.current = clamped;
      setZoom(clamped);
      if (clamped === 1) {
        panRef.current = { x: 0, y: 0 };
        setPan({ x: 0, y: 0 });
      }
      return;
    }
    const rect = el.getBoundingClientRect();
    const ox = clientX - (rect.left + rect.width / 2);
    const oy = clientY - (rect.top + rect.height / 2);
    const ratio = clamped / curZoom;
    const nextPan = {
      x: ox - (ox - curPan.x) * ratio,
      y: oy - (oy - curPan.y) * ratio,
    };
    zoomRef.current = clamped;
    panRef.current = nextPan;
    setPan(nextPan);
    setZoom(clamped);
  };

  const wheelStateRef = useRef({
    item,
    items,
    index,
    compareMode,
    editingFace,
    covered,
    stepPhoto,
    wakeHud,
    zoomAroundPoint,
  });
  wheelStateRef.current = {
    item,
    items,
    index,
    compareMode,
    editingFace,
    covered,
    stepPhoto,
    wakeHud,
    zoomAroundPoint,
  };

  // Non-passive wheel handler on the stage:
  // - Ctrl/Cmd + Wheel (and trackpad pinch) smoothly zooms around the cursor without browser page zoom.
  // - Plain mouse wheel switches to the previous / next photo.
  const hasItem = Boolean(item);
  useEffect(() => {
    const el = stageRef.current;
    if (!hasItem || !el) return;
    const onWheel = (e: WheelEvent) => {
      const s = wheelStateRef.current;
      if (!s.item || s.editingFace || s.covered) return;

      const unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 300 : 1;
      const dx = e.deltaX * unit;
      const dy = e.deltaY * unit;

      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        if (s.item.media_type !== "image" || s.compareMode) return;
        if (dy === 0) return;
        const cur = zoomRef.current;
        const next =
          Math.abs(dy) < 40
            ? cur * Math.exp(-dy * 0.01)
            : cur + (dy < 0 ? (cur >= 2.5 ? 0.35 : 0.25) : -(cur > 2.5 ? 0.35 : 0.25));
        s.zoomAroundPoint(next, e.clientX, e.clientY, el);
        s.wakeHud();
        return;
      }

      if (s.items.length <= 1) return;
      // Let nested scrollable containers (e.g., audio transcript list) scroll normally.
      let node = e.target as HTMLElement | null;
      while (node && node !== el) {
        const style = window.getComputedStyle(node);
        const canScrollY =
          (style.overflowY === "auto" || style.overflowY === "scroll") &&
          node.scrollHeight > node.clientHeight + 1;
        if (canScrollY) return;
        node = node.parentElement;
      }

      const delta = Math.abs(dy) >= Math.abs(dx) ? dy : dx;
      if (delta === 0) return;
      e.preventDefault();

      const now = performance.now();
      const nav = wheelNavRef.current;
      if (now - nav.lastEventAt > 180 || (nav.acc !== 0 && Math.sign(delta) !== Math.sign(nav.acc))) {
        nav.acc = 0;
      }
      nav.lastEventAt = now;
      nav.acc += delta;

      if (Math.abs(nav.acc) >= 40 && now - nav.lastNavAt >= 95) {
        const dir: 1 | -1 = nav.acc > 0 ? 1 : -1;
        nav.acc = 0;
        nav.lastNavAt = now;
        s.stepPhoto(dir);
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [hasItem]);

  const handleCaptureVideoFrame = async () => {
    if (!item || item.media_type !== "video" || capturingFrame) return;
    const atMs = Math.round((videoRef.current?.currentTime ?? 0) * 1000);
    setCapturingFrame(true);
    try {
      const res = await api.captureVideoFrame(item.id, atMs);
      toast(t("videoFrame.captured", { name: res.file_name }));
      onRefresh();
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setCapturingFrame(false);
    }
  };

  const handleCopyPhotoTone = async (targetId: string) => {
    try {
      const { edit: saved } = await api.getPhotoEdit(targetId);
      if (!saved) {
        toast(t("edit.noToneToCopy"), "error");
        return;
      }
      setCopiedEdit(normalizeEdit(saved));
      toast(t("edit.copiedTone"));
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const handlePastePhotoTone = async (targetId: string) => {
    if (!copiedEdit) return;
    try {
      await api.batchApplyEdit([targetId], copiedEdit);
      renewPhoto(targetId);
      toast(t("edit.pastedToneCount", { n: 1 }));
      onRefresh();
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const handleRevertPhotoEdit = async (targetId: string) => {
    try {
      await api.revertPhotoEdits([targetId]);
      renewPhoto(targetId);
      toast(t("edit.reverted"));
      onRefresh();
    } catch (err) {
      toast(String(err), "error");
    }
  };

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setCompareMode(Boolean(initialCompare && item?.has_compressed));
    setPhotoError(false);
    setShowOriginal(false);
  }, [mediaId, initialCompare, item?.has_compressed]);

  useEffect(() => {
    if (!item?.id) return;
    let alive = true;
    const cached = getCachedPhotoMeta(item.id);
    setFaces(cached?.faces ?? []);
    setDetail(cached?.detail ?? null);
    setPhotoInfo(cached?.info ?? null);
    setInspectorOpen(useUi.getState().inspectorOpen, item.id);
    void api
      .getMediaDetail(item.id)
      .then((d) => {
        if (!alive) return;
        setFaces(d.faces);
        setDetail(d.item);
        patchPhotoMetaCache(item.id, {
          detail: d.item,
          albums: d.albums ?? [],
          faces: d.faces ?? [],
          tags: d.tags ?? [],
        });
      })
      .catch(() => {});
    if (item.media_type !== "audio" && (weatherVisual || infoOpen) && !cached?.info) {
      void api
        .photoInfo(item.id)
        .then((i) => {
          if (!alive) return;
          setPhotoInfo(i);
          patchPhotoMetaCache(item.id, { info: i });
        })
        .catch(() => {});
    }
    return () => {
      alive = false;
    };
  }, [item?.id, item?.media_type, setInspectorOpen, weatherVisual, infoOpen]);

  // Preload & pre-decode neighbouring images immediately (±1 right away, ±2 shortly after)
  // so wheel / arrow switching glides with zero decode stutter.
  useEffect(() => {
    if (index < 0 || covered || items.length <= 1) return;
    const cache = preloadCacheRef.current;
    const warm = (offset: number) => {
      const target = items[(index + offset + items.length) % items.length];
      if (!target || target.media_type !== "image") return;
      for (const src of [thumbUrl(target.id), mediaUrl(target.id)]) {
        if (cache.has(src)) {
          const existing = cache.get(src)!;
          cache.delete(src);
          cache.set(src, existing);
          continue;
        }
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.src = src;
        void img.decode?.().catch(() => {});
        cache.set(src, img);
        if (cache.size > 16) {
          const oldest = cache.keys().next().value;
          if (oldest) cache.delete(oldest);
        }
      }
    };
    warm(1);
    warm(-1);
    if (infoOpen) {
      const nextItem = items[(index + 1) % items.length];
      const prevItem = items[(index - 1 + items.length) % items.length];
      if (nextItem) prefetchPhotoMeta(nextItem.id, nextItem.media_type);
      if (prevItem) prefetchPhotoMeta(prevItem.id, prevItem.media_type);
    }
    const timer = setTimeout(() => {
      warm(2);
      warm(-2);
    }, 120);
    return () => clearTimeout(timer);
  }, [items, index, covered, infoOpen]);

  // Keyboard shortcuts
  useEffect(() => {
    if (!item) return;
    const onKey = (e: KeyboardEvent) => {
      if (editingFace || covered || !isPageShortcut(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "Escape") {
        openLightbox(null);
      } else if (e.key === "ArrowRight" && items.length > 1) {
        stepPhoto(1);
      } else if (e.key === "ArrowLeft" && items.length > 1) {
        stepPhoto(-1);
      } else if (e.key === " ") {
        e.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur();
        if (item.media_type === "video" && videoRef.current) {
          const v = videoRef.current;
          if (v.paused) void v.play();
          else v.pause();
        } else if (item.media_type === "audio" && audioRef.current) {
          const a = audioRef.current;
          if (a.paused) void a.play().catch(() => {});
          else a.pause();
        } else {
          openLightbox(null);
        }
      } else if (e.key.toLowerCase() === "i") {
        e.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur();
        setInfoOpen(!useUi.getState().infoOpen);
      } else if (e.key.toLowerCase() === "w" && item.media_type !== "audio" && (canShowWeather || useUi.getState().weatherVisual)) {
        e.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur();
        setWeatherVisual(!useUi.getState().weatherVisual);
      } else if (e.key.toLowerCase() === "r") {
        e.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur();
        setTimeRuler(!useUi.getState().timeRuler);
      } else if (e.key.toLowerCase() === "p") {
        startSlideshow(null, item.id);
      } else if (e.key.toLowerCase() === "f") {
        onToggleFavorite([item.id], !item.is_favorite);
      } else if (e.key === "+" || e.key === "=") {
        setZoom((z) => Math.min(5, +(z + 0.35).toFixed(2)));
      } else if (e.key === "-") {
        setZoom((z) => Math.max(1, +(z - 0.35).toFixed(2)));
      } else if (e.key.toLowerCase() === "z") {
        setZoom((z) => (z === 1 ? 2 : 1));
        setPan({ x: 0, y: 0 });
      } else if (/^[0-5]$/.test(e.key)) {
        onRate([item.id], Number(e.key));
      } else if (e.key.toLowerCase() === "s" && item.media_type === "image") {
        openStudio([item.id]);
      } else if (e.key.toLowerCase() === "e" && item.media_type === "image") {
        openEditor(item.id);
      } else if (e.key.toLowerCase() === "e" && item.media_type === "video") {
        videoRef.current?.pause();
        openVideoTrimmer(item.id);
      } else if (e.key.toLowerCase() === "c" && item.media_type === "video") {
        void handleCaptureVideoFrame();
      } else if (e.key.toLowerCase() === "l" && live) {
        setLivePlaying((v) => !v);
      } else if (e.key.toLowerCase() === "o") {
        e.preventDefault();
        void revealMediaWithFeedback(item.id, t, detail?.abs_path);
      } else if (e.key === "\\" && item.media_type === "image" && item.has_edit) {
        e.preventDefault();
        setShowOriginal(true);
      } else if (e.key === "Delete") {
        onDelete([item.id]);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "\\") setShowOriginal(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [
    item,
    items,
    index,
    editingFace,
    covered,
    openLightbox,
    onToggleFavorite,
    onRate,
    onDelete,
    openStudio,
    openEditor,
    live,
    setInfoOpen,
    setWeatherVisual,
    setTimeRuler,
    canShowWeather,
    startSlideshow,
    detail?.abs_path,
    t,
  ]);

  if (!item) return null;

  const stageWidth = infoOpen ? "calc(86vw - 330px)" : "86vw";
  const stageHeightVh = timeRuler ? 69 : 76;
  const hasCompare = Boolean(item.has_compressed && item.media_type === "image");
  const savedBytes = item.compressed_size ? Math.max(0, item.size_bytes - item.compressed_size) : 0;
  const savedPct = item.size_bytes > 0 ? Math.round((savedBytes / item.size_bytes) * 100) : 0;

  const saveFaceAssignment = async () => {
    if (!editingFace) return;
    try {
      if (selectedPersonId === "__new__") {
        const trimmed = personNameInput.trim();
        if (!trimmed) return;
        await api.createPerson(trimmed, editingFace.id);
      } else if (selectedPersonId) {
        await api.assignFace(editingFace.id, selectedPersonId);
      }
      const d = await api.getMediaDetail(item.id);
      setFaces(d.faces);
      onRefresh();
      setEditingFace(null);
      toast(t("common.done"));
    } catch (err) {
      toast(String(err), "error");
    }
  };

  return (
    <div
      className="anim-fade fixed inset-0 z-50 flex flex-col bg-overlay-lightbox text-white backdrop-blur-md"
      onPointerMove={wakeHud}
    >
      {/* Top translucent HUD */}
      <div
        data-tauri-drag-region
        className={cx(
          "flex h-12 shrink-0 items-center transition-opacity duration-300",
          hasInsetTitlebar && "pl-[76px]",
          hudHidden && "pointer-events-none opacity-0",
        )}
      >
        <div
          data-tauri-drag-region
          className="flex h-full min-w-0 flex-1 items-center gap-3 overflow-hidden pl-4 pr-4"
        >
        <div className="flex min-w-0 flex-1 items-center gap-2.5" data-tauri-drag-region>
          <Tip label={t("lightbox.close")} shortcut={item.media_type === "image" ? ["Esc", "Space"] : "Esc"}>
            <button
              type="button"
              aria-label={t("lightbox.close")}
              onClick={() => openLightbox(null)}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-white/[0.08] px-2.5 text-[12.5px] font-medium text-white/90 transition-colors hover:bg-white/[0.16] hover:text-white active:bg-white/[0.22]"
            >
              <ArrowLeft size={15} />
              <span>{t("lightbox.back")}</span>
            </button>
          </Tip>
          <div className="h-4 w-px shrink-0 bg-white/15" aria-hidden />
          <span className="truncate text-[13.5px] font-medium text-white" data-tauri-drag-region>
            {item.file_name}
          </span>
          <span className="tabular hidden truncate text-[12px] text-white/60 xl:inline" data-tauri-drag-region>
            {formatDateTime(item.taken_at, lang)}
            {item.width > 0 && item.height > 0
              ? ` · ${item.width}×${item.height}`
              : item.duration_ms
                ? ` · ${formatDuration(item.duration_ms)}`
                : ""}
            {" · "}
            {formatSize(item.size_bytes)}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {item.media_type === "image" && (
            <>
              <IconButton
                label={t("lightbox.zoomOut")}
                onClick={() => setZoom((z) => Math.max(1, +(z - 0.35).toFixed(2)))}
                className="text-white/80 hover:bg-white/10 hover:text-white"
              >
                <ZoomOut size={16} />
              </IconButton>
              <span className="tabular w-11 text-center text-[11.5px] text-white/70">
                {Math.round(zoom * 100)}%
              </span>
              <IconButton
                label={t("lightbox.zoomIn")}
                onClick={() => setZoom((z) => Math.min(5, +(z + 0.35).toFixed(2)))}
                className="text-white/80 hover:bg-white/10 hover:text-white"
              >
                <ZoomIn size={16} />
              </IconButton>
              <IconButton
                label={t("lightbox.fit")}
                onClick={() => {
                  setZoom(1);
                  setPan({ x: 0, y: 0 });
                }}
                className="text-white/80 hover:bg-white/10 hover:text-white"
              >
                <Maximize2 size={15} />
              </IconButton>
            </>
          )}

          {faces.length > 0 && item.media_type === "image" && (
            <IconButton
              label={t("lightbox.faces")}
              active={showFaces}
              onClick={() => setShowFaces((v) => !v)}
              className="text-white/80 hover:bg-white/10 hover:text-white"
            >
              <ScanFace size={16} />
            </IconButton>
          )}

          {hasCompare && (
            <IconButton
              label={t("lightbox.compare")}
              active={compareMode}
              onClick={() => setCompareMode((v) => !v)}
              className="text-white/80 hover:bg-white/10 hover:text-white"
            >
              <Columns2 size={16} />
            </IconButton>
          )}

          {live && (
            <button
              type="button"
              aria-pressed={livePlaying}
              title={`${t("live.play")} (L)`}
              onClick={() => setLivePlaying((v) => !v)}
              className={cx(
                "mr-1 flex h-7 items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium tracking-wide text-white transition",
                livePlaying ? "bg-accent-strong" : "bg-white/15 hover:bg-white/25",
              )}
            >
              <CircleDot size={13} /> LIVE
            </button>
          )}

          <IconButton
            label={t("slideshow.start")}
            shortcut="P"
            onClick={() => startSlideshow(null, item.id)}
            className="text-white/80 hover:bg-white/10 hover:text-white"
          >
            <Play size={15} />
          </IconButton>

          {item.media_type === "image" && (
            <IconButton
              label={t("edit.title")}
              shortcut="E"
              onClick={() => openEditor(item.id)}
              className="text-white/80 hover:bg-white/10 hover:text-white"
            >
              <SlidersHorizontal size={15} />
            </IconButton>
          )}

          {item.media_type === "image" && item.has_edit && (
            <button
              type="button"
              title={`${t("lightbox.beforeAfter")} (\\)`}
              aria-label={t("lightbox.beforeAfter")}
              onPointerDown={() => setShowOriginal(true)}
              onPointerUp={() => setShowOriginal(false)}
              onPointerLeave={() => setShowOriginal(false)}
              className={cx(
                "inline-flex size-8 items-center justify-center rounded-lg transition-colors",
                showOriginal
                  ? "bg-amber-400/25 text-amber-300"
                  : "text-white/80 hover:bg-white/10 hover:text-white",
              )}
            >
              <Eye size={15} />
            </button>
          )}

          {item.media_type === "video" && (
            <>
              <IconButton
                label={t("videoFrame.capture")}
                shortcut="C"
                disabled={capturingFrame}
                onClick={() => void handleCaptureVideoFrame()}
                className="text-white/80 hover:bg-white/10 hover:text-white"
              >
                <Camera size={15} />
              </IconButton>
              <IconButton
                label={t("videoTrim.title")}
                shortcut="E"
                onClick={() => {
                  videoRef.current?.pause();
                  openVideoTrimmer(item.id);
                }}
                className="text-white/80 hover:bg-white/10 hover:text-white"
              >
                <Scissors size={15} />
              </IconButton>
            </>
          )}

          {item.media_type === "image" && (
            <IconButton
              label={t("studio.open")}
              shortcut="S"
              onClick={() => openStudio([item.id])}
              className="text-white/80 hover:bg-white/10 hover:text-white"
            >
              <ImagePlus size={16} />
            </IconButton>
          )}

          <StarRating
            className="mx-1 text-white"
            value={item.rating}
            onChange={(n) => onRate([item.id], n)}
            labels={(n) => t("rating.set", { n })}
          />

          <IconButton
            label={item.is_favorite ? t("batch.unfavorite") : t("batch.favorite")}
            shortcut="F"
            onClick={() => onToggleFavorite([item.id], !item.is_favorite)}
            className={cx(
              "hover:bg-white/10",
              item.is_favorite ? "text-white hover:text-white" : "text-white/80 hover:text-white",
            )}
          >
            <Heart size={16} fill={item.is_favorite ? "currentColor" : "none"} />
          </IconButton>

          <IconButton
            label={t("batch.reveal")}
            shortcut="O"
            onClick={() => void revealMediaWithFeedback(item.id, t, detail?.abs_path)}
            className="text-white/80 hover:bg-white/10 hover:text-white"
          >
            <FolderOpen size={16} />
          </IconButton>

          <IconButton
            label={t("timeRuler.title")}
            shortcut="R"
            active={timeRuler}
            onClick={() => setTimeRuler(!timeRuler)}
            className={cx(
              "hover:bg-white/10",
              timeRuler ? "text-amber-300 hover:text-amber-200" : "text-white/80 hover:text-white",
            )}
          >
            <Clock size={15.5} />
          </IconButton>

          {item.media_type !== "audio" && (canShowWeather || weatherVisual) && (
            <IconButton
              label={t("weather.visualTitle")}
              shortcut="W"
              active={weatherVisual}
              onClick={() => setWeatherVisual(!weatherVisual)}
              className={cx(
                "hover:bg-white/10",
                weatherVisual
                  ? "text-sky-300 hover:text-sky-200"
                  : "text-white/80 hover:text-white",
              )}
            >
              <CloudSun size={16} />
            </IconButton>
          )}

          <IconButton
            label={t("info.title")}
            shortcut="I"
            active={infoOpen}
            onClick={() => setInfoOpen(!infoOpen)}
            className="text-white/80 hover:bg-white/10 hover:text-white"
          >
            <Info size={16} />
          </IconButton>
        </div>
        </div>
        {hasWindowControls && (
          <div style={{ width: WINDOW_CONTROLS_WIDTH }} className="h-full shrink-0" aria-hidden />
        )}
      </div>

      <div className="flex min-h-0 flex-1">
      {(() => {
        const menuTarget = contextTarget ?? item;
        const isOtherFilmstrip = menuTarget.id !== item.id;
        return (
      <ContextMenu
        items={
          <>
            {isOtherFilmstrip && (
              <ContextItem onSelect={() => openLightbox(menuTarget.id)}>
                <Maximize2 size={14} /> {t("lightbox.switchToPhoto")}
              </ContextItem>
            )}
            <ContextItem
              onSelect={() =>
                void revealMediaWithFeedback(
                  menuTarget.id,
                  t,
                  menuTarget.id === item.id ? detail?.abs_path : undefined,
                )
              }
            >
              <FolderOpen size={14} /> {t("batch.reveal")}
            </ContextItem>
            <ContextItem onSelect={() => onToggleFavorite([menuTarget.id], !menuTarget.is_favorite)}>
              <Heart size={14} />
              {menuTarget.is_favorite ? t("batch.unfavorite") : t("batch.favorite")}
            </ContextItem>
            <ContextItem onSelect={() => setInfoOpen(!infoOpen)}>
              <Info size={14} /> {t("info.title")}
            </ContextItem>
            <ContextItem onSelect={() => setTimeRuler(!timeRuler)}>
              <Clock size={14} /> {t("timeRuler.title")}
            </ContextItem>
            {menuTarget.media_type === "image" && (
              <>
                <ContextSeparator />
                <ContextItem onSelect={() => openEditor(menuTarget.id)}>
                  <SlidersHorizontal size={14} /> {t("edit.title")}
                </ContextItem>
                {menuTarget.has_edit && (
                  <ContextItem onSelect={() => void handleCopyPhotoTone(menuTarget.id)}>
                    <Copy size={14} /> {t("edit.copyTone")}
                  </ContextItem>
                )}
                {copiedEdit && (
                  <ContextItem onSelect={() => void handlePastePhotoTone(menuTarget.id)}>
                    <ClipboardPaste size={14} /> {t("edit.pasteTone")}
                  </ContextItem>
                )}
                {menuTarget.has_edit && (
                  <ContextItem onSelect={() => void handleRevertPhotoEdit(menuTarget.id)}>
                    <RotateCcw size={14} /> {t("edit.revertOriginal")}
                  </ContextItem>
                )}
                <ContextItem onSelect={() => openStudio([menuTarget.id])}>
                  <ImagePlus size={14} /> {t("studio.open")}
                </ContextItem>
              </>
            )}
            {menuTarget.media_type === "video" && (
              <>
                <ContextSeparator />
                {menuTarget.id === item.id && (
                  <ContextItem onSelect={() => void handleCaptureVideoFrame()}>
                    <Camera size={14} /> {t("videoFrame.capture")}
                  </ContextItem>
                )}
                <ContextItem
                  onSelect={() => {
                    videoRef.current?.pause();
                    openVideoTrimmer(menuTarget.id);
                  }}
                >
                  <Scissors size={14} /> {t("videoTrim.title")}
                </ContextItem>
              </>
            )}
            <ContextSeparator />
            <ContextItem danger onSelect={() => onDelete([menuTarget.id])}>
              <Trash2 size={14} /> {t("batch.delete")}
            </ContextItem>
          </>
        }
      >
      <div
        className="flex min-w-0 flex-1 flex-col"
        onContextMenu={(e) => {
          const thumbId = (e.target as HTMLElement).closest<HTMLElement>("[data-filmstrip-id]")?.dataset.filmstripId;
          const hit = thumbId ? items.find((x) => x.id === thumbId) : undefined;
          setContextTarget(hit ?? item);
        }}
      >
      {/* Center Stage */}
      <div
        ref={stageRef}
        className={cx(
          "relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4 transition-[padding] duration-200",
          timeRuler && "pt-[78px]",
        )}
        onDoubleClick={(e) => {
          if (item.media_type !== "image" || compareMode) return;
          if ((e.target as HTMLElement).closest("button")) return;
          zoomAroundPoint(zoom === 1 ? 2.2 : 1, e.clientX, e.clientY, stageRef.current);
        }}
        onPointerDown={(e) => {
          if (compareMode) return;
          if (zoom > 1) {
            dragRef.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
            return;
          }
          // When viewing at 100%, dragging the photo/media hands the original file directly to the OS / other apps.
          if ((e.target as HTMLElement).closest("button, video, audio, input")) return;
          beginPointerFileDrag(e, () => [item.id], { t });
        }}
        onPointerMove={(e) => {
          if (!dragRef.current) return;
          setPan({
            x: dragRef.current.px + (e.clientX - dragRef.current.x),
            y: dragRef.current.py + (e.clientY - dragRef.current.y),
          });
        }}
        onPointerUp={() => {
          dragRef.current = null;
        }}
      >
        {/* 24-hour capture time ruler (hidden by default; toggle with R or HUD clock button) */}
        {timeRuler && !covered && (
          <CaptureTimeRuler
            item={item}
            takenAt={detail?.taken_at ?? item.taken_at}
            items={items}
            sunrise={photoWeather?.sunrise}
            sunset={photoWeather?.sunset}
            hudHidden={hudHidden}
            onSelectPhoto={(id) => openLightbox(id)}
            onClose={() => setTimeRuler(false)}
          />
        )}

        {/* Left / Right nav arrows */}
        {items.length > 1 && (
          <>
            <button
              type="button"
              onClick={() => stepPhoto(-1)}
              className={cx(
                "absolute left-4 z-20 flex size-10 items-center justify-center rounded-full text-white/60 transition hover:bg-white/10 hover:text-white",
                hudHidden && "pointer-events-none opacity-0",
              )}
            >
              <ChevronLeft size={22} />
            </button>
            <button
              type="button"
              onClick={() => stepPhoto(1)}
              className={cx(
                "absolute right-4 z-20 flex size-10 items-center justify-center rounded-full text-white/60 transition hover:bg-white/10 hover:text-white",
                hudHidden && "pointer-events-none opacity-0",
              )}
            >
              <ChevronRight size={22} />
            </button>
          </>
        )}

        {/* Outgoing photo ghost layer for seamless directional crossfade */}
        {outgoing && !compareMode && (
          <div
            key={`out-${outgoing.seq}`}
            aria-hidden
            className={cx(
              "pointer-events-none absolute inset-0 flex items-center justify-center p-4",
              timeRuler && "pt-[78px]",
              outgoing.dir > 0 ? "anim-lb-exit-next" : "anim-lb-exit-prev",
            )}
          >
            <img
              src={outgoing.src}
              alt=""
              draggable={false}
              className="block rounded-sm object-contain"
              style={{
                maxHeight: `${stageHeightVh}vh`,
                maxWidth: stageWidth,
                ...(outgoing.width > 0 && outgoing.height > 0
                  ? {
                      width: `min(${stageWidth}, ${(stageHeightVh * outgoing.width) / outgoing.height}vh, ${outgoing.width}px)`,
                      aspectRatio: `auto ${outgoing.width} / ${outgoing.height}`,
                    }
                  : {}),
                background: `url("${outgoing.thumb}") center / 100% 100% no-repeat`,
              }}
            />
          </div>
        )}

        {item.media_type === "video" ? (
          <SmartVideoPlayer
            id={item.id}
            fileName={item.file_name}
            format={item.format}
            videoCodec={detail?.video_codec}
            audioCodec={detail?.audio_codec}
            durationMs={item.duration_ms}
            bitrate={detail?.bitrate}
            absPath={detail?.abs_path}
            videoRef={videoRef}
            showMetaBar
            onFfmpegInstalled={onFfmpegInstalled}
          />
        ) : item.media_type === "audio" ? (
          <AudioPlayer item={item} detail={detail} audioRef={audioRef} />
        ) : compareMode && hasCompare ? (
          /* Before / After Compression Split-Screen Comparator */
          <div className="relative flex max-h-[76vh] max-w-[86vw] select-none flex-col items-center gap-3">
            <div className="relative overflow-hidden rounded-lg">
              <img
                src={mediaUrl(item.id)}
                alt={item.file_name}
                className="block max-h-[70vh] max-w-[82vw] object-contain"
                draggable={false}
              />
              <div
                className="absolute inset-0 overflow-hidden"
                style={{ clipPath: `inset(0 0 0 ${splitPct}%)` }}
              >
                <img
                  src={compressedUrl(item.id)}
                  alt="Compressed"
                  className="size-full object-contain"
                  draggable={false}
                />
              </div>
              {/* Split handle */}
              <div
                className="pointer-events-none absolute inset-y-0 w-0.5 bg-white shadow"
                style={{ left: `${splitPct}%` }}
              />
              <div className="absolute left-3 top-3 rounded-md bg-black/65 px-2 py-1 text-[11.5px] font-medium text-white">
                {t("lightbox.original")} · {formatSize(item.size_bytes)}
              </div>
              <div className="absolute right-3 top-3 rounded-md bg-black/65 px-2 py-1 text-[11.5px] font-medium text-white">
                {t("lightbox.compressed")} · {formatSize(item.compressed_size)} ({t("lightbox.savedPercent", { percent: savedPct, saved: formatSize(savedBytes) })})
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={splitPct}
                onChange={(e) => setSplitPct(Number(e.target.value))}
                className="absolute inset-0 z-10 size-full cursor-ew-resize opacity-0"
              />
            </div>
          </div>
        ) : (
          /* High-res Photo with Zoom/Pan & Interactive Face Bounding Boxes */
          photoError ? (
            <div className="flex h-[min(320px,54vh)] w-[min(420px,80vw)] flex-col overflow-hidden rounded-2xl">
              <MediaPlaceholder
                id={item.id}
                mediaType={item.media_type}
                fileName={item.file_name}
                format={item.format}
                dark
                className="rounded-2xl"
              />
            </div>
          ) : (
          <div
            key={`stage-${item.id}`}
            className={cx(
              "relative z-10 inline-flex items-center justify-center",
              navDirRef.current > 0
                ? "anim-lb-enter-next"
                : navDirRef.current < 0
                  ? "anim-lb-enter-prev"
                  : "anim-lb-enter-soft",
            )}
          >
          <div
            className="relative inline-flex items-center justify-center"
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transition: dragRef.current ? "none" : "transform 140ms cubic-bezier(0.22, 1, 0.36, 1)",
              cursor: zoom > 1 ? "grab" : "default",
            }}
          >
            {/* The thumbnail stands in, at the final size, until the original has arrived. */}
            <img
              key={`${item.id}-${showOriginal ? "orig" : "cur"}`}
              src={mediaUrl(item.id, showOriginal)}
              crossOrigin="anonymous"
              alt=""
              draggable={false}
              onError={() => setPhotoError(true)}
              className="block rounded-sm object-contain"
              style={{
                maxHeight: `${stageHeightVh}vh`,
                maxWidth: stageWidth,
                // Known size: take up the final space before the first byte has arrived.
                ...(item.width > 0 && item.height > 0
                  ? {
                      width: `min(${stageWidth}, ${(stageHeightVh * item.width) / item.height}vh, ${item.width}px)`,
                      aspectRatio: `auto ${item.width} / ${item.height}`,
                    }
                  : {}),
                background: `url("${thumbUrl(item.id)}") center / 100% 100% no-repeat`,
              }}
            />
            {showOriginal && item.has_edit && (
              <div className="pointer-events-none absolute left-1/2 top-3 z-20 -translate-x-1/2 rounded-full bg-black/75 px-3 py-1 text-[11.5px] font-medium text-amber-300 shadow">
                {t("lightbox.showingOriginal")}
              </div>
            )}
            {livePlaying && <LiveClip item={item} onEnd={() => setLivePlaying(false)} />}
            {showFaces &&
              !livePlaying &&
              faces.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setEditingFace(f);
                    setSelectedPersonId(f.person_id ?? "__new__");
                    setPersonNameInput(f.person_name ?? "");
                  }}
                  style={{
                    left: `${f.bbox_x * 100}%`,
                    top: `${f.bbox_y * 100}%`,
                    width: `${f.bbox_w * 100}%`,
                    height: `${f.bbox_h * 100}%`,
                  }}
                  className="group absolute rounded-md border-2 border-accent/90 bg-accent/5 transition hover:bg-accent/15"
                >
                  <span className="absolute -bottom-6 left-1/2 -translate-x-1/2 whitespace-nowrap rounded bg-black/80 px-1.5 py-0.5 text-[11px] font-medium text-white shadow">
                    {f.person_name || "?"}
                  </span>
                </button>
              ))}
          </div>
          </div>
          )
        )}

        {/* Live shooting-weather visualization overlay (online + GPS only, fused with EV100/bias/palette) */}
        {weatherVisual && !covered && item.media_type !== "audio" && photoWeather && (
          <WeatherVisualOverlay
            weather={photoWeather}
            tone={{
              colorPalette: detail?.color_palette,
              lightValue: photoInfo?.light_value,
              exposureBias: photoInfo?.exposure_bias,
              lightSource: photoInfo?.light_source,
              whiteBalance: photoInfo?.white_balance,
            }}
            hudHidden={hudHidden}
            onClose={() => setWeatherVisual(false)}
          />
        )}
      </div>

      {/* Bottom Filmstrip (supports right-click on any thumbnail + drag-out to OS/apps) */}
      {items.length > 1 && (
        <div
          ref={filmstripRef}
          className={cx(
            "no-scrollbar flex h-[68px] shrink-0 items-center justify-center gap-1.5 overflow-x-auto px-4 transition-opacity duration-300",
            hudHidden && "pointer-events-none opacity-0",
          )}
        >
          {items.slice(Math.max(0, index - 14), Math.min(items.length, index + 15)).map((thumb) => {
            const active = thumb.id === item.id;
            return (
              <button
                key={thumb.id}
                type="button"
                data-filmstrip-id={thumb.id}
                draggable={false}
                onPointerDown={(e) =>
                  beginPointerFileDrag(e, () => [thumb.id], {
                    t,
                    suppressClickRef: suppressFilmstripClickRef,
                  })
                }
                onClick={() => {
                  if (suppressFilmstripClickRef.current) {
                    suppressFilmstripClickRef.current = false;
                    return;
                  }
                  openLightbox(thumb.id);
                }}
                className={cx(
                  "h-11 w-14 shrink-0 overflow-hidden rounded transition-all duration-200 ease-out",
                  active
                    ? "scale-105 ring-2 ring-accent"
                    : "opacity-45 hover:opacity-100",
                )}
              >
                <SmartThumb
                  id={thumb.id}
                  mediaType={thumb.media_type}
                  fileName={thumb.file_name}
                  format={thumb.format}
                  size="sm"
                  micro
                  dark
                />
              </button>
            );
          })}
        </div>
      )}

      </div>
      </ContextMenu>
        );
      })()}
      {infoOpen && (
        <PhotoInfoPanel
          item={item}
          onToggleFavorite={onToggleFavorite}
          onRate={onRate}
          onViewOnMap={onViewOnMap}
          onEditTime={onEditTime}
          onEditLocation={onEditLocation}
          onChanged={onRefresh}
        />
      )}
      </div>

      {/* Assign / Rename Face Modal */}
      <Modal
        open={Boolean(editingFace)}
        onClose={() => setEditingFace(null)}
        title={t("lightbox.assignPerson")}
        width="max-w-sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditingFace(null)}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" onClick={() => void saveFaceAssignment()}>
              {t("common.save")}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Select value={selectedPersonId} onChange={(e) => setSelectedPersonId(e.target.value)}>
            <option value="__new__">+ {t("people.rename")} / New</option>
            {persons.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.media_count})
              </option>
            ))}
          </Select>
          {selectedPersonId === "__new__" && (
            <TextInput
              autoFocus
              value={personNameInput}
              onChange={(e) => setPersonNameInput(e.target.value)}
              placeholder={t("people.rename")}
              onKeyDown={(e) => e.key === "Enter" && void saveFaceAssignment()}
            />
          )}
        </div>
      </Modal>
    </div>
  );
}
