import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Columns2,
  FolderOpen,
  Heart,
  ImagePlus,
  Info,
  Maximize2,
  Play,
  SlidersHorizontal,
  ScanFace,
  Trash2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  compressedUrl,
  type FaceDetection,
  type GridItem,
  type MediaItem,
  mediaUrl,
  type Person,
  thumbUrl,
} from "../lib/api";
import { formatDateTime } from "../lib/format";
import { useLang, useT } from "../lib/i18n";
import { formatDuration, formatSize, hasInsetTitlebar, hasWindowControls, WINDOW_CONTROLS_WIDTH } from "../lib/platform";
import { revealMediaWithFeedback } from "../lib/reveal";
import { beginPointerFileDrag } from "../lib/useNativeDrag";
import { useUi } from "../lib/store";
import { AudioPlayer } from "./AudioCard";
import { LiveClip } from "./LivePhoto";
import { MediaPlaceholder, SmartThumb } from "./MediaThumb";
import { PhotoInfoPanel } from "./PhotoInfoPanel";
import { SmartVideoPlayer } from "./SmartVideoPlayer";
import { toast } from "./Toast";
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
}

export function Lightbox({ items, persons, onToggleFavorite, onRate, onDelete, onRefresh, onFfmpegInstalled }: LightboxProps) {
  const t = useT();
  const lang = useLang();
  const mediaId = useUi((s) => s.lightboxMediaId);
  const initialCompare = useUi((s) => s.lightboxCompare);
  const openLightbox = useUi((s) => s.openLightbox);
  const setInspectorOpen = useUi((s) => s.setInspectorOpen);
  const infoOpen = useUi((s) => s.infoOpen);
  const setInfoOpen = useUi((s) => s.setInfoOpen);
  const startSlideshow = useUi((s) => s.startSlideshow);
  const openStudio = useUi((s) => s.openStudio);
  const openEditor = useUi((s) => s.openEditor);
  const covered = useUi((s) => s.slideshow !== null || s.studio !== null || s.editing !== null);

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
  const [contextTarget, setContextTarget] = useState<GridItem | null>(null);
  const suppressFilmstripClickRef = useRef(false);
  const [editingFace, setEditingFace] = useState<FaceDetection | null>(null);
  const [personNameInput, setPersonNameInput] = useState("");
  const [selectedPersonId, setSelectedPersonId] = useState<string>("");
  const [photoError, setPhotoError] = useState(false);

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setCompareMode(Boolean(initialCompare && item?.has_compressed));
    setPhotoError(false);
  }, [mediaId, initialCompare, item?.has_compressed]);

  useEffect(() => {
    if (!item?.id) return;
    let alive = true;
    setFaces([]);
    setDetail(null);
    setInspectorOpen(useUi.getState().inspectorOpen, item.id);
    void api
      .getMediaDetail(item.id)
      .then((d) => {
        if (!alive) return;
        setFaces(d.faces);
        setDetail(d.item);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [item?.id, setInspectorOpen]);

  // Fetch the neighbours in advance: from a NAS each original takes a moment.
  useEffect(() => {
    if (index < 0 || covered) return;
    const timer = setTimeout(() => {
      for (const near of [items[index + 1], items[index - 1]]) {
        if (near?.media_type !== "image") continue;
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.src = mediaUrl(near.id);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [items, index, covered]);

  // Keyboard shortcuts
  useEffect(() => {
    if (!item) return;
    const onKey = (e: KeyboardEvent) => {
      if (editingFace || covered || !isPageShortcut(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "Escape") {
        openLightbox(null);
      } else if (e.key === "ArrowRight" && items.length > 1) {
        const next = items[(index + 1) % items.length];
        if (next) openLightbox(next.id);
      } else if (e.key === "ArrowLeft" && items.length > 1) {
        const prev = items[(index - 1 + items.length) % items.length];
        if (prev) openLightbox(prev.id);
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
      } else if (e.key.toLowerCase() === "l" && live) {
        setLivePlaying((v) => !v);
      } else if (e.key.toLowerCase() === "o") {
        e.preventDefault();
        void revealMediaWithFeedback(item.id, t, detail?.abs_path);
      } else if (e.key === "Delete") {
        onDelete([item.id]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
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
    startSlideshow,
    detail?.abs_path,
    t,
  ]);

  if (!item) return null;

  const stageWidth = infoOpen ? "calc(86vw - 300px)" : "86vw";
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
    <div className="anim-fade fixed inset-0 z-50 flex flex-col bg-overlay-lightbox text-white backdrop-blur-md">
      {/* Top translucent HUD */}
      <div
        data-tauri-drag-region
        className={cx(
          "flex h-12 shrink-0 items-center gap-3 px-4",
          hasInsetTitlebar && "pl-[76px]",
        )}
        style={{ paddingRight: hasWindowControls ? WINDOW_CONTROLS_WIDTH + 16 : 20 }}
      >
        <div className="flex min-w-0 items-center gap-2.5" data-tauri-drag-region>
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
        <div className="flex-1" data-tauri-drag-region />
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
            {menuTarget.media_type === "image" && (
              <>
                <ContextSeparator />
                <ContextItem onSelect={() => openEditor(menuTarget.id)}>
                  <SlidersHorizontal size={14} /> {t("edit.title")}
                </ContextItem>
                <ContextItem onSelect={() => openStudio([menuTarget.id])}>
                  <ImagePlus size={14} /> {t("studio.open")}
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
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4"
        onWheel={(e) => {
          if (item.media_type !== "image" || compareMode) return;
          const next = Math.max(1, Math.min(5, +(zoom + (e.deltaY < 0 ? 0.2 : -0.2)).toFixed(2)));
          setZoom(next);
          if (next === 1) setPan({ x: 0, y: 0 });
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
        {/* Left / Right nav arrows */}
        {items.length > 1 && (
          <>
            <button
              type="button"
              onClick={() => {
                const prev = items[(index - 1 + items.length) % items.length];
                if (prev) openLightbox(prev.id);
              }}
              className="absolute left-4 z-20 flex size-10 items-center justify-center rounded-full text-white/60 transition hover:bg-white/10 hover:text-white"
            >
              <ChevronLeft size={22} />
            </button>
            <button
              type="button"
              onClick={() => {
                const next = items[(index + 1) % items.length];
                if (next) openLightbox(next.id);
              }}
              className="absolute right-4 z-20 flex size-10 items-center justify-center rounded-full text-white/60 transition hover:bg-white/10 hover:text-white"
            >
              <ChevronRight size={22} />
            </button>
          </>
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
            className="relative inline-flex items-center justify-center"
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transition: dragRef.current ? "none" : "transform 120ms ease-out",
              cursor: zoom > 1 ? "grab" : "default",
            }}
          >
            {/* The thumbnail stands in, at the final size, until the original has arrived. */}
            <img
              key={item.id}
              src={mediaUrl(item.id)}
              crossOrigin="anonymous"
              alt=""
              draggable={false}
              onError={() => setPhotoError(true)}
              className="block rounded-sm object-contain"
              style={{
                maxHeight: "76vh",
                maxWidth: stageWidth,
                // Known size: take up the final space before the first byte has arrived.
                ...(item.width > 0 && item.height > 0
                  ? {
                      width: `min(${stageWidth}, ${(76 * item.width) / item.height}vh, ${item.width}px)`,
                      aspectRatio: `auto ${item.width} / ${item.height}`,
                    }
                  : {}),
                background: `url("${thumbUrl(item.id)}") center / 100% 100% no-repeat`,
              }}
            />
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
          )
        )}
      </div>

      {/* Bottom Filmstrip (supports right-click on any thumbnail + drag-out to OS/apps) */}
      {items.length > 1 && (
        <div className="no-scrollbar flex h-[68px] shrink-0 items-center justify-center gap-1.5 overflow-x-auto px-4">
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
                  "h-11 w-14 shrink-0 overflow-hidden rounded transition",
                  active
                    ? "ring-2 ring-accent"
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
      {infoOpen && <PhotoInfoPanel item={item} />}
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
