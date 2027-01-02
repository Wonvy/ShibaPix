import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDownWideNarrow,
  ArrowRightLeft,
  AudioLines,
  CalendarDays,
  Check,
  CheckSquare,
  Clapperboard,
  ClipboardPaste,
  Clock,
  CircleDot,
  Columns2,
  Copy,
  Download,
  FileText,
  Film,
  FolderHeart,
  FolderInput,
  FolderMinus,
  FolderOpen,
  FolderPlus,
  Heart,
  HardDrive,
  Image as ImageIcon,
  ImagePlus,
  Images,
  Layers,
  LayoutGrid,
  MapPin,
  Minimize2,
  MoreHorizontal,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Star,
  Tag,
  Trash2,
  UserMinus,
  UserRoundPen,
  X,
} from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type Album, api, type GridItem, mediaUrl, type Person, renewPhoto } from "../lib/api";
import { findColorSwatch, parseColorFilter } from "../lib/colors";
import { normalizeEdit } from "../lib/edit";
import { groupMediaByDay } from "../lib/format";
import { buildPhotoStacks, type PhotoStackMeta } from "../lib/stacks";
import {
  computeMasonryLayout,
  computeUniformGridCell,
  gridGapForSize,
  type MasonryLayout,
  visibleMasonryCards,
} from "../lib/gridLayout";
import { type MessageKey, useLang, useT } from "../lib/i18n";
import { dayStart, dayValue, type TextDensityPreset, textPresetOf, textPresetPatch } from "../lib/filters";
import { type Memory, onThisDay } from "../lib/memories";
import { resolveDragOutIds, resolvePointerDragAction } from "../lib/marqueeSelect";
import { formatDuration, formatSize } from "../lib/platform";
import { revealMediaWithFeedback } from "../lib/reveal";
import { formatYearMonth, type MonthAnchor } from "../lib/timelineScrubber";
import { beginPointerFileDrag } from "../lib/useNativeDrag";
import { ColorSwatchPicker } from "./ColorSwatches";
import { MarqueeOverlay, useMarqueeSelect } from "./MarqueeOverlay";
import { SmartThumb } from "./MediaThumb";
import { toast } from "./Toast";
import { bumpThumbEpoch, clampGridSize, type GridFit, stepGridSize, useActivityStore, useUi } from "../lib/store";
import { TagManager } from "./TagEditor";
import { TimelineScrubber } from "./TimelineScrubber";
import { Button, ContextItem, ContextMenu, ContextSeparator, cx, EmptyState, IconButton, isPageShortcut, Menu, MenuItem, MenuSeparator, StarRating } from "./ui";

/** Preserve scroll positions across view switches (`timeline`, albums, people, etc.). */
const savedScrollPositions = new Map<string, number>();

interface TimelineViewProps {
  items: GridItem[];
  loading: boolean;
  hasStorages: boolean;
  activeAlbum?: Album | null;
  activePerson?: Person | null;
  persons?: Person[];
  onQuickAddLocal: () => void;
  onOpenAddStorage: () => void;
  onToggleFavorite: (ids: string[], favorite: boolean) => void;
  onBatchAction: (action: "album" | "compress" | "transfer" | "rename" | "move" | "copy" | "delete" | "tags" | "vlog" | "time" | "gps", ids: string[]) => void;
  onRate: (ids: string[], rating: number) => void;
  onOpenStudio: (ids: string[]) => void;
  onPlay: (ids: string[]) => void;
  onRemoveFromAlbum?: (ids: string[]) => void;
  onSetAlbumCover?: (mediaId: string) => void;
  onUnassignPersonMedia?: (ids: string[]) => void;
  onReassignPersonMedia?: (ids: string[]) => void;
  onFindSimilar?: (mediaId: string) => void;
  ffmpegMissing?: boolean;
  onFfmpegInstalled?: () => void;
}

type VirtualRow =
  | { kind: "memories"; key: string; memories: Memory[] }
  | { kind: "header"; key: string; label: string; year: number; month: number; itemIds: string[] }
  | {
      kind: "photos";
      key: string;
      height: number;
      cells: { item: GridItem; width: number; height: number }[];
    }
  | {
      kind: "masonry";
      key: string;
      layout: MasonryLayout<GridItem>;
    };

const MEMORIES_HEIGHT = 168;
const MASONRY_SCROLL_BAND = 160;
const pad = (n: number) => String(n).padStart(2, "0");

export const TimelineView = memo(function TimelineView({
  items,
  loading,
  hasStorages,
  activeAlbum,
  activePerson,
  persons = [],
  onQuickAddLocal,
  onOpenAddStorage,
  onToggleFavorite,
  onBatchAction,
  onRate,
  onOpenStudio,
  onPlay,
  onRemoveFromAlbum,
  onSetAlbumCover,
  onUnassignPersonMedia,
  onReassignPersonMedia,
  onFindSimilar,
  ffmpegMissing = false,
  onFfmpegInstalled,
}: TimelineViewProps) {
  const t = useT();
  const lang = useLang();
  const activeView = useUi((s) => s.activeView);
  const mediaTypeFilter = useUi((s) => s.mediaTypeFilter);
  const gridMode = useUi((s) => s.gridMode);
  const gridFit = useUi((s) => s.gridFit);
  const gridAspect = useUi((s) => s.gridAspect);
  const gridSize = useUi((s) => s.gridSize);
  const selectedIds = useUi((s) => s.selectedIds);
  const setSelectedIds = useUi((s) => s.setSelectedIds);
  const toggleSelect = useUi((s) => s.toggleSelect);
  const clearSelection = useUi((s) => s.clearSelection);
  const openLightbox = useUi((s) => s.openLightbox);
  const setInspectorOpen = useUi((s) => s.setInspectorOpen);
  const clearFilters = useUi((s) => s.clearFilters);
  const categoryFilter = useUi((s) => s.categoryFilter);
  const ratingFilter = useUi((s) => s.ratingFilter);
  const more = useUi((s) => s.moreFilters);
  const setMoreFilters = useUi((s) => s.setMoreFilters);
  const setCategoryFilter = useUi((s) => s.setCategoryFilter);
  const setRatingFilter = useUi((s) => s.setRatingFilter);
  const activeStorageId = useUi((s) => s.activeStorageId);
  const activeAlbumId = useUi((s) => s.activeAlbumId);
  const activePersonId = useUi((s) => s.activePersonId);
  const activePetId = useUi((s) => s.activePetId);
  const activeSpecies = useUi((s) => s.activeSpecies);
  const sort = useUi((s) => s.sort);
  const setSort = useUi((s) => s.setSort);
  const textPreset = textPresetOf(more);
  const showTextTools = categoryFilter !== "all" || textPreset !== "all";
  const activeColors = parseColorFilter(more.color);
  const showColorStrip = showTextTools || activeColors.length > 0;

  const filterChips: { key: string; label: string; swatches?: string[]; onRemove: () => void }[] = [];
  if (categoryFilter !== "all") {
    filterChips.push({
      key: "category",
      label: t(`category.${categoryFilter}`),
      onRemove: () => setCategoryFilter("all"),
    });
  }
  if (textPreset !== "all") {
    filterChips.push({
      key: "text",
      label: t(
        textPreset === "text_heavy"
          ? "textFilter.heavy"
          : textPreset === "has_text"
            ? "textFilter.has"
            : "textFilter.none",
      ),
      onRemove: () => setMoreFilters(textPresetPatch("all")),
    });
  }
  for (const c of activeColors) {
    const sw = findColorSwatch(c);
    filterChips.push({
      key: `color:${c}`,
      label: t(`color.${c}` as MessageKey),
      swatches: sw ? [sw.hex] : undefined,
      onRemove: () => {
        const rest = activeColors.filter((x) => x !== c);
        setMoreFilters({ color: rest.length > 0 ? rest.join(",") : undefined });
      },
    });
  }
  if (ratingFilter > 0) {
    filterChips.push({
      key: "rating",
      label: t(ratingFilter === 5 ? "rating.exact" : "rating.atLeast", { n: ratingFilter }),
      onRemove: () => setRatingFilter(0),
    });
  }
  if (more.person_id) {
    const pName = persons.find((p) => p.id === more.person_id)?.name ?? more.person_id;
    filterChips.push({
      key: "person_id",
      label: `${t("filter.person")}: ${pName}`,
      onRemove: () => setMoreFilters({ person_id: undefined }),
    });
  }
  if (more.person_ids && more.person_ids.length > 0) {
    const names = more.person_ids
      .map((id) => persons.find((p) => p.id === id)?.name ?? id)
      .slice(0, 3)
      .join(more.person_match === "all" ? " + " : " / ");
    const suffix = more.person_ids.length > 3 ? ` +${more.person_ids.length - 3}` : "";
    filterChips.push({
      key: "person_ids",
      label: `${t(more.person_match === "all" ? "albums.coBadge" : "filter.person")}: ${names}${suffix}`,
      onRemove: () => setMoreFilters({ person_ids: undefined, person_match: undefined }),
    });
  }
  if (more.tag) {
    filterChips.push({
      key: "tag",
      label: `#${more.tag}`,
      onRemove: () => setMoreFilters({ tag: undefined }),
    });
  }
  if (more.camera) {
    filterChips.push({
      key: "camera",
      label: more.camera,
      onRemove: () => setMoreFilters({ camera: undefined }),
    });
  }
  if (more.lens) {
    filterChips.push({
      key: "lens",
      label: more.lens,
      onRemove: () => setMoreFilters({ lens: undefined }),
    });
  }
  if (more.focal_band) {
    const focalKey =
      more.focal_band === "wide"
        ? "filter.focalWide"
        : more.focal_band === "standard"
          ? "filter.focalStandard"
          : "filter.focalTele";
    filterChips.push({
      key: "focal_band",
      label: t(focalKey),
      onRemove: () => setMoreFilters({ focal_band: undefined }),
    });
  }
  if (more.large_aperture) {
    filterChips.push({
      key: "large_aperture",
      label: t("filter.largeAperture"),
      onRemove: () => setMoreFilters({ large_aperture: undefined }),
    });
  }
  if (more.has_gps) {
    filterChips.push({
      key: "has_gps",
      label: t("filter.hasGps"),
      onRemove: () => setMoreFilters({ has_gps: undefined }),
    });
  }
  if (more.edited_only) {
    filterChips.push({
      key: "edited_only",
      label: t("filter.editedOnly"),
      onRemove: () => setMoreFilters({ edited_only: undefined }),
    });
  }
  if (more.on_day) {
    filterChips.push({
      key: "on_day",
      label: t("memories.onDay", { day: more.on_day.replace("-", "/") }),
      onRemove: () => setMoreFilters({ on_day: undefined }),
    });
  }
  if (more.taken_from !== undefined || more.taken_to !== undefined) {
    filterChips.push({
      key: "date_range",
      label: `${dayValue(more.taken_from)} – ${dayValue(more.taken_to, -1)}`,
      onRemove: () => setMoreFilters({ taken_from: undefined, taken_to: undefined }),
    });
  }
  if (more.ids) {
    filterChips.push({
      key: "ids",
      label: t("ai.choice"),
      onRemove: () => setMoreFilters({ ids: undefined }),
    });
  }
  if (more.min_size) {
    filterChips.push({
      key: "min_size",
      label: t("filter.larger", { size: formatSize(more.min_size) }),
      onRemove: () => setMoreFilters({ min_size: undefined }),
    });
  }
  const filtered = filterChips.length > 0;
  const scrollContextKey = `${activeView}:${activeStorageId ?? ""}:${activeAlbumId ?? ""}:${activePersonId ?? ""}:${activePetId ?? ""}:${activeSpecies ?? ""}`;
  const groupOverride = useUi((s) => s.groupOverride);
  const setGroupOverride = useUi((s) => s.setGroupOverride);
  const quickSelect = useUi((s) => s.quickSelect);
  const setQuickSelect = useUi((s) => s.setQuickSelect);
  const stackSimilar = useUi((s) => s.stackSimilar);
  const copiedEdit = useUi((s) => s.copiedEdit);
  const setCopiedEdit = useUi((s) => s.setCopiedEdit);
  const openCompareView = useUi((s) => s.openCompareView);
  const openVideoTrimmer = useUi((s) => s.openVideoTrimmer);
  const [expandedStacks, setExpandedStacks] = useState<Set<string>>(() => new Set());

  const toggleStackExpanded = useCallback((stackKey: string) => {
    setExpandedStacks((prev) => {
      const next = new Set(prev);
      if (next.has(stackKey)) next.delete(stackKey);
      else next.add(stackKey);
      return next;
    });
  }, []);

  const scrollRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(1000);
  const [viewportHeight, setViewportHeight] = useState(800);
  const [masonryScrollTop, setMasonryScrollTop] = useState(0);
  const lastClickedRef = useRef<string | null>(null);
  const [menuItem, setMenuItem] = useState<GridItem | null>(null);
  const [reclassifying, setReclassifying] = useState(false);
  const [ffmpegBannerDismissed, setFfmpegBannerDismissed] = useState(false);
  const [zoomHud, setZoomHud] = useState<number | null>(null);
  const zoomHudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const zoomAnchorRef = useRef<{ ratio: number; pointerY: number } | null>(null);
  const wheelAccumRef = useRef(0);
  const [modifierHeld, setModifierHeld] = useState(false);

  useEffect(() => {
    const sync = (e: KeyboardEvent) => {
      const held = e.ctrlKey || e.metaKey || e.shiftKey || e.altKey;
      setModifierHeld((prev) => (prev === held ? prev : held));
    };
    const clear = () => setModifierHeld(false);
    window.addEventListener("keydown", sync);
    window.addEventListener("keyup", sync);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("keydown", sync);
      window.removeEventListener("keyup", sync);
      window.removeEventListener("blur", clear);
    };
  }, []);

  const { marquee, onPointerDown: onMarqueeDown, suppressClickRef } = useMarqueeSelect({
    scrollRef,
    itemAttr: "data-media-id",
    getSelected: () => useUi.getState().selectedIds,
    onChangeSelection: setSelectedIds,
    shouldStart: (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return false;
      if (target.closest("button, a, [data-marquee-ignore]")) return false;
      const tileEl = target.closest<HTMLElement>("[data-media-id]");
      return (
        resolvePointerDragAction({
          onTile: Boolean(tileEl),
          quickSelect,
          keys: {
            shiftKey: e.shiftKey,
            ctrlKey: e.ctrlKey,
            metaKey: e.metaKey,
            altKey: e.altKey,
          },
        }) === "marquee"
      );
    },
  });

  // Unified conflict-free pointer dispatcher: empty space / Quick-Select / modifiers -> Marquee;
  // plain drag on any photo tile -> instant native OS file drag-out (drags full selection if selected, or that file alone).
  const onGridPointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (!target || target.closest("button, a, [data-marquee-ignore], input, textarea, select")) return;
      const tileEl = target.closest<HTMLElement>("[data-media-id]");
      const action = resolvePointerDragAction({
        onTile: Boolean(tileEl),
        quickSelect,
        keys: {
          shiftKey: e.shiftKey,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          altKey: e.altKey,
        },
      });
      if (action === "marquee") {
        onMarqueeDown(e);
        return;
      }
      const tileId = tileEl?.dataset.mediaId;
      if (!tileId) return;
      beginPointerFileDrag(
        e,
        () => resolveDragOutIds(tileId, useUi.getState().selectedIds),
        { t, suppressClickRef },
      );
    },
    [onMarqueeDown, quickSelect, suppressClickRef, t],
  );

  const gap = gridGapForSize(gridSize);
  const masonryOverscan = gridSize < 96 ? 320 : 640;
  const hasItems = items.length > 0;

  const showZoomHud = useCallback((size: number) => {
    setZoomHud(size);
    if (zoomHudTimerRef.current) clearTimeout(zoomHudTimerRef.current);
    zoomHudTimerRef.current = setTimeout(() => setZoomHud(null), 900);
  }, []);

  useEffect(() => () => void (zoomHudTimerRef.current && clearTimeout(zoomHudTimerRef.current)), []);

  // Ctrl/Cmd + Wheel (and trackpad pinch) smoothly zooms gallery cards down to micro size (44px)
  // while keeping the photos under the pointer anchored in place.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const cur = useUi.getState().gridSize;
      let next: number;
      if (Math.abs(e.deltaY) >= 40) {
        wheelAccumRef.current = 0;
        next = stepGridSize(cur, e.deltaY < 0 ? 1 : -1);
      } else {
        wheelAccumRef.current += e.deltaY;
        if (Math.abs(wheelAccumRef.current) < 6) return;
        const scale = Math.exp(-wheelAccumRef.current * 0.008);
        wheelAccumRef.current = 0;
        const scaled = clampGridSize(cur * scale);
        next = scaled === cur ? clampGridSize(cur + (e.deltaY < 0 ? 2 : -2)) : scaled;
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
      useUi.getState().setGridSize(next);
      showZoomHud(next);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [hasItems, showZoomHud]);

  const handleReclassify = async () => {
    if (reclassifying) return;
    setReclassifying(true);
    try {
      const res = await api.reclassifyScreenshots();
      toast(t("category.reclassified", { n: res.promoted }));
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setReclassifying(false);
    }
  };

  // Reset layout override whenever the category filter changes (category views default to flat grid for fast cleanup).
  useEffect(() => {
    setGroupOverride("auto");
    if (categoryFilter === "all") setQuickSelect(false);
  }, [categoryFilter, setGroupOverride, setQuickSelect]);

  const isFlat =
    groupOverride === "flat" ||
    (groupOverride === "auto" && (categoryFilter !== "all" || textPreset !== "all" || sort === "text_desc"));
  const canEditManualAlbum = Boolean(activeAlbum && !activeAlbum.rules);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      const w = rect?.width ?? 1000;
      const h = rect?.height ?? 800;
      if (w > 120) setContainerWidth(Math.floor(w - 4)); // contentRect already excludes padding
      if (h > 120) setViewportHeight(Math.ceil(h));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Track coarse scroll band for O(log N + K) viewport windowing inside large masonry sections.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onSaveScroll = () => {
      savedScrollPositions.set(scrollContextKey, el.scrollTop);
    };
    el.addEventListener("scroll", onSaveScroll, { passive: true });
    return () => el.removeEventListener("scroll", onSaveScroll);
  }, [scrollContextKey]);

  const restoredContextRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (loading || items.length === 0) return;
    if (restoredContextRef.current === scrollContextKey) return;
    restoredContextRef.current = scrollContextKey;
    const saved = savedScrollPositions.get(scrollContextKey);
    const el = scrollRef.current;
    if (el && saved && saved > 0) {
      requestAnimationFrame(() => {
        el.scrollTop = saved;
      });
    }
  }, [scrollContextKey, loading, items.length]);

  useEffect(() => {
    if (gridMode !== "masonry") return;
    const el = scrollRef.current;
    if (!el) return;
    const sync = () => {
      const band = Math.floor(el.scrollTop / MASONRY_SCROLL_BAND) * MASONRY_SCROLL_BAND;
      setMasonryScrollTop((prev) => (prev === band ? prev : band));
    };
    sync();
    el.addEventListener("scroll", sync, { passive: true });
    return () => el.removeEventListener("scroll", sync);
  }, [gridMode]);

  const totalBytes = useMemo(
    () => (!filtered ? 0 : items.reduce((sum, m) => sum + m.size_bytes, 0)),
    [items, filtered],
  );
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const wholeLibrary = useUi(
    (s) => s.activeView === "timeline" && !s.activeStorageId && !s.searchQuery.trim() && s.mediaTypeFilter === "all" && s.formatFilter === "all",
  );
  const memories = useMemo(() => (wholeLibrary && !filtered ? onThisDay(items, new Date()) : []), [items, wholeLibrary, filtered]);

  // Fold RAW+JPEG twin pairs and rapid burst shots into collapsible stacks when chronological
  const stackingActive =
    stackSimilar &&
    (sort === "taken_desc" || sort === "taken_asc") &&
    categoryFilter === "all" &&
    !more.ids;
  const stacked = useMemo(
    () => buildPhotoStacks(items, stackingActive, expandedStacks),
    [items, stackingActive, expandedStacks],
  );
  const gridItems = stacked.visibleItems;

  // Compute virtualized justified / square rows (either flat dense grid or grouped by day)
  const { rows, monthAnchors, totalContentHeight } = useMemo(() => {
    const out: VirtualRow[] = [];
    const anchors: MonthAnchor[] = [];
    const seenYm = new Set<string>();
    const availW = Math.max(300, containerWidth);
    let cursorY = 0;

    const pushRow = (row: VirtualRow) => {
      out.push(row);
      if (row.kind === "memories") cursorY += MEMORIES_HEIGHT;
      else if (row.kind === "header") cursorY += 42;
      else if (row.kind === "masonry") cursorY += row.layout.height;
      else cursorY += row.height;
    };

    const appendItemRows = (bucketKey: string, list: GridItem[]) => {
      if (gridMode === "masonry") {
        if (list.length === 0) return;
        pushRow({
          kind: "masonry",
          key: `masonry:${bucketKey}`,
          layout: computeMasonryLayout(list, availW, gridSize, gap),
        });
      } else if (gridMode === "square") {
        const { cols, cellW, cellH } = computeUniformGridCell(availW, gridSize, gridAspect, gap);
        for (let i = 0; i < list.length; i += cols) {
          const slice = list.slice(i, i + cols);
          pushRow({
            kind: "photos",
            key: `row:${bucketKey}:${i}`,
            height: cellH + gap,
            cells: slice.map((item) => ({ item, width: cellW, height: cellH })),
          });
        }
      } else {
        // Justified aspect-ratio layout (Apple Photos / Google Photos style)
        let current: { item: GridItem; ar: number }[] = [];
        let arSum = 0;
        const targetH = gridSize;
        const minRowH = Math.min(targetH, 36);
        const minCellW = Math.min(Math.round(targetH * 0.55), 24);

        const flushRow = (isLast: boolean, rowIdx: number) => {
          if (current.length === 0) return;
          const totalGap = gap * (current.length - 1);
          const rawH = (availW - totalGap) / arSum;
          const h = isLast
            ? Math.max(minRowH, Math.min(targetH, Math.round(rawH)))
            : Math.max(minRowH, Math.min(targetH * 1.45, Math.round(rawH)));
          pushRow({
            kind: "photos",
            key: `jrow:${bucketKey}:${rowIdx}`,
            height: h + gap,
            cells: current.map(({ item, ar }) => ({
              item,
              width: Math.max(minCellW, Math.round(h * ar)),
              height: h,
            })),
          });
          current = [];
          arSum = 0;
        };

        let rowIdx = 0;
        for (const item of list) {
          const ar =
            item.width > 0 && item.height > 0
              ? Math.max(0.48, Math.min(2.4, item.width / item.height))
              : 1.33;
          current.push({ item, ar });
          arSum += ar;
          if (arSum * targetH + gap * (current.length - 1) >= availW) {
            flushRow(false, rowIdx++);
          }
        }
        flushRow(true, rowIdx);
      }
    };

    if (isFlat) {
      appendItemRows("flat", gridItems);
      return { rows: out, monthAnchors: anchors, totalContentHeight: cursorY };
    }

    const groups = groupMediaByDay(gridItems, lang);
    if (memories.length > 0) pushRow({ kind: "memories", key: "memories", memories });

    for (const g of groups) {
      const ymKey = `${g.year}-${g.month}`;
      if (!seenYm.has(ymKey)) {
        seenYm.add(ymKey);
        anchors.push({
          label: formatYearMonth(g.year, g.month),
          year: g.year,
          month: g.month,
          rowIndex: out.length,
          offsetPx: cursorY,
        });
      }
      pushRow({
        kind: "header",
        key: `hdr:${g.key}`,
        label: g.label,
        year: g.year,
        month: g.month,
        itemIds: g.items.map((x) => x.id),
      });
      appendItemRows(g.key, g.items);
    }
    return { rows: out, monthAnchors: anchors, totalContentHeight: cursorY };
  }, [gridItems, memories, lang, containerWidth, gridMode, gridAspect, gridSize, gap, isFlat]);

  const showScrubber =
    monthAnchors.length > 1 || (monthAnchors.length === 1 && totalContentHeight > viewportHeight * 1.4);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => {
      const r = rows[i];
      if (r?.kind === "memories") return MEMORIES_HEIGHT;
      if (r?.kind === "header") return 42;
      if (r?.kind === "masonry") return r.layout.height;
      return r?.height ?? gridSize + gap;
    },
    overscan: 6,
  });

  // Shortcuts act on the selection, or else on the photo under the pointer.
  const keyActions = useRef({ onToggleFavorite, onRate, onBatchAction, onOpenStudio, onPlay });
  keyActions.current = { onToggleFavorite, onRate, onBatchAction, onOpenStudio, onPlay };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ui = useUi.getState();
      if (ui.lightboxMediaId || ui.slideshow || ui.studio || ui.compareIds || ui.trimmingVideoId || !isPageShortcut(e)) return;
      const act = keyActions.current;
      const key = e.key.toLowerCase();
      // Read from the document, so a photo that scrolled away is never the target.
      const hovered = scrollRef.current?.querySelector<HTMLElement>("[data-media-id]:hover")?.dataset.mediaId;
      const ids = ui.selectedIds.length > 0 ? ui.selectedIds : hovered ? [hovered] : [];

      if (e.ctrlKey || e.metaKey) {
        if (e.altKey) return;
        if (e.shiftKey) {
          if (key === "c" && ids.length >= 1) {
            e.preventDefault();
            void api.getPhotoEdit(ids[0]!).then(({ edit: saved }) => {
              if (!saved) {
                toast(t("edit.noToneToCopy"), "error");
                return;
              }
              ui.setCopiedEdit(normalizeEdit(saved));
              toast(t("edit.copiedTone"));
            });
          } else if (key === "v" && ui.copiedEdit && ids.length >= 1) {
            e.preventDefault();
            const imgIds = items.filter((m) => ids.includes(m.id) && m.media_type === "image").map((m) => m.id);
            if (imgIds.length > 0) {
              void api.batchApplyEdit(imgIds, ui.copiedEdit).then((res) => {
                imgIds.forEach(renewPhoto);
                toast(t("edit.pastedToneCount", { n: res.applied }));
              });
            }
          }
          return;
        }
        if (key === "a") setSelectedIds(gridItems.map((m) => m.id));
        else if (key === "f") document.querySelector<HTMLInputElement>("#library-search")?.focus();
        else return;
      } else if (e.altKey) {
        return;
      } else if (key === " " || key === "enter") {
        const target = e.target as HTMLElement | null;
        // Mouse-clicking a filter/nav/person button leaves :focus on that button; only yield to
        // keyboard-tabbed controls (:focus-visible) or range sliders when no photo is hovered.
        const keyboardControl = Boolean(
          target?.matches("button:focus-visible, a:focus-visible, [role=slider], input[type=range]"),
        );
        if (keyboardControl && !hovered) return;
        const lastValid =
          lastClickedRef.current && ui.selectedIds.includes(lastClickedRef.current)
            ? lastClickedRef.current
            : undefined;
        const id =
          hovered ??
          lastValid ??
          ui.selectedIds[ui.selectedIds.length - 1] ??
          (key === " " ? items[0]?.id : undefined);
        if (!id) return;
        (document.activeElement as HTMLElement | null)?.blur();
        openLightbox(id);
      } else if (/^[0-5]$/.test(key)) {
        if (ids.length === 0) return;
        act.onRate(ids, Number(key));
      } else if (key === "f") {
        if (ids.length === 0) return;
        const wanted = new Set(ids);
        act.onToggleFavorite(ids, items.some((m) => wanted.has(m.id) && !m.is_favorite));
      } else if (key === "delete") {
        if (ids.length === 0) return;
        act.onBatchAction("delete", ids);
      } else if (key === "t") {
        if (ids.length === 0) return;
        act.onBatchAction("tags", ids);
      } else if (key === "s") {
        if (ids.length === 0) return;
        act.onOpenStudio(ids);
      } else if (key === "k") {
        const imgIds = items.filter((m) => ids.includes(m.id) && m.media_type === "image").map((m) => m.id);
        if (imgIds.length >= 2) {
          ui.openCompareView(imgIds.slice(0, 4));
        } else return;
      } else if (key === "p") {
        if (items.length === 0) return;
        act.onPlay(ui.selectedIds.length > 1 ? ui.selectedIds : items.map((m) => m.id));
      } else if (key === "i") {
        ui.setInspectorOpen(!ui.inspectorOpen);
      } else if (key === "+" || key === "=" || key === "-") {
        const next = stepGridSize(ui.gridSize, key === "-" ? -1 : 1);
        ui.setGridSize(next);
        showZoomHud(next);
      } else if (key === "escape") {
        if (ui.selectedIds.length === 0) return;
        clearSelection();
      } else {
        return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items, openLightbox, setSelectedIds, clearSelection, showZoomHud]);

  // Row heights depend on container width and grid size; drop cached sizes and preserve scroll anchor on zoom.
  useLayoutEffect(() => {
    virtualizer.measure();
    const anchor = zoomAnchorRef.current;
    const el = scrollRef.current;
    if (anchor && el) {
      zoomAnchorRef.current = null;
      const nextTotal = Math.max(1, virtualizer.getTotalSize());
      const nextTop = Math.max(0, anchor.ratio * nextTotal - anchor.pointerY);
      el.scrollTop = nextTop;
      if (gridMode === "masonry") {
        setMasonryScrollTop(Math.floor(nextTop / MASONRY_SCROLL_BAND) * MASONRY_SCROLL_BAND);
      }
    }
  }, [rows, virtualizer, gridMode]);

  const handleTileClick = (e: React.MouseEvent, item: GridItem) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if (e.shiftKey && lastClickedRef.current) {
      const i1 = items.findIndex((x) => x.id === lastClickedRef.current);
      const i2 = items.findIndex((x) => x.id === item.id);
      if (i1 >= 0 && i2 >= 0) {
        const [a, b] = i1 < i2 ? [i1, i2] : [i2, i1];
        const range = items.slice(a, b + 1).map((x) => x.id);
        setSelectedIds([...new Set([...selectedIds, ...range])]);
        return;
      }
    }
    if (e.ctrlKey || e.metaKey || quickSelect || selectedIds.length > 0) {
      lastClickedRef.current = item.id;
      toggleSelect(item.id);
      setInspectorOpen(useUi.getState().inspectorOpen, item.id);
      return;
    }
    lastClickedRef.current = item.id;
    setInspectorOpen(useUi.getState().inspectorOpen, item.id);
    openLightbox(item.id);
  };

  // Stable identity, so tiles only render again when their own data changes.
  const latest = useRef({ handleTileClick, onToggleFavorite });
  latest.current = { handleTileClick, onToggleFavorite };
  const tileActions = useMemo<TileActions>(
    () => ({
      click: (e, item) => latest.current.handleTileClick(e, item),
      open: (id) => openLightbox(id),
      favorite: (item) => latest.current.onToggleFavorite([item.id], !item.is_favorite),
      toggleStack: (stackKey) => toggleStackExpanded(stackKey),
    }),
    [openLightbox, toggleStackExpanded],
  );

  // Shown only when the whole selection agrees.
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
  const targetImages = useMemo(
    () => items.filter((m) => targetIds.includes(m.id) && m.media_type === "image"),
    [items, targetIds],
  );
  const selectedImages = useMemo(
    () => items.filter((m) => selectedSet.has(m.id) && m.media_type === "image"),
    [items, selectedSet],
  );
  const menuStack = menuItem ? stacked.byId.get(menuItem.id) : undefined;

  const handleCopyToneFrom = async (mediaId: string) => {
    try {
      const { edit: saved } = await api.getPhotoEdit(mediaId);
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

  const handleBatchPasteTone = async (imgIds: string[]) => {
    if (!copiedEdit || imgIds.length === 0) return;
    try {
      const res = await api.batchApplyEdit(imgIds, copiedEdit);
      imgIds.forEach(renewPhoto);
      toast(t("edit.pastedToneCount", { n: res.applied }));
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const handleBatchRevertEdits = async (imgIds: string[]) => {
    if (imgIds.length === 0) return;
    try {
      const res = await api.revertPhotoEdits(imgIds);
      imgIds.forEach(renewPhoto);
      toast(t("edit.revertedCount", { n: res.reverted }));
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const contextMenu = menuItem && (
    <>
      <ContextItem onSelect={() => openLightbox(menuItem.id)}>
        <Play size={14} /> {t("lightbox.fit")}
      </ContextItem>
      {targetImages.length >= 2 && (
        <ContextItem onSelect={() => openCompareView(targetImages.slice(0, 4).map((m) => m.id))}>
          <Columns2 size={14} /> {t("compare.openCount", { n: Math.min(4, targetImages.length) })}
        </ContextItem>
      )}
      {menuStack && (
        <>
          <ContextItem onSelect={() => toggleStackExpanded(menuStack.key)}>
            <Layers size={14} />
            {menuStack.expanded
              ? t("stack.collapse", { n: menuStack.count })
              : t("stack.expand", { n: menuStack.count })}
          </ContextItem>
          {targetImages.length < 2 && menuStack.memberIds.length >= 2 && (
            <ContextItem onSelect={() => openCompareView(menuStack.memberIds.slice(0, 4))}>
              <Columns2 size={14} /> {t("stack.compare", { n: Math.min(4, menuStack.memberIds.length) })}
            </ContextItem>
          )}
          <ContextItem
            onSelect={() => setSelectedIds([...new Set([...selectedIds, ...menuStack.memberIds])])}
          >
            <CheckSquare size={14} /> {t("stack.selectAll", { n: menuStack.count })}
          </ContextItem>
        </>
      )}
      <ContextItem onSelect={() => void revealMediaWithFeedback(menuItem.id, t)}>
        <FolderOpen size={14} /> {t("batch.reveal")}
      </ContextItem>
      <ContextItem onSelect={() => onToggleFavorite(targetIds, !menuItem.is_favorite)}>
        <Heart size={14} />
        {menuItem.is_favorite ? t("batch.unfavorite") : t("batch.favorite")}
      </ContextItem>
      <ContextItem onSelect={() => onBatchAction("album", targetIds)}>
        <FolderHeart size={14} /> {t("batch.addToAlbum")}
      </ContextItem>
      {canEditManualAlbum && onSetAlbumCover && menuItem.media_type !== "audio" && (
        <ContextItem onSelect={() => onSetAlbumCover(menuItem.id)}>
          <ImageIcon size={14} /> {t("albums.setCover")}
        </ContextItem>
      )}
      {canEditManualAlbum && onRemoveFromAlbum && (
        <ContextItem onSelect={() => onRemoveFromAlbum(targetIds)}>
          <FolderMinus size={14} /> {t("albums.removeMedia")}
        </ContextItem>
      )}
      {activePerson && onReassignPersonMedia && (
        <ContextItem onSelect={() => onReassignPersonMedia(targetIds)}>
          <UserRoundPen size={14} /> {t("people.reassignPhotos")}
        </ContextItem>
      )}
      {activePerson && onUnassignPersonMedia && (
        <ContextItem onSelect={() => onUnassignPersonMedia(targetIds)}>
          <UserMinus size={14} /> {t("people.notThisPerson")}
        </ContextItem>
      )}
      {onFindSimilar && menuItem.media_type !== "audio" && (
        <ContextItem onSelect={() => onFindSimilar(menuItem.id)}>
          <Sparkles size={14} /> {t("semantic.findSimilar")}
        </ContextItem>
      )}
      <ContextItem onSelect={() => onBatchAction("tags", targetIds)}>
        <Tag size={14} /> {t("tags.edit")}
      </ContextItem>
      <ContextItem onSelect={() => onBatchAction("time", targetIds)}>
        <Clock size={14} /> {t("batch.adjustTime")}
      </ContextItem>
      {menuItem.media_type !== "audio" && (
        <ContextItem onSelect={() => onBatchAction("gps", targetIds)}>
          <MapPin size={14} /> {t("batch.setLocation")}
        </ContextItem>
      )}
      {menuItem.media_type === "image" && (
        <ContextItem onSelect={() => useUi.getState().openEditor(menuItem.id)}>
          <SlidersHorizontal size={14} /> {t("edit.title")}
        </ContextItem>
      )}
      {menuItem.media_type === "video" && (
        <ContextItem onSelect={() => openVideoTrimmer(menuItem.id)}>
          <Scissors size={14} /> {t("videoTrim.title")}
        </ContextItem>
      )}
      {menuItem.media_type === "image" && menuItem.has_edit && (
        <ContextItem onSelect={() => void handleCopyToneFrom(menuItem.id)}>
          <Copy size={14} /> {t("edit.copyTone")}
        </ContextItem>
      )}
      {copiedEdit && targetImages.length > 0 && (
        <ContextItem onSelect={() => void handleBatchPasteTone(targetImages.map((m) => m.id))}>
          <ClipboardPaste size={14} /> {t("edit.pasteToneCount", { n: targetImages.length })}
        </ContextItem>
      )}
      {targetImages.some((m) => m.has_edit) && (
        <ContextItem
          onSelect={() =>
            void handleBatchRevertEdits(targetImages.filter((m) => m.has_edit).map((m) => m.id))
          }
        >
          <RotateCcw size={14} /> {t("edit.revertOriginal")}
        </ContextItem>
      )}
      {menuItem.media_type !== "audio" && (
        <ContextItem onSelect={() => onOpenStudio(targetIds)}>
          <ImagePlus size={14} /> {t("studio.open")}
        </ContextItem>
      )}
      <ContextSeparator />
      {menuItem.media_type !== "audio" && (
        <ContextItem onSelect={() => onBatchAction("vlog", targetIds)}>
          <Clapperboard size={14} /> {t("vlog.batch")}
        </ContextItem>
      )}
      {menuItem.media_type !== "audio" && (
        <ContextItem onSelect={() => onBatchAction("compress", targetIds)}>
          <Minimize2 size={14} /> {t("batch.compress")}
        </ContextItem>
      )}
      <ContextItem onSelect={() => onBatchAction("transfer", targetIds)}>
        <ArrowRightLeft size={14} /> {t("batch.transfer")}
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
  );

  const filterBar = filtered && (
    <div className="mx-6 my-2 flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 rounded-xl border border-line/70 bg-surface/50 px-3.5 py-1.5 text-[12px]">
      <div className="flex flex-wrap items-center gap-1.5">
        {filterChips.map((chip) => (
          <span
            key={chip.key}
            className="inline-flex items-center gap-1.5 rounded-full border border-line bg-bg/80 py-0.5 pl-2.5 pr-1 text-[11.5px] font-medium text-fg"
          >
            {chip.swatches?.map((hex) => (
              <span
                key={hex}
                style={{ backgroundColor: hex }}
                className="size-2.5 rounded-full ring-1 ring-line-strong"
              />
            ))}
            <span>{chip.label}</span>
            <button
              type="button"
              aria-label={`${t("common.remove")} ${chip.label}`}
              onClick={chip.onRemove}
              className="inline-flex size-4 items-center justify-center rounded-full text-fg-3 transition-colors hover:bg-hover hover:text-fg"
            >
              <X size={10.5} />
            </button>
          </span>
        ))}
      </div>
      <span className="tabular text-fg-3">
        {t("category.summary", { n: items.length, size: formatSize(totalBytes) })}
      </span>
      <span className="min-w-0 flex-1 basis-48 text-[12px] text-fg-3">
        {quickSelect ? t("timeline.quickSelectHint") : categoryFilter !== "all" ? t("category.hint") : ""}
      </span>
      {more.tag && <TagManager tag={more.tag} />}
      {showColorStrip && (
        <div className="flex items-center rounded-lg bg-hover px-2 py-1">
          <ColorSwatchPicker
            compact
            value={more.color}
            onChange={(color) => setMoreFilters({ color })}
          />
        </div>
      )}
      {showTextTools && (
        <div className="flex items-center gap-0.5 rounded-lg bg-hover p-0.5" role="group" aria-label={t("filter.text")}>
          {(
            [
              ["all", t("textFilter.all")],
              ["has_text", t("textFilter.has")],
              ["text_heavy", t("textFilter.heavy")],
              ["no_text", t("textFilter.none")],
            ] as [TextDensityPreset, string][]
          ).map(([preset, label]) => (
            <button
              key={preset}
              type="button"
              aria-pressed={textPreset === preset}
              onClick={() => setMoreFilters(textPresetPatch(preset))}
              className={cx(
                "h-6 whitespace-nowrap rounded-md px-2 text-[11.5px] font-medium transition-colors",
                textPreset === preset ? "bg-active text-fg shadow-xs" : "text-fg-3 hover:text-fg",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {showTextTools && (
        <Button
          size="sm"
          variant={sort === "text_desc" ? "primary" : "secondary"}
          onClick={() => setSort(sort === "text_desc" ? "taken_desc" : "text_desc")}
        >
          <ArrowDownWideNarrow size={13} />
          {t("textFilter.sortDesc")}
        </Button>
      )}
      {categoryFilter !== "all" && (
        <Button
          size="sm"
          variant="secondary"
          busy={reclassifying}
          onClick={() => void handleReclassify()}
        >
          {!reclassifying && <RefreshCw size={12.5} />}
          {t("category.reclassify")}
        </Button>
      )}
      {items.length > 0 && (
        <>
          {categoryFilter !== "all" && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setGroupOverride(isFlat ? "day" : "flat")}
              title={t(isFlat ? "timeline.groupByDate" : "timeline.flatView")}
            >
              {isFlat ? <CalendarDays size={13} /> : <LayoutGrid size={13} />}
              {t(isFlat ? "timeline.groupByDate" : "timeline.flatView")}
            </Button>
          )}
          <Button size="sm" variant="secondary" onClick={() => setSelectedIds(items.map((m) => m.id))}>
            {t("topbar.selectAll")}
          </Button>
          {selectedIds.length > 0 && selectedIds.length < items.length && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setSelectedIds(items.filter((m) => !selectedSet.has(m.id)).map((m) => m.id))}
            >
              {t("timeline.invertSelect")}
            </Button>
          )}
          {selectedIds.length > 0 && (
            <Button
              size="sm"
              variant="danger"
              onClick={() => onBatchAction("delete", selectedIds)}
            >
              <Trash2 size={13} />
              {t("category.deleteSelected", { n: selectedIds.length })}
            </Button>
          )}
        </>
      )}
      <Button size="sm" variant="ghost" onClick={clearFilters}>
        <X size={13} /> {t("empty.clearFilters")}
      </Button>
    </div>
  );

  if (!loading && items.length === 0) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {filterBar}
        <EmptyState
          icon={hasStorages ? <Images size={36} strokeWidth={1.25} /> : <FolderPlus size={36} strokeWidth={1.25} />}
          title={hasStorages ? t("empty.noMatches") : t("empty.title")}
          hint={hasStorages ? undefined : t("empty.subtitle")}
        >
          {hasStorages ? (
            <Button
              variant="secondary"
              onClick={clearFilters}
            >
              {t("empty.clearFilters")}
            </Button>
          ) : (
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
          )}
        </EmptyState>
      </div>
    );
  }

  const showVideoFfmpegBanner =
    ffmpegMissing &&
    !ffmpegBannerDismissed &&
    (activeView === "videos" || mediaTypeFilter === "video");

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {filterBar}
      {showVideoFfmpegBanner && (
        <VideoFfmpegBanner
          onDismiss={() => setFfmpegBannerDismissed(true)}
          onInstalled={() => {
            bumpThumbEpoch();
            onFfmpegInstalled?.();
          }}
        />
      )}
      {!filtered && quickSelect && (
        <div className="mx-6 my-2 flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-xl border border-accent/25 bg-accent-soft/20 px-3.5 py-1.5 text-[12px]">
          <span className="font-medium text-fg">{t("timeline.quickSelect")}</span>
          <span className="min-w-0 flex-1 basis-48 text-[12px] text-fg-3">
            {t("timeline.quickSelectHint")}
          </span>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setGroupOverride(isFlat ? "day" : "flat")}
          >
            {isFlat ? <CalendarDays size={13} /> : <LayoutGrid size={13} />}
            {t(isFlat ? "timeline.groupByDate" : "timeline.flatView")}
          </Button>
          <Button size="sm" onClick={() => setSelectedIds(items.map((m) => m.id))}>
            {t("topbar.selectAll")}
          </Button>
          {selectedIds.length > 0 && selectedIds.length < items.length && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setSelectedIds(items.filter((m) => !selectedSet.has(m.id)).map((m) => m.id))}
            >
              {t("timeline.invertSelect")}
            </Button>
          )}
          <Button size="sm" variant="primary" onClick={() => setQuickSelect(false)}>
            <CheckSquare size={13} /> {t("timeline.exitQuickSelect")}
          </Button>
        </div>
      )}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
      {/* Main virtualized scrolling gallery */}
      <ContextMenu items={contextMenu}>
      <div
        ref={scrollRef}
        className={cx(
          "relative min-h-0 flex-1 overflow-y-auto pb-24",
          showScrubber ? "no-scrollbar pl-6 pr-16" : "px-6",
          (quickSelect || modifierHeld) && "select-none cursor-crosshair",
        )}
        onPointerDown={onGridPointerDown}
        onContextMenu={(e) => {
          // One menu for the whole grid; a menu per photo makes scrolling through thousands heavy.
          const id = (e.target as HTMLElement).closest<HTMLElement>("[data-media-id]")?.dataset.mediaId;
          const target = id ? items.find((m) => m.id === id) : undefined;
          if (target) setMenuItem(target);
          else e.preventDefault();
        }}
        onDragStart={(e) => {
          // Native OS drag-out is handled cleanly via pointer gestures to eliminate marquee conflicts.
          e.preventDefault();
        }}
      >
        <div style={{ height: virtualizer.getTotalSize(), position: "relative", width: "100%" }}>
          {virtualizer.getVirtualItems().map((vRow) => {
            const row = rows[vRow.index];
            if (!row) return null;

            if (row.kind === "memories") {
              return (
                <div
                  key={row.key}
                  style={{ position: "absolute", top: 0, left: 0, width: "100%", height: vRow.size, transform: `translateY(${vRow.start}px)` }}
                >
                  <Memories memories={row.memories} />
                </div>
              );
            }

            if (row.kind === "header") {
              const allSelected = row.itemIds.every((id) => selectedSet.has(id));
              return (
                <div
                  key={row.key}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: vRow.size,
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  className="flex items-end pb-1.5 pt-3"
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (allSelected) {
                        const day = new Set(row.itemIds);
                        setSelectedIds(selectedIds.filter((id) => !day.has(id)));
                      } else {
                        setSelectedIds([...new Set([...selectedIds, ...row.itemIds])]);
                      }
                    }}
                    className="group flex items-center gap-2 text-left"
                  >
                    <span className="text-[13px] font-medium text-fg">{row.label}</span>
                    <span className="tabular text-[11.5px] text-fg-3">{row.itemIds.length}</span>
                    <span
                      className={cx(
                        "flex size-4 items-center justify-center rounded-full border transition",
                        allSelected
                          ? "border-accent bg-accent text-white"
                          : "border-fg-3 text-transparent opacity-0 touch:opacity-100 group-hover:opacity-100 group-focus-visible:opacity-100",
                      )}
                    >
                      <Check size={10} strokeWidth={3} />
                    </span>
                  </button>
                </div>
              );
            }

            if (row.kind === "masonry") {
              const viewTop = masonryScrollTop - vRow.start - masonryOverscan;
              const viewBottom = masonryScrollTop + viewportHeight - vRow.start + masonryOverscan;
              const visible = visibleMasonryCards(row.layout, viewTop, viewBottom);
              return (
                <div
                  key={row.key}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: vRow.size,
                    transform: `translateY(${vRow.start}px)`,
                  }}
                >
                  {visible.map((c) => (
                    <Tile
                      key={c.item.id}
                      item={c.item}
                      width={c.width}
                      height={c.height}
                      x={c.x}
                      y={c.y}
                      selected={selectedSet.has(c.item.id)}
                      sharp={gridSize > 250 && !virtualizer.isScrolling}
                      fit={gridFit}
                      showTextBadge={showTextTools || sort === "text_desc"}
                      stackMeta={stacked.byId.get(c.item.id)}
                      actions={tileActions}
                    />
                  ))}
                </div>
              );
            }

            return (
              <div
                key={row.key}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  height: vRow.size,
                  transform: `translateY(${vRow.start}px)`,
                  gap,
                }}
                className="flex items-start"
              >
                {row.cells.map(({ item, width, height }) => (
                  <Tile
                    key={item.id}
                    item={item}
                    width={width}
                    height={height}
                    selected={selectedSet.has(item.id)}
                    sharp={gridSize > 250 && !virtualizer.isScrolling}
                    fit={gridFit}
                    showTextBadge={showTextTools || sort === "text_desc"}
                    stackMeta={stacked.byId.get(item.id)}
                    actions={tileActions}
                  />
                ))}
              </div>
            );
          })}
        </div>
        <MarqueeOverlay box={marquee} />
      </div>
      </ContextMenu>

      {/* Right-Edge Interactive Timeline Scrubber */}
      {showScrubber && (
        <TimelineScrubber
          anchors={monthAnchors}
          totalHeight={totalContentHeight}
          scrollRef={scrollRef}
          onJumpToRow={(rowIndex) => virtualizer.scrollToIndex(rowIndex, { align: "start" })}
        />
      )}

      {/* Ephemeral Zoom Indicator during Ctrl+Wheel / +/- card scaling */}
      {zoomHud !== null && (
        <div
          aria-live="polite"
          className="anim-fade glass-bar pointer-events-none fixed bottom-5 right-6 z-40 rounded-full px-3 py-1 tabular text-[12px] font-medium text-fg shadow-pop"
        >
          {zoomHud}px
        </div>
      )}

      {/* Contextual Floating Selection Action Dock (compact core actions + overflow menu) */}
      {selectedIds.length > 0 && (
        <div
          data-marquee-ignore
          className="anim-pop glass-bar fixed bottom-5 left-1/2 z-40 flex max-w-[calc(100vw-32px)] -translate-x-1/2 items-center gap-1 rounded-full px-3 py-1.5 shadow-pop"
        >
          <span className="tabular whitespace-nowrap pl-1 pr-1.5 text-[12.5px] font-semibold text-fg">
            {t("topbar.selectedCount", { n: selectedIds.length })}
          </span>
          <div className="h-4 w-px shrink-0 bg-line-strong" />
          <IconButton label={t("batch.favorite")} shortcut="F" onClick={() => onToggleFavorite(selectedIds, true)}>
            <Heart size={15} />
          </IconButton>
          <StarRating
            className="text-fg-2"
            value={selectedRating}
            onChange={(n) => onRate(selectedIds, n)}
            labels={(n) => t("rating.set", { n })}
          />
          <IconButton label={t("batch.addToAlbum")} onClick={() => onBatchAction("album", selectedIds)}>
            <FolderHeart size={15} />
          </IconButton>
          <IconButton label={t("tags.edit")} shortcut="T" onClick={() => onBatchAction("tags", selectedIds)}>
            <Tag size={15} />
          </IconButton>
          {selectedImages.length >= 2 && (
            <IconButton
              label={t("compare.openCount", { n: Math.min(4, selectedImages.length) })}
              shortcut="K"
              onClick={() => openCompareView(selectedImages.slice(0, 4).map((m) => m.id))}
            >
              <Columns2 size={15} />
            </IconButton>
          )}
          <Menu
            align="end"
            trigger={
              <IconButton label={t("batch.moreActions")}>
                <MoreHorizontal size={16} />
              </IconButton>
            }
          >
            {canEditManualAlbum && selectedIds.length === 1 && onSetAlbumCover && (
              <MenuItem onSelect={() => onSetAlbumCover(selectedIds[0]!)}>
                <ImageIcon size={14} /> {t("albums.setCover")}
              </MenuItem>
            )}
            {canEditManualAlbum && onRemoveFromAlbum && (
              <MenuItem onSelect={() => onRemoveFromAlbum(selectedIds)}>
                <FolderMinus size={14} /> {t("albums.removeMedia")}
              </MenuItem>
            )}
            {activePerson && onReassignPersonMedia && (
              <MenuItem onSelect={() => onReassignPersonMedia(selectedIds)}>
                <UserRoundPen size={14} /> {t("people.reassignPhotos")}
              </MenuItem>
            )}
            {activePerson && onUnassignPersonMedia && (
              <MenuItem onSelect={() => onUnassignPersonMedia(selectedIds)}>
                <UserMinus size={14} /> {t("people.notThisPerson")}
              </MenuItem>
            )}
            {(canEditManualAlbum || activePerson) && <MenuSeparator />}
            <MenuItem onSelect={() => onBatchAction("time", selectedIds)}>
              <Clock size={14} /> {t("batch.adjustTime")}
            </MenuItem>
            <MenuItem onSelect={() => onBatchAction("gps", selectedIds)}>
              <MapPin size={14} /> {t("batch.setLocation")}
            </MenuItem>
            <MenuSeparator />
            <MenuItem onSelect={() => onOpenStudio(selectedIds)}>
              <ImagePlus size={14} /> {t("studio.open")}
            </MenuItem>
            <MenuItem onSelect={() => onBatchAction("vlog", selectedIds)}>
              <Clapperboard size={14} /> {t("vlog.batch")}
            </MenuItem>
            <MenuItem onSelect={() => onPlay(selectedIds)}>
              <Play size={14} /> {t("slideshow.start")}
            </MenuItem>
            <MenuSeparator />
            <MenuItem onSelect={() => onBatchAction("compress", selectedIds)}>
              <Minimize2 size={14} /> {t("batch.compress")}
            </MenuItem>
            <MenuItem onSelect={() => onBatchAction("transfer", selectedIds)}>
              <ArrowRightLeft size={14} /> {t("batch.transfer")}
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
            label={t("batch.delete")} shortcut="Delete"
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
    </div>
  );
});

interface TileActions {
  click: (e: React.MouseEvent, item: GridItem) => void;
  open: (id: string) => void;
  favorite: (item: GridItem) => void;
  toggleStack: (stackKey: string) => void;
}

const Tile = memo(function Tile({
  item,
  width,
  height,
  x,
  y,
  selected,
  sharp,
  fit,
  showTextBadge,
  stackMeta,
  actions,
}: {
  item: GridItem;
  width: number;
  height: number;
  x?: number;
  y?: number;
  selected: boolean;
  sharp: boolean;
  fit: GridFit;
  showTextBadge: boolean;
  stackMeta?: PhotoStackMeta;
  actions: TileActions;
}) {
  const t = useT();
  const minEdge = Math.min(width, height);
  const micro = minEdge < 64;
  const dense = minEdge < 92;
  const [hoverPlay, setHoverPlay] = useState(false);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isVideo = item.media_type === "video" && !micro;

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    };
  }, []);

  return (
    <div
      data-media-id={item.id}
      draggable={false}
      style={x !== undefined && y !== undefined ? { width, height, left: x, top: y } : { width, height }}
      onClick={(e) => actions.click(e, item)}
      onDoubleClick={() => actions.open(item.id)}
      onMouseEnter={
        isVideo
          ? () => {
              if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
              hoverTimerRef.current = setTimeout(() => setHoverPlay(true), 450);
            }
          : undefined
      }
      onMouseLeave={
        isVideo
          ? () => {
              if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
              hoverTimerRef.current = null;
              setHoverPlay(false);
            }
          : undefined
      }
      className={cx(
        "photo-tile group shrink-0 overflow-hidden",
        micro ? "rounded-[3px]" : dense ? "rounded-[4px]" : "rounded-[6px]",
        x !== undefined ? "absolute" : "relative",
        fit === "contain" ? "bg-hover/75" : "bg-surface",
        selected && "ring-2 ring-accent",
      )}
    >
      <Thumb item={item} sharp={sharp} fit={fit} dense={dense} micro={micro} />
      {hoverPlay && (
        <video
          src={mediaUrl(item.id)}
          muted
          playsInline
          autoPlay
          loop
          preload="metadata"
          onError={() => setHoverPlay(false)}
          className={cx(
            "pointer-events-none absolute inset-0 size-full",
            fit === "contain" ? "object-contain" : "object-cover",
          )}
        />
      )}

      {/* Subtle hover scrim */}
      {item.media_type !== "audio" && !micro && (
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/30 via-transparent to-black/20 opacity-0 transition-opacity group-hover:opacity-100" />
      )}

      {/* Favorite button (hidden on unselected micro tiles to keep tiny thumbnails unobstructed) */}
      {(!micro || item.is_favorite) && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            actions.favorite(item);
          }}
          className={cx(
            "absolute flex items-center justify-center rounded-full transition-all",
            micro ? "right-0.5 top-0.5 size-4" : dense ? "right-1 top-1 size-5" : "right-2 top-2 size-6",
            item.media_type === "audio"
              ? item.is_favorite
                ? "text-accent opacity-100"
                : "text-fg-3 opacity-0 hover:text-fg group-hover:opacity-100"
              : item.is_favorite
                ? "text-white opacity-100 drop-shadow"
                : "text-white/85 opacity-0 hover:text-white group-hover:opacity-100",
          )}
        >
          <Heart size={micro ? 9 : dense ? 11 : 13} fill={item.is_favorite ? "currentColor" : "none"} />
        </button>
      )}

      {/* Format / Compressed / Video / Audio duration pills */}
      {micro ? (
        item.media_type === "video" && (
          <span className="pointer-events-none absolute bottom-0.5 right-0.5 flex items-center rounded bg-black/55 p-0.5 text-white">
            <Play size={8} fill="currentColor" />
          </span>
        )
      ) : (
        <div
          className={cx(
            "pointer-events-none absolute flex items-center justify-between gap-1",
            dense ? "bottom-1 left-1 right-1" : "bottom-1.5 left-1.5 right-1.5",
          )}
        >
          <div className="flex items-center gap-1">
            {stackMeta && (!stackMeta.expanded || stackMeta.isLead) && (
              <button
                type="button"
                data-marquee-ignore
                title={
                  stackMeta.expanded
                    ? t("stack.collapse", { n: stackMeta.count })
                    : t("stack.expand", { n: stackMeta.count })
                }
                onClick={(e) => {
                  e.stopPropagation();
                  actions.toggleStack(stackMeta.key);
                }}
                className={cx(
                  "pointer-events-auto tabular inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold shadow-xs transition",
                  stackMeta.expanded
                    ? "bg-accent text-white hover:opacity-90"
                    : "bg-black/65 text-white hover:bg-black/85",
                )}
              >
                <Layers size={9} />
                <span>
                  {stackMeta.expanded
                    ? `${stackMeta.count}`
                    : stackMeta.kind === "raw_pair"
                      ? "RAW+JPG"
                      : `${stackMeta.count}`}
                </span>
              </button>
            )}
            {item.has_edit && !dense && (
              <span
                className="flex items-center rounded bg-accent/80 px-1 py-0.5 text-[9.5px] font-medium text-white opacity-0 transition-opacity group-hover:opacity-100"
                title={t("edit.nonDestructiveBadge")}
              >
                <SlidersHorizontal size={9} />
              </span>
            )}
            {item.live && (
              <span className="flex items-center rounded bg-black/45 px-1 py-1 text-white" title="LIVE">
                <CircleDot size={dense ? 8 : 10} />
              </span>
            )}
            {item.rating > 0 && (
              <span
                className={cx(
                  "tabular flex items-center gap-0.5 rounded px-1 py-0.5 font-medium",
                  dense ? "text-[9.5px]" : "px-1.5 text-[10.5px]",
                  item.media_type === "audio" ? "bg-hover text-fg-2" : "bg-black/45 text-white",
                )}
              >
                {item.rating}
                <Star size={dense ? 8 : 9} fill="currentColor" />
              </span>
            )}
            {!dense && (item.format === "heic" || item.format === "raw") && (
              <span className="rounded bg-black/45 px-1.5 py-0.5 text-[10px] font-medium uppercase text-white opacity-0 transition-opacity group-hover:opacity-100">
                {item.format}
              </span>
            )}
            {!dense && item.media_type === "audio" && (
              <span className="rounded bg-hover px-1.5 py-0.5 text-[10px] font-medium uppercase text-fg-2">
                {item.format}
              </span>
            )}
            {!dense && item.has_compressed && (
              <span className="flex items-center gap-0.5 rounded bg-black/45 px-1 py-1 text-white opacity-0 transition-opacity group-hover:opacity-100">
                <Sparkles size={9} />
              </span>
            )}
            {!dense && showTextBadge && item.media_type === "image" && item.text_score !== null && item.text_score >= 18 && (
              <span
                className={cx(
                  "tabular flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium",
                  item.text_score >= 42 ? "bg-accent/85 text-white" : "bg-black/55 text-white/90",
                )}
              >
                <FileText size={9} />
                {t("textFilter.badge", { score: item.text_score })}
              </span>
            )}
          </div>
          {item.media_type === "video" && (
            <span
              className={cx(
                "tabular flex items-center gap-1 rounded bg-black/45 font-medium text-white",
                dense ? "px-1 py-0.5 text-[9.5px]" : "px-1.5 py-0.5 text-[10.5px]",
              )}
            >
              <Play size={dense ? 8 : 9} fill="currentColor" />
              {dense ? formatDuration(item.duration_ms) || "" : formatDuration(item.duration_ms) || "VIDEO"}
            </span>
          )}
          {!dense && item.media_type === "audio" && (
            <span className="tabular flex items-center gap-1 rounded bg-hover px-1.5 py-0.5 text-[10.5px] font-medium text-fg-2">
              <AudioLines size={10} className="text-accent" />
              {formatDuration(item.duration_ms) || "AUDIO"}
            </span>
          )}
        </div>
      )}
    </div>
  );
});

/** This day in earlier years, above the newest photos. */
function Memories({ memories }: { memories: Memory[] }) {
  const t = useT();
  const setMoreFilters = useUi((s) => s.setMoreFilters);
  const now = new Date();
  const day = `${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  return (
    <section aria-label={t("memories.title")} className="pt-3">
      <div className="mb-2 flex items-baseline gap-3">
        <h2 className="text-[13px] font-medium text-fg">{t("memories.title")}</h2>
        {memories.length > 1 && (
          <button type="button" className="text-[12px] text-fg-3 hover:text-accent" onClick={() => setMoreFilters({ on_day: day })}>
            {t("memories.all")}
          </button>
        )}
      </div>
      <div className="no-scrollbar flex gap-2.5 overflow-x-auto">
        {memories.map((m) => (
          <button
            key={m.year}
            type="button"
            onClick={() => {
              const value = `${m.year}-${day}`;
              setMoreFilters({ taken_from: dayStart(value), taken_to: dayStart(value, 1) });
            }}
            className="group relative h-[116px] w-[164px] shrink-0 overflow-hidden rounded-xl bg-surface text-left"
          >
            <SmartThumb
              id={m.items[0]!.id}
              mediaType={m.items[0]!.media_type}
              fileName={m.items[0]!.file_name}
              format={m.items[0]!.format}
              dense
              imgClassName="transition-transform duration-300 group-hover:scale-105"
            />
            <span className="absolute inset-0 bg-gradient-to-t from-black/60 via-black/5 to-transparent" />
            <span className="absolute inset-x-3 bottom-2.5 flex items-baseline justify-between text-white">
              <span className="text-[13px] font-semibold">{t(m.ago === 1 ? "memories.lastYear" : "memories.yearsAgo", { n: m.ago })}</span>
              <span className="tabular text-[11.5px] text-white/80">
                {m.year} · {m.items.length}
              </span>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

/** Small thumbnail at once; for large tiles the sharper one on top, with sleek theme-aware fallback tiles. */
function Thumb({
  item,
  sharp,
  fit,
  dense,
  micro,
}: {
  item: GridItem;
  sharp: boolean;
  fit: GridFit;
  dense: boolean;
  micro: boolean;
}) {
  return (
    <SmartThumb
      id={item.id}
      mediaType={item.media_type}
      fileName={item.file_name}
      format={item.format}
      sharp={sharp}
      fit={fit}
      dense={dense}
      micro={micro}
    />
  );
}

/** Slim dismissible FFmpeg helper shown in the Videos view when FFmpeg is not yet installed. */
function VideoFfmpegBanner({
  onDismiss,
  onInstalled,
}: {
  onDismiss: () => void;
  onInstalled: () => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const modelDownload = useActivityStore((s) => s.modelDownload);
  const percent = modelDownload.active && modelDownload.model === "ffmpeg" ? modelDownload.percent : 0;

  const install = async () => {
    setBusy(true);
    try {
      await api.downloadFfmpeg();
      toast(t("video.ffmpegBannerDone"));
      onInstalled();
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setBusy(false);
      useActivityStore.setState({ modelDownload: { active: false, model: "", percent: 0 } });
    }
  };

  return (
    <div className="mx-6 mb-2 flex shrink-0 flex-wrap items-center gap-2.5 rounded-xl border border-line bg-panel/90 px-3.5 py-2 text-[12px]">
      <div className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
        <Film size={14} strokeWidth={1.9} />
      </div>
      <span className="min-w-0 flex-1 text-fg-2">{t("video.ffmpegBanner")}</span>
      <Button size="sm" variant="primary" busy={busy} onClick={() => void install()}>
        {!busy && <Download size={13} />}
        {busy ? t("settings.ffmpegDownloading", { percent }) : t("settings.ffmpegDownload")}
      </Button>
      <button
        type="button"
        disabled={busy}
        aria-label={t("common.close")}
        onClick={onDismiss}
        className="flex size-6 items-center justify-center rounded-md text-fg-3 transition hover:bg-hover hover:text-fg disabled:opacity-40"
      >
        <X size={13} />
      </button>
    </div>
  );
}
