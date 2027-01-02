import {
  ArrowLeft,
  FolderOpen,
  Heart,
  Link2,
  Link2Off,
  Maximize2,
  Sparkles,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { type GridItem, mediaUrl, thumbUrl } from "../lib/api";
import { useT } from "../lib/i18n";
import { formatSize, hasInsetTitlebar, hasWindowControls, WINDOW_CONTROLS_WIDTH } from "../lib/platform";
import { revealMediaWithFeedback } from "../lib/reveal";
import { useUi } from "../lib/store";
import { Button, cx, IconButton, isPageShortcut, StarRating, Tip } from "./ui";

interface CompareViewProps {
  items: GridItem[];
  onToggleFavorite: (ids: string[], fav: boolean) => void;
  onRate: (ids: string[], rating: number) => void;
  onDelete: (ids: string[]) => void;
}

interface Offset {
  x: number;
  y: number;
}

export function CompareView({
  items,
  onToggleFavorite,
  onRate,
  onDelete,
}: CompareViewProps) {
  const t = useT();
  const compareIds = useUi((s) => s.compareIds);
  const openCompareView = useUi((s) => s.openCompareView);
  const openLightbox = useUi((s) => s.openLightbox);
  const setDarkOverlay = useUi((s) => s.setDarkOverlay);

  const compared = useMemo(() => {
    if (!compareIds) return [];
    const byId = new Map(items.map((m) => [m.id, m]));
    return compareIds.map((id) => byId.get(id)).filter((m): m is GridItem => Boolean(m));
  }, [compareIds, items]);

  const [activeIdx, setActiveIdx] = useState(0);
  const [syncLocked, setSyncLocked] = useState(true);
  const [sharedZoom, setSharedZoom] = useState(1);
  const [sharedPan, setSharedPan] = useState<Offset>({ x: 0, y: 0 });
  const [perZoom, setPerZoom] = useState<Record<string, number>>({});
  const [perPan, setPerPan] = useState<Record<string, Offset>>({});
  const dragRef = useRef<{ id: string; startX: number; startY: number; basePan: Offset } | null>(null);

  useEffect(() => {
    setDarkOverlay(true);
    return () => setDarkOverlay(false);
  }, [setDarkOverlay]);

  useEffect(() => {
    if (compared.length < 2) {
      openCompareView(null);
      return;
    }
    if (activeIdx >= compared.length) {
      setActiveIdx(compared.length - 1);
    }
  }, [compared.length, activeIdx, openCompareView]);

  const resetView = () => {
    setSharedZoom(1);
    setSharedPan({ x: 0, y: 0 });
    setPerZoom({});
    setPerPan({});
  };

  const stepZoom = (delta: number, targetId?: string) => {
    if (syncLocked || !targetId) {
      setSharedZoom((z) => {
        const next = Math.max(1, Math.min(6, +(z + delta).toFixed(2)));
        if (next === 1) setSharedPan({ x: 0, y: 0 });
        return next;
      });
    } else {
      setPerZoom((prev) => {
        const cur = prev[targetId] ?? sharedZoom;
        const next = Math.max(1, Math.min(6, +(cur + delta).toFixed(2)));
        if (next === 1) {
          setPerPan((p) => ({ ...p, [targetId]: { x: 0, y: 0 } }));
        }
        return { ...prev, [targetId]: next };
      });
    }
  };

  const dropFromCompare = (id: string) => {
    if (!compareIds) return;
    const rest = compareIds.filter((x) => x !== id);
    if (rest.length < 2) openCompareView(null);
    else openCompareView(rest);
  };

  const keepBestAndTrashRest = () => {
    if (compared.length < 2) return;
    // Keep highest-rated / favorited item (tie-breaking by currently focused activeIdx)
    let winner = compared[activeIdx] ?? compared[0]!;
    const rank = (m: GridItem, idx: number) =>
      (m.is_favorite ? 100 : 0) + m.rating * 10 + (idx === activeIdx ? 1 : 0);
    let bestScore = rank(winner, activeIdx);
    compared.forEach((m, idx) => {
      const s = rank(m, idx);
      if (s > bestScore) {
        winner = m;
        bestScore = s;
      }
    });
    const losers = compared.filter((m) => m.id !== winner.id).map((m) => m.id);
    if (losers.length > 0) {
      onDelete(losers);
      openCompareView(null);
    }
  };

  useEffect(() => {
    if (compared.length < 2) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isPageShortcut(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      const active = compared[activeIdx] ?? compared[0]!;
      const k = e.key.toLowerCase();
      if (e.key === "Escape") {
        e.preventDefault();
        openCompareView(null);
      } else if (e.key === "ArrowRight" || e.key === "Tab") {
        e.preventDefault();
        setActiveIdx((i) => (i + 1) % compared.length);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        setActiveIdx((i) => (i - 1 + compared.length) % compared.length);
      } else if (k === "l") {
        setSyncLocked((v) => !v);
      } else if (k === "z") {
        if (sharedZoom > 1) resetView();
        else setSharedZoom(2.5);
      } else if (e.key === "+" || e.key === "=") {
        stepZoom(0.4, active.id);
      } else if (e.key === "-") {
        stepZoom(-0.4, active.id);
      } else if (k === "f") {
        onToggleFavorite([active.id], !active.is_favorite);
      } else if (/^[0-5]$/.test(e.key)) {
        onRate([active.id], Number(e.key));
      } else if (k === "o") {
        void revealMediaWithFeedback(active.id, t);
      } else if (e.key === "Backspace" || k === "x") {
        e.preventDefault();
        dropFromCompare(active.id);
      } else if (e.key === "Delete") {
        e.preventDefault();
        onDelete([active.id]);
        dropFromCompare(active.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compared, activeIdx, syncLocked, sharedZoom, onToggleFavorite, onRate, onDelete, t]);

  if (compared.length < 2) return null;

  const gridClass =
    compared.length === 2
      ? "grid-cols-1 md:grid-cols-2"
      : compared.length === 3
        ? "grid-cols-1 md:grid-cols-3"
        : "grid-cols-2 grid-rows-2";

  return (
    <div className="anim-fade fixed inset-0 z-[55] flex flex-col bg-[#0d0e11] text-white">
      {/* Top Toolbar */}
      <div
        data-tauri-drag-region
        className={cx(
          "flex h-12 shrink-0 items-center border-b border-white/[0.08]",
          hasInsetTitlebar && "pl-[76px]",
        )}
      >
        <div
          data-tauri-drag-region
          className="flex h-full min-w-0 flex-1 items-center gap-2.5 overflow-hidden px-4"
        >
        <Tip label={t("lightbox.close")} shortcut="Esc">
          <button
            type="button"
            onClick={() => openCompareView(null)}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-white/[0.08] px-2.5 text-[12.5px] font-medium text-white/90 transition hover:bg-white/[0.16] hover:text-white"
          >
            <ArrowLeft size={15} />
            <span>{t("lightbox.back")}</span>
          </button>
        </Tip>
        <div className="h-4 w-px bg-white/15" />
        <span className="text-[13.5px] font-semibold">
          {t("compare.title", { n: compared.length })}
        </span>
        <span className="hidden truncate text-[12px] text-white/50 lg:inline">
          {t("compare.hint")}
        </span>

        <div className="flex-1" data-tauri-drag-region />

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-pressed={syncLocked}
            title={`${t(syncLocked ? "compare.syncOn" : "compare.syncOff")} (L)`}
            onClick={() => setSyncLocked((v) => !v)}
            className={cx(
              "inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-medium transition",
              syncLocked
                ? "bg-accent text-white"
                : "bg-white/10 text-white/75 hover:bg-white/18 hover:text-white",
            )}
          >
            {syncLocked ? <Link2 size={13} /> : <Link2Off size={13} />}
            <span>{t(syncLocked ? "compare.syncOn" : "compare.syncOff")}</span>
          </button>

          <IconButton
            label={t("lightbox.zoomOut")}
            onClick={() => stepZoom(-0.4)}
            className="text-white/80 hover:bg-white/10 hover:text-white"
          >
            <ZoomOut size={15} />
          </IconButton>
          <button
            type="button"
            onClick={() => (sharedZoom > 1 ? resetView() : setSharedZoom(2.5))}
            className="tabular rounded-md px-2 py-1 text-[11.5px] font-medium text-white/80 transition hover:bg-white/10 hover:text-white"
            title="Z"
          >
            {Math.round(sharedZoom * 100)}%
          </button>
          <IconButton
            label={t("lightbox.zoomIn")}
            onClick={() => stepZoom(0.4)}
            className="text-white/80 hover:bg-white/10 hover:text-white"
          >
            <ZoomIn size={15} />
          </IconButton>
          <Button
            size="sm"
            variant="secondary"
            onClick={keepBestAndTrashRest}
            className="ml-1 bg-white/12 text-white hover:bg-white/20"
          >
            <Sparkles size={13} /> {t("compare.keepBest")}
          </Button>
        </div>
        </div>
        {hasWindowControls && (
          <div style={{ width: WINDOW_CONTROLS_WIDTH }} className="h-full shrink-0" aria-hidden />
        )}
      </div>

      {/* Synchronized Split Panes */}
      <div className={cx("grid min-h-0 flex-1 gap-1.5 p-2", gridClass)}>
        {compared.map((item, idx) => {
          const focused = idx === activeIdx;
          const z = syncLocked ? sharedZoom : (perZoom[item.id] ?? sharedZoom);
          const pan = syncLocked ? sharedPan : (perPan[item.id] ?? sharedPan);

          return (
            <div
              key={item.id}
              onClick={() => setActiveIdx(idx)}
              onWheel={(e) => {
                e.preventDefault();
                setActiveIdx(idx);
                stepZoom(e.deltaY < 0 ? 0.25 : -0.25, item.id);
              }}
              onPointerDown={(e) => {
                if ((e.target as HTMLElement).closest("button")) return;
                setActiveIdx(idx);
                if (z <= 1) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                dragRef.current = {
                  id: item.id,
                  startX: e.clientX,
                  startY: e.clientY,
                  basePan: pan,
                };
              }}
              onPointerMove={(e) => {
                const d = dragRef.current;
                if (!d || d.id !== item.id) return;
                const next = {
                  x: d.basePan.x + (e.clientX - d.startX),
                  y: d.basePan.y + (e.clientY - d.startY),
                };
                if (syncLocked) setSharedPan(next);
                else setPerPan((p) => ({ ...p, [item.id]: next }));
              }}
              onPointerUp={() => {
                dragRef.current = null;
              }}
              onPointerCancel={() => {
                dragRef.current = null;
              }}
              className={cx(
                "group relative flex min-h-0 flex-col overflow-hidden rounded-xl border bg-[#14161b] select-none transition-colors",
                focused ? "border-accent ring-1 ring-accent/60" : "border-white/10 hover:border-white/25",
              )}
            >
              {/* Pane Top Metadata Bar */}
              <div className="z-10 flex h-9 shrink-0 items-center justify-between gap-2 bg-black/50 px-3 text-[11.5px] backdrop-blur-xs">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span
                    className={cx(
                      "tabular inline-flex size-4 shrink-0 items-center justify-center rounded text-[10px] font-bold",
                      focused ? "bg-accent text-white" : "bg-white/15 text-white/75",
                    )}
                  >
                    {idx + 1}
                  </span>
                  <span className="truncate font-medium text-white/95">{item.file_name}</span>
                  <span className="shrink-0 rounded bg-white/12 px-1.5 py-px text-[10px] uppercase text-white/75">
                    {item.format}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1 text-white/60">
                  {item.width > 0 && (
                    <span className="tabular hidden sm:inline">
                      {item.width}×{item.height}
                    </span>
                  )}
                  <span className="tabular">{formatSize(item.size_bytes)}</span>
                  <button
                    type="button"
                    title={t("compare.removePane")}
                    onClick={(e) => {
                      e.stopPropagation();
                      dropFromCompare(item.id);
                    }}
                    className="ml-1 inline-flex size-6 items-center justify-center rounded-md text-white/60 transition hover:bg-white/15 hover:text-white"
                  >
                    <X size={13} />
                  </button>
                </div>
              </div>

              {/* Zoomable Image Stage */}
              <div
                className={cx(
                  "relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-2",
                  z > 1 ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
                )}
              >
                <img
                  src={mediaUrl(item.id)}
                  alt={item.file_name}
                  draggable={false}
                  style={{
                    transform: `translate(${pan.x}px, ${pan.y}px) scale(${z})`,
                    transition: dragRef.current ? "none" : "transform 90ms ease-out",
                    background: `url("${thumbUrl(item.id, "md")}") center / contain no-repeat`,
                  }}
                  className="max-h-full max-w-full object-contain"
                />
              </div>

              {/* Pane Bottom Culling Dock */}
              <div className="z-10 flex h-10 shrink-0 items-center justify-between gap-2 bg-black/55 px-3 backdrop-blur-xs">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    title={item.is_favorite ? t("batch.unfavorite") : t("batch.favorite")}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleFavorite([item.id], !item.is_favorite);
                    }}
                    className={cx(
                      "inline-flex size-7 items-center justify-center rounded-lg transition hover:bg-white/12",
                      item.is_favorite ? "text-accent" : "text-white/70 hover:text-white",
                    )}
                  >
                    <Heart size={15} fill={item.is_favorite ? "currentColor" : "none"} />
                  </button>
                  <StarRating
                    className="text-white"
                    value={item.rating}
                    onChange={(n) => onRate([item.id], n)}
                    labels={(n) => t("rating.set", { n })}
                  />
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    title={t("lightbox.fit")}
                    onClick={(e) => {
                      e.stopPropagation();
                      openCompareView(null);
                      openLightbox(item.id);
                    }}
                    className="inline-flex size-7 items-center justify-center rounded-lg text-white/70 transition hover:bg-white/12 hover:text-white"
                  >
                    <Maximize2 size={14} />
                  </button>
                  <button
                    type="button"
                    title={t("batch.reveal")}
                    onClick={(e) => {
                      e.stopPropagation();
                      void revealMediaWithFeedback(item.id, t);
                    }}
                    className="inline-flex size-7 items-center justify-center rounded-lg text-white/70 transition hover:bg-white/12 hover:text-white"
                  >
                    <FolderOpen size={14} />
                  </button>
                  <button
                    type="button"
                    title={t("batch.delete")}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDelete([item.id]);
                      dropFromCompare(item.id);
                    }}
                    className="inline-flex size-7 items-center justify-center rounded-lg text-white/70 transition hover:bg-danger/25 hover:text-danger"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
