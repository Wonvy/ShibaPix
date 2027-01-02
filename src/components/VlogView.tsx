import * as Popover from "@radix-ui/react-popover";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Blend,
  Check,
  ChevronLeft,
  Clapperboard,
  Columns2,
  Contrast,
  Copy,
  CopyPlus,
  Film,
  FolderOpen,
  Globe,
  ImagePlus,
  Music,
  Pause,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Scissors,
  Search,
  SkipBack,
  SkipForward,
  Slash,
  Trash2,
  Undo2,
  Video,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  type GridItem,
  type Job,
  mediaUrl,
  subscribeEvents,
  thumbUrl,
  type Vlog,
  type VlogEvent,
  type VlogPlan,
  type VlogShot,
  type VlogTransition,
  vlogMusicUrl,
  vlogUrl,
} from "../lib/api";
import { useLang, useT } from "../lib/i18n";
import { formatDuration, pickFile, revealInDir } from "../lib/platform";
import { useUi } from "../lib/store";
import { SmartThumb } from "./MediaThumb";
import {
  type ActiveShotFrame,
  activeShotsAt,
  duplicateShot,
  effectiveTransition,
  eventDays,
  longest,
  MAX_SHOT_MS,
  MIN_SHOT_MS,
  moveShot,
  planDuration,
  type ShotSegment,
  shotSegments,
  splitShotAt,
  transitionLayerStyle,
  trimShotStart,
  VLOG_TRANSITIONS,
  vlogJob,
} from "../lib/vlog";
import { MusicDialog } from "./MusicDialog";
import { toast } from "./Toast";
import {
  Badge,
  Button,
  cx,
  EmptyState,
  Field,
  IconButton,
  isPageShortcut,
  Modal,
  PageHeader,
  Segmented,
  Select,
  Slider,
  Spinner,
  Switch,
  TextInput,
} from "./ui";

const MUSIC = ["mp3", "m4a", "aac", "wav", "flac", "wma", "ogg", "opus"];
const SPEEDS = [0.5, 1, 1.5, 2] as const;
const MAX_HISTORY = 30;
const PX_PER_SEC = 40;
const MIN_CLIP_PX = 84;
const CLIP_GAP = 14;
const TITLE_MS = 3500;
const CREDIT_MS = 4000;

function TransitionIcon({ type, size = 12 }: { type: VlogTransition; size?: number }) {
  switch (type) {
    case "fade":
      return <Blend size={size} />;
    case "cut":
      return <Slash size={size} />;
    case "fade_black":
      return <Contrast size={size} />;
    case "slide_left":
      return <ArrowLeft size={size} />;
    case "slide_right":
      return <ArrowRight size={size} />;
    case "slide_up":
      return <ArrowUp size={size} />;
    case "wipe_left":
      return <Columns2 size={size} />;
    case "zoom":
      return <ZoomIn size={size} />;
  }
}

function TransitionJunction({
  index,
  leftPx,
  planDefault,
  override,
  onSelect,
  onApplyAll,
  onPreview,
}: {
  index: number;
  leftPx: number;
  planDefault: VlogTransition;
  override: VlogTransition | null | undefined;
  onSelect: (next: VlogTransition | undefined) => void;
  onApplyAll: (tr: VlogTransition) => void;
  onPreview: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const effective = override ?? planDefault;
  const isCustom = override != null;

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          data-transition-junction={index}
          title={`${t("vlog.transitionBetween", { a: index, b: index + 1 })} · ${t(`vlog.transition.${effective}`)}`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          style={{ left: leftPx }}
          className={cx(
            "absolute top-1/2 z-20 flex size-[22px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-md border shadow-sm transition",
            isCustom
              ? "border-accent bg-accent text-white hover:opacity-90"
              : effective === "cut"
                ? "border-line-strong bg-panel/95 text-fg-3 hover:border-accent hover:text-accent"
                : "border-line-strong bg-surface/95 text-fg-2 hover:border-accent hover:text-accent",
          )}
        >
          <TransitionIcon type={effective} size={11} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          sideOffset={8}
          collisionPadding={12}
          onPointerDown={(e) => e.stopPropagation()}
          className="anim-pop z-[65] w-[264px] rounded-xl border border-line bg-surface p-2.5 text-[12px] text-fg shadow-pop outline-none"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="font-semibold text-fg">
              {t("vlog.transitionBetween", { a: index, b: index + 1 })}
            </span>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onPreview();
              }}
              className="inline-flex items-center gap-1 rounded-md bg-hover px-2 py-0.5 text-[11px] font-medium text-fg-2 transition hover:bg-active hover:text-fg"
            >
              <Play size={10} /> {t("vlog.transitionPreview")}
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              onSelect(undefined);
              setOpen(false);
            }}
            className={cx(
              "mb-2 flex w-full items-center justify-between rounded-lg border px-2.5 py-1.5 text-left transition",
              !isCustom
                ? "border-accent bg-accent-soft text-accent"
                : "border-line bg-bg/60 text-fg-2 hover:border-line-strong hover:text-fg",
            )}
          >
            <span className="flex items-center gap-1.5 truncate">
              <TransitionIcon type={planDefault} size={12} />
              <span className="truncate">
                {t("vlog.transitionFollow", { name: t(`vlog.transition.${planDefault}`) })}
              </span>
            </span>
            {!isCustom && <Check size={12} className="shrink-0" />}
          </button>

          <div className="grid grid-cols-2 gap-1.5">
            {VLOG_TRANSITIONS.map((tr) => {
              const selected = isCustom && override === tr;
              return (
                <button
                  key={tr}
                  type="button"
                  onClick={() => {
                    onSelect(tr);
                    setOpen(false);
                  }}
                  className={cx(
                    "flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-left transition",
                    selected
                      ? "border-accent bg-accent-soft font-medium text-accent"
                      : "border-line bg-bg/50 text-fg-2 hover:border-line-strong hover:bg-hover hover:text-fg",
                  )}
                >
                  <TransitionIcon type={tr} size={12} />
                  <span className="truncate">{t(`vlog.transition.${tr}`)}</span>
                </button>
              );
            })}
          </div>

          <div className="mt-2 border-t border-line pt-2">
            <button
              type="button"
              onClick={() => {
                onApplyAll(effective);
                setOpen(false);
              }}
              className="flex w-full items-center justify-center rounded-lg bg-hover px-2 py-1 text-[11.5px] font-medium text-fg-2 transition hover:bg-active hover:text-fg"
            >
              {t("vlog.transitionApplyAll")}
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function formatTimecode(ms: number): string {
  const clamped = Math.max(0, ms);
  const mins = Math.floor(clamped / 60_000);
  const secs = Math.floor((clamped % 60_000) / 1000);
  const tenths = Math.floor((clamped % 1000) / 100);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${tenths}`;
}

function envelope(atMs: number, lengthMs: number, fadeMs: number): number {
  if (atMs < 0 || atMs > lengthMs) return 0;
  const edge = Math.min(atMs, lengthMs - atMs);
  return Math.max(0, Math.min(1, edge / fadeMs));
}

function aspectBoxClass(aspect: VlogPlan["aspect"]): string {
  if (aspect === "9:16") return "aspect-[9/16] h-full max-w-full";
  if (aspect === "1:1") return "aspect-square h-full max-w-full";
  return "aspect-video max-h-full w-full";
}

function aspectNumber(aspect: VlogPlan["aspect"]): number {
  if (aspect === "9:16") return 9 / 16;
  if (aspect === "1:1") return 1;
  return 16 / 9;
}

export function VlogView({ jobs, version }: { jobs: Job[]; version: number }) {
  const id = useUi((s) => s.activeVlogId);
  return id ? <VlogEditor key={id} id={id} jobs={jobs} /> : <VlogList version={version} />;
}

/** Tells when drafts were changed, also by an assistant. */
function useVlogsChanged(changed: () => void) {
  const latest = useRef(changed);
  latest.current = changed;
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let alive = true;
    void subscribeEvents((ev) => {
      if (ev.type === "vlogs_changed") latest.current();
    }).then((fn) => (alive ? (unlisten = fn) : fn()));
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);
}

function VlogList({ version }: { version: number }) {
  const t = useT();
  const lang = useLang();
  const openVlog = useUi((s) => s.openVlog);
  const navigate = useUi((s) => s.navigate);
  const [events, setEvents] = useState<VlogEvent[] | null>(null);
  const [drafts, setDrafts] = useState<Vlog[]>([]);
  const [making, setMaking] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<Vlog | null>(null);

  const loadDrafts = useCallback(() => {
    void api.listVlogs().then(setDrafts, (err) => toast(String(err), "error"));
  }, []);
  useEffect(loadDrafts, [loadDrafts]);
  useVlogsChanged(loadDrafts);
  useEffect(() => {
    void api.vlogEvents().then(setEvents, (err) => {
      setEvents([]);
      toast(String(err), "error");
    });
  }, [version]);

  const make = async (event: VlogEvent) => {
    setMaking(event.from);
    try {
      openVlog((await api.suggestVlog({ from: event.from, to: event.to, title: eventDays(event, lang) })).id);
    } catch (err) {
      toast(String(err), "error");
    }
    setMaking(null);
  };

  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-6 pb-8 pt-2">
      <PageHeader hint={t("vlog.hint")}>
        <Button onClick={() => navigate("timeline")}>
          <ImagePlus size={14} /> {t("vlog.choose")}
        </Button>
      </PageHeader>

      {drafts.length > 0 && (
        <section className="mb-7">
          <h2 className="mb-2.5 text-[13px] font-semibold text-fg">{t("vlog.drafts")}</h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
            {drafts.map((draft) => (
              <div key={draft.id} className="group relative overflow-hidden rounded-xl bg-surface">
                <button type="button" className="block w-full text-left" onClick={() => openVlog(draft.id)}>
                  <Covers ids={draft.plan.shots.map((s) => s.media_id)} />
                  <span className="block truncate px-3 pt-2 text-[13px] font-medium text-fg">{draft.plan.title || t("vlog.untitled")}</span>
                  <span className="tabular block px-3 pb-2.5 text-[11.5px] text-fg-3">
                    {t("vlog.about", { n: draft.plan.shots.length, time: formatDuration(draft.duration_ms) })}
                    {draft.output_path && ` · ${t("vlog.made")}`}
                  </span>
                </button>
                <IconButton
                  label={t("vlog.delete")}
                  className="absolute right-2 top-2 bg-black/50 text-white opacity-0 hover:bg-black/70 hover:text-white focus-visible:opacity-100 group-hover:opacity-100"
                  onClick={() => setDeleting(draft)}
                >
                  <Trash2 size={14} />
                </IconButton>
              </div>
            ))}
          </div>
        </section>
      )}

      <h2 className="mb-2.5 text-[13px] font-semibold text-fg">{t("vlog.events")}</h2>
      {events === null ? (
        <div className="flex justify-center py-12 text-fg-3">
          <Spinner size={18} />
        </div>
      ) : events.length === 0 ? (
        <EmptyState icon={<Clapperboard size={36} strokeWidth={1.25} />} title={t("vlog.noEvents")} hint={t("vlog.noEventsHint")} />
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
          {events.map((event) => (
            <div key={event.from} className="overflow-hidden rounded-xl bg-surface">
              <Covers ids={event.covers} />
              <div className="flex items-center gap-2 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium text-fg">{eventDays(event, lang)}</div>
                  <div className="tabular truncate text-[11.5px] text-fg-3">
                    {[event.photos > 0 && t("vlog.photos", { n: event.photos }), event.videos > 0 && t("vlog.videos", { n: event.videos })]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                </div>
                <Button size="sm" busy={making === event.from} disabled={making !== null} onClick={() => void make(event)}>
                  {making === event.from ? <Spinner size={12} /> : <Clapperboard size={12} />} {t("vlog.make")}
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title={t("vlog.delete")}
        width="max-w-sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                const id = deleting?.id;
                setDeleting(null);
                if (id) void api.deleteVlog(id).then(loadDrafts, (err) => toast(String(err), "error"));
              }}
            >
              {t("common.delete")}
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-fg-2">{t("vlog.deleteHint", { name: deleting?.plan.title || t("vlog.untitled") })}</p>
      </Modal>
    </div>
  );
}

function Covers({ ids }: { ids: string[] }) {
  const shown = ids.slice(0, ids.length >= 4 ? 4 : 1);
  return (
    <div className={cx("grid aspect-video gap-px overflow-hidden bg-hover", shown.length === 4 && "grid-cols-2 grid-rows-2")}>
      {shown.map((id, i) => (
        <img key={`${id}-${i}`} src={thumbUrl(id, "sm")} alt="" loading="lazy" draggable={false} className="size-full min-h-0 object-cover" />
      ))}
    </div>
  );
}

/** One active shot layer inside the live Vlog preview stage (photo with Ken Burns zoom or real video clip). */
function LiveShotLayer({
  layer,
  media,
  aspect,
  playing,
  muted,
  speed,
}: {
  layer: ActiveShotFrame;
  media: Vlog["media"][string] | undefined;
  aspect: VlogPlan["aspect"];
  playing: boolean;
  muted: boolean;
  speed: number;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [imgRatio, setImgRatio] = useState<number | null>(() =>
    media?.width && media?.height ? media.width / media.height : null,
  );
  const zoomScale = 1 + 0.08 * layer.progress;
  const stageRatio = aspectNumber(aspect);
  const needsBackdrop = (() => {
    const r = imgRatio ?? (media?.width && media?.height ? media.width / media.height : null);
    if (!r) return false;
    const shape = r / stageRatio;
    return 1 - Math.min(shape, 1 / shape) > 0.35;
  })();

  const targetSec = (layer.shot.start_ms + layer.local_ms) / 1000;
  const layerStyle = transitionLayerStyle(layer);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !media?.video) return;
    el.muted = muted || !layer.shot.sound;
    el.playbackRate = speed;
    const drift = Math.abs((el.currentTime || 0) - targetSec);
    if (playing) {
      if (drift > 0.35) {
        try {
          el.currentTime = targetSec;
        } catch {
          // Wait for metadata
        }
      }
      if (el.paused) {
        void el.play().catch(() => {});
      }
    } else {
      if (!el.paused) el.pause();
      if (drift > 0.06) {
        try {
          el.currentTime = targetSec;
        } catch {
          // Wait for metadata
        }
      }
    }
  }, [media?.video, playing, muted, layer.shot.sound, speed, targetSec]);

  if (media?.video) {
    return (
      <div className="absolute inset-0 overflow-hidden bg-black will-change-transform" style={layerStyle}>
        {needsBackdrop && (
          <img
            src={thumbUrl(layer.shot.media_id, "md")}
            alt=""
            draggable={false}
            className="absolute inset-0 size-full scale-110 object-cover opacity-55 blur-xl"
          />
        )}
        <video
          ref={videoRef}
          src={mediaUrl(layer.shot.media_id)}
          poster={thumbUrl(layer.shot.media_id, "lg")}
          playsInline
          preload="auto"
          muted={muted || !layer.shot.sound}
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            if (v.videoWidth && v.videoHeight) setImgRatio(v.videoWidth / v.videoHeight);
            try {
              v.currentTime = targetSec;
            } catch {
              // ignore
            }
            if (playing) void v.play().catch(() => {});
          }}
          className={cx("relative size-full", needsBackdrop ? "object-contain" : "object-cover")}
        />
      </div>
    );
  }

  return (
    <div className="absolute inset-0 overflow-hidden bg-black will-change-transform" style={layerStyle}>
      {needsBackdrop && (
        <img
          src={thumbUrl(layer.shot.media_id, "md")}
          alt=""
          draggable={false}
          className="absolute inset-0 size-full scale-110 object-cover opacity-55 blur-xl"
        />
      )}
      <img
        src={thumbUrl(layer.shot.media_id, "lg")}
        alt=""
        draggable={false}
        onLoad={(e) => {
          const img = e.currentTarget;
          if (img.naturalWidth && img.naturalHeight) {
            setImgRatio(img.naturalWidth / img.naturalHeight);
          }
        }}
        style={{
          transform: needsBackdrop ? undefined : `scale(${zoomScale.toFixed(4)})`,
          transition: "transform 40ms linear",
        }}
        className={cx("relative size-full will-change-transform", needsBackdrop ? "object-contain" : "object-cover")}
      />
    </div>
  );
}

/** In-editor modal to search & multi-select library photos/videos directly into the current Vlog. */
function AddMediaModal({
  onClose,
  onAdd,
}: {
  onClose: () => void;
  onAdd: (ids: string[]) => Promise<void>;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<"all" | "image" | "video">("all");
  const [items, setItems] = useState<GridItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    const timer = setTimeout(() => {
      void api
        .listGrid({
          media_type: kind === "all" ? null : kind,
          query: query.trim() || undefined,
          sort: "taken_desc",
          limit: 160,
        })
        .then((res) => {
          if (alive && res) setItems(res.items.filter((m) => m.media_type !== "audio"));
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    }, 150);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query, kind]);

  const toggle = (id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={t("vlog.addMediaTitle")}
      width="max-w-3xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            busy={adding}
            disabled={selected.length === 0}
            onClick={async () => {
              setAdding(true);
              try {
                await onAdd(selected);
                onClose();
              } finally {
                setAdding(false);
              }
            }}
          >
            <Plus size={14} /> {t("vlog.addMediaConfirm", { n: selected.length })}
          </Button>
        </>
      }
    >
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-3" />
          <TextInput
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("vlog.addMediaSearch")}
            className="pl-8"
          />
        </div>
        <Segmented
          value={kind}
          onChange={setKind}
          options={[
            { value: "all", label: t("topbar.all") },
            { value: "image", label: t("topbar.photos") },
            { value: "video", label: t("topbar.videos") },
          ]}
        />
      </div>
      <div className="max-h-[54vh] overflow-y-auto pr-1">
        {loading ? (
          <div className="flex justify-center py-12 text-fg-3">
            <Spinner size={18} />
          </div>
        ) : items.length === 0 ? (
          <p className="py-12 text-center text-[13px] text-fg-3">{t("filter.nothing")}</p>
        ) : (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5">
            {items.map((item) => {
              const idx = selected.indexOf(item.id);
              const isSelected = idx !== -1;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => toggle(item.id)}
                  className={cx(
                    "group relative aspect-[4/3] overflow-hidden rounded-lg bg-hover text-left transition",
                    isSelected ? "ring-2 ring-accent" : "hover:opacity-90",
                  )}
                >
                  <SmartThumb
                    id={item.id}
                    mediaType={item.media_type}
                    fileName={item.file_name}
                    format={item.format}
                    size="sm"
                    dense
                    loading="lazy"
                  />
                  <span
                    className={cx(
                      "absolute left-1.5 top-1.5 flex size-5 items-center justify-center rounded-full border text-[11px] font-semibold transition",
                      isSelected
                        ? "border-accent bg-accent text-white"
                        : "border-white/70 bg-black/40 text-transparent group-hover:border-white",
                    )}
                  >
                    {isSelected ? idx + 1 : <Check size={11} />}
                  </span>
                  {item.media_type === "video" && (
                    <span className="tabular absolute bottom-1 right-1 flex items-center gap-0.5 rounded bg-black/65 px-1.5 py-0.5 text-[10.5px] text-white">
                      <Video size={10} />
                      {item.duration_ms ? formatDuration(item.duration_ms) : ""}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}

function VlogEditor({ id, jobs }: { id: string; jobs: Job[] }) {
  const t = useT();
  const openVlog = useUi((s) => s.openVlog);
  const setImportPaths = useUi((s) => s.setImportPaths);
  const [vlog, setVlog] = useState<Vlog | null>(null);
  const [plan, setPlan] = useState<VlogPlan | null>(null);
  const [current, setCurrent] = useState(0);
  const [stageMode, setStageMode] = useState<"live" | "exported">("live");
  const [isPlaying, setIsPlaying] = useState(false);
  const [playheadMs, setPlayheadMs] = useState(0);
  const [previewMuted, setPreviewMuted] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);
  const [starting, setStarting] = useState(false);
  const [findingMusic, setFindingMusic] = useState(false);
  const [addingMedia, setAddingMedia] = useState(false);
  const [editedSinceExport, setEditedSinceExport] = useState(false);
  const [musicUseWav, setMusicUseWav] = useState(false);

  // Local undo / redo history stacks
  const [past, setPast] = useState<VlogPlan[]>([]);
  const [future, setFuture] = useState<VlogPlan[]>([]);

  const saved = useRef<Vlog | null>(null);
  /** What is not saved yet. */
  const unsaved = useRef<VlogPlan | null>(null);
  const saving = useRef<Promise<void>>(Promise.resolve());
  const musicRef = useRef<HTMLAudioElement | null>(null);
  const musicPlayPendingRef = useRef(false);
  const lastOutputRef = useRef<string | null>(null);

  const take = useCallback((next: Vlog) => {
    saved.current = next;
    setVlog(next);
    if (!unsaved.current) setPlan(next.plan);
  }, []);

  const reload = useCallback(async () => {
    try {
      const next = await api.getVlog(id);
      if (lastOutputRef.current && next.output_path && next.output_path !== lastOutputRef.current) {
        setEditedSinceExport(false);
      }
      if (!lastOutputRef.current && next.output_path) {
        setEditedSinceExport(false);
      }
      lastOutputRef.current = next.output_path;
      take(next);
    } catch (err) {
      toast(String(err), "error");
      openVlog(null);
    }
  }, [id, openVlog, take]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useVlogsChanged(() => {
    void saving.current.then(() => (unsaved.current ? undefined : reload()));
  });

  const save = useCallback(() => {
    saving.current = saving.current.then(async () => {
      const [next, base] = [unsaved.current, saved.current];
      if (!next || !base) return;
      unsaved.current = null;
      try {
        take(await api.saveVlog(id, base.version, next));
      } catch (err) {
        unsaved.current = null;
        toast(String(err), "error");
        await reload();
      }
    });
    return saving.current;
  }, [id, reload, take]);

  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const commitPlan = useCallback(
    (next: VlogPlan, opts?: { recordHistory?: boolean; immediate?: boolean }) => {
      if (!plan) return;
      if (opts?.recordHistory !== false) {
        setPast((p) => [...p.slice(-(MAX_HISTORY - 1)), plan]);
        setFuture([]);
      }
      unsaved.current = next;
      setPlan(next);
      if (saved.current?.output_path) setEditedSinceExport(true);
      clearTimeout(timer.current);
      if (opts?.immediate) {
        void save();
      } else {
        timer.current = setTimeout(() => void save(), 500);
      }
    },
    [plan, save],
  );

  const change = useCallback(
    (patch: Partial<VlogPlan>, opts?: { recordHistory?: boolean; immediate?: boolean }) => {
      if (!plan) return;
      commitPlan({ ...plan, ...patch }, opts);
    },
    [plan, commitPlan],
  );

  const undo = useCallback(() => {
    if (!plan || past.length === 0) return;
    const prev = past[past.length - 1]!;
    setPast((p) => p.slice(0, -1));
    setFuture((f) => [plan, ...f.slice(0, MAX_HISTORY - 1)]);
    commitPlan(prev, { recordHistory: false });
  }, [plan, past, commitPlan]);

  const redo = useCallback(() => {
    if (!plan || future.length === 0) return;
    const [next, ...rest] = future;
    if (!next) return;
    setPast((p) => [...p.slice(-(MAX_HISTORY - 1)), plan]);
    setFuture(rest);
    commitPlan(next, { recordHistory: false });
  }, [plan, future, commitPlan]);

  useEffect(
    () => () => {
      clearTimeout(timer.current);
      void save();
    },
    [save],
  );

  const shots = plan?.shots ?? [];
  const segments: ShotSegment[] = useMemo(() => (plan ? shotSegments(plan) : []), [plan]);
  const totalDurationMs = segments.length > 0 ? segments[segments.length - 1]!.end_ms : 0;

  // Clamp playhead when total duration shrinks after edits
  useEffect(() => {
    setPlayheadMs((ms) => Math.min(ms, Math.max(0, totalDurationMs)));
  }, [totalDurationMs]);

  const index = Math.max(0, Math.min(current, shots.length - 1));
  const shot = shots[index];

  const activeLayers = useMemo(
    () => (plan && shots.length > 0 ? activeShotsAt(plan, playheadMs) : []),
    [plan, shots.length, playheadMs],
  );
  const topActive = activeLayers[activeLayers.length - 1];

  // Keep selected shot synced with playhead while playing
  useEffect(() => {
    if (isPlaying && topActive && topActive.index !== current) {
      setCurrent(topActive.index);
    }
  }, [isPlaying, topActive, current]);

  // Continuous live playback loop via requestAnimationFrame
  useEffect(() => {
    if (!isPlaying || stageMode !== "live" || totalDurationMs <= 0) return;
    let frameId = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(100, now - last) * speed;
      last = now;
      setPlayheadMs((prev) => {
        const next = prev + dt;
        if (next >= totalDurationMs) {
          setIsPlaying(false);
          return totalDurationMs;
        }
        return next;
      });
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [isPlaying, stageMode, totalDurationMs, speed]);

  // Sync background music audio element with live preview playhead, auto-ducking & end fade-out.
  // Only bind `<audio>` to `savedMusic` (after SQLite persistence completes) so `/vlog-music/{id}`
  // never races ahead of `saveVlog` and fails with a permanent 404.
  const savedMusic = vlog?.plan.music ?? null;
  const previewMusic = savedMusic && plan?.music && savedMusic === plan.music ? savedMusic : null;

  useEffect(() => {
    setMusicUseWav(false);
    musicPlayPendingRef.current = false;
  }, [previewMusic]);

  const activeClipHasSound = activeLayers.some((l) => {
    const m = vlog?.media[l.shot.media_id];
    return Boolean(m?.video && l.shot.sound);
  });

  const musicSyncStateRef = useRef({
    previewMusic,
    stageMode,
    isPlaying,
    playheadMs,
    totalDurationMs,
    speed,
    previewMuted,
    activeClipHasSound,
  });
  musicSyncStateRef.current = {
    previewMusic,
    stageMode,
    isPlaying,
    playheadMs,
    totalDurationMs,
    speed,
    previewMuted,
    activeClipHasSound,
  };

  const syncMusicAudio = useCallback(() => {
    const audio = musicRef.current;
    const st = musicSyncStateRef.current;
    if (!audio || !st.previewMusic) return;
    if (st.stageMode !== "live") {
      if (!audio.paused) audio.pause();
      return;
    }
    audio.playbackRate = st.speed;
    const baseVol = st.previewMuted ? 0 : st.activeClipHasSound ? 0.22 : 0.82;
    const remaining = st.totalDurationMs - st.playheadMs;
    const endFade = remaining < 1500 ? Math.max(0, remaining / 1500) : 1;
    audio.volume = Math.max(0, Math.min(1, baseVol * endFade));

    const durationSec = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
    const targetSec = durationSec > 0 ? (st.playheadMs / 1000) % durationSec : st.playheadMs / 1000;
    const drift = Math.abs((audio.currentTime || 0) - targetSec);

    if (st.isPlaying) {
      if (audio.readyState >= 1 && !audio.seeking && drift > 0.35 && durationSec > 0) {
        try {
          audio.currentTime = targetSec;
        } catch {
          // Wait for metadata
        }
      }
      if (audio.paused && !musicPlayPendingRef.current) {
        musicPlayPendingRef.current = true;
        void audio
          .play()
          .catch(() => {})
          .finally(() => {
            musicPlayPendingRef.current = false;
          });
      }
    } else {
      if (!audio.paused) audio.pause();
      if (audio.readyState >= 1 && !audio.seeking && drift > 0.12 && durationSec > 0) {
        try {
          audio.currentTime = targetSec;
        } catch {
          // ignore
        }
      }
    }
  }, []);

  useEffect(() => {
    syncMusicAudio();
  }, [syncMusicAudio, previewMusic, stageMode, isPlaying, playheadMs, totalDurationMs, speed, previewMuted, activeClipHasSound]);

  // Switch cleanly when job completes a brand-new render
  const job = vlogJob(jobs, id);
  const running = Boolean(job && (job.status === "pending" || job.status === "running"));
  const wasRunningRef = useRef(false);
  useEffect(() => {
    if (wasRunningRef.current && !running && job?.status === "completed") {
      void reload().then(() => {
        setIsPlaying(false);
        setStageMode("exported");
        setEditedSinceExport(false);
      });
    }
    wasRunningRef.current = running;
  }, [running, job?.status, reload]);

  const jumpToShot = useCallback(
    (shotIdx: number) => {
      const clamped = Math.max(0, Math.min(segments.length - 1, shotIdx));
      const seg = segments[clamped];
      setCurrent(clamped);
      setStageMode("live");
      if (seg) {
        setPlayheadMs(seg.start_ms + Math.min(seg.fade_in_ms, seg.length_ms / 2));
      }
    },
    [segments],
  );

  const startLivePlaybackAt = useCallback(
    (startMs?: number) => {
      if (totalDurationMs <= 0) return;
      const targetMs = startMs !== undefined ? Math.max(0, Math.min(totalDurationMs, startMs)) : playheadMs;
      setStageMode("live");
      if (startMs !== undefined) setPlayheadMs(targetMs);
      setIsPlaying(true);

      // Prime audio inside the direct click gesture to satisfy WebView autoplay rules reliably.
      const audio = musicRef.current;
      if (audio && previewMusic && audio.paused && !musicPlayPendingRef.current) {
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
        if (dur > 0 && audio.readyState >= 1) {
          try {
            audio.currentTime = (targetMs / 1000) % dur;
          } catch {
            // ignore
          }
        }
        musicPlayPendingRef.current = true;
        void audio
          .play()
          .catch(() => {})
          .finally(() => {
            musicPlayPendingRef.current = false;
          });
      }
    },
    [totalDurationMs, playheadMs, previewMusic],
  );

  const togglePlay = useCallback(() => {
    if (totalDurationMs <= 0) return;
    if (isPlaying) {
      setIsPlaying(false);
      const audio = musicRef.current;
      if (audio && !audio.paused) audio.pause();
    } else {
      const startMs = playheadMs >= totalDurationMs - 50 ? 0 : playheadMs;
      startLivePlaybackAt(startMs);
    }
  }, [totalDurationMs, isPlaying, playheadMs, startLivePlaybackAt]);

  const changeShotAt = useCallback(
    (shotIdx: number, patch: Partial<VlogShot>, opts?: { recordHistory?: boolean; immediate?: boolean }) => {
      if (!plan) return;
      const nextShots = plan.shots.map((s, i) => {
        if (i !== shotIdx) return s;
        const merged: VlogShot = { ...s, ...patch };
        if (merged.transition === undefined || merged.transition === null) {
          delete merged.transition;
        }
        return merged;
      });
      const nextPlan: VlogPlan = { ...plan, shots: nextShots };
      commitPlan(nextPlan, opts);
      return nextPlan;
    },
    [plan, commitPlan],
  );

  const changeShot = (patch: Partial<VlogShot>, opts?: { recordHistory?: boolean }) =>
    changeShotAt(index, patch, opts);

  const setShotTransition = useCallback(
    (shotIdx: number, nextTr: VlogTransition | undefined) => {
      const nextPlan = changeShotAt(shotIdx, { transition: nextTr });
      if (!nextPlan) return;
      setStageMode("live");
      // When paused, position playhead at the transition midpoint so the user sees the effect immediately.
      if (!isPlaying) {
        const seg = shotSegments(nextPlan)[shotIdx];
        if (seg) {
          setCurrent(shotIdx);
          setPlayheadMs(seg.fade_in_ms > 0 ? seg.start_ms + seg.fade_in_ms / 2 : seg.start_ms);
        }
      }
    },
    [changeShotAt, isPlaying],
  );

  const applyTransitionToAll = useCallback(
    (tr: VlogTransition) => {
      if (!plan) return;
      const nextShots = plan.shots.map(({ transition: _removed, ...rest }) => rest);
      commitPlan({ ...plan, transition: tr, shots: nextShots });
    },
    [plan, commitPlan],
  );

  const previewTransitionAt = useCallback(
    (shotIdx: number) => {
      const seg = segments[shotIdx];
      if (!seg) return;
      setCurrent(shotIdx);
      startLivePlaybackAt(Math.max(0, seg.start_ms - 450));
    },
    [segments, startLivePlaybackAt],
  );

  const move = (from: number, to: number) => {
    change({ shots: moveShot(shots, from, to) });
    setCurrent(to);
  };

  // Can we split the currently active shot at playhead?
  const splitTarget = useMemo(() => {
    if (!shot) return null;
    const seg = segments[index];
    if (!seg) return null;
    const offset = playheadMs - seg.start_ms;
    const media = vlog?.media[shot.media_id];
    const next = splitShotAt(shots, index, offset, media);
    return next ? { next, offset } : null;
  }, [shot, segments, index, playheadMs, vlog?.media, shots]);

  const handleSplit = useCallback(() => {
    if (!splitTarget) {
      toast(t("vlog.splitHint"));
      return;
    }
    change({ shots: splitTarget.next });
    setCurrent(index + 1);
  }, [splitTarget, change, index, t]);

  const handleDuplicate = useCallback(() => {
    if (!shot) return;
    change({ shots: duplicateShot(shots, index) });
    setCurrent(index + 1);
  }, [shot, shots, index, change]);

  // Keyboard shortcuts: Space (play/pause), S (split), Ctrl+Z / Ctrl+Shift+Z (undo/redo)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (findingMusic || addingMedia) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        if (!isPageShortcut(e)) return;
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (!isPageShortcut(e)) return;
      if (e.key === " ") {
        e.preventDefault();
        togglePlay();
      } else if (e.key.toLowerCase() === "s" && !e.ctrlKey && !e.metaKey) {
        if (splitTarget) {
          e.preventDefault();
          handleSplit();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [findingMusic, addingMedia, togglePlay, undo, redo, splitTarget, handleSplit]);

  // Dragging clips to reorder on timeline
  const drag = useRef<{ from: number; x: number; moved: boolean } | null>(null);
  const [over, setOver] = useState<{ from: number; to: number } | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  const placeAt = (x: number, y: number) => {
    const tile = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-shot]");
    return tile && strip.current?.contains(tile) ? Number(tile.dataset.shot) : null;
  };

  // Dragging left/right trim handles directly on a timeline clip
  const trimRef = useRef<{
    index: number;
    edge: "left" | "right";
    startX: number;
    originShot: VlogShot;
    originPlan: VlogPlan;
  } | null>(null);

  // Compute proportional pixel geometry for the visual timeline track
  const trackLayout = useMemo(() => {
    let x = 0;
    const widths: number[] = [];
    const offsets: number[] = [];
    for (let i = 0; i < shots.length; i++) {
      const s = shots[i]!;
      const w = Math.max(MIN_CLIP_PX, Math.round((s.length_ms / 1000) * PX_PER_SEC));
      offsets.push(x);
      widths.push(w);
      x += w + CLIP_GAP;
    }
    return { widths, offsets, totalPx: Math.max(0, x - CLIP_GAP) };
  }, [shots]);

  // Map playheadMs -> pixel X along the proportional timeline track
  const playheadPx = useMemo(() => {
    if (segments.length === 0) return 0;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]!;
      const nextSeg = segments[i + 1];
      const endBound = nextSeg ? nextSeg.start_ms : seg.end_ms;
      if (playheadMs <= endBound || i === segments.length - 1) {
        const span = Math.max(1, endBound - seg.start_ms);
        const frac = Math.max(0, Math.min(1, (playheadMs - seg.start_ms) / span));
        return (trackLayout.offsets[i] ?? 0) + frac * (trackLayout.widths[i] ?? 0);
      }
    }
    return trackLayout.totalPx;
  }, [segments, playheadMs, trackLayout]);

  const scrubFromTrackX = useCallback(
    (localX: number) => {
      if (segments.length === 0) return;
      const clampedX = Math.max(0, Math.min(trackLayout.totalPx, localX));
      for (let i = 0; i < segments.length; i++) {
        const left = trackLayout.offsets[i] ?? 0;
        const w = trackLayout.widths[i] ?? 1;
        if (clampedX <= left + w + CLIP_GAP / 2 || i === segments.length - 1) {
          const frac = Math.max(0, Math.min(1, (clampedX - left) / w));
          const seg = segments[i]!;
          const nextSeg = segments[i + 1];
          const endBound = nextSeg ? nextSeg.start_ms : seg.end_ms;
          setStageMode("live");
          setCurrent(i);
          setPlayheadMs(seg.start_ms + frac * (endBound - seg.start_ms));
          return;
        }
      }
    },
    [segments, trackLayout],
  );

  if (!vlog || !plan) {
    return (
      <div className="flex flex-1 items-center justify-center text-fg-3">
        <Spinner size={18} />
      </div>
    );
  }

  const media = shot && vlog.media[shot.media_id];
  const output = vlog.output_path;

  const render = async () => {
    setStarting(true);
    setIsPlaying(false);
    clearTimeout(timer.current);
    try {
      await save();
      await api.renderVlog(id);
    } catch (err) {
      toast(String(err), "error");
    }
    setStarting(false);
  };

  const handleAddMediaIds = async (chosenIds: string[]) => {
    const addedShots = await api.vlogShots(chosenIds);
    if (addedShots.length === 0) return;
    const nextPlan: VlogPlan = { ...plan, shots: [...plan.shots, ...addedShots] };
    commitPlan(nextPlan, { immediate: true });
    await saving.current;
    await reload();
  };

  // Overlay calculations matching Rust film renderer
  const titleOpacity =
    (plan.title || plan.subtitle) && playheadMs < TITLE_MS
      ? envelope(playheadMs, TITLE_MS, 500)
      : 0;
  const creditStart = Math.max(0, totalDurationMs - CREDIT_MS);
  const creditOpacity =
    plan.music && plan.music_credit && playheadMs >= creditStart
      ? envelope(playheadMs - creditStart, Math.max(1, totalDurationMs - creditStart), 500)
      : 0;
  const activeCaption = topActive?.shot.caption?.trim() ?? "";

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto px-6 pb-6 pt-2">
      {/* Top Action Header */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Button variant="ghost" onClick={() => openVlog(null)}>
          <ChevronLeft size={14} /> {t("vlog.back")}
        </Button>
        <span className="tabular min-w-0 flex-1 text-[12.5px] text-fg-3">
          {t("vlog.about", { n: shots.length, time: formatDuration(planDuration(plan)) })}
        </span>
        {output && (
          <Segmented
            value={stageMode}
            onChange={(mode) => {
              setIsPlaying(false);
              setStageMode(mode);
            }}
            options={[
              { value: "live", label: t("vlog.previewLive") },
              { value: "exported", label: t("vlog.previewExported") },
            ]}
          />
        )}
        {running && job ? (
          <>
            <div className="h-1.5 w-40 overflow-hidden rounded-full bg-line-strong" role="progressbar" aria-valuenow={Math.round(job.progress * 100)}>
              <div className="h-full bg-accent transition-[width]" style={{ width: `${Math.round(job.progress * 100)}%` }} />
            </div>
            <span className="tabular text-[12px] text-fg-3">
              {job.status === "pending" ? t("jobs.status.pending") : `${Math.round(job.progress * 100)}%`}
            </span>
            <Button variant="ghost" onClick={() => void api.cancelJob(job.id)}>
              <X size={14} /> {t("jobs.cancel")}
            </Button>
          </>
        ) : (
          <>
            {output && (
              <>
                <Button variant="ghost" onClick={() => void revealInDir(output).catch((err) => toast(String(err), "error"))}>
                  <FolderOpen size={14} /> {t("jobs.open")}
                </Button>
                <Button variant="ghost" onClick={() => setImportPaths([output])}>
                  <ImagePlus size={14} /> {t("vlog.import")}
                </Button>
              </>
            )}
            <Button variant="primary" busy={starting} disabled={shots.length === 0} onClick={() => void render()}>
              {starting ? <Spinner size={13} /> : <Clapperboard size={14} />} {t(output ? "vlog.renderAgain" : "vlog.render")}
            </Button>
          </>
        )}
      </div>

      {/* Hidden synced music player for live draft preview (bound only after DB save completes) */}
      {previewMusic && (
        <audio
          key={`${previewMusic}:${musicUseWav ? "wav" : "raw"}`}
          ref={musicRef}
          src={vlogMusicUrl(id, previewMusic, { wav: musicUseWav })}
          loop
          preload="auto"
          className="hidden"
          onLoadedMetadata={syncMusicAudio}
          onCanPlay={syncMusicAudio}
          onError={() => {
            if (!musicUseWav) {
              setMusicUseWav(true);
            } else {
              toast(t("vlog.musicPreviewError"), "error");
            }
          }}
        />
      )}

      {/* Main Preview Stage + Settings Sidebar */}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="flex min-w-0 flex-col gap-2.5">
          {/* Preview Viewport */}
          <div className="relative flex h-[46vh] min-h-64 items-center justify-center overflow-hidden rounded-xl bg-black p-2">
            {stageMode === "exported" && output ? (
              <div className="relative flex size-full flex-col items-center justify-center">
                <video
                  key={output}
                  controls
                  autoPlay
                  src={vlogUrl(id, output)}
                  className="max-h-full max-w-full rounded-lg bg-black"
                />
                {editedSinceExport && (
                  <div className="pointer-events-none absolute left-2 top-2">
                    <Badge tone="warning">{t("vlog.exportedOutdated")}</Badge>
                  </div>
                )}
              </div>
            ) : shots.length === 0 ? (
              <span className="text-[13px] text-white/70">{t("vlog.empty")}</span>
            ) : (
              <div
                onClick={togglePlay}
                className={cx(
                  "relative cursor-pointer overflow-hidden rounded-md bg-black shadow-lg",
                  aspectBoxClass(plan.aspect),
                )}
              >
                {activeLayers.map((layer) => (
                  <LiveShotLayer
                    key={`${layer.index}-${layer.shot.media_id}`}
                    layer={layer}
                    media={vlog.media[layer.shot.media_id]}
                    aspect={plan.aspect}
                    playing={isPlaying}
                    muted={previewMuted}
                    speed={speed}
                  />
                ))}

                {/* Live Opening Title & Subtitle Overlay */}
                {titleOpacity > 0.01 && (
                  <div
                    className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center"
                    style={{ opacity: titleOpacity }}
                  >
                    {plan.title && (
                      <div className="text-xl font-bold tracking-tight text-white drop-shadow-[0_2px_10px_rgba(0,0,0,0.85)] sm:text-2xl">
                        {plan.title}
                      </div>
                    )}
                    {plan.subtitle && (
                      <div className="mt-1 text-xs font-medium text-white/95 drop-shadow-[0_1px_6px_rgba(0,0,0,0.85)] sm:text-sm">
                        {plan.subtitle}
                      </div>
                    )}
                  </div>
                )}

                {/* Live Shot Caption Overlay */}
                {activeCaption && (
                  <div className="pointer-events-none absolute inset-x-4 bottom-3 flex justify-center">
                    <span className="max-w-[90%] rounded-md bg-black/45 px-2.5 py-1 text-center text-xs font-medium text-white backdrop-blur-[2px] drop-shadow">
                      {activeCaption}
                    </span>
                  </div>
                )}

                {/* Live Music Credit Overlay */}
                {creditOpacity > 0.01 && (
                  <div
                    className="pointer-events-none absolute inset-x-4 top-2.5 text-center text-[10px] leading-snug text-white/90 whitespace-pre-line drop-shadow-[0_1px_4px_rgba(0,0,0,0.9)]"
                    style={{ opacity: creditOpacity }}
                  >
                    {plan.music_credit}
                  </div>
                )}

                {/* Subtle center play badge when paused */}
                {!isPlaying && (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/10 opacity-0 transition-opacity hover:opacity-100">
                    <span className="flex size-12 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-sm">
                      <Play size={22} className="translate-x-0.5" />
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Live Player Transport Bar */}
          {stageMode === "live" && shots.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl bg-surface px-3 py-2">
              <div className="flex items-center gap-1">
                <IconButton
                  label={t("vlog.restart")}
                  onClick={() => {
                    setPlayheadMs(0);
                    setCurrent(0);
                  }}
                >
                  <RotateCcw size={14} />
                </IconButton>
                <IconButton label={t("vlog.prevShot")} disabled={index === 0} onClick={() => jumpToShot(index - 1)}>
                  <SkipBack size={14} />
                </IconButton>
                <Button size="sm" variant="primary" onClick={togglePlay} className="px-3">
                  {isPlaying ? <Pause size={13} /> : <Play size={13} />}
                  {t(isPlaying ? "vlog.pause" : "vlog.play")}
                </Button>
                <IconButton
                  label={t("vlog.nextShot")}
                  disabled={index >= shots.length - 1}
                  onClick={() => jumpToShot(index + 1)}
                >
                  <SkipForward size={14} />
                </IconButton>
              </div>

              {/* Scrubbable whole-vlog progress bar with shot cut ticks */}
              <div className="flex min-w-44 flex-1 items-center gap-2.5">
                <span className="tabular text-[11.5px] font-medium text-fg">{formatTimecode(playheadMs)}</span>
                <div
                  className="relative flex h-5 flex-1 cursor-pointer items-center"
                  onPointerDown={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const update = (clientX: number) => {
                      const frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
                      const nextMs = frac * totalDurationMs;
                      setPlayheadMs(nextMs);
                      const hit = activeShotsAt(plan, nextMs);
                      const top = hit[hit.length - 1];
                      if (top) setCurrent(top.index);
                    };
                    e.currentTarget.setPointerCapture(e.pointerId);
                    update(e.clientX);
                    const onMove = (ev: PointerEvent) => update(ev.clientX);
                    const onUp = () => {
                      window.removeEventListener("pointermove", onMove);
                      window.removeEventListener("pointerup", onUp);
                    };
                    window.addEventListener("pointermove", onMove);
                    window.addEventListener("pointerup", onUp);
                  }}
                >
                  <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-line-strong">
                    <div
                      className="h-full bg-accent"
                      style={{ width: `${totalDurationMs > 0 ? (playheadMs / totalDurationMs) * 100 : 0}%` }}
                    />
                    {segments.slice(1).map((seg) => (
                      <span
                        key={seg.index}
                        className="pointer-events-none absolute top-0 h-full w-px bg-bg/80"
                        style={{ left: `${totalDurationMs > 0 ? (seg.start_ms / totalDurationMs) * 100 : 0}%` }}
                      />
                    ))}
                  </div>
                  <span
                    className="pointer-events-none absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-bg bg-accent shadow"
                    style={{ left: `${totalDurationMs > 0 ? (playheadMs / totalDurationMs) * 100 : 0}%` }}
                  />
                </div>
                <span className="tabular text-[11.5px] text-fg-3">{formatTimecode(totalDurationMs)}</span>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  title={t("vlog.speed")}
                  onClick={() => setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]!)}
                  className="tabular h-7 rounded-md px-2 text-[11.5px] font-medium text-fg-2 hover:bg-hover hover:text-fg"
                >
                  {speed}×
                </button>
                <IconButton
                  label={t(previewMuted ? "vlog.unmutePreview" : "vlog.mutePreview")}
                  active={previewMuted}
                  onClick={() => setPreviewMuted((m) => !m)}
                >
                  {previewMuted ? <VolumeX size={14} /> : <Volume2 size={14} />}
                </IconButton>
              </div>
            </div>
          )}

          {stageMode === "exported" && output && (
            <div className="flex items-center justify-between gap-2 rounded-xl bg-surface px-3.5 py-2 text-[12px] text-fg-2">
              <span className="flex items-center gap-1.5">
                <Film size={14} className="text-accent" />
                {t(editedSinceExport ? "vlog.exportedOutdated" : "vlog.exportedReady")}
              </span>
              <span className="truncate text-fg-3" title={output}>
                {output.split(/[\\/]/).pop()}
              </span>
            </div>
          )}
        </div>

        {/* Right Plan Settings Sidebar */}
        <div className="flex flex-col gap-3">
          <Field label={t("vlog.title")}>
            <TextInput maxLength={100} value={plan.title} onChange={(e) => change({ title: e.target.value })} />
          </Field>
          <Field label={t("vlog.subtitle")}>
            <TextInput maxLength={100} value={plan.subtitle} onChange={(e) => change({ subtitle: e.target.value })} />
          </Field>
          <Field label={t("vlog.aspect")}>
            <Segmented
              value={plan.aspect}
              options={(["16:9", "9:16", "1:1"] as const).map((value) => ({ value, label: value }))}
              onChange={(aspect) => change({ aspect })}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("vlog.quality")}>
              <Select value={plan.quality} onChange={(e) => change({ quality: e.target.value as VlogPlan["quality"] })}>
                <option value="1080p">1080p</option>
                <option value="720p">720p</option>
              </Select>
            </Field>
            <Field label={t("vlog.transition")}>
              <Select value={plan.transition} onChange={(e) => change({ transition: e.target.value as VlogTransition })}>
                {VLOG_TRANSITIONS.map((tr) => (
                  <option key={tr} value={tr}>
                    {t(`vlog.transition.${tr}`)}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div>
            <span className="mb-1.5 block text-[12px] font-medium text-fg-2">{t("vlog.music")}</span>
            <div className="flex items-center gap-1.5">
              <Button
                className="min-w-0 flex-1 !shrink"
                onClick={() =>
                  void pickFile([{ name: t("vlog.music"), extensions: MUSIC }]).then((music) => {
                    if (!music) return;
                    setStageMode("live");
                    change({ music, music_credit: "" }, { immediate: true });
                  })
                }
              >
                <Music size={14} className="shrink-0" />
                <span className="truncate">{plan.music?.split(/[\\/]/).pop() ?? t("vlog.chooseMusic")}</span>
              </Button>
              {plan.music && (
                <IconButton label={t("vlog.noMusic")} onClick={() => change({ music: null, music_credit: "" }, { immediate: true })}>
                  <X size={14} />
                </IconButton>
              )}
            </div>
            <Button className="mt-1.5 w-full" onClick={() => setFindingMusic(true)}>
              <Globe size={14} /> {t("music.find")}
            </Button>
            {plan.music && plan.music_credit ? (
              <div className="mt-1.5 flex items-start gap-1">
                <span className="min-w-0 flex-1 text-[12px] leading-relaxed text-fg-3">
                  {t("music.creditHint", { credit: plan.music_credit.replace("\n", " · ") })}
                </span>
                <IconButton
                  label={t("music.copyCredit")}
                  onClick={() =>
                    void navigator.clipboard.writeText(plan.music_credit).then(
                      () => toast(t("music.creditCopied")),
                      (err) => toast(String(err), "error"),
                    )
                  }
                >
                  <Copy size={14} />
                </IconButton>
              </div>
            ) : (
              <span className="mt-1.5 block text-[12px] leading-relaxed text-fg-3">{t("vlog.musicHint")}</span>
            )}
          </div>
        </div>
      </div>

      {/* Selected Shot Precision Editing Bar */}
      {shot && (
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-xl bg-surface px-4 py-3">
          <span className="tabular max-w-44 truncate text-[12.5px] font-medium text-fg" title={media?.file_name}>
            {index + 1} · {media?.file_name ?? t("vlog.gone")}
          </span>
          <TextInput
            className="w-48 flex-1"
            maxLength={200}
            placeholder={t("vlog.caption")}
            aria-label={t("vlog.caption")}
            value={shot.caption}
            onChange={(e) => changeShot({ caption: e.target.value })}
          />
          <label className="tabular flex items-center gap-2 whitespace-nowrap text-[12px] text-fg-2">
            {t("vlog.length", { s: (shot.length_ms / 1000).toFixed(1) })}
            <Slider
              className="w-24"
              label={t("vlog.lengthLabel")}
              min={MIN_SHOT_MS}
              max={Math.min(longest(shot, media), media?.video ? MAX_SHOT_MS : 15_000)}
              step={100}
              value={shot.length_ms}
              onChange={(length_ms) => changeShot({ length_ms })}
            />
          </label>
          {media?.video && (
            <>
              {Boolean(media.duration_ms) && (
                <label className="tabular flex items-center gap-2 whitespace-nowrap text-[12px] text-fg-2">
                  {t("vlog.start", { s: (shot.start_ms / 1000).toFixed(1) })}
                  <Slider
                    className="w-24"
                    label={t("vlog.startLabel")}
                    min={0}
                    max={Math.max(0, (media.duration_ms ?? 0) - shot.length_ms)}
                    step={100}
                    value={shot.start_ms}
                    onChange={(start_ms) => changeShot({ start_ms })}
                  />
                </label>
              )}
              <span className="flex items-center gap-2 text-[12px] text-fg-2">
                {shot.sound ? <Volume2 size={14} /> : <VolumeX size={14} />} {t("vlog.sound")}
                <Switch checked={shot.sound} label={t("vlog.sound")} onChange={(sound) => changeShot({ sound })} />
              </span>
            </>
          )}
          {shots.length > 1 && (() => {
            const trIdx = index > 0 ? index : 1;
            const trShot = shots[trIdx];
            if (!trShot) return null;
            return (
              <label className="flex items-center gap-2 whitespace-nowrap text-[12px] text-fg-2">
                <TransitionIcon type={effectiveTransition(plan, trIdx)} size={13} />
                {t(index > 0 ? "vlog.transitionIn" : "vlog.transitionNext")}
                <Select
                  className="h-7 w-36 text-[12px]"
                  value={trShot.transition ?? ""}
                  onChange={(e) => {
                    const v = e.target.value;
                    setShotTransition(trIdx, v ? (v as VlogTransition) : undefined);
                  }}
                >
                  <option value="">
                    {t("vlog.transitionFollow", { name: t(`vlog.transition.${plan.transition}`) })}
                  </option>
                  {VLOG_TRANSITIONS.map((tr) => (
                    <option key={tr} value={tr}>
                      {t(`vlog.transition.${tr}`)}
                    </option>
                  ))}
                </Select>
              </label>
            );
          })()}
          <div className="flex items-center gap-0.5">
            <IconButton label={t("vlog.earlier")} disabled={index === 0} onClick={() => move(index, index - 1)}>
              <ArrowLeft size={15} />
            </IconButton>
            <IconButton label={t("vlog.later")} disabled={index === shots.length - 1} onClick={() => move(index, index + 1)}>
              <ArrowRight size={15} />
            </IconButton>
            <IconButton label={t("vlog.remove")} onClick={() => change({ shots: shots.filter((_, i) => i !== index) })}>
              <Trash2 size={15} />
            </IconButton>
          </div>
        </div>
      )}

      {/* Lightweight Visual Timeline Track */}
      <div className="mt-4 rounded-xl bg-panel p-3">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-[12.5px] font-semibold text-fg">{t("vlog.timeline")}</span>
            <span className="hidden text-[11.5px] text-fg-3 md:inline">{t("vlog.trimHint")}</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" variant="secondary" disabled={!splitTarget} onClick={handleSplit} title={t("vlog.splitHint")}>
              <Scissors size={13} /> {t("vlog.split")}
            </Button>
            <Button size="sm" variant="secondary" disabled={!shot} onClick={handleDuplicate}>
              <CopyPlus size={13} /> {t("vlog.duplicate")}
            </Button>
            <IconButton label={t("vlog.undo")} shortcut="Ctrl+Z" disabled={past.length === 0} onClick={undo}>
              <Undo2 size={14} />
            </IconButton>
            <IconButton label={t("vlog.redo")} shortcut="Ctrl+Shift+Z" disabled={future.length === 0} onClick={redo}>
              <Redo2 size={14} />
            </IconButton>
            <Button size="sm" variant="secondary" onClick={() => setAddingMedia(true)}>
              <Plus size={13} /> {t("vlog.add")}
            </Button>
          </div>
        </div>

        <div className="overflow-x-auto pb-1.5">
          <div
            className="relative select-none"
            style={{ width: Math.max(trackLayout.totalPx + 116, 320) }}
          >
            {/* Clickable/Scrubbable Time Ruler */}
            <div
              className="relative mb-1.5 h-5 cursor-ew-resize rounded bg-surface/80"
              onPointerDown={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                e.currentTarget.setPointerCapture(e.pointerId);
                scrubFromTrackX(e.clientX - rect.left);
                const onMove = (ev: PointerEvent) => scrubFromTrackX(ev.clientX - rect.left);
                const onUp = () => {
                  window.removeEventListener("pointermove", onMove);
                  window.removeEventListener("pointerup", onUp);
                };
                window.addEventListener("pointermove", onMove);
                window.addEventListener("pointerup", onUp);
              }}
            >
              {segments.map((seg, i) => (
                <span
                  key={seg.index}
                  className="tabular pointer-events-none absolute top-0.5 text-[10px] text-fg-3"
                  style={{ left: (trackLayout.offsets[i] ?? 0) + 4 }}
                >
                  {formatTimecode(seg.start_ms)}
                </span>
              ))}
            </div>

            {/* Proportional Clips Row */}
            <div ref={strip} className="relative flex items-stretch" style={{ gap: CLIP_GAP }}>
              {shots.map((s, i) => {
                const m = vlog.media[s.media_id];
                const clipWidth = trackLayout.widths[i] ?? MIN_CLIP_PX;
                const isSelected = i === index;
                return (
                  <div
                    key={`${s.media_id}-${i}`}
                    data-shot={i}
                    style={{ width: clipWidth }}
                    className={cx(
                      "group relative h-[76px] shrink-0 touch-none overflow-hidden rounded-lg bg-surface transition-opacity",
                      isSelected ? "ring-2 ring-accent" : "ring-1 ring-line hover:ring-line-strong",
                      over?.from === i && "opacity-40",
                      over && over.to === i && over.from !== i && "outline-2 outline-dashed outline-accent",
                    )}
                    onClick={() => jumpToShot(i)}
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      if ((e.target as HTMLElement).closest("[data-trim]")) return;
                      drag.current = { from: i, x: e.clientX + e.clientY, moved: false };
                      e.currentTarget.setPointerCapture(e.pointerId);
                    }}
                    onPointerMove={(e) => {
                      const d = drag.current;
                      if (!d || (!d.moved && Math.abs(e.clientX + e.clientY - d.x) < 8)) return;
                      d.moved = true;
                      setOver({ from: d.from, to: placeAt(e.clientX, e.clientY) ?? d.from });
                    }}
                    onPointerUp={() => {
                      if (drag.current?.moved && over && over.to !== over.from) move(over.from, over.to);
                      drag.current = null;
                      setOver(null);
                    }}
                    onPointerCancel={() => {
                      drag.current = null;
                      setOver(null);
                    }}
                  >
                    <SmartThumb
                      id={s.media_id}
                      mediaType={m?.video ? "video" : "image"}
                      size="sm"
                      micro
                      dark
                      loading="lazy"
                    />
                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-black/35" />

                    {/* Top badges */}
                    <div className="pointer-events-none absolute inset-x-2 top-1 flex items-center justify-between gap-1 text-[10px] text-white/95">
                      <span className="tabular font-semibold">#{i + 1}</span>
                      <span className="flex items-center gap-1">
                        {m?.video && <Video size={10} />}
                        {m?.video && !s.sound && <VolumeX size={10} className="text-amber-300" />}
                      </span>
                    </div>

                    {/* Bottom duration & caption indicator */}
                    <div className="pointer-events-none absolute inset-x-2 bottom-1 flex items-center justify-between gap-1 text-[10.5px] text-white">
                      <span className="truncate text-[10px] text-white/85">{s.caption || ""}</span>
                      <span className="tabular shrink-0 font-medium">{(s.length_ms / 1000).toFixed(1)}s</span>
                    </div>

                    {/* Left Trim Handle (video clip start trim) */}
                    {m?.video && (
                      <div
                        data-trim="left"
                        title={t("vlog.startLabel")}
                        className="absolute inset-y-0 left-0 z-10 flex w-2.5 cursor-ew-resize items-center justify-center bg-accent/0 opacity-0 transition hover:bg-accent/70 group-hover:opacity-100"
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          e.currentTarget.setPointerCapture(e.pointerId);
                          setCurrent(i);
                          trimRef.current = { index: i, edge: "left", startX: e.clientX, originShot: s, originPlan: plan };
                        }}
                        onPointerMove={(e) => {
                          const tr = trimRef.current;
                          if (!tr || tr.index !== i || tr.edge !== "left") return;
                          e.stopPropagation();
                          const deltaMs = Math.round(((e.clientX - tr.startX) / PX_PER_SEC) * 1000);
                          const nextShot = trimShotStart(tr.originShot, tr.originShot.start_ms + deltaMs, m);
                          commitPlan(
                            {
                              ...tr.originPlan,
                              shots: tr.originPlan.shots.map((x, idx) => (idx === i ? nextShot : x)),
                            },
                            { recordHistory: false },
                          );
                        }}
                        onPointerUp={(e) => {
                          const tr = trimRef.current;
                          if (!tr || tr.index !== i) return;
                          e.stopPropagation();
                          setPast((p) => [...p.slice(-(MAX_HISTORY - 1)), tr.originPlan]);
                          setFuture([]);
                          trimRef.current = null;
                        }}
                      >
                        <span className="h-5 w-0.5 rounded-full bg-white" />
                      </div>
                    )}

                    {/* Right Trim Handle (duration trim for both photos & video clips) */}
                    <div
                      data-trim="right"
                      title={t("vlog.lengthLabel")}
                      className="absolute inset-y-0 right-0 z-10 flex w-2.5 cursor-ew-resize items-center justify-center bg-accent/0 opacity-0 transition hover:bg-accent/70 group-hover:opacity-100"
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        e.currentTarget.setPointerCapture(e.pointerId);
                        setCurrent(i);
                        trimRef.current = { index: i, edge: "right", startX: e.clientX, originShot: s, originPlan: plan };
                      }}
                      onPointerMove={(e) => {
                        const tr = trimRef.current;
                        if (!tr || tr.index !== i || tr.edge !== "right") return;
                        e.stopPropagation();
                        const deltaMs = Math.round(((e.clientX - tr.startX) / PX_PER_SEC) * 1000 / 100) * 100;
                        const maxLen = Math.min(longest(tr.originShot, m), m?.video ? MAX_SHOT_MS : 15_000);
                        const nextLen = Math.max(MIN_SHOT_MS, Math.min(maxLen, tr.originShot.length_ms + deltaMs));
                        commitPlan(
                          {
                            ...tr.originPlan,
                            shots: tr.originPlan.shots.map((x, idx) => (idx === i ? { ...x, length_ms: nextLen } : x)),
                          },
                          { recordHistory: false },
                        );
                      }}
                      onPointerUp={(e) => {
                        const tr = trimRef.current;
                        if (!tr || tr.index !== i) return;
                        e.stopPropagation();
                        setPast((p) => [...p.slice(-(MAX_HISTORY - 1)), tr.originPlan]);
                        setFuture([]);
                        trimRef.current = null;
                      }}
                    >
                      <span className="h-5 w-0.5 rounded-full bg-white" />
                    </div>
                  </div>
                );
              })}

              {/* Per-seam transition selector pills between adjacent clips */}
              {shots.slice(1).map((s, idx) => {
                const shotIdx = idx + 1;
                const junctionLeft = (trackLayout.offsets[shotIdx] ?? 0) - CLIP_GAP / 2;
                return (
                  <TransitionJunction
                    key={`tr-${shotIdx}`}
                    index={shotIdx}
                    leftPx={junctionLeft}
                    planDefault={plan.transition}
                    override={s.transition}
                    onSelect={(nextTr) => setShotTransition(shotIdx, nextTr)}
                    onApplyAll={applyTransitionToAll}
                    onPreview={() => previewTransitionAt(shotIdx)}
                  />
                );
              })}

              {/* Add clip tile at end of track */}
              <button
                type="button"
                className="flex h-[76px] w-24 shrink-0 flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-line-strong text-[11.5px] text-fg-3 hover:border-accent hover:text-fg"
                onClick={() => setAddingMedia(true)}
              >
                <Plus size={16} /> {t("vlog.add")}
              </button>
            </div>

            {/* Vertical Playhead Needle spanning ruler + clips */}
            {shots.length > 0 && (
              <div
                className="pointer-events-none absolute bottom-0 top-0 z-30 w-0.5 bg-accent"
                style={{ left: playheadPx }}
              >
                <span className="absolute -left-[5px] top-0 size-2.5 rounded-full bg-accent shadow" />
              </div>
            )}
          </div>
        </div>
      </div>

      {findingMusic && (
        <MusicDialog
          onClose={() => setFindingMusic(false)}
          onChoose={(music, music_credit) => {
            setStageMode("live");
            change({ music, music_credit }, { immediate: true });
          }}
        />
      )}
      {addingMedia && (
        <AddMediaModal
          onClose={() => setAddingMedia(false)}
          onAdd={handleAddMediaIds}
        />
      )}
    </div>
  );
}

/** Where chosen photos go: into a new vlog or one that was begun. */
export function VlogTargetDialog({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const t = useT();
  const openVlog = useUi((s) => s.openVlog);
  const [drafts, setDrafts] = useState<Vlog[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => void api.listVlogs().then(setDrafts, () => {}), []);

  const go = async (make: () => Promise<Vlog>) => {
    setBusy(true);
    try {
      openVlog((await make()).id);
      onClose();
    } catch (err) {
      toast(String(err), "error");
      setBusy(false);
    }
  };
  const add = async (draft: Vlog) => {
    const shots = await api.vlogShots(ids);
    const now = await api.getVlog(draft.id);
    return api.saveVlog(now.id, now.version, { ...now.plan, shots: [...now.plan.shots, ...shots] });
  };

  return (
    <Modal open onClose={onClose} title={t("vlog.from", { n: ids.length })} width="max-w-md">
      <div className="flex flex-col gap-1.5">
        <Button variant="primary" busy={busy} onClick={() => void go(() => api.suggestVlog({ ids }))}>
          {busy ? <Spinner size={13} /> : <Plus size={14} />} {t("vlog.new")}
        </Button>
        {drafts.length > 0 && <p className="mb-0.5 mt-3 text-[12px] font-medium text-fg-2">{t("vlog.addTo")}</p>}
        {drafts.map((draft) => (
          <button
            key={draft.id}
            type="button"
            disabled={busy}
            className="flex items-center gap-3 rounded-lg px-2 py-1.5 text-left hover:bg-hover disabled:opacity-50"
            onClick={() => void go(() => add(draft))}
          >
            <span className="size-10 shrink-0 overflow-hidden rounded-md bg-hover">
              {draft.plan.shots[0] && <img src={thumbUrl(draft.plan.shots[0].media_id, "sm")} alt="" className="size-full object-cover" />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] text-fg">{draft.plan.title || t("vlog.untitled")}</span>
              <span className="tabular block text-[11.5px] text-fg-3">
                {t("vlog.about", { n: draft.plan.shots.length, time: formatDuration(draft.duration_ms) })}
              </span>
            </span>
          </button>
        ))}
      </div>
    </Modal>
  );
}
