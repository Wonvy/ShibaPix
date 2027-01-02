import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowLeft, AudioLines, Check, Play, RotateCcw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, mediaUrl, subscribeEvents, type TrashItem, type TrashStatus } from "../lib/api";
import { useT } from "../lib/i18n";
import { formatDuration, formatSize, hasInsetTitlebar, hasWindowControls, WINDOW_CONTROLS_WIDTH } from "../lib/platform";
import { useUi } from "../lib/store";
import { MarqueeOverlay, useMarqueeSelect } from "./MarqueeOverlay";
import { SmartThumb } from "./MediaThumb";
import { SmartVideoPlayer } from "./SmartVideoPlayer";
import { toast } from "./Toast";
import { Button, cx, EmptyState, isPageShortcut, Modal, PageHeader, Select, Tip } from "./ui";

const GAP = 6;
const TILE = 150;
const CAPTION = 46;

export function TrashView({ onRefreshLibrary }: { onRefreshLibrary: () => void }) {
  const t = useT();
  const [status, setStatus] = useState<TrashStatus | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const [preview, setPreview] = useState<TrashItem | null>(null);
  const [confirming, setConfirming] = useState<"selected" | "all" | null>(null);
  const [busy, setBusy] = useState(false);
  const [width, setWidth] = useState(1000);
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastClicked = useRef(-1);

  const { marquee, onPointerDown: onMarqueeDown } = useMarqueeSelect({
    scrollRef,
    itemAttr: "data-trash-id",
    getSelected: () => [...selectedRef.current],
    onChangeSelection: (ids) => setSelected(new Set(ids)),
    shouldStart: (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return false;
      if (target.closest("[data-trash-id]")) return true;
      return !target.closest("button, a, select");
    },
  });

  const load = useCallback(async (look: boolean) => {
    try {
      const next = await api.listTrash(look);
      setStatus(next);
      const ids = new Set(next.items.map((i) => i.id));
      setSelected((s) => new Set([...s].filter((id) => ids.has(id))));
    } catch (err) {
      toast(String(err), "error");
    }
  }, []);

  // What the index knows shows at once; looking into the folders of a NAS may take a moment.
  useEffect(() => {
    void load(false).then(() => load(true));
    let unlisten: (() => void) | undefined;
    let alive = true;
    void subscribeEvents((ev) => {
      if (ev.type === "library_changed") void load(false);
    }).then((fn) => (alive ? (unlisten = fn) : fn()));
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [load]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => entry && setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const items = useMemo(() => status?.items ?? [], [status]);
  const cols = Math.max(2, Math.floor((width + GAP) / (TILE + GAP)));
  const cell = (width - GAP * (cols - 1)) / cols;
  const virtualizer = useVirtualizer({
    count: Math.ceil(items.length / cols),
    getScrollElement: () => scrollRef.current,
    estimateSize: () => cell + CAPTION,
    overscan: 4,
  });
  useEffect(() => virtualizer.measure(), [cell, virtualizer]);

  const act = async (call: () => Promise<{ succeeded: number; failed: string[] }>, done: "trash.restored" | "trash.purged") => {
    setBusy(true);
    try {
      const res = await call();
      if (res.succeeded > 0) toast(t(done, { n: res.succeeded }));
      if (res.failed[0]) toast(t("trash.failed", { n: res.failed.length, error: res.failed[0] }), "error");
      setSelected(new Set());
      setPreview(null);
      await load(false);
      onRefreshLibrary();
    } catch (err) {
      toast(String(err), "error");
    }
    setBusy(false);
    setConfirming(null);
  };
  const restore = (ids: string[]) => act(() => api.restoreTrash(ids), "trash.restored");

  const click = (index: number, shift: boolean) => {
    const item = items[index];
    if (!item) return;
    const next = new Set(selected);
    if (shift && lastClicked.current >= 0) {
      const [a, b] = [Math.min(lastClicked.current, index), Math.max(lastClicked.current, index)];
      for (const i of items.slice(a, b + 1)) next.add(i.id);
    } else if (!next.delete(item.id)) next.add(item.id);
    lastClicked.current = index;
    setSelected(next);
  };

  useEffect(() => {
    useUi.getState().setDarkOverlay(preview !== null);
    return () => useUi.getState().setDarkOverlay(false);
  }, [preview]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (confirming) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest?.("input:not([type=range]), textarea, select, [contenteditable]")) return;

      if (preview) {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const idx = items.findIndex((i) => i.id === preview.id);
        if (e.key === "ArrowRight" && items.length > 1 && idx >= 0) {
          setPreview(items[(idx + 1) % items.length] ?? null);
        } else if (e.key === "ArrowLeft" && items.length > 1 && idx >= 0) {
          setPreview(items[(idx - 1 + items.length) % items.length] ?? null);
        } else if (e.key === " " && !preview.is_video && preview.media_type !== "audio") {
          setPreview(null);
        } else if (e.key === "Escape") {
          setPreview(null);
        } else {
          return;
        }
        e.preventDefault();
        return;
      }

      if (!isPageShortcut(e)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") setSelected(new Set(items.map((i) => i.id)));
      else if (e.key === "Escape") setSelected(new Set());
      else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === " ") {
        const hovered = scrollRef.current?.querySelector<HTMLElement>("[data-trash-id]:hover")?.dataset.trashId;
        const keyboardControl = Boolean(
          target?.matches("button:focus-visible, a:focus-visible, [role=slider], input[type=range]"),
        );
        if (keyboardControl && !hovered) return;
        const selectedArr = [...selected];
        const targetId = hovered ?? selectedArr[selectedArr.length - 1] ?? items[0]?.id;
        const hit = targetId ? items.find((i) => i.id === targetId) : undefined;
        if (!hit) return;
        (document.activeElement as HTMLElement | null)?.blur();
        setPreview(hit);
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items, selected, confirming, preview]);

  const days = status?.days ?? 30;
  const left = (item: TrashItem) => Math.max(0, Math.ceil(days - (Date.now() / 1000 - item.trashed_at) / 86_400));
  const doomed = confirming === "selected" ? selected.size : items.length;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col px-6 pt-2">
      <PageHeader hint={days ? t("trash.hint", { n: days }) : t("trash.hintNever")}>
        <Select
          className="w-40"
          aria-label={t("trash.keep")}
          value={String(days)}
          onChange={async (e) => {
            await api.setSetting("trash_days", Number(e.target.value));
            await load(false);
          }}
        >
          {[7, 30, 90].map((n) => (
            <option key={n} value={n}>
              {t("trash.keepDays", { n })}
            </option>
          ))}
          <option value="0">{t("trash.keepForever")}</option>
        </Select>
        <Button disabled={items.length === 0} onClick={() => setConfirming("all")}>
          <Trash2 size={14} /> {t("trash.empty")}
        </Button>
      </PageHeader>

      <div className="mb-3 flex min-h-8 items-center gap-2 text-[12.5px] text-fg-3">
        <span className="tabular flex-1">
          {selected.size > 0
            ? t("trash.selected", { n: selected.size })
            : items.length > 0 &&
              t("trash.summary", { n: items.length, size: formatSize(items.reduce((sum, i) => sum + i.size_bytes, 0)) })}
        </span>
        {selected.size > 0 && (
          <>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
              {t("common.cancel")}
            </Button>
            <Button size="sm" variant="ghost" className="hover:text-danger" onClick={() => setConfirming("selected")}>
              <Trash2 size={13} /> {t("trash.purge")}
            </Button>
            <Button size="sm" variant="primary" busy={busy} onClick={() => void restore([...selected])}>
              <RotateCcw size={13} /> {t("trash.restore")}
            </Button>
          </>
        )}
      </div>

      <div
        ref={scrollRef}
        onPointerDown={onMarqueeDown}
        className="relative min-h-0 flex-1 overflow-y-auto pb-8"
      >
        <MarqueeOverlay box={marquee} />
        {status && items.length === 0 ? (
          <EmptyState icon={<Trash2 size={28} />} title={t("trash.none")} hint={t("trash.noneHint")} />
        ) : (
          <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((row) => (
              <div
                key={row.key}
                className="absolute inset-x-0 flex"
                style={{ gap: GAP, transform: `translateY(${row.start}px)` }}
              >
                {items.slice(row.index * cols, (row.index + 1) * cols).map((item, i) => {
                  const index = row.index * cols + i;
                  const checked = selected.has(item.id);
                  return (
                    <div key={item.id} data-trash-id={item.id} style={{ width: cell }}>
                      <button
                        type="button"
                        aria-pressed={checked}
                        aria-label={item.file_name}
                        title={`${item.storage_name} / ${item.original_path}`}
                        onClick={(e) => click(index, e.shiftKey)}
                        onDoubleClick={() => setPreview(item)}
                        className={cx(
                          "group relative block w-full overflow-hidden rounded-lg bg-hover",
                          checked && "ring-2 ring-accent",
                        )}
                        style={{ height: cell }}
                      >
                        <SmartThumb
                          id={item.id}
                          mediaType={item.media_type ?? (item.is_video ? "video" : "image")}
                          fileName={item.file_name}
                          size="sm"
                          dense={item.media_type === "audio"}
                          loading="lazy"
                        />
                        <span
                          className={cx(
                            "absolute left-2 top-2 flex size-5 items-center justify-center rounded-full text-white transition-opacity",
                            checked ? "bg-accent-strong" : "bg-black/40 opacity-0 group-hover:opacity-100",
                          )}
                        >
                          <Check size={12} strokeWidth={3} />
                        </span>
                        {item.is_video && (
                          <span className="tabular absolute bottom-1.5 right-1.5 flex items-center gap-1 rounded bg-black/55 px-1.5 py-0.5 text-[11px] text-white">
                            <Play size={9} fill="currentColor" /> {item.duration_ms ? formatDuration(item.duration_ms) : ""}
                          </span>
                        )}
                        {item.media_type === "audio" && (
                          <span className="tabular absolute bottom-1.5 right-1.5 flex items-center gap-1 rounded bg-hover px-1.5 py-0.5 text-[10.5px] text-fg-2">
                            <AudioLines size={10} className="text-accent" /> {item.duration_ms ? formatDuration(item.duration_ms) : "AUDIO"}
                          </span>
                        )}
                      </button>
                      <div className="mt-1 truncate text-[12px] text-fg-2">{item.file_name}</div>
                      {days > 0 && (
                        <div className="tabular truncate text-[11px] leading-tight text-fg-3">
                          {t("trash.daysLeft", { n: left(item) })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>

      {preview && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={preview.file_name}
          tabIndex={-1}
          ref={(el) => el?.focus()}
          onKeyDown={(e) => e.key === "Escape" && setPreview(null)}
          className="fixed inset-0 z-50 flex flex-col bg-black text-white outline-none"
        >
          <div
            data-tauri-drag-region
            className={cx(
              "flex h-12 shrink-0 items-center gap-3 px-4",
              hasInsetTitlebar && "pl-[76px]",
            )}
            style={{ paddingRight: hasWindowControls ? WINDOW_CONTROLS_WIDTH + 16 : 16 }}
          >
            <Tip
              label={t("lightbox.close")}
              shortcut={!preview.is_video && preview.media_type !== "audio" ? ["Esc", "Space"] : "Esc"}
            >
              <button
                type="button"
                aria-label={t("lightbox.close")}
                onClick={() => setPreview(null)}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-white/[0.08] px-2.5 text-[12.5px] font-medium text-white/90 transition-colors hover:bg-white/[0.16] hover:text-white active:bg-white/[0.22]"
              >
                <ArrowLeft size={15} />
                <span>{t("lightbox.back")}</span>
              </button>
            </Tip>
            <div className="h-4 w-px shrink-0 bg-white/15" aria-hidden />
            <div className="min-w-0 flex-1" data-tauri-drag-region>
              <div className="truncate text-[13px]" data-tauri-drag-region>{preview.file_name}</div>
              <div className="truncate text-[11.5px] text-white/60" data-tauri-drag-region>
                {preview.storage_name} / {preview.original_path}
              </div>
            </div>
            <Button variant="primary" busy={busy} onClick={() => void restore([preview.id])}>
              <RotateCcw size={14} /> {t("trash.restore")}
            </Button>
          </div>
          <div className="flex min-h-0 flex-1 items-center justify-center p-4">
            {preview.is_video ? (
              <SmartVideoPlayer
                id={preview.id}
                fileName={preview.file_name}
                durationMs={preview.duration_ms}
                videoClassName="max-h-[82vh] max-w-[90vw] rounded-lg bg-black"
              />
            ) : preview.media_type === "audio" ? (
              <div className="flex w-full max-w-md flex-col items-center gap-4 rounded-2xl border border-white/10 bg-white/[0.06] p-6 text-center">
                <div className="flex size-14 items-center justify-center rounded-2xl bg-accent/20 text-accent">
                  <AudioLines size={26} />
                </div>
                <div className="break-words text-[14px] font-medium text-white">{preview.file_name}</div>
                <audio
                  key={preview.id}
                  src={mediaUrl(preview.id)}
                  controls
                  autoPlay
                  onError={(e) => {
                    const el = e.currentTarget;
                    if (!el.dataset.converted) {
                      el.dataset.converted = "1";
                      el.src = mediaUrl(preview.id, true);
                    }
                  }}
                  className="w-full"
                />
              </div>
            ) : (
              <img src={mediaUrl(preview.id)} alt={preview.file_name} className="max-h-full max-w-full object-contain" />
            )}
          </div>
        </div>
      )}

      <Modal
        open={confirming !== null}
        onClose={() => setConfirming(null)}
        title={t("trash.purgeTitle", { n: doomed })}
        width="max-w-sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirming(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              busy={busy}
              onClick={() =>
                void act(() => (confirming === "all" ? api.emptyTrash() : api.purgeTrash([...selected])), "trash.purged")
              }
            >
              {t("trash.purge")}
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-fg-2">{t("trash.purgeBody")}</p>
      </Modal>
    </div>
  );
}
