import {
  AudioLines,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  FileText,
  FolderInput,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Heart,
  LayoutGrid,
  List,
  ListMusic,
  Maximize2,
  Mic,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Sparkles,
  Square,
  Star,
  Tag,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  api,
  type GridItem,
  type SpeechOverview,
  type StorageLocation,
  type TranscriptState,
} from "../lib/api";
import { useAudioPlayback } from "../lib/audioPlayback";
import { formatDateTime, groupMediaByDay } from "../lib/format";
import { useLang, useT } from "../lib/i18n";
import { formatSize, saveTextFile } from "../lib/platform";
import { revealMediaWithFeedback } from "../lib/reveal";
import {
  clampAudioCardWidth,
  stepAudioCardWidth,
  useActivityStore,
  useUi,
} from "../lib/store";
import {
  activeCueIndex,
  cuesToSrt,
  cuesToTxt,
  formatCueClock,
  stripFileExt,
} from "../lib/transcriptFormat";
import { AudioWaveform } from "./AudioWaveform";
import { toast } from "./Toast";
import {
  Button,
  ContextItem,
  ContextMenu,
  ContextSeparator,
  cx,
  EmptyState,
  IconButton,
  isPageShortcut,
  Menu,
  MenuItem,
  MenuSeparator,
  Spinner,
  StarRating,
} from "./ui";

type AudioFilterTab = "all" | "favorites" | "transcribed" | "untranscribed";

interface AudioViewProps {
  items: GridItem[];
  loading: boolean;
  hasStorages: boolean;
  storages: StorageLocation[];
  speechReady: boolean;
  speechSelected: string | null;
  onQuickAddLocal: () => void;
  onOpenAddStorage: () => void;
  onToggleFavorite: (ids: string[], favorite: boolean) => void;
  onBatchAction: (
    action: "album" | "compress" | "transfer" | "rename" | "move" | "copy" | "delete" | "tags" | "vlog" | "time" | "gps",
    ids: string[],
  ) => void;
  onRate: (ids: string[], rating: number) => void;
}

export const AudioView = memo(function AudioView({
  items,
  loading,
  hasStorages,
  storages,
  speechReady,
  speechSelected,
  onQuickAddLocal,
  onOpenAddStorage,
  onToggleFavorite,
  onBatchAction,
  onRate,
}: AudioViewProps) {
  const t = useT();
  const lang = useLang();
  const selectedIds = useUi((s) => s.selectedIds);
  const setSelectedIds = useUi((s) => s.setSelectedIds);
  const toggleSelect = useUi((s) => s.toggleSelect);
  const clearSelection = useUi((s) => s.clearSelection);
  const openLightbox = useUi((s) => s.openLightbox);
  const setInspectorOpen = useUi((s) => s.setInspectorOpen);
  const openSettings = useUi((s) => s.openSettings);
  const searchQuery = useUi((s) => s.searchQuery);
  const activeStorageId = useUi((s) => s.activeStorageId);
  const navigate = useUi((s) => s.navigate);
  const audioLayout = useUi((s) => s.audioLayout);
  const setAudioLayout = useUi((s) => s.setAudioLayout);
  const audioCardWidth = useUi((s) => s.audioCardWidth);

  const transcripts = useActivityStore((s) => s.audioTranscripts);
  const audioBatch = useActivityStore((s) => s.audioBatch);

  const [tab, setTab] = useState<AudioFilterTab>("all");
  const [groupByDay, setGroupByDay] = useState(true);
  const [speechOverview, setSpeechOverview] = useState<SpeechOverview | null>(null);
  const [menuItem, setMenuItem] = useState<GridItem | null>(null);
  const [zoomHud, setZoomHud] = useState<number | null>(null);
  const lastClickedRef = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const zoomHudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const zoomAnchorRef = useRef<{ ratio: number; pointerY: number } | null>(null);
  const wheelAccumRef = useRef(0);

  const showZoomHud = useCallback((size: number) => {
    setZoomHud(size);
    if (zoomHudTimerRef.current) clearTimeout(zoomHudTimerRef.current);
    zoomHudTimerRef.current = setTimeout(() => setZoomHud(null), 900);
  }, []);

  useEffect(() => () => void (zoomHudTimerRef.current && clearTimeout(zoomHudTimerRef.current)), []);

  // Ctrl/Cmd + Wheel (and trackpad pinch) smoothly resizes audio cards while anchoring scroll position.
  const hasItems = items.length > 0;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const cur = useUi.getState().audioCardWidth;
      let next: number;
      if (Math.abs(e.deltaY) >= 40) {
        wheelAccumRef.current = 0;
        next = stepAudioCardWidth(cur, e.deltaY < 0 ? 1 : -1);
      } else {
        wheelAccumRef.current += e.deltaY;
        if (Math.abs(wheelAccumRef.current) < 6) return;
        const scale = Math.exp(-wheelAccumRef.current * 0.008);
        wheelAccumRef.current = 0;
        const scaled = clampAudioCardWidth(cur * scale);
        next = scaled === cur ? clampAudioCardWidth(cur + (e.deltaY < 0 ? 4 : -4)) : scaled;
      }
      if (next === cur) {
        showZoomHud(cur);
        return;
      }
      const rect = el.getBoundingClientRect();
      const pointerY = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
      const totalH = Math.max(1, el.scrollHeight);
      zoomAnchorRef.current = {
        ratio: (el.scrollTop + pointerY) / totalH,
        pointerY,
      };
      useUi.getState().setAudioCardWidth(next);
      showZoomHud(next);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [hasItems, showZoomHud]);

  useLayoutEffect(() => {
    const anchor = zoomAnchorRef.current;
    const el = scrollRef.current;
    if (anchor && el) {
      zoomAnchorRef.current = null;
      const nextTotal = Math.max(1, el.scrollHeight);
      el.scrollTop = Math.max(0, anchor.ratio * nextTotal - anchor.pointerY);
    }
  }, [audioCardWidth, audioLayout]);

  // Load saved transcripts for all visible audio items in a single RPC call.
  const itemIdKey = useMemo(() => items.map((m) => m.id).join(","), [items]);
  useEffect(() => {
    if (items.length === 0) return;
    let alive = true;
    const ids = items.map((m) => m.id);
    void api
      .listAudioTranscripts(ids)
      .then((list) => {
        if (!alive) return;
        useActivityStore.setState((s) => {
          const next = { ...s.audioTranscripts };
          for (const tr of list) {
            const cur = next[tr.media_id];
            // Never clobber an active in-progress live stream with an older DB snapshot.
            if (cur && (cur.state === "loading" || cur.state === "running")) continue;
            next[tr.media_id] = {
              ...tr,
              state: "done",
              progress: 1,
              error: null,
            };
          }
          return { audioTranscripts: next };
        });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [itemIdKey, items.length]);

  useEffect(() => {
    let alive = true;
    void api
      .speechOverview()
      .then((ov) => alive && setSpeechOverview(ov))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [speechReady, speechSelected]);

  const activeModelName = useMemo(() => {
    const id = speechSelected ?? speechOverview?.selected;
    if (!id) return null;
    return speechOverview?.models.find((m) => m.id === id)?.name ?? id;
  }, [speechSelected, speechOverview]);

  const modelNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of speechOverview?.models ?? []) {
      map.set(m.id, m.name);
    }
    return map;
  }, [speechOverview]);

  const isModelInstalled = Boolean(speechReady || speechOverview?.selected);

  const counts = useMemo(() => {
    let favorites = 0;
    let transcribed = 0;
    for (const item of items) {
      if (item.is_favorite) favorites++;
      const tr = transcripts[item.id];
      if (tr && tr.state === "done") transcribed++;
    }
    return {
      all: items.length,
      favorites,
      transcribed,
      untranscribed: items.length - transcribed,
    };
  }, [items, transcripts]);

  const visibleItems = useMemo(() => {
    return items.filter((item) => {
      if (tab === "favorites") return item.is_favorite;
      if (tab === "transcribed") return transcripts[item.id]?.state === "done";
      if (tab === "untranscribed") return transcripts[item.id]?.state !== "done";
      return true;
    });
  }, [items, tab, transcripts]);

  const groups = useMemo(() => {
    if (!groupByDay) return null;
    return groupMediaByDay(visibleItems, lang);
  }, [visibleItems, groupByDay, lang]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const startTranscribe = useCallback(
    async (id: string, force = false) => {
      if (!isModelInstalled) {
        toast(t("speech.needModelToast"));
        openSettings(true, "speech");
        return;
      }
      try {
        const res = await api.transcribeAudio(id, force);
        useActivityStore.setState((s) => ({
          audioTranscripts: {
            ...s.audioTranscripts,
            [id]: res,
          },
        }));
      } catch (err) {
        const msg = String(err);
        if (msg.includes("SPEECH_MODEL_MISSING")) {
          toast(t("speech.needModelToast"));
          openSettings(true, "speech");
        } else {
          toast(msg, "error");
        }
      }
    },
    [isModelInstalled, openSettings, t],
  );

  const startBatchTranscribe = useCallback(
    async (ids?: string[], force = false) => {
      if (!isModelInstalled) {
        toast(t("speech.needModelToast"));
        openSettings(true, "speech");
        return;
      }
      try {
        const res = await api.transcribeAudioBatch(ids, force);
        if (!res.started || res.total === 0) {
          toast(t("audio.allTranscribed"));
        } else {
          toast(t("audio.batchStarted", { n: res.total }));
        }
      } catch (err) {
        const msg = String(err);
        if (msg.includes("SPEECH_MODEL_MISSING")) {
          toast(t("speech.needModelToast"));
          openSettings(true, "speech");
        } else {
          toast(msg, "error");
        }
      }
    },
    [isModelInstalled, openSettings, t],
  );

  const stopTranscribe = useCallback(async (id?: string) => {
    try {
      await api.stopTranscribeAudio(id);
      if (id) {
        const fresh = await api.getAudioTranscript(id);
        useActivityStore.setState((s) => ({
          audioTranscripts: { ...s.audioTranscripts, [id]: fresh },
        }));
      } else {
        useActivityStore.setState({ audioBatch: null });
      }
    } catch (err) {
      toast(String(err), "error");
    }
  }, []);

  const deleteTranscript = useCallback(
    async (id: string) => {
      try {
        await api.deleteAudioTranscript(id);
        useActivityStore.setState((s) => {
          const next = { ...s.audioTranscripts };
          delete next[id];
          return { audioTranscripts: next };
        });
        toast(t("audio.transcriptCleared"));
      } catch (err) {
        toast(String(err), "error");
      }
    },
    [t],
  );

  const openFullPlayer = useCallback(
    (id: string) => {
      useAudioPlayback.getState().pause();
      openLightbox(id);
    },
    [openLightbox],
  );

  const handleCardClick = useCallback(
    (e: React.MouseEvent, item: GridItem) => {
      // Allow selecting text inside transcript box without changing card selection.
      const sel = window.getSelection();
      if (sel && sel.toString().length > 0) return;

      if (e.shiftKey && lastClickedRef.current) {
        const i1 = visibleItems.findIndex((x) => x.id === lastClickedRef.current);
        const i2 = visibleItems.findIndex((x) => x.id === item.id);
        if (i1 >= 0 && i2 >= 0) {
          const [a, b] = i1 < i2 ? [i1, i2] : [i2, i1];
          const range = visibleItems.slice(a, b + 1).map((x) => x.id);
          setSelectedIds([...new Set([...selectedIds, ...range])]);
          return;
        }
      }
      if (e.ctrlKey || e.metaKey) {
        lastClickedRef.current = item.id;
        toggleSelect(item.id);
        setInspectorOpen(useUi.getState().inspectorOpen, item.id);
        return;
      }
      lastClickedRef.current = item.id;
      setSelectedIds(selectedSet.has(item.id) && selectedIds.length === 1 ? [] : [item.id]);
      setInspectorOpen(useUi.getState().inspectorOpen, item.id);
    },
    [visibleItems, selectedIds, selectedSet, setSelectedIds, toggleSelect, setInspectorOpen],
  );

  // Keyboard shortcuts specific to independent Audio View
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ui = useUi.getState();
      if (ui.lightboxMediaId || ui.slideshow || ui.settingsOpen || !isPageShortcut(e)) return;
      const key = e.key.toLowerCase();
      const pb = useAudioPlayback.getState();

      if (e.ctrlKey || e.metaKey) {
        if (key === "a") {
          setSelectedIds(visibleItems.map((m) => m.id));
          e.preventDefault();
        } else if (key === "f") {
          document.querySelector<HTMLInputElement>("#library-search")?.focus();
          e.preventDefault();
        }
        return;
      }
      if (e.altKey) return;

      if (e.key === " ") {
        const target = e.target as HTMLElement | null;
        if (target?.matches("button:focus-visible, a:focus-visible, input, textarea, [role=slider]")) return;
        e.preventDefault();
        if (pb.activeId) {
          const cur = visibleItems.find((x) => x.id === pb.activeId) ?? items.find((x) => x.id === pb.activeId);
          if (cur) {
            pb.toggle(cur);
            return;
          }
        }
        const hovered = scrollRef.current?.querySelector<HTMLElement>("[data-audio-id]:hover")?.dataset.audioId;
        const pickId = hovered ?? ui.selectedIds[0] ?? visibleItems[0]?.id;
        const pick = visibleItems.find((x) => x.id === pickId);
        if (pick) pb.toggle(pick);
      } else if (e.key === "ArrowLeft" && pb.activeId) {
        e.preventDefault();
        pb.seekBy(-5);
      } else if (e.key === "ArrowRight" && pb.activeId) {
        e.preventDefault();
        pb.seekBy(5);
      } else if (e.key === "Escape") {
        if (ui.selectedIds.length > 0) {
          clearSelection();
          e.preventDefault();
        } else if (pb.playing) {
          pb.pause();
          e.preventDefault();
        }
      } else if (key === "i") {
        ui.setInspectorOpen(!ui.inspectorOpen);
        e.preventDefault();
      } else if (key === "f" && ui.selectedIds.length > 0) {
        const wanted = new Set(ui.selectedIds);
        onToggleFavorite(
          ui.selectedIds,
          items.some((m) => wanted.has(m.id) && !m.is_favorite),
        );
        e.preventDefault();
      } else if (e.key === "Delete" && ui.selectedIds.length > 0) {
        onBatchAction("delete", ui.selectedIds);
        e.preventDefault();
      } else if (key === "t" && ui.selectedIds.length > 0) {
        onBatchAction("tags", ui.selectedIds);
        e.preventDefault();
      } else if (/^[0-5]$/.test(key) && ui.selectedIds.length > 0) {
        onRate(ui.selectedIds, Number(key));
        e.preventDefault();
      } else if (key === "+" || key === "=" || key === "-") {
        const next = stepAudioCardWidth(ui.audioCardWidth, key === "-" ? -1 : 1);
        ui.setAudioCardWidth(next);
        showZoomHud(next);
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visibleItems, items, setSelectedIds, clearSelection, onToggleFavorite, onBatchAction, onRate, showZoomHud]);

  const selectedRating = useMemo(() => {
    let rating = -1;
    if (selectedSet.size > 0) {
      for (const m of items) {
        if (!selectedSet.has(m.id) || m.rating === rating) continue;
        if (rating >= 0) return 0;
        rating = m.rating;
      }
    }
    return Math.max(0, rating);
  }, [items, selectedSet]);

  const targetIds = !menuItem ? [] : selectedSet.has(menuItem.id) ? selectedIds : [menuItem.id];
  const menuTranscript = menuItem ? transcripts[menuItem.id] : undefined;

  const exportTranscript = useCallback(
    async (item: GridItem, tr: TranscriptState, format: "txt" | "srt") => {
      const base = stripFileExt(item.file_name);
      const content =
        format === "srt"
          ? cuesToSrt(tr.cues)
          : cuesToTxt(tr.cues, tr.full_text, false);
      if (!content.trim()) {
        toast(t("audio.noSpeech"), "error");
        return;
      }
      const saved = await saveTextFile(
        `${base}.${format}`,
        content,
        format === "srt"
          ? { name: "SubRip Subtitle", extensions: ["srt"] }
          : { name: "Text File", extensions: ["txt"] },
      );
      if (saved) toast(t("audio.exported"));
    },
    [t],
  );

  if (loading && items.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center text-fg-3">
        <Spinner size={18} />
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-8">
        <EmptyState
          icon={<AudioLines size={38} strokeWidth={1.3} />}
          title={searchQuery.trim() ? t("empty.noMatches") : t("audio.emptyTitle")}
          hint={searchQuery.trim() ? undefined : t("audio.emptyHint")}
        >
          {searchQuery.trim() ? (
            <Button onClick={() => useUi.getState().setSearchQuery("")}>
              {t("empty.clearFilters")}
            </Button>
          ) : !hasStorages ? (
            <>
              <Button variant="primary" onClick={onQuickAddLocal}>
                <FolderPlus size={15} />
                {t("empty.addLocal")}
              </Button>
              <Button variant="secondary" onClick={onOpenAddStorage}>
                <HardDrive size={15} />
                {t("empty.addStorage")}
              </Button>
            </>
          ) : null}
        </EmptyState>
      </div>
    );
  }

  const contextMenu = menuItem ? (
    <>
      <ContextItem onSelect={() => useAudioPlayback.getState().toggle(menuItem)}>
        <Play size={14} /> {t("audio.playPause")}
      </ContextItem>
      <ContextItem onSelect={() => openFullPlayer(menuItem.id)}>
        <Maximize2 size={14} /> {t("audio.openPlayer")}
      </ContextItem>
      <ContextSeparator />
      <ContextItem
        onSelect={() => {
          if (targetIds.length > 1) {
            void startBatchTranscribe(targetIds, false);
          } else {
            void startTranscribe(menuItem.id, menuTranscript?.state === "done");
          }
        }}
      >
        <Mic size={14} />{" "}
        {targetIds.length > 1
          ? t("audio.transcribeSelected", { n: targetIds.length })
          : menuTranscript?.state === "done"
            ? t("audio.retranscribe")
            : t("audio.transcribe")}
      </ContextItem>
      {menuTranscript?.state === "done" && menuTranscript.full_text.trim() && (
        <>
          <ContextItem
            onSelect={() => {
              void navigator.clipboard.writeText(menuTranscript.full_text).then(
                () => toast(t("audio.textCopied")),
                (err) => toast(String(err), "error"),
              );
            }}
          >
            <Copy size={14} /> {t("audio.copyText")}
          </ContextItem>
          <ContextItem onSelect={() => void exportTranscript(menuItem, menuTranscript, "txt")}>
            <FileText size={14} /> {t("audio.exportTxt")}
          </ContextItem>
          {menuTranscript.cues.length > 0 && (
            <ContextItem onSelect={() => void exportTranscript(menuItem, menuTranscript, "srt")}>
              <Download size={14} /> {t("audio.exportSrt")}
            </ContextItem>
          )}
          <ContextItem onSelect={() => void deleteTranscript(menuItem.id)}>
            <X size={14} /> {t("audio.clearTranscript")}
          </ContextItem>
        </>
      )}
      <ContextSeparator />
      <ContextItem onSelect={() => onToggleFavorite(targetIds, !menuItem.is_favorite)}>
        <Heart size={14} />{" "}
        {menuItem.is_favorite ? t("batch.unfavorite") : t("batch.favorite")}
      </ContextItem>
      <ContextItem onSelect={() => onBatchAction("tags", targetIds)}>
        <Tag size={14} /> {t("tags.edit")}
      </ContextItem>
      <ContextItem onSelect={() => onBatchAction("time", targetIds)}>
        <Clock size={14} /> {t("batch.adjustTime")}
      </ContextItem>
      <ContextItem onSelect={() => void revealMediaWithFeedback(menuItem.id, t)}>
        <FolderOpen size={14} /> {t("batch.reveal")}
      </ContextItem>
      <ContextSeparator />
      <ContextItem onSelect={() => onBatchAction("rename", targetIds)}>
        <Pencil size={14} /> {t("batch.rename")}
      </ContextItem>
      <ContextItem onSelect={() => onBatchAction("move", targetIds)}>
        <FolderInput size={14} /> {t("batch.move")}
      </ContextItem>
      <ContextItem onSelect={() => onBatchAction("copy", targetIds)}>
        <Copy size={14} /> {t("batch.copy")}
      </ContextItem>
      <ContextSeparator />
      <ContextItem danger onSelect={() => onBatchAction("delete", targetIds)}>
        <Trash2 size={14} /> {t("batch.delete")}
      </ContextItem>
    </>
  ) : null;

  const filterTabs: { id: AudioFilterTab; label: string; count: number }[] = [
    { id: "all", label: t("topbar.all"), count: counts.all },
    { id: "favorites", label: t("nav.favorites"), count: counts.favorites },
    { id: "transcribed", label: t("audio.filterTranscribed"), count: counts.transcribed },
    { id: "untranscribed", label: t("audio.filterUntranscribed"), count: counts.untranscribed },
  ];

  const listCompact = audioCardWidth < 260;
  const listSpacious = audioCardWidth > 380;

  const renderCard = (item: GridItem) =>
    audioLayout === "cards" ? (
      <AudioGridCard
        key={item.id}
        item={item}
        cardWidth={audioCardWidth}
        selected={selectedSet.has(item.id)}
        transcript={transcripts[item.id]}
        modelNames={modelNames}
        highlightQuery={searchQuery.trim()}
        onClick={(e) => handleCardClick(e, item)}
        onDoubleClick={() => openFullPlayer(item.id)}
        onToggleFavorite={() => onToggleFavorite([item.id], !item.is_favorite)}
        onTranscribe={(force) => void startTranscribe(item.id, force)}
        onStopTranscribe={() => void stopTranscribe(item.id)}
        onDeleteTranscript={() => void deleteTranscript(item.id)}
        onExport={(tr, fmt) => void exportTranscript(item, tr, fmt)}
        onOpenFullPlayer={() => openFullPlayer(item.id)}
      />
    ) : (
      <AudioListCard
        key={item.id}
        item={item}
        density={listCompact ? "compact" : listSpacious ? "spacious" : "normal"}
        selected={selectedSet.has(item.id)}
        transcript={transcripts[item.id]}
        modelNames={modelNames}
        highlightQuery={searchQuery.trim()}
        onClick={(e) => handleCardClick(e, item)}
        onDoubleClick={() => openFullPlayer(item.id)}
        onToggleFavorite={() => onToggleFavorite([item.id], !item.is_favorite)}
        onTranscribe={(force) => void startTranscribe(item.id, force)}
        onStopTranscribe={() => void stopTranscribe(item.id)}
        onDeleteTranscript={() => void deleteTranscript(item.id)}
        onExport={(tr, fmt) => void exportTranscript(item, tr, fmt)}
        onOpenFullPlayer={() => openFullPlayer(item.id)}
      />
    );

  const itemsContainerClass =
    audioLayout === "cards"
      ? "grid gap-3.5"
      : listCompact
        ? "space-y-1.5"
        : listSpacious
          ? "space-y-3"
          : "space-y-2.5";

  const itemsContainerStyle: React.CSSProperties | undefined =
    audioLayout === "cards"
      ? { gridTemplateColumns: `repeat(auto-fill, minmax(${audioCardWidth}px, 1fr))` }
      : undefined;

  const wrapperWidthClass = audioLayout === "cards" ? "w-full" : "mx-auto max-w-5xl";

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* Dedicated Audio Toolbar (filter tabs + storage scope + speech recognition model controls) */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line/60 px-6 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-0.5 rounded-lg bg-hover/70 p-0.5">
            {filterTabs.map((ft) => (
              <button
                key={ft.id}
                type="button"
                onClick={() => setTab(ft.id)}
                className={cx(
                  "flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium transition-colors",
                  tab === ft.id
                    ? "bg-active text-fg shadow-xs"
                    : "text-fg-3 hover:text-fg",
                )}
              >
                <span>{ft.label}</span>
                <span className="tabular text-[11px] opacity-70">{ft.count}</span>
              </button>
            ))}
          </div>

          {storages.length > 1 && (
            <Menu
              align="start"
              trigger={
                <Button size="sm" variant="ghost">
                  <HardDrive size={13} />
                  <span className="max-w-[140px] truncate">
                    {activeStorageId
                      ? storages.find((s) => s.id === activeStorageId)?.name ?? t("topbar.all")
                      : t("audio.allFolders")}
                  </span>
                  <ChevronDown size={12} className="opacity-70" />
                </Button>
              }
            >
              <MenuItem onSelect={() => navigate("audio", { storageId: null })}>
                <span className={cx("size-1.5 rounded-full", !activeStorageId ? "bg-accent" : "bg-transparent")} />
                {t("audio.allFolders")}
              </MenuItem>
              <MenuSeparator />
              {storages.map((st) => (
                <MenuItem key={st.id} onSelect={() => navigate("audio", { storageId: st.id })}>
                  <span className={cx("size-1.5 rounded-full", activeStorageId === st.id ? "bg-accent" : "bg-transparent")} />
                  {st.name}
                </MenuItem>
              ))}
            </Menu>
          )}

          {/* List / Card View Switcher */}
          <div className="flex items-center gap-0.5 rounded-lg bg-hover/70 p-0.5">
            <button
              type="button"
              title={t("audio.viewList")}
              aria-pressed={audioLayout === "list"}
              onClick={() => setAudioLayout("list")}
              className={cx(
                "flex h-7 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium transition-colors",
                audioLayout === "list"
                  ? "bg-active text-fg shadow-xs"
                  : "text-fg-3 hover:text-fg",
              )}
            >
              <List size={13.5} />
              <span className="hidden sm:inline">{t("audio.viewList")}</span>
            </button>
            <button
              type="button"
              title={t("audio.viewCards")}
              aria-pressed={audioLayout === "cards"}
              onClick={() => setAudioLayout("cards")}
              className={cx(
                "flex h-7 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium transition-colors",
                audioLayout === "cards"
                  ? "bg-active text-fg shadow-xs"
                  : "text-fg-3 hover:text-fg",
              )}
            >
              <LayoutGrid size={13.5} />
              <span className="hidden sm:inline">{t("audio.viewCards")}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => setGroupByDay((v) => !v)}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[11.5px] text-fg-3 transition hover:bg-hover hover:text-fg"
          >
            <ListMusic size={13} />
            <span>{groupByDay ? t("timeline.groupByDate") : t("timeline.flatView")}</span>
          </button>
        </div>

        {/* Speech Model & Batch Transcription Actions */}
        <div className="flex flex-wrap items-center gap-2">
          {isModelInstalled ? (
            <>
              <button
                type="button"
                onClick={() => openSettings(true, "speech")}
                title={t("speech.manageModels")}
                className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-line bg-surface/80 px-2.5 text-[11.5px] text-fg-2 transition hover:border-line-strong hover:text-fg"
              >
                <Sparkles size={12} className="text-accent" />
                <span className="max-w-[140px] truncate">{activeModelName}</span>
              </button>

              {audioBatch ? (
                <div className="flex items-center gap-1.5 rounded-lg border border-accent/30 bg-accent-soft/40 px-2.5 py-1 text-[11.5px] text-fg">
                  <Spinner size={11} />
                  <span className="tabular">
                    {t("audio.batchProgress", {
                      done: audioBatch.processed,
                      total: audioBatch.total,
                    })}
                  </span>
                  <button
                    type="button"
                    onClick={() => void stopTranscribe()}
                    className="ml-1 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-danger hover:bg-danger/15"
                  >
                    <Square size={9} fill="currentColor" />
                    {t("common.cancel")}
                  </button>
                </div>
              ) : (
                counts.untranscribed > 0 && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void startBatchTranscribe(undefined, false)}
                  >
                    <Mic size={13} />
                    {t("audio.transcribeAll", { n: counts.untranscribed })}
                  </Button>
                )
              )}
            </>
          ) : (
            <Button size="sm" variant="primary" onClick={() => openSettings(true, "speech")}>
              <Download size={13} />
              {t("speech.setupModel")}
            </Button>
          )}
        </div>
      </div>

      {/* Independent Scrollable Audio Card List */}
      <ContextMenu items={contextMenu}>
        <div
          ref={scrollRef}
          onContextMenu={(e) => {
            const id = (e.target as HTMLElement).closest<HTMLElement>("[data-audio-id]")?.dataset.audioId;
            const target = id ? visibleItems.find((m) => m.id === id) : undefined;
            if (target) setMenuItem(target);
            else e.preventDefault();
          }}
          className="relative min-h-0 flex-1 overflow-y-auto px-6 pb-24 pt-4"
        >
          {visibleItems.length === 0 ? (
            <EmptyState
              icon={<AudioLines size={34} strokeWidth={1.3} />}
              hint={t("empty.noMatches")}
            >
              <Button size="sm" onClick={() => setTab("all")}>
                {t("topbar.all")}
              </Button>
            </EmptyState>
          ) : groups ? (
            <div className={cx(wrapperWidthClass, "space-y-6")}>
              {groups.map((g) => (
                <section key={g.key} className="space-y-2.5">
                  <div className="flex items-baseline gap-2 px-0.5">
                    <h2 className="text-[13px] font-semibold text-fg">{g.label}</h2>
                    <span className="tabular text-[11.5px] text-fg-3">{g.items.length}</span>
                  </div>
                  <div className={itemsContainerClass} style={itemsContainerStyle}>
                    {g.items.map(renderCard)}
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <div className={cx(wrapperWidthClass, itemsContainerClass)} style={itemsContainerStyle}>
              {visibleItems.map(renderCard)}
            </div>
          )}
        </div>
      </ContextMenu>

      {/* Ephemeral Zoom HUD during Ctrl+Wheel / +/- audio card scaling */}
      {zoomHud !== null && (
        <div
          aria-live="polite"
          className="anim-fade glass-bar pointer-events-none fixed bottom-5 right-6 z-40 rounded-full px-3 py-1 tabular text-[12px] font-medium text-fg shadow-pop"
        >
          {zoomHud}px
        </div>
      )}

      {/* Contextual Floating Selection Action Dock (when items are selected via Ctrl/Shift+Click) */}
      {selectedIds.length > 0 && (
        <div className="anim-pop glass-bar fixed bottom-5 left-1/2 z-40 flex max-w-[calc(100vw-32px)] -translate-x-1/2 items-center gap-1 rounded-full px-3 py-1.5 shadow-pop">
          <span className="tabular whitespace-nowrap pl-1 pr-1.5 text-[12.5px] font-semibold text-fg">
            {t("topbar.selectedCount", { n: selectedIds.length })}
          </span>
          <div className="h-4 w-px shrink-0 bg-line-strong" />
          <IconButton
            label={t("audio.transcribeSelected", { n: selectedIds.length })}
            onClick={() => void startBatchTranscribe(selectedIds, false)}
          >
            <Mic size={15} />
          </IconButton>
          <IconButton
            label={t("batch.favorite")}
            shortcut="F"
            onClick={() => onToggleFavorite(selectedIds, true)}
          >
            <Heart size={15} />
          </IconButton>
          <StarRating
            className="text-fg-2"
            value={selectedRating}
            onChange={(n) => onRate(selectedIds, n)}
            labels={(n) => t("rating.set", { n })}
          />
          <IconButton
            label={t("tags.edit")}
            shortcut="T"
            onClick={() => onBatchAction("tags", selectedIds)}
          >
            <Tag size={15} />
          </IconButton>
          <Menu
            align="end"
            trigger={
              <IconButton label={t("batch.moreActions")}>
                <MoreHorizontal size={16} />
              </IconButton>
            }
          >
            <MenuItem onSelect={() => onBatchAction("time", selectedIds)}>
              <Clock size={14} /> {t("batch.adjustTime")}
            </MenuItem>
            <MenuItem onSelect={() => onBatchAction("rename", selectedIds)}>
              <Pencil size={14} /> {t("batch.rename")}
            </MenuItem>
            <MenuItem onSelect={() => onBatchAction("move", selectedIds)}>
              <FolderInput size={14} /> {t("batch.move")}
            </MenuItem>
            <MenuItem onSelect={() => onBatchAction("copy", selectedIds)}>
              <Copy size={14} /> {t("batch.copy")}
            </MenuItem>
          </Menu>
          <div className="h-4 w-px shrink-0 bg-line-strong" />
          <IconButton
            label={t("batch.delete")}
            shortcut="Delete"
            onClick={() => onBatchAction("delete", selectedIds)}
            className="text-danger hover:bg-danger/15 hover:text-danger"
          >
            <Trash2 size={15} />
          </IconButton>
          <IconButton label={t("topbar.clearSelection")} shortcut="Esc" onClick={clearSelection}>
            <X size={15} />
          </IconButton>
        </div>
      )}
    </div>
  );
});

/** Highlight search query matches inside recognized text safely without HTML injection. */
function HighlightedText({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const lower = text.toLowerCase();
  const q = query.toLowerCase();
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let idx = lower.indexOf(q, cursor);
  let k = 0;
  while (idx !== -1) {
    if (idx > cursor) parts.push(text.slice(cursor, idx));
    parts.push(
      <mark key={k++} className="rounded bg-accent-soft px-0.5 text-fg">
        {text.slice(idx, idx + q.length)}
      </mark>,
    );
    cursor = idx + q.length;
    idx = lower.indexOf(q, cursor);
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}

/**
 * Isolated subscriber mounted only on the ONE active audio card so `timeupdate` (~4 Hz)
 * never re-renders inactive audio cards in a long list.
 */
function ActiveAudioScrubber({
  item,
}: {
  item: GridItem;
}) {
  const t = useT();
  const currentTime = useAudioPlayback((s) => s.currentTime);
  const duration = useAudioPlayback((s) => s.duration);
  const speed = useAudioPlayback((s) => s.speed);
  const muted = useAudioPlayback((s) => s.muted);
  const converting = useAudioPlayback((s) => s.converting);
  const failed = useAudioPlayback((s) => s.failed);
  const seek = useAudioPlayback((s) => s.seek);
  const seekBy = useAudioPlayback((s) => s.seekBy);
  const cycleSpeed = useAudioPlayback((s) => s.cycleSpeed);
  const toggleMute = useAudioPlayback((s) => s.toggleMute);

  const totalSec = duration > 0 ? duration : item.duration_ms ? item.duration_ms / 1000 : 0;
  const progress = totalSec > 0 ? Math.max(0, Math.min(1, currentTime / totalSec)) : 0;

  return (
    <div className="space-y-1.5" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center gap-3">
        <AudioWaveform
          id={item.id}
          progress={progress}
          duration={totalSec}
          active
          height={30}
          disabled={failed}
          ariaLabel={t("audio.seek")}
          onSeek={(ratio) => {
            if (totalSec > 0) seek(ratio * totalSec);
          }}
          className="min-w-0 flex-1"
        />

        {/* Time + inline transport mini controls */}
        <div className="flex shrink-0 items-center gap-1">
          <span className="tabular text-[11.5px] font-medium text-fg-2">
            {formatCueClock(currentTime)}
            <span className="text-fg-4"> / {totalSec > 0 ? formatCueClock(totalSec) : "--:--"}</span>
          </span>
          <IconButton label={t("audio.back10")} onClick={() => seekBy(-10)} className="size-6">
            <RotateCcw size={12.5} />
          </IconButton>
          <IconButton label={t("audio.forward10")} onClick={() => seekBy(10)} className="size-6">
            <RotateCw size={12.5} />
          </IconButton>
          <button
            type="button"
            title={t("audio.speed")}
            onClick={cycleSpeed}
            className="tabular flex h-6 min-w-[36px] items-center justify-center rounded-md bg-hover px-1.5 text-[11px] font-medium text-fg-2 transition hover:bg-active hover:text-fg"
          >
            {speed}×
          </button>
          <IconButton
            label={t(muted ? "audio.unmute" : "audio.mute")}
            onClick={toggleMute}
            className="size-6"
          >
            {muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
          </IconButton>
        </div>
      </div>

      {converting && !failed && (
        <div className="flex items-center gap-1.5 text-[11.5px] text-fg-3">
          <Spinner size={11} />
          <span>{t("audio.converting")}</span>
        </div>
      )}
      {failed && (
        <div className="flex items-center gap-2 text-[11.5px] text-danger">
          <span>{t("audio.cannotPlay")}</span>
          <button
            type="button"
            onClick={() => void revealMediaWithFeedback(item.id, t)}
            className="underline underline-offset-2 hover:opacity-80"
          >
            {t("batch.reveal")}
          </button>
        </div>
      )}
    </div>
  );
}

/** Synced timestamped cues list mounted only when the card's transcript is in timeline mode. */
function SyncedCueList({
  item,
  transcript,
  isActive,
  expanded,
  highlightQuery,
}: {
  item: GridItem;
  transcript: TranscriptState;
  isActive: boolean;
  expanded: boolean;
  highlightQuery: string;
}) {
  const currentTime = useAudioPlayback((s) => (isActive ? s.currentTime : -1));
  const play = useAudioPlayback((s) => s.play);
  const activeIdx = isActive ? activeCueIndex(transcript.cues, currentTime) : -1;
  const shown = expanded ? transcript.cues : transcript.cues.slice(0, 5);

  return (
    <div className={cx("space-y-1", expanded && "max-h-64 overflow-y-auto pr-1")}>
      {shown.map((cue, idx) => {
        const lit = idx === activeIdx;
        return (
          <div
            key={`${cue.start}-${idx}`}
            onClick={(e) => {
              e.stopPropagation();
              const sel = window.getSelection();
              if (sel && sel.toString().length > 0) return;
              play(item, cue.start);
            }}
            className={cx(
              "group/cue flex cursor-pointer items-baseline gap-2.5 rounded-lg px-2 py-1 text-[12.5px] leading-relaxed transition-colors",
              lit ? "bg-accent-soft text-fg" : "text-fg-2 hover:bg-hover/90 hover:text-fg",
            )}
          >
            <span
              className={cx(
                "tabular shrink-0 font-mono text-[11px]",
                lit ? "font-semibold text-accent" : "text-fg-4 group-hover/cue:text-accent",
              )}
            >
              {formatCueClock(cue.start)}
            </span>
            <span className="select-text cursor-text">
              <HighlightedText text={cue.text} query={highlightQuery} />
            </span>
          </div>
        );
      })}
    </div>
  );
}

const AudioListCard = memo(function AudioListCard({
  item,
  density = "normal",
  selected,
  transcript,
  modelNames,
  highlightQuery,
  onClick,
  onDoubleClick,
  onToggleFavorite,
  onTranscribe,
  onStopTranscribe,
  onDeleteTranscript,
  onExport,
  onOpenFullPlayer,
}: {
  item: GridItem;
  density?: "compact" | "normal" | "spacious";
  selected: boolean;
  transcript?: TranscriptState;
  modelNames: Map<string, string>;
  highlightQuery: string;
  onClick: (e: React.MouseEvent) => void;
  onDoubleClick: () => void;
  onToggleFavorite: () => void;
  onTranscribe: (force: boolean) => void;
  onStopTranscribe: () => void;
  onDeleteTranscript: () => void;
  onExport: (tr: TranscriptState, fmt: "txt" | "srt") => void;
  onOpenFullPlayer: () => void;
}) {
  const t = useT();
  const lang = useLang();
  const isActive = useAudioPlayback((s) => s.activeId === item.id);
  const isPlaying = useAudioPlayback((s) => s.activeId === item.id && s.playing);
  const isLoadingAudio = useAudioPlayback((s) => s.activeId === item.id && s.loading);
  const togglePlay = useAudioPlayback((s) => s.toggle);
  const playAt = useAudioPlayback((s) => s.play);

  const [expanded, setExpanded] = useState(false);
  const [cueMode, setCueMode] = useState(false);
  const [copied, setCopied] = useState(false);

  const title = stripFileExt(item.file_name);
  const totalSec = item.duration_ms ? item.duration_ms / 1000 : 0;

  const isRecognizing = transcript?.state === "loading" || transcript?.state === "running";
  const hasTranscript = transcript?.state === "done";
  const hasError = transcript?.state === "failed";
  const textContent = transcript?.full_text?.trim() ?? "";
  const isLongText = textContent.length > 160 || (transcript?.cues?.length ?? 0) > 4;

  const copyTranscript = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!textContent) return;
    void navigator.clipboard.writeText(textContent).then(
      () => {
        setCopied(true);
        toast(t("audio.textCopied"));
        setTimeout(() => setCopied(false), 1600);
      },
      (err) => toast(String(err), "error"),
    );
  };

  return (
    <article
      data-audio-id={item.id}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      className={cx(
        "group relative rounded-2xl border transition-all",
        selected
          ? "border-accent bg-accent-soft/15 ring-2 ring-accent"
          : isActive
            ? "border-accent/45 bg-surface shadow-xs"
            : "border-line/80 bg-panel/70 hover:border-line-strong hover:bg-surface/90",
      )}
    >
      {/* Main row: Direct Play Button + Metadata + Interactive Waveform + Quick Actions */}
      <div
        className={cx(
          "flex items-start",
          density === "compact" ? "gap-2.5 p-2.5" : density === "spacious" ? "gap-4 p-4" : "gap-3.5 p-3.5",
        )}
      >
        {/* Direct Play / Pause button — plays right in the card, no Space needed */}
        <button
          type="button"
          aria-label={t(isPlaying ? "slideshow.pause" : "slideshow.play")}
          onClick={(e) => {
            e.stopPropagation();
            togglePlay(item);
          }}
          className={cx(
            "mt-0.5 flex shrink-0 items-center justify-center rounded-full transition-all",
            density === "compact" ? "size-9" : density === "spacious" ? "size-12" : "size-11",
            isPlaying || isActive
              ? "bg-accent text-white shadow-sm hover:bg-accent-strong"
              : "bg-accent-soft text-accent hover:bg-accent hover:text-white",
          )}
        >
          {isLoadingAudio ? (
            <Spinner size={density === "compact" ? 14 : 17} />
          ) : isPlaying ? (
            <Pause size={density === "compact" ? 15 : 18} fill="currentColor" />
          ) : (
            <Play size={density === "compact" ? 15 : 18} fill="currentColor" className="translate-x-[1px]" />
          )}
        </button>

        {/* Center: Title + Meta + Waveform Scrubber */}
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h3
                title={item.file_name}
                className="truncate text-[13.5px] font-semibold leading-snug text-fg"
              >
                {title}
              </h3>
              <div className="tabular mt-0.5 flex items-center gap-2 text-[11.5px] text-fg-3">
                <span className="inline-block min-w-[38px] rounded bg-hover px-1.5 py-px text-center text-[10px] font-semibold uppercase tracking-wide text-fg-2">
                  {item.format}
                </span>
                <span className="truncate">{formatDateTime(item.taken_at, lang)}</span>
                <span className="shrink-0 text-fg-4">·</span>
                <span className="shrink-0">{formatSize(item.size_bytes)}</span>
              </div>
            </div>

            {/* Right-aligned fixed status & action column (never jumps left/right across rows) */}
            <div
              className="flex shrink-0 items-center gap-1.5"
              onClick={(e) => e.stopPropagation()}
            >
              {isRecognizing ? (
                <div className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-accent/35 bg-accent-soft/45 px-2 text-[11.5px] font-medium text-fg">
                  <Spinner size={11} />
                  <span className="tabular">
                    {transcript?.state === "loading"
                      ? t("audio.loadingModel")
                      : `${Math.round((transcript?.progress ?? 0) * 100)}%`}
                  </span>
                  <button
                    type="button"
                    title={t("common.cancel")}
                    onClick={onStopTranscribe}
                    className="ml-0.5 rounded p-0.5 text-fg-3 hover:bg-hover hover:text-danger"
                  >
                    <X size={11} />
                  </button>
                </div>
              ) : (
                <Button
                  size="sm"
                  variant={hasTranscript ? "ghost" : "secondary"}
                  onClick={() => onTranscribe(Boolean(hasTranscript))}
                  title={hasTranscript ? t("audio.retranscribe") : t("audio.transcribe")}
                  className={cx(
                    "h-7 px-2 text-[11.5px] opacity-0 pointer-events-none transition-opacity group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto",
                    hasTranscript && "text-fg-3 hover:text-fg",
                  )}
                >
                  {hasTranscript ? <RefreshCw size={12} /> : <Mic size={12.5} />}
                  <span>{hasTranscript ? t("audio.retranscribeShort") : t("audio.transcribe")}</span>
                </Button>
              )}

              {item.rating > 0 && (
                <span className="tabular inline-flex h-6 min-w-[34px] shrink-0 items-center justify-center gap-0.5 rounded-md bg-hover px-1.5 text-[11px] font-medium text-fg-2">
                  {item.rating}
                  <Star size={10} fill="currentColor" className="text-accent" />
                </span>
              )}

              <IconButton
                label={item.is_favorite ? t("batch.unfavorite") : t("batch.favorite")}
                onClick={onToggleFavorite}
                className={cx(
                  "size-7 transition-opacity",
                  item.is_favorite
                    ? "text-accent opacity-100"
                    : "text-fg-3 opacity-0 hover:text-fg focus-visible:opacity-100 group-hover:opacity-100",
                )}
              >
                <Heart size={14} fill={item.is_favorite ? "currentColor" : "none"} />
              </IconButton>

              <IconButton
                label={t("audio.openPlayer")}
                onClick={onOpenFullPlayer}
                className="size-7 text-fg-3 opacity-0 transition-opacity hover:text-fg focus-visible:opacity-100 group-hover:opacity-100"
              >
                <Maximize2 size={13.5} />
              </IconButton>
            </div>
          </div>

          {/* Real Studio Audio Waveform Scrubber */}
          {isActive ? (
            <ActiveAudioScrubber item={item} />
          ) : (
            <div className="flex items-center gap-3">
              <AudioWaveform
                id={item.id}
                progress={0}
                duration={totalSec}
                active={false}
                height={density === "compact" ? 22 : density === "spacious" ? 38 : 28}
                ariaLabel={t("audio.clickToPlay")}
                onSeek={(ratio) => {
                  playAt(item, totalSec > 0 ? ratio * totalSec : undefined);
                }}
                className="min-w-0 flex-1"
              />
              <span className="tabular min-w-[44px] shrink-0 text-right text-[11.5px] text-fg-3">
                {totalSec > 0 ? formatCueClock(totalSec) : "--:--"}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Recognized Speech Text Section (live streaming OR persisted transcript) */}
      {(isRecognizing || hasTranscript || hasError) && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="mx-3.5 mb-3.5 rounded-xl border border-line/70 bg-hover/55 px-3.5 py-2.5"
        >
          {hasError ? (
            <div className="flex items-center justify-between gap-2 text-[12px] text-danger">
              <span className="min-w-0 flex-1 truncate">
                {t("audio.transcribeFailed")}
                {transcript?.error ? `: ${transcript.error}` : ""}
              </span>
              <Button size="sm" variant="ghost" onClick={() => onTranscribe(true)}>
                {t("speech.retry")}
              </Button>
            </div>
          ) : (
            <>
              {/* Transcript Header */}
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[11px] text-fg-3">
                  <FileText size={12} className="text-accent" />
                  <span className="font-medium text-fg-2">
                    {isRecognizing ? t("audio.recognizing") : t("audio.transcriptTitle")}
                  </span>
                  {transcript?.model && (
                    <span className="rounded bg-surface/80 px-1.5 py-px text-[10px] text-fg-3">
                      {modelNames.get(transcript.model) ?? transcript.model}
                    </span>
                  )}
                </div>

                {textContent && (
                  <div className="flex items-center gap-1">
                    {transcript && transcript.cues.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setCueMode((v) => !v)}
                        className={cx(
                          "rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors",
                          cueMode
                            ? "bg-accent-soft text-accent"
                            : "text-fg-3 hover:bg-hover hover:text-fg",
                        )}
                      >
                        {cueMode ? t("audio.modeCues") : t("audio.modeText")}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={copyTranscript}
                      className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-fg-3 transition hover:bg-hover hover:text-fg"
                    >
                      {copied ? <Check size={11} className="text-success" /> : <Copy size={11} />}
                      <span>{copied ? t("audio.copiedShort") : t("audio.copyText")}</span>
                    </button>

                    {hasTranscript && transcript && (
                      <Menu
                        align="end"
                        trigger={
                          <button
                            type="button"
                            className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] text-fg-3 transition hover:bg-hover hover:text-fg"
                          >
                            <Download size={11} />
                            <span>{t("audio.exportShort")}</span>
                          </button>
                        }
                      >
                        <MenuItem onSelect={() => onExport(transcript, "txt")}>
                          <FileText size={13} /> {t("audio.exportTxt")}
                        </MenuItem>
                        {transcript.cues.length > 0 && (
                          <MenuItem onSelect={() => onExport(transcript, "srt")}>
                            <Download size={13} /> {t("audio.exportSrt")}
                          </MenuItem>
                        )}
                        <MenuSeparator />
                        <MenuItem danger onSelect={onDeleteTranscript}>
                          <Trash2 size={13} /> {t("audio.clearTranscript")}
                        </MenuItem>
                      </Menu>
                    )}

                    {isLongText && (
                      <button
                        type="button"
                        onClick={() => setExpanded((v) => !v)}
                        className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-accent hover:bg-accent-soft/50"
                      >
                        {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                        <span>{expanded ? t("audio.collapseText") : t("audio.expandText")}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Transcript Body */}
              {textContent ? (
                cueMode && transcript && transcript.cues.length > 0 ? (
                  <SyncedCueList
                    item={item}
                    transcript={transcript}
                    isActive={isActive}
                    expanded={expanded}
                    highlightQuery={highlightQuery}
                  />
                ) : (
                  <p
                    className={cx(
                      "select-text cursor-text whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-fg-2",
                      !expanded && "line-clamp-3",
                    )}
                  >
                    <HighlightedText text={textContent} query={highlightQuery} />
                  </p>
                )
              ) : isRecognizing ? (
                <div className="flex items-center gap-2 py-0.5 text-[12px] text-fg-3">
                  <Spinner size={11} />
                  <span>
                    {transcript?.state === "loading"
                      ? t("audio.loadingModelHint")
                      : t("audio.recognizingHint")}
                  </span>
                </div>
              ) : (
                <p className="text-[12px] italic text-fg-3">{t("audio.noSpeech")}</p>
              )}
            </>
          )}
        </div>
      )}
    </article>
  );
});

/** Integrated active waveform + play button + transport bar for Card Grid view (subscribes only on active card). */
function ActiveGridPlayerStrip({
  item,
  compact,
  waveHeight,
  isPlaying,
  isLoadingAudio,
  onTogglePlay,
}: {
  item: GridItem;
  compact: boolean;
  waveHeight: number;
  isPlaying: boolean;
  isLoadingAudio: boolean;
  onTogglePlay: () => void;
}) {
  const t = useT();
  const currentTime = useAudioPlayback((s) => s.currentTime);
  const duration = useAudioPlayback((s) => s.duration);
  const speed = useAudioPlayback((s) => s.speed);
  const muted = useAudioPlayback((s) => s.muted);
  const converting = useAudioPlayback((s) => s.converting);
  const failed = useAudioPlayback((s) => s.failed);
  const seek = useAudioPlayback((s) => s.seek);
  const cycleSpeed = useAudioPlayback((s) => s.cycleSpeed);
  const toggleMute = useAudioPlayback((s) => s.toggleMute);

  const totalSec = duration > 0 ? duration : item.duration_ms ? item.duration_ms / 1000 : 0;
  const progress = totalSec > 0 ? Math.max(0, Math.min(1, currentTime / totalSec)) : 0;

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="space-y-2 rounded-xl border border-accent/25 bg-accent-soft/15 px-2.5 py-2"
    >
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          aria-label={t(isPlaying ? "slideshow.pause" : "slideshow.play")}
          onClick={onTogglePlay}
          className={cx(
            "flex shrink-0 items-center justify-center rounded-full bg-accent text-white shadow-xs transition hover:bg-accent-strong",
            compact ? "size-8" : "size-9",
          )}
        >
          {isLoadingAudio ? (
            <Spinner size={14} />
          ) : isPlaying ? (
            <Pause size={14} fill="currentColor" />
          ) : (
            <Play size={14} fill="currentColor" className="translate-x-[1px]" />
          )}
        </button>

        <AudioWaveform
          id={item.id}
          progress={progress}
          duration={totalSec}
          active
          height={waveHeight}
          disabled={failed}
          ariaLabel={t("audio.seek")}
          onSeek={(ratio) => {
            if (totalSec > 0) seek(ratio * totalSec);
          }}
          className="min-w-0 flex-1"
        />
      </div>

      <div className="flex items-center justify-between gap-2">
        <span className="tabular text-[11px] font-medium text-fg-2">
          {formatCueClock(currentTime)}
          <span className="text-fg-4"> / {totalSec > 0 ? formatCueClock(totalSec) : "--:--"}</span>
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            title={t("audio.speed")}
            onClick={cycleSpeed}
            className="tabular flex h-5 min-w-[32px] items-center justify-center rounded bg-surface/80 px-1.5 text-[10.5px] font-medium text-fg-2 transition hover:bg-active hover:text-fg"
          >
            {speed}×
          </button>
          <IconButton
            label={t(muted ? "audio.unmute" : "audio.mute")}
            onClick={toggleMute}
            className="size-5"
          >
            {muted ? <VolumeX size={12} /> : <Volume2 size={12} />}
          </IconButton>
        </div>
      </div>

      {converting && !failed && (
        <div className="flex items-center gap-1.5 text-[11px] text-fg-3">
          <Spinner size={10} />
          <span>{t("audio.converting")}</span>
        </div>
      )}
      {failed && (
        <div className="flex items-center gap-1.5 text-[11px] text-danger">
          <span className="truncate">{t("audio.cannotPlay")}</span>
        </div>
      )}
    </div>
  );
}

/**
 * Clean 4-band Card Grid layout for AudioView:
 * 1) Top bar: Format + Star Rating (left) & Hover Quick Actions (right)
 * 2) Full-width Title (never squeezed by buttons)
 * 3) Integrated Player Strip: Play button + Real HiDPI Studio Waveform
 * 4) Calm Meta Footer (Date · Size left, Duration right) + Optional Transcript box
 */
const AudioGridCard = memo(function AudioGridCard({
  item,
  cardWidth,
  selected,
  transcript,
  modelNames,
  highlightQuery,
  onClick,
  onDoubleClick,
  onToggleFavorite,
  onTranscribe,
  onStopTranscribe,
  onDeleteTranscript,
  onExport,
  onOpenFullPlayer,
}: {
  item: GridItem;
  cardWidth: number;
  selected: boolean;
  transcript?: TranscriptState;
  modelNames: Map<string, string>;
  highlightQuery: string;
  onClick: (e: React.MouseEvent) => void;
  onDoubleClick: () => void;
  onToggleFavorite: () => void;
  onTranscribe: (force: boolean) => void;
  onStopTranscribe: () => void;
  onDeleteTranscript: () => void;
  onExport: (tr: TranscriptState, fmt: "txt" | "srt") => void;
  onOpenFullPlayer: () => void;
}) {
  const t = useT();
  const lang = useLang();
  const isActive = useAudioPlayback((s) => s.activeId === item.id);
  const isPlaying = useAudioPlayback((s) => s.activeId === item.id && s.playing);
  const isLoadingAudio = useAudioPlayback((s) => s.activeId === item.id && s.loading);
  const togglePlay = useAudioPlayback((s) => s.toggle);
  const playAt = useAudioPlayback((s) => s.play);

  const [expanded, setExpanded] = useState(false);
  const [cueMode, setCueMode] = useState(false);
  const [copied, setCopied] = useState(false);

  const compact = cardWidth < 255;
  const spacious = cardWidth >= 370;
  const waveHeight = compact ? 28 : spacious ? 40 : 32;

  const title = stripFileExt(item.file_name);
  const totalSec = item.duration_ms ? item.duration_ms / 1000 : 0;

  const isRecognizing = transcript?.state === "loading" || transcript?.state === "running";
  const hasTranscript = transcript?.state === "done";
  const hasError = transcript?.state === "failed";
  const textContent = transcript?.full_text?.trim() ?? "";
  const isLongText = textContent.length > 90 || (transcript?.cues?.length ?? 0) > 3;

  const copyTranscript = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!textContent) return;
    void navigator.clipboard.writeText(textContent).then(
      () => {
        setCopied(true);
        toast(t("audio.textCopied"));
        setTimeout(() => setCopied(false), 1600);
      },
      (err) => toast(String(err), "error"),
    );
  };

  return (
    <article
      data-audio-id={item.id}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      className={cx(
        "group relative flex flex-col rounded-2xl border transition-all",
        compact ? "gap-2.5 p-3" : spacious ? "gap-3.5 p-4" : "gap-3 p-3.5",
        selected
          ? "border-accent bg-accent-soft/15 ring-2 ring-accent"
          : isActive
            ? "border-accent/45 bg-surface shadow-xs"
            : "border-line/80 bg-panel/70 hover:border-line-strong hover:bg-surface/90",
      )}
    >
      {/* Band 1: Format + Rating (fixed left) & Hover Actions (fixed right) */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="inline-block rounded-md bg-hover px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-fg-2">
            {item.format}
          </span>
          {item.rating > 0 && (
            <span className="tabular inline-flex items-center gap-0.5 rounded-md bg-hover px-1.5 py-0.5 text-[10.5px] font-medium text-fg-2">
              {item.rating}
              <Star size={9.5} fill="currentColor" className="text-accent" />
            </span>
          )}
        </div>

        <div
          className="flex shrink-0 items-center gap-0.5"
          onClick={(e) => e.stopPropagation()}
        >
          {isRecognizing ? (
            <div className="inline-flex h-6 items-center gap-1 rounded-md border border-accent/35 bg-accent-soft/45 px-1.5 text-[10.5px] font-medium text-fg">
              <Spinner size={10} />
              <span className="tabular">
                {transcript?.state === "loading"
                  ? "…"
                  : `${Math.round((transcript?.progress ?? 0) * 100)}%`}
              </span>
              <button
                type="button"
                title={t("common.cancel")}
                onClick={onStopTranscribe}
                className="text-fg-3 hover:text-danger"
              >
                <X size={10} />
              </button>
            </div>
          ) : (
            <IconButton
              label={hasTranscript ? t("audio.retranscribe") : t("audio.transcribe")}
              onClick={() => onTranscribe(Boolean(hasTranscript))}
              className="size-6 text-fg-3 opacity-0 pointer-events-none transition-opacity hover:text-accent group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto"
            >
              {hasTranscript ? <RefreshCw size={12.5} /> : <Mic size={13} />}
            </IconButton>
          )}

          <IconButton
            label={item.is_favorite ? t("batch.unfavorite") : t("batch.favorite")}
            onClick={onToggleFavorite}
            className={cx(
              "size-6 transition-opacity",
              item.is_favorite
                ? "text-accent opacity-100"
                : "text-fg-3 opacity-0 hover:text-fg focus-visible:opacity-100 group-hover:opacity-100",
            )}
          >
            <Heart size={13} fill={item.is_favorite ? "currentColor" : "none"} />
          </IconButton>

          <IconButton
            label={t("audio.openPlayer")}
            onClick={onOpenFullPlayer}
            className="size-6 text-fg-3 opacity-0 transition-opacity hover:text-fg focus-visible:opacity-100 group-hover:opacity-100"
          >
            <Maximize2 size={12.5} />
          </IconButton>
        </div>
      </div>

      {/* Band 2: Full-width Title (zero horizontal crowding) */}
      <h3
        title={item.file_name}
        className={cx(
          "break-words font-semibold leading-snug text-fg",
          compact ? "truncate text-[12.5px]" : spacious ? "line-clamp-2 text-[14px]" : "line-clamp-2 text-[13px]",
        )}
      >
        {title}
      </h3>

      {/* Band 3: Integrated Play Button + Studio HiDPI Waveform */}
      {isActive ? (
        <ActiveGridPlayerStrip
          item={item}
          compact={compact}
          waveHeight={waveHeight}
          isPlaying={isPlaying}
          isLoadingAudio={isLoadingAudio}
          onTogglePlay={() => togglePlay(item)}
        />
      ) : (
        <div
          onClick={(e) => e.stopPropagation()}
          className="flex items-center gap-2.5 rounded-xl bg-hover/50 px-2.5 py-2 transition-colors group-hover:bg-hover/75"
        >
          <button
            type="button"
            aria-label={t("slideshow.play")}
            onClick={() => togglePlay(item)}
            className={cx(
              "flex shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent transition hover:bg-accent hover:text-white",
              compact ? "size-8" : "size-9",
            )}
          >
            <Play size={compact ? 13 : 15} fill="currentColor" className="translate-x-[1px]" />
          </button>
          <AudioWaveform
            id={item.id}
            progress={0}
            duration={totalSec}
            active={false}
            height={waveHeight}
            ariaLabel={t("audio.clickToPlay")}
            onSeek={(ratio) => {
              playAt(item, totalSec > 0 ? ratio * totalSec : undefined);
            }}
            className="min-w-0 flex-1"
          />
        </div>
      )}

      {/* Band 4: Calm Metadata Footer */}
      <div className="tabular flex items-center justify-between gap-2 border-t border-line/50 pt-2 text-[11px] text-fg-3">
        <div className="flex min-w-0 items-center gap-1.5 truncate">
          <span className="truncate">{formatDateTime(item.taken_at, lang)}</span>
          <span className="shrink-0 text-fg-4">·</span>
          <span className="shrink-0">{formatSize(item.size_bytes)}</span>
        </div>
        <span className="shrink-0 font-medium text-fg-2">
          {totalSec > 0 ? formatCueClock(totalSec) : "--:--"}
        </span>
      </div>

      {/* Recognized Speech Text Preview right inside the card */}
      {(isRecognizing || hasTranscript || hasError) && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="rounded-xl border border-line/70 bg-hover/55 px-3 py-2"
        >
          {hasError ? (
            <div className="flex items-center justify-between gap-2 text-[11.5px] text-danger">
              <span className="min-w-0 flex-1 truncate">{t("audio.transcribeFailed")}</span>
              <button
                type="button"
                onClick={() => onTranscribe(true)}
                className="shrink-0 underline underline-offset-2"
              >
                {t("speech.retry")}
              </button>
            </div>
          ) : (
            <>
              <div className="mb-1 flex items-center justify-between gap-1.5">
                <span className="inline-flex min-w-0 items-center gap-1 text-[10.5px] text-fg-3">
                  <FileText size={11} className="shrink-0 text-accent" />
                  <span className="truncate">
                    {transcript?.model
                      ? (modelNames.get(transcript.model) ?? transcript.model)
                      : t("audio.transcriptTitle")}
                  </span>
                </span>
                {textContent && (
                  <div className="flex shrink-0 items-center gap-0.5">
                    {transcript && transcript.cues.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setCueMode((v) => !v)}
                        className={cx(
                          "rounded px-1.5 py-0.5 text-[10.5px] transition-colors",
                          cueMode ? "bg-accent-soft text-accent" : "text-fg-3 hover:text-fg",
                        )}
                      >
                        {cueMode ? t("audio.modeCues") : t("audio.modeText")}
                      </button>
                    )}
                    <button
                      type="button"
                      title={t("audio.copyText")}
                      onClick={copyTranscript}
                      className="rounded p-1 text-fg-3 transition hover:bg-hover hover:text-fg"
                    >
                      {copied ? <Check size={11} className="text-success" /> : <Copy size={11} />}
                    </button>
                    {hasTranscript && transcript && (
                      <Menu
                        align="end"
                        trigger={
                          <button
                            type="button"
                            title={t("audio.exportShort")}
                            className="rounded p-1 text-fg-3 transition hover:bg-hover hover:text-fg"
                          >
                            <Download size={11} />
                          </button>
                        }
                      >
                        <MenuItem onSelect={() => onExport(transcript, "txt")}>
                          <FileText size={13} /> {t("audio.exportTxt")}
                        </MenuItem>
                        {transcript.cues.length > 0 && (
                          <MenuItem onSelect={() => onExport(transcript, "srt")}>
                            <Download size={13} /> {t("audio.exportSrt")}
                          </MenuItem>
                        )}
                        <MenuSeparator />
                        <MenuItem danger onSelect={onDeleteTranscript}>
                          <Trash2 size={13} /> {t("audio.clearTranscript")}
                        </MenuItem>
                      </Menu>
                    )}
                    {isLongText && (
                      <button
                        type="button"
                        onClick={() => setExpanded((v) => !v)}
                        className="rounded px-1 py-0.5 text-[10.5px] font-medium text-accent hover:bg-accent-soft/50"
                      >
                        {expanded ? t("audio.collapseText") : t("audio.expandText")}
                      </button>
                    )}
                  </div>
                )}
              </div>

              {textContent ? (
                cueMode && transcript && transcript.cues.length > 0 ? (
                  <SyncedCueList
                    item={item}
                    transcript={transcript}
                    isActive={isActive}
                    expanded={expanded}
                    highlightQuery={highlightQuery}
                  />
                ) : (
                  <p
                    className={cx(
                      "select-text cursor-text whitespace-pre-wrap break-words text-[12px] leading-relaxed text-fg-2",
                      !expanded && "line-clamp-3",
                    )}
                  >
                    <HighlightedText text={textContent} query={highlightQuery} />
                  </p>
                )
              ) : isRecognizing ? (
                <div className="flex items-center gap-1.5 text-[11.5px] text-fg-3">
                  <Spinner size={10} />
                  <span>
                    {transcript?.state === "loading"
                      ? t("audio.loadingModelHint")
                      : t("audio.recognizingHint")}
                  </span>
                </div>
              ) : (
                <p className="text-[11.5px] italic text-fg-3">{t("audio.noSpeech")}</p>
              )}
            </>
          )}
        </div>
      )}
    </article>
  );
});
