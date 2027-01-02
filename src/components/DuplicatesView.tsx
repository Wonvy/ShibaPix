import { AudioLines, Check, ChevronLeft, ChevronRight, CopyCheck, FolderOpen, Maximize2, ScanSearch, Sparkles, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type DuplicateGroup, mediaUrl } from "../lib/api";
import { useT } from "../lib/i18n";
import { formatDuration, formatSize } from "../lib/platform";
import { revealMediaWithFeedback } from "../lib/reveal";
import { beginPointerFileDrag } from "../lib/useNativeDrag";
import { useUi } from "../lib/store";
import { SmartThumb } from "./MediaThumb";
import { SmartVideoPlayer } from "./SmartVideoPlayer";
import { toast } from "./Toast";
import { Badge, Button, ContextItem, ContextMenu, ContextSeparator, cx, EmptyState, IconButton, isPageShortcut, Modal, PageHeader, Select } from "./ui";

interface DuplicatesViewProps {
  onRefreshLibrary: () => void;
}

export function DuplicatesView({ onRefreshLibrary }: DuplicatesViewProps) {
  const t = useT();
  const rootRef = useRef<HTMLDivElement>(null);
  const suppressCardClickRef = useRef(false);
  const [groups, setGroups] = useState<DuplicateGroup[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scannedOnce, setScannedOnce] = useState(false);
  const [maxHamming, setMaxHamming] = useState(6);
  const [selected, setSelected] = useState<string[]>([]);
  const [preview, setPreview] = useState<DuplicateGroup["items"][number] | null>(null);

  const allItems = useMemo(() => groups.flatMap((g) => g.items), [groups]);

  const stepPreview = useCallback(
    (delta: number) => {
      if (!preview || allItems.length < 2) return;
      const cur = allItems.findIndex((i) => i.id === preview.id);
      if (cur < 0) return;
      const next = allItems[(cur + delta + allItems.length) % allItems.length];
      if (next) setPreview(next);
    },
    [preview, allItems],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest?.("input:not([type=range]), textarea, select, [contenteditable]")) return;

      if (preview) {
        if (e.key === "ArrowRight" && allItems.length > 1) {
          e.preventDefault();
          stepPreview(1);
        } else if (e.key === "ArrowLeft" && allItems.length > 1) {
          e.preventDefault();
          stepPreview(-1);
        } else if (e.key === " " && preview.media_type === "image") {
          e.preventDefault();
          setPreview(null);
        } else if (e.key.toLowerCase() === "o") {
          e.preventDefault();
          void revealMediaWithFeedback(preview.id, t);
        }
        return;
      }

      const ui = useUi.getState();
      if (ui.lightboxMediaId || ui.slideshow || ui.studio || ui.editing || !isPageShortcut(e)) return;
      if (e.key !== " ") return;
      const hovered = rootRef.current?.querySelector<HTMLElement>("[data-dup-id]:hover")?.dataset.dupId;
      const keyboardControl = Boolean(
        target?.matches("button:focus-visible, a:focus-visible, [role=slider], input[type=range]"),
      );
      if (keyboardControl && !hovered) return;
      const targetId = hovered ?? selected[selected.length - 1] ?? allItems[0]?.id;
      const hit = targetId ? allItems.find((i) => i.id === targetId) : undefined;
      if (!hit) return;
      e.preventDefault();
      (document.activeElement as HTMLElement | null)?.blur();
      setPreview(hit);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [preview, allItems, selected, stepPreview, t]);

  const scanSeqRef = useRef(0);

  const runScan = useCallback(async (hamming: number) => {
    const seq = ++scanSeqRef.current;
    setScanning(true);
    setSelected([]);
    try {
      const res = await api.scanDuplicates(hamming);
      if (scanSeqRef.current !== seq) return;
      setGroups(res);
      setScannedOnce(true);
    } catch (err) {
      if (scanSeqRef.current === seq) toast(String(err), "error");
    } finally {
      if (scanSeqRef.current === seq) setScanning(false);
    }
  }, []);

  // Duplicate hashes & dHash are pre-computed during initial scan, so results load straight from
  // SQLite without re-scanning the disk when opening this view or changing sensitivity.
  useEffect(() => {
    void runScan(maxHamming);
  }, [maxHamming, runScan]);

  const keepBestAll = () => {
    const rest: string[] = [];
    for (const g of groups) {
      // Backend sorts best quality/largest first
      for (const item of g.items.slice(1)) {
        rest.push(item.id);
      }
    }
    setSelected(rest);
  };

  const deleteSelected = async () => {
    if (selected.length === 0) return;
    try {
      const res = await api.batchDelete(selected, "trash");
      toast(t("delete.doneTrash", { n: res.succeeded }));
      setSelected([]);
      onRefreshLibrary();
      await runScan(maxHamming);
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const totalReclaimable = groups.reduce((acc, g) => acc + g.reclaimable_bytes, 0);

  return (
    <div ref={rootRef} className="min-h-0 flex-1 overflow-y-auto px-6 pb-10 pt-2">
      <PageHeader hint={t("dup.subtitle")}>
        <Select
          className="w-40"
          value={String(maxHamming)}
          onChange={(e) => setMaxHamming(Number(e.target.value))}
        >
          <option value="0">Exact Only (SHA-256)</option>
          <option value="4">Strict (94%+)</option>
          <option value="6">Balanced (90%+)</option>
          <option value="10">Loose (84%+)</option>
        </Select>
        <Button variant="primary" busy={scanning} onClick={() => void runScan(maxHamming)}>
          <ScanSearch size={14} /> {t("dup.scan")}
        </Button>
      </PageHeader>

      {groups.length > 0 && (
        <div className="mb-6 flex min-h-8 flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Badge>{groups.length} groups</Badge>
            <span className="tabular text-[13px] font-medium text-fg">
              {t("dup.reclaimable", { size: formatSize(totalReclaimable) })}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={keepBestAll}>
              <Sparkles size={13} /> {t("dup.keepBest")}
            </Button>
            {selected.length > 0 && (
              <Button variant="danger" size="sm" onClick={() => void deleteSelected()}>
                <Trash2 size={13} /> {t("dup.deleteSelected", { n: selected.length })}
              </Button>
            )}
          </div>
        </div>
      )}

      {groups.length === 0 ? (
        <EmptyState
          icon={<CopyCheck size={36} strokeWidth={1.25} />}
          hint={scannedOnce ? t("dup.empty") : undefined}
        />
      ) : (
        <div className="space-y-8">
          {groups.map((g) => (
            <div key={g.group_key}>
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Badge tone={g.match_type === "exact" ? "accent" : "neutral"}>
                    {g.match_type === "exact"
                      ? t("dup.exact")
                      : t("dup.similar", { percent: Math.round(g.similarity * 100) })}
                  </Badge>
                  <span className="tabular text-[12px] text-fg-3">
                    {t("dup.reclaimable", { size: formatSize(g.reclaimable_bytes) })}
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {g.items.map((item, idx) => {
                  const checked = selected.includes(item.id);
                  return (
                    <ContextMenu
                      key={item.id}
                      items={
                        <>
                          <ContextItem onSelect={() => setPreview(item)}>
                            <Maximize2 size={14} /> {t("keys.open")}
                          </ContextItem>
                          <ContextItem onSelect={() => void revealMediaWithFeedback(item.id, t)}>
                            <FolderOpen size={14} /> {t("batch.reveal")}
                          </ContextItem>
                          <ContextSeparator />
                          <ContextItem
                            onSelect={() =>
                              setSelected((prev) =>
                                prev.includes(item.id)
                                  ? prev.filter((x) => x !== item.id)
                                  : [...prev, item.id],
                              )
                            }
                          >
                            <Check size={14} /> {checked ? t("topbar.clearSelection") : t("timeline.quickSelect")}
                          </ContextItem>
                        </>
                      }
                    >
                    <div
                      data-dup-id={item.id}
                      draggable={false}
                      onPointerDown={(e) => {
                        if ((e.target as HTMLElement).closest("button")) return;
                        beginPointerFileDrag(e, () => [item.id], {
                          t,
                          suppressClickRef: suppressCardClickRef,
                        });
                      }}
                      onClick={() => {
                        if (suppressCardClickRef.current) {
                          suppressCardClickRef.current = false;
                          return;
                        }
                        setSelected((prev) =>
                          prev.includes(item.id)
                            ? prev.filter((x) => x !== item.id)
                            : [...prev, item.id],
                        );
                      }}
                      onDoubleClick={() => setPreview(item)}
                      className={cx(
                        "group cursor-pointer overflow-hidden rounded-xl transition",
                        checked ? "bg-panel ring-2 ring-accent" : "bg-panel hover:bg-active",
                      )}
                    >
                      <div className="relative aspect-[4/3] bg-hover">
                        <SmartThumb
                          id={item.id}
                          mediaType={item.media_type}
                          fileName={item.file_name}
                          format={item.format}
                          size="sm"
                        />
                        {idx === 0 && (
                          <span className="absolute left-2 top-2 rounded bg-black/55 px-1.5 py-0.5 text-[10.5px] font-medium text-white">
                            {t("dup.bestBadge")}
                          </span>
                        )}
                        <button
                          type="button"
                          aria-label={t("keys.open")}
                          onClick={(e) => {
                            e.stopPropagation();
                            setPreview(item);
                          }}
                          className="absolute bottom-2 right-2 flex size-6 items-center justify-center rounded-md bg-black/55 text-white opacity-0 transition focus-visible:opacity-100 group-hover:opacity-100"
                        >
                          <Maximize2 size={12} />
                        </button>
                        <span
                          className={cx(
                            "absolute right-2 top-2 flex size-5 items-center justify-center rounded-full border",
                            checked
                              ? "border-accent bg-accent text-white"
                              : "border-white/80 bg-black/35 text-transparent",
                          )}
                        >
                          <Check size={11} strokeWidth={3} />
                        </span>
                      </div>
                      <div className="p-2.5 text-[12px]">
                        <div className="truncate font-medium text-fg">{item.file_name}</div>
                        <div className="tabular mt-0.5 text-[11px] text-fg-3">
                          {item.width > 0 && item.height > 0
                            ? `${item.width}×${item.height}`
                            : item.duration_ms
                              ? formatDuration(item.duration_ms)
                              : item.format.toUpperCase()}
                          {" · "}
                          {formatSize(item.size_bytes)}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[10.5px] text-fg-4">
                          {item.rel_path}
                        </div>
                      </div>
                    </div>
                    </ContextMenu>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal
        open={Boolean(preview)}
        onClose={() => setPreview(null)}
        title={
          preview
            ? `${preview.file_name}${preview.width > 0 && preview.height > 0 ? ` · ${preview.width}×${preview.height}` : preview.duration_ms ? ` · ${formatDuration(preview.duration_ms)}` : ""} · ${formatSize(preview.size_bytes)}`
            : ""
        }
        width="max-w-4xl"
      >
        {preview && (
          <div className="space-y-2.5">
            <div className="relative flex items-center justify-center">
              {allItems.length > 1 && (
                <IconButton
                  label={t("slideshow.previous")}
                  onClick={() => stepPreview(-1)}
                  className="absolute left-0 z-10 bg-surface/85 shadow-sm"
                >
                  <ChevronLeft size={18} />
                </IconButton>
              )}
              <div className="mx-9 flex w-full justify-center">
                {preview.media_type === "video" ? (
                  <SmartVideoPlayer
                    id={preview.id}
                    fileName={preview.file_name}
                    format={preview.format}
                    durationMs={preview.duration_ms}
                    autoPlay={false}
                    videoClassName="max-h-[68vh] max-w-full rounded-lg bg-black"
                  />
                ) : preview.media_type === "audio" ? (
                  <div className="flex w-full max-w-md flex-col items-center gap-4 rounded-xl bg-hover p-6 text-center">
                    <div className="flex size-14 items-center justify-center rounded-2xl bg-accent-soft text-accent">
                      <AudioLines size={26} />
                    </div>
                    <div className="break-words text-[13.5px] font-medium text-fg">{preview.file_name}</div>
                    <audio
                      key={preview.id}
                      src={mediaUrl(preview.id)}
                      controls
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
                  <img
                    src={mediaUrl(preview.id)}
                    alt={preview.file_name}
                    className="max-h-[68vh] max-w-full rounded-lg object-contain"
                  />
                )}
              </div>
              {allItems.length > 1 && (
                <IconButton
                  label={t("slideshow.next")}
                  onClick={() => stepPreview(1)}
                  className="absolute right-0 z-10 bg-surface/85 shadow-sm"
                >
                  <ChevronRight size={18} />
                </IconButton>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="min-w-0 flex-1 truncate font-mono text-[11px] text-fg-3">{preview.rel_path}</div>
              <Button size="sm" variant="secondary" onClick={() => void revealMediaWithFeedback(preview.id, t)}>
                <FolderOpen size={13} /> {t("batch.reveal")}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
