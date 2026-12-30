import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowRightLeft,
  Check,
  Copy,
  FolderHeart,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Heart,
  HardDrive,
  Minimize2,
  Pencil,
  Play,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { type MediaItem, thumbUrl } from "../lib/api";
import { groupMediaByDay } from "../lib/format";
import { useLang, useT } from "../lib/i18n";
import { formatDuration, revealInDir } from "../lib/platform";
import { useUi } from "../lib/store";
import { Button, ContextItem, ContextMenu, ContextSeparator, cx, IconButton } from "./ui";

interface TimelineViewProps {
  items: MediaItem[];
  loading: boolean;
  hasStorages: boolean;
  onQuickAddLocal: () => void;
  onOpenAddStorage: () => void;
  onToggleFavorite: (ids: string[], favorite: boolean) => void;
  onBatchAction: (action: "album" | "compress" | "transfer" | "rename" | "move" | "copy" | "delete", ids: string[]) => void;
}

type VirtualRow =
  | { kind: "header"; key: string; label: string; year: number; month: number; itemIds: string[] }
  | {
      kind: "photos";
      key: string;
      height: number;
      cells: { item: MediaItem; width: number; height: number }[];
    };

const GAP = 5;

export function TimelineView({
  items,
  loading,
  hasStorages,
  onQuickAddLocal,
  onOpenAddStorage,
  onToggleFavorite,
  onBatchAction,
}: TimelineViewProps) {
  const t = useT();
  const lang = useLang();
  const gridMode = useUi((s) => s.gridMode);
  const gridSize = useUi((s) => s.gridSize);
  const selectedIds = useUi((s) => s.selectedIds);
  const setSelectedIds = useUi((s) => s.setSelectedIds);
  const toggleSelect = useUi((s) => s.toggleSelect);
  const clearSelection = useUi((s) => s.clearSelection);
  const openLightbox = useUi((s) => s.openLightbox);
  const setInspectorOpen = useUi((s) => s.setInspectorOpen);
  const setSearchQuery = useUi((s) => s.setSearchQuery);
  const setMediaTypeFilter = useUi((s) => s.setMediaTypeFilter);
  const setFormatFilter = useUi((s) => s.setFormatFilter);

  const scrollRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(1000);
  const lastClickedRef = useRef<string | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 1000;
      if (w > 120) setContainerWidth(Math.floor(w - 52)); // leave room for padding + scrubber
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  // Compute virtualized justified / square rows grouped by day
  const { rows, monthAnchors } = useMemo(() => {
    const groups = groupMediaByDay(items, lang);
    const out: VirtualRow[] = [];
    const anchors: { label: string; year: number; month: number; rowIndex: number }[] = [];
    const seenYm = new Set<string>();
    const availW = Math.max(300, containerWidth);

    for (const g of groups) {
      const ymKey = `${g.year}-${g.month}`;
      if (!seenYm.has(ymKey)) {
        seenYm.add(ymKey);
        anchors.push({
          label: `${g.year}/${String(g.month).padStart(2, "0")}`,
          year: g.year,
          month: g.month,
          rowIndex: out.length,
        });
      }
      out.push({
        kind: "header",
        key: `hdr:${g.key}`,
        label: g.label,
        year: g.year,
        month: g.month,
        itemIds: g.items.map((x) => x.id),
      });

      if (gridMode === "square") {
        const cols = Math.max(2, Math.floor((availW + GAP) / (gridSize + GAP)));
        const cellW = Math.floor((availW - GAP * (cols - 1)) / cols);
        for (let i = 0; i < g.items.length; i += cols) {
          const slice = g.items.slice(i, i + cols);
          out.push({
            kind: "photos",
            key: `row:${g.key}:${i}`,
            height: cellW + GAP,
            cells: slice.map((item) => ({ item, width: cellW, height: cellW })),
          });
        }
      } else {
        // Justified aspect-ratio layout (Apple Photos / Google Photos style)
        let current: { item: MediaItem; ar: number }[] = [];
        let arSum = 0;
        const targetH = gridSize;

        const flushRow = (isLast: boolean, rowIdx: number) => {
          if (current.length === 0) return;
          const totalGap = GAP * (current.length - 1);
          const rawH = (availW - totalGap) / arSum;
          const h = isLast ? Math.min(targetH, Math.round(rawH)) : Math.max(110, Math.min(targetH * 1.45, Math.round(rawH)));
          out.push({
            kind: "photos",
            key: `jrow:${g.key}:${rowIdx}`,
            height: h + GAP,
            cells: current.map(({ item, ar }) => ({
              item,
              width: Math.max(64, Math.round(h * ar)),
              height: h,
            })),
          });
          current = [];
          arSum = 0;
        };

        let rowIdx = 0;
        for (const item of g.items) {
          const ar =
            item.width > 0 && item.height > 0
              ? Math.max(0.55, Math.min(2.4, item.width / item.height))
              : 1.33;
          current.push({ item, ar });
          arSum += ar;
          if (arSum * targetH + GAP * (current.length - 1) >= availW) {
            flushRow(false, rowIdx++);
          }
        }
        flushRow(true, rowIdx);
      }
    }
    return { rows: out, monthAnchors: anchors };
  }, [items, lang, containerWidth, gridMode, gridSize]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => {
      const r = rows[i];
      return r?.kind === "header" ? 42 : (r?.height ?? gridSize + GAP);
    },
    overscan: 6,
  });

  const handleTileClick = (e: React.MouseEvent, item: MediaItem) => {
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
    if (e.ctrlKey || e.metaKey || selectedIds.length > 0) {
      lastClickedRef.current = item.id;
      toggleSelect(item.id);
      setInspectorOpen(useUi.getState().inspectorOpen, item.id);
      return;
    }
    lastClickedRef.current = item.id;
    setInspectorOpen(useUi.getState().inspectorOpen, item.id);
    openLightbox(item.id);
  };

  if (!loading && items.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
        <div className="mb-4 flex size-14 items-center justify-center rounded-2xl border border-line-strong bg-surface text-accent shadow-pop">
          <FolderPlus size={26} strokeWidth={1.6} />
        </div>
        <h2 className="text-[16px] font-semibold text-fg">
          {hasStorages ? t("empty.noMatches") : t("empty.title")}
        </h2>
        <p className="mt-1.5 max-w-md text-[13px] leading-relaxed text-fg-2">
          {hasStorages ? t("app.slogan") : t("empty.subtitle")}
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
          {hasStorages ? (
            <Button
              variant="secondary"
              onClick={() => {
                setSearchQuery("");
                setMediaTypeFilter("all");
                setFormatFilter("all");
              }}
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
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden">
      {/* Main virtualized scrolling gallery */}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4 pb-24 pt-2">
        <div style={{ height: virtualizer.getTotalSize(), position: "relative", width: "100%" }}>
          {virtualizer.getVirtualItems().map((vRow) => {
            const row = rows[vRow.index];
            if (!row) return null;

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
                        setSelectedIds(selectedIds.filter((id) => !row.itemIds.includes(id)));
                      } else {
                        setSelectedIds([...new Set([...selectedIds, ...row.itemIds])]);
                      }
                    }}
                    className="group flex items-center gap-2 text-left"
                  >
                    <span
                      className={cx(
                        "flex size-4 items-center justify-center rounded border transition-colors",
                        allSelected
                          ? "border-accent bg-accent text-white"
                          : "border-line-strong text-transparent group-hover:border-fg-3",
                      )}
                    >
                      <Check size={11} strokeWidth={3} />
                    </span>
                    <span className="text-[13.5px] font-semibold tracking-tight text-fg">
                      {row.label}
                    </span>
                    <span className="tabular text-[11.5px] text-fg-3">{row.itemIds.length}</span>
                  </button>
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
                  gap: GAP,
                }}
                className="flex items-start"
              >
                {row.cells.map(({ item, width, height }) => {
                  const selected = selectedSet.has(item.id);
                  const targetIds = selected ? selectedIds : [item.id];
                  return (
                    <ContextMenu
                      key={item.id}
                      items={
                        <>
                          <ContextItem onSelect={() => openLightbox(item.id)}>
                            <Play size={14} /> {t("lightbox.fit")}
                          </ContextItem>
                          <ContextItem onSelect={() => onToggleFavorite(targetIds, !item.is_favorite)}>
                            <Heart size={14} />
                            {item.is_favorite ? t("batch.unfavorite") : t("batch.favorite")}
                          </ContextItem>
                          <ContextItem onSelect={() => onBatchAction("album", targetIds)}>
                            <FolderHeart size={14} /> {t("batch.addToAlbum")}
                          </ContextItem>
                          <ContextSeparator />
                          <ContextItem onSelect={() => onBatchAction("compress", targetIds)}>
                            <Minimize2 size={14} /> {t("batch.compress")}
                          </ContextItem>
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
                          <ContextItem onSelect={() => void revealInDir(item.abs_path)}>
                            <FolderOpen size={14} /> {t("batch.reveal")}
                          </ContextItem>
                          <ContextSeparator />
                          <ContextItem danger onSelect={() => onBatchAction("delete", targetIds)}>
                            <Trash2 size={14} /> {t("batch.delete")}
                          </ContextItem>
                        </>
                      }
                    >
                      <div
                        style={{ width, height }}
                        onClick={(e) => handleTileClick(e, item)}
                        onDoubleClick={() => openLightbox(item.id)}
                        className={cx(
                          "photo-tile group relative shrink-0 overflow-hidden rounded-[6px] bg-surface transition-all duration-150",
                          selected && "ring-2 ring-accent ring-offset-2 ring-offset-bg",
                        )}
                      >
                        <img
                          src={thumbUrl(item.id, !virtualizer.isScrolling && gridSize > 250 ? "md" : "sm")}
                          alt={item.file_name}
                          width={width}
                          height={height}
                          loading="lazy"
                          decoding="async"
                          className={cx(
                            "size-full object-cover transition-transform duration-200",
                            selected ? "scale-[0.94] rounded-[4px]" : "group-hover:scale-[1.03]",
                          )}
                        />

                        {/* Subtle hover scrim */}
                        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-black/25 opacity-0 transition-opacity group-hover:opacity-100" />

                        {/* Selection checkbox */}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            lastClickedRef.current = item.id;
                            toggleSelect(item.id);
                          }}
                          className={cx(
                            "absolute left-2 top-2 flex size-5 items-center justify-center rounded-full border transition-all",
                            selected
                              ? "border-accent bg-accent text-white opacity-100 shadow"
                              : "border-white/75 bg-black/35 text-transparent opacity-0 hover:bg-black/60 group-hover:opacity-100",
                          )}
                        >
                          <Check size={12} strokeWidth={3} />
                        </button>

                        {/* Favorite button */}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleFavorite([item.id], !item.is_favorite);
                          }}
                          className={cx(
                            "absolute right-2 top-2 flex size-6 items-center justify-center rounded-full transition-all",
                            item.is_favorite
                              ? "bg-black/40 text-rose-400 opacity-100"
                              : "bg-black/35 text-white/80 opacity-0 hover:text-white group-hover:opacity-100",
                          )}
                        >
                          <Heart size={13} fill={item.is_favorite ? "currentColor" : "none"} />
                        </button>

                        {/* Format / Compressed / Video duration pills */}
                        <div className="pointer-events-none absolute bottom-1.5 left-1.5 right-1.5 flex items-center justify-between gap-1">
                          <div className="flex items-center gap-1">
                            {(item.format === "heic" || item.format === "raw") && (
                              <span className="rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white/95 backdrop-blur-xs">
                                {item.format}
                              </span>
                            )}
                            {item.compressed_path && (
                              <span className="flex items-center gap-0.5 rounded bg-emerald-600/85 px-1.5 py-0.5 text-[10px] font-medium text-white">
                                <Sparkles size={9} />
                              </span>
                            )}
                          </div>
                          {item.media_type === "video" && (
                            <span className="tabular flex items-center gap-1 rounded bg-black/65 px-1.5 py-0.5 text-[10.5px] font-medium text-white backdrop-blur-xs">
                              <Play size={9} fill="currentColor" />
                              {formatDuration(item.duration_ms) || "VIDEO"}
                            </span>
                          )}
                        </div>
                      </div>
                    </ContextMenu>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>

      {/* Right-Edge Interactive Timeline Scrubber */}
      {monthAnchors.length > 1 && (
        <div className="no-scrollbar flex w-10 shrink-0 flex-col items-center justify-center gap-1 overflow-y-auto border-l border-line/60 bg-bg/60 py-3">
          {monthAnchors.slice(0, 36).map((a, idx) => {
            const showYear = idx === 0 || monthAnchors[idx - 1]?.year !== a.year;
            return (
              <button
                key={a.label}
                type="button"
                title={a.label}
                onClick={() => virtualizer.scrollToIndex(a.rowIndex, { align: "start" })}
                className="group flex flex-col items-center rounded px-1 py-0.5 text-[10px] text-fg-3 transition-colors hover:bg-accent-soft hover:text-accent"
              >
                {showYear ? (
                  <span className="tabular font-semibold text-fg-2 group-hover:text-accent">
                    {a.year}
                  </span>
                ) : (
                  <span className="size-1 rounded-full bg-fg-4 group-hover:bg-accent" />
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Contextual Floating Selection Action Dock */}
      {selectedIds.length > 0 && (
        <div className="anim-pop glass-bar fixed bottom-5 left-1/2 z-40 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-line-strong px-3 py-1.5 shadow-pop">
          <span className="tabular pl-1 pr-1.5 text-[12.5px] font-semibold text-fg">
            {t("topbar.selectedCount", { n: selectedIds.length })}
          </span>
          <div className="h-4 w-px bg-line-strong" />
          <IconButton label={t("batch.favorite")} onClick={() => onToggleFavorite(selectedIds, true)}>
            <Heart size={15} />
          </IconButton>
          <IconButton label={t("batch.addToAlbum")} onClick={() => onBatchAction("album", selectedIds)}>
            <FolderHeart size={15} />
          </IconButton>
          <IconButton label={t("batch.compress")} onClick={() => onBatchAction("compress", selectedIds)}>
            <Minimize2 size={15} />
          </IconButton>
          <IconButton label={t("batch.transfer")} onClick={() => onBatchAction("transfer", selectedIds)}>
            <ArrowRightLeft size={15} />
          </IconButton>
          <IconButton label={t("batch.rename")} onClick={() => onBatchAction("rename", selectedIds)}>
            <Pencil size={15} />
          </IconButton>
          <IconButton label={t("batch.move")} onClick={() => onBatchAction("move", selectedIds)}>
            <FolderInput size={15} />
          </IconButton>
          <IconButton label={t("batch.copy")} onClick={() => onBatchAction("copy", selectedIds)}>
            <Copy size={15} />
          </IconButton>
          <div className="h-4 w-px bg-line-strong" />
          <IconButton
            label={t("batch.delete")}
            onClick={() => onBatchAction("delete", selectedIds)}
            className="text-danger hover:bg-danger/15 hover:text-danger"
          >
            <Trash2 size={15} />
          </IconButton>
          <IconButton label={t("topbar.clearSelection")} onClick={clearSelection}>
            <X size={15} />
          </IconButton>
        </div>
      )}
    </div>
  );
}
