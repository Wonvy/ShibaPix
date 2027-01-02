import * as Popover from "@radix-ui/react-popover";
import {
  CalendarDays,
  Check,
  CheckSquare,
  ChevronDown,
  Columns3,
  Crop,
  FolderPlus,
  Grid2x2,
  Import,
  Info,
  Layers,
  LayoutGrid,
  Maximize2,
  Play,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { memo } from "react";
import type { CategoryCounts } from "../lib/api";
import { useT } from "../lib/i18n";
import { hasWindowControls, WINDOW_CONTROLS_WIDTH } from "../lib/platform";
import {
  type GridAspect,
  type GridFit,
  type GridMode,
  MAX_GRID_SIZE,
  type MediaSort,
  MIN_GRID_SIZE,
  stepGridSize,
  useActivityStore,
  useUi,
} from "../lib/store";
import { ColorFilterPopover } from "./ColorSwatches";
import { FilterPanel } from "./FilterPanel";
import { toast } from "./Toast";
import { cx, IconButton, Menu, MenuItem, Slider, Spinner, Switch } from "./ui";

const GRID_ASPECTS: GridAspect[] = ["1:1", "4:3", "3:2", "3:4", "16:9"];

interface TopBarProps {
  title: string;
  count?: number;
  showGalleryControls: boolean;
  categoryCounts: CategoryCounts;
  canPlay: boolean;
  semanticReady?: boolean;
  semanticSearching?: boolean;
  onPlay: () => void;
  onRescan: () => void;
  onQuickAddFolder: () => void;
  onImport: () => void;
}

export const TopBar = memo(function TopBar({
  title,
  count,
  showGalleryControls,
  categoryCounts,
  canPlay,
  semanticReady = false,
  semanticSearching = false,
  onPlay,
  onRescan,
  onQuickAddFolder,
  onImport,
}: TopBarProps) {
  const t = useT();
  const scan = useActivityStore((s) => s.scan);
  const thumbs = useActivityStore((s) => s.thumbs);
  const faceScan = useActivityStore((s) => s.faceScan);
  const petScan = useActivityStore((s) => s.petScan);
  const semanticScan = useActivityStore((s) => s.semanticScan);
  const audioBatch = useActivityStore((s) => s.audioBatch);
  const scanning = scan !== null;
  const activeAi = [
    faceScan.active && faceScan.total > 0 ? { processed: faceScan.processed, total: faceScan.total } : null,
    petScan && petScan.total > 0 ? { processed: petScan.processed, total: petScan.total } : null,
    semanticScan && semanticScan.total > 0 ? { processed: semanticScan.processed, total: semanticScan.total } : null,
  ].filter((x): x is { processed: number; total: number } => x !== null);
  const unifiedAi = activeAi.length >= 2
    ? activeAi.reduce((a, b) => (b.total > a.total ? b : a))
    : null;
  const activity = scan
    ? scan.phase === "list"
      ? t("scan.listing", { n: scan.scanned })
      : t("scan.metadata", { n: scan.scanned, total: scan.total })
    : thumbs && thumbs.total > 0
      ? t("scan.thumbs", { n: thumbs.processed, total: thumbs.total })
      : unifiedAi
        ? t("scan.unified", { n: unifiedAi.processed, total: unifiedAi.total })
        : faceScan.active && faceScan.total > 0
          ? t("scan.faces", { n: faceScan.processed, total: faceScan.total })
          : petScan && petScan.total > 0
            ? t("scan.pets", { n: petScan.processed, total: petScan.total })
            : semanticScan && semanticScan.total > 0
              ? t("scan.semantic", { n: semanticScan.processed, total: semanticScan.total })
              : audioBatch && audioBatch.total > 0
                ? t("audio.batchProgress", { done: audioBatch.processed, total: audioBatch.total })
                : null;

  const activeView = useUi((s) => s.activeView);
  const isAudioView = activeView === "audio";
  const searchQuery = useUi((s) => s.searchQuery);
  const setSearchQuery = useUi((s) => s.setSearchQuery);
  const mediaTypeFilter = useUi((s) => s.mediaTypeFilter);
  const setMediaTypeFilter = useUi((s) => s.setMediaTypeFilter);
  const formatFilter = useUi((s) => s.formatFilter);
  const setFormatFilter = useUi((s) => s.setFormatFilter);
  const sort = useUi((s) => s.sort);
  const setSort = useUi((s) => s.setSort);
  const gridMode = useUi((s) => s.gridMode);
  const setGridMode = useUi((s) => s.setGridMode);
  const gridFit = useUi((s) => s.gridFit);
  const setGridFit = useUi((s) => s.setGridFit);
  const gridAspect = useUi((s) => s.gridAspect);
  const setGridAspect = useUi((s) => s.setGridAspect);
  const gridSize = useUi((s) => s.gridSize);
  const setGridSize = useUi((s) => s.setGridSize);
  const groupOverride = useUi((s) => s.groupOverride);
  const setGroupOverride = useUi((s) => s.setGroupOverride);
  const categoryFilter = useUi((s) => s.categoryFilter);
  const moreFilters = useUi((s) => s.moreFilters);
  const setMoreFilters = useUi((s) => s.setMoreFilters);
  const quickSelect = useUi((s) => s.quickSelect);
  const setQuickSelect = useUi((s) => s.setQuickSelect);
  const stackSimilar = useUi((s) => s.stackSimilar);
  const setStackSimilar = useUi((s) => s.setStackSimilar);
  const semanticSearchMode = useUi((s) => s.semanticSearchMode);
  const setSemanticSearchMode = useUi((s) => s.setSemanticSearchMode);
  const openSettings = useUi((s) => s.openSettings);
  const isFlat = groupOverride === "flat" || (groupOverride === "auto" && categoryFilter !== "all");
  const inspectorOpen = useUi((s) => s.inspectorOpen);
  const setInspectorOpen = useUi((s) => s.setInspectorOpen);

  const mediaPills = [
    {
      id: "all",
      label: t("topbar.all"),
      active: mediaTypeFilter === "all" && formatFilter === "all",
      onClick: () => {
        setMediaTypeFilter("all");
        setFormatFilter("all");
      },
    },
    {
      id: "image",
      label: t("topbar.photos"),
      active: mediaTypeFilter === "image" && formatFilter === "all",
      onClick: () => {
        setMediaTypeFilter("image");
        setFormatFilter("all");
      },
    },
    {
      id: "video",
      label: t("topbar.videos"),
      active: mediaTypeFilter === "video" && formatFilter === "all",
      onClick: () => {
        setMediaTypeFilter("video");
        setFormatFilter("all");
      },
    },
    {
      id: "heic",
      label: t("topbar.heic"),
      active: formatFilter === "heic",
      onClick: () => {
        setMediaTypeFilter("image");
        setFormatFilter("heic");
      },
    },
    {
      id: "raw",
      label: t("topbar.raw"),
      active: formatFilter === "raw",
      onClick: () => {
        setMediaTypeFilter("image");
        setFormatFilter("raw");
      },
    },
  ] as const;

  const activeMediaPill = mediaPills.find((p) => p.active) ?? mediaPills[0];
  const hasMediaSubFilter = activeMediaPill.id !== "all";

  return (
    <header
      data-tauri-drag-region
      className="flex h-12 shrink-0 items-center border-b border-line/45 bg-bg"
    >
      {/* Container-queried toolbar area strictly bounded to the left of WindowControls */}
      <div
        data-tauri-drag-region
        className="@container flex h-full min-w-0 flex-1 items-center gap-2 overflow-hidden pl-6 pr-3"
      >
        {/* Title + count */}
        <div className="flex min-w-0 shrink-0 items-baseline gap-2" data-tauri-drag-region>
          <h1 className="max-w-[150px] truncate text-[15px] font-semibold tracking-tight text-fg @[960px]:max-w-[200px]">
            {title}
          </h1>
          {typeof count === "number" && (
            <span className="tabular text-[12px] text-fg-3">{count}</span>
          )}
        </div>

        {/* Gallery search & filter controls */}
        {showGalleryControls && (
          <>
            <div className="relative ml-1 flex min-w-[112px] max-w-[244px] flex-1 items-center gap-1">
              <div className="relative min-w-0 flex-1">
                {semanticSearching ? (
                  <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-accent">
                    <Spinner size={13} />
                  </span>
                ) : (
                  <Search
                    size={14}
                    className={cx(
                      "pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2",
                      semanticSearchMode ? "text-accent" : "text-fg-3",
                    )}
                  />
                )}
                <input
                  id="library-search"
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={
                    isAudioView
                      ? t("audio.searchPlaceholder")
                      : semanticSearchMode
                        ? t("semantic.searchPlaceholder")
                        : t("topbar.searchPlaceholder")
                  }
                  className={cx(
                    "h-8 w-full rounded-lg border bg-hover pl-8 pr-7 text-[12.5px] text-fg placeholder:text-fg-3 outline-none transition-colors focus:border-accent focus:bg-bg",
                    !isAudioView && semanticSearchMode ? "border-accent/55 bg-accent-soft/20" : "border-transparent",
                  )}
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-fg-3 hover:text-fg"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
              {!isAudioView && (
                <IconButton
                  label={t("semantic.toggle")}
                  active={semanticSearchMode}
                  onClick={() => {
                    if (!semanticSearchMode && !semanticReady) {
                      toast(t("semantic.needModels"));
                      openSettings(true, "faces");
                      return;
                    }
                    setSemanticSearchMode(!semanticSearchMode);
                  }}
                >
                  <Sparkles size={14} />
                </IconButton>
              )}
            </div>

            {!isAudioView && (
              <>
            {/* Inline segmented media-type pills when toolbar has >= 980px */}
            <div className="hidden shrink-0 items-center gap-0.5 rounded-lg bg-hover/60 p-0.5 @[980px]:flex">
              {mediaPills.map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  onClick={pill.onClick}
                  className={cx(
                    "h-7 whitespace-nowrap rounded-md px-2 text-[12px] font-medium transition-colors",
                    pill.active
                      ? "bg-active text-fg shadow-xs"
                      : "text-fg-3 hover:text-fg",
                  )}
                >
                  {pill.label}
                </button>
              ))}
            </div>

            {/* Compact media-type dropdown when toolbar < 980px so nothing overflows */}
            <div className="shrink-0 @[980px]:hidden">
              <Menu
                align="start"
                trigger={
                  <button
                    type="button"
                    className={cx(
                      "inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-[12px] font-medium transition-colors",
                      hasMediaSubFilter
                        ? "bg-accent-soft text-accent"
                        : "bg-hover/70 text-fg-2 hover:bg-hover hover:text-fg",
                    )}
                  >
                    <span>{activeMediaPill.label}</span>
                    <ChevronDown size={12} className="opacity-70" />
                  </button>
                }
              >
                {mediaPills.map((pill) => (
                  <MenuItem key={pill.id} onSelect={pill.onClick}>
                    <span className={cx("size-1.5 rounded-full", pill.active ? "bg-accent" : "bg-transparent")} />
                    {pill.label}
                  </MenuItem>
                ))}
              </Menu>
            </div>

            <div className="flex shrink-0 items-center gap-0.5">
              <ColorFilterPopover
                value={moreFilters.color}
                onChange={(color) => setMoreFilters({ color })}
              />
              <FilterPanel categoryCounts={categoryCounts} />
            </div>
              </>
            )}
          </>
        )}

        <div className="min-w-1 flex-1" data-tauri-drag-region />

        {/* Right tools cluster — strictly shrink-0 and container-responsive */}
        <div className="flex shrink-0 items-center gap-0.5">
          {activity && (
            <>
              <span
                title={activity}
                role="status"
                className="tabular mr-1.5 hidden max-w-[180px] items-center gap-1.5 rounded-full border border-line/70 bg-hover/65 px-2.5 py-1 text-[11px] text-fg-2 @[860px]:inline-flex"
              >
                <Spinner size={11} />
                <span className="truncate">{activity}</span>
              </span>
              <span
                title={activity}
                role="status"
                className="mr-1 inline-flex size-7 items-center justify-center rounded-full border border-line/70 bg-hover/65 text-accent @[860px]:hidden"
              >
                <Spinner size={12} />
              </span>
            </>
          )}

          {showGalleryControls && (
            <>
              {!isAudioView && (
                <>
              <IconButton
                label={t(quickSelect ? "timeline.exitQuickSelect" : "timeline.quickSelect")}
                active={quickSelect}
                onClick={() => setQuickSelect(!quickSelect)}
              >
                <CheckSquare size={15} />
              </IconButton>

              <span className="hidden @[620px]:inline-flex">
                <IconButton label={t("slideshow.start")} shortcut="P" onClick={onPlay} disabled={!canPlay}>
                  <Play size={15} />
                </IconButton>
              </span>

              <div
                className="mx-1.5 hidden w-20 items-center @[1140px]:flex"
                title={`${t("topbar.tileSize")}: ${gridSize}px`}
                onWheel={(e) => {
                  e.preventDefault();
                  setGridSize(stepGridSize(gridSize, e.deltaY < 0 ? 1 : -1));
                }}
              >
                <Slider
                  value={gridSize}
                  min={MIN_GRID_SIZE}
                  max={MAX_GRID_SIZE}
                  step={4}
                  onChange={setGridSize}
                  label={t("topbar.tileSize")}
                />
              </div>

              <Popover.Root>
                <Popover.Trigger asChild>
                  <IconButton
                    label={t("topbar.viewOptions")}
                    active={gridMode !== "justified" || gridFit !== "cover"}
                  >
                    {gridMode === "masonry" ? (
                      <Columns3 size={15} />
                    ) : gridMode === "square" ? (
                      <Grid2x2 size={15} />
                    ) : (
                      <LayoutGrid size={15} />
                    )}
                  </IconButton>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content
                    align="end"
                    sideOffset={6}
                    collisionPadding={12}
                    aria-label={t("topbar.viewOptions")}
                    className="anim-pop z-[65] w-[268px] space-y-3 rounded-xl bg-surface p-3.5 text-[12.5px] text-fg shadow-pop outline-none"
                  >
                    <div>
                      <div className="mb-1.5 text-[11px] font-medium text-fg-3">{t("topbar.layoutMode")}</div>
                      <div className="space-y-1">
                        {(
                          [
                            ["justified", t("topbar.gridJustified"), t("topbar.gridJustifiedHint"), LayoutGrid],
                            ["masonry", t("topbar.gridMasonry"), t("topbar.gridMasonryHint"), Columns3],
                            ["square", t("topbar.gridSquare"), t("topbar.gridSquareHint"), Grid2x2],
                          ] as [GridMode, string, string, typeof LayoutGrid][]
                        ).map(([mode, label, hint, Icon]) => {
                          const active = gridMode === mode;
                          return (
                            <button
                              key={mode}
                              type="button"
                              aria-pressed={active}
                              onClick={() => setGridMode(mode)}
                              className={cx(
                                "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors",
                                active ? "bg-active text-fg" : "text-fg-2 hover:bg-hover hover:text-fg",
                              )}
                            >
                              <Icon size={15} className={cx("shrink-0", active ? "text-accent" : "text-fg-3")} />
                              <div className="min-w-0 flex-1">
                                <div className="text-[12.5px] font-medium leading-tight">{label}</div>
                                <div className="mt-0.5 truncate text-[11px] text-fg-3">{hint}</div>
                              </div>
                              {active && <Check size={13} className="shrink-0 text-accent" />}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="border-t border-line pt-2.5">
                      <div className="mb-1.5 text-[11px] font-medium text-fg-3">{t("topbar.imageFit")}</div>
                      <div className="grid grid-cols-2 gap-1">
                        {(
                          [
                            ["cover", t("topbar.fitCover"), Crop],
                            ["contain", t("topbar.fitContain"), Maximize2],
                          ] as [GridFit, string, typeof Crop][]
                        ).map(([fit, label, Icon]) => {
                          const active = gridFit === fit;
                          return (
                            <button
                              key={fit}
                              type="button"
                              aria-pressed={active}
                              onClick={() => setGridFit(fit)}
                              className={cx(
                                "flex h-8 items-center justify-center gap-1.5 rounded-lg px-2 text-[12px] font-medium transition-colors",
                                active ? "bg-active text-fg" : "text-fg-2 hover:bg-hover hover:text-fg",
                              )}
                            >
                              <Icon size={13} className={active ? "text-accent" : "text-fg-3"} />
                              {label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {gridMode === "square" && (
                      <div className="border-t border-line pt-2.5">
                        <div className="mb-1.5 text-[11px] font-medium text-fg-3">{t("topbar.cardAspect")}</div>
                        <div className="grid grid-cols-5 gap-1">
                          {GRID_ASPECTS.map((ratio) => {
                            const active = gridAspect === ratio;
                            return (
                              <button
                                key={ratio}
                                type="button"
                                aria-pressed={active}
                                onClick={() => setGridAspect(ratio)}
                                className={cx(
                                  "tabular h-7 rounded-md text-[11.5px] font-medium transition-colors",
                                  active ? "bg-active text-accent" : "text-fg-2 hover:bg-hover hover:text-fg",
                                )}
                              >
                                {ratio}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <div className="border-t border-line pt-2.5">
                      <div className="mb-1.5 text-[11px] font-medium text-fg-3">{t("topbar.grouping")}</div>
                      <div className="grid grid-cols-2 gap-1">
                        <button
                          type="button"
                          aria-pressed={!isFlat}
                          onClick={() => setGroupOverride("day")}
                          className={cx(
                            "flex h-8 items-center justify-center gap-1.5 rounded-lg px-2 text-[12px] font-medium transition-colors",
                            !isFlat ? "bg-active text-fg" : "text-fg-2 hover:bg-hover hover:text-fg",
                          )}
                        >
                          <CalendarDays size={13} className={!isFlat ? "text-accent" : "text-fg-3"} />
                          {t("timeline.groupByDate")}
                        </button>
                        <button
                          type="button"
                          aria-pressed={isFlat}
                          onClick={() => setGroupOverride("flat")}
                          className={cx(
                            "flex h-8 items-center justify-center gap-1.5 rounded-lg px-2 text-[12px] font-medium transition-colors",
                            isFlat ? "bg-active text-fg" : "text-fg-2 hover:bg-hover hover:text-fg",
                          )}
                        >
                          <LayoutGrid size={13} className={isFlat ? "text-accent" : "text-fg-3"} />
                          {t("timeline.flatView")}
                        </button>
                      </div>
                    </div>

                    <div className="border-t border-line pt-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 text-[12px] font-medium text-fg">
                            <Layers size={13} className={stackSimilar ? "text-accent" : "text-fg-3"} />
                            <span>{t("stack.toggle")}</span>
                          </div>
                          <div className="mt-0.5 text-[10.5px] text-fg-3">{t("stack.toggleHint")}</div>
                        </div>
                        <Switch
                          label={t("stack.toggle")}
                          checked={stackSimilar}
                          onChange={setStackSimilar}
                        />
                      </div>
                    </div>

                    <div className="border-t border-line pt-2.5">
                      <div className="mb-1.5 flex items-center justify-between text-[11px] text-fg-3">
                        <span className="font-medium">{t("topbar.tileSize")}</span>
                        <span className="tabular">{gridSize}px</span>
                      </div>
                      <Slider
                        value={gridSize}
                        min={MIN_GRID_SIZE}
                        max={MAX_GRID_SIZE}
                        step={4}
                        onChange={setGridSize}
                        label={t("topbar.tileSize")}
                        className="w-full"
                      />
                    </div>
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
                </>
              )}

              <Menu
                align="end"
                trigger={
                  <IconButton label={t("topbar.sortNewest")}>
                    <SlidersHorizontal size={15} />
                  </IconButton>
                }
              >
                {(
                  [
                    ["taken_desc", t("topbar.sortNewest")],
                    ["taken_asc", t("topbar.sortOldest")],
                    ["size_desc", t("topbar.sortLargest")],
                    ["name_asc", t("topbar.sortName")],
                    ...(isAudioView ? [] : ([["text_desc", t("topbar.sortText")]] as [MediaSort, string][])),
                  ] as [MediaSort, string][]
                ).map(([val, label]) => (
                  <MenuItem key={val} onSelect={() => setSort(val)}>
                    <span className={cx("size-1.5 rounded-full", sort === val ? "bg-accent" : "bg-transparent")} />
                    {label}
                  </MenuItem>
                ))}
              </Menu>

              <IconButton
                label={t("topbar.inspector")}
                shortcut="I"
                active={inspectorOpen}
                onClick={() => setInspectorOpen(!inspectorOpen)}
              >
                <Info size={15} />
              </IconButton>

              <div className="mx-1 h-4 w-px shrink-0 bg-line" aria-hidden />
            </>
          )}

          <IconButton label={t("topbar.rescan")} onClick={onRescan} disabled={scanning}>
            <RefreshCw size={15} className={cx(scanning && "animate-spin text-accent")} />
          </IconButton>

          {/* Wide toolbar: dedicated Import & Add Folder buttons */}
          <span className="hidden items-center gap-0.5 @[720px]:inline-flex">
            <IconButton label={t("import.pick")} onClick={onImport}>
              <Import size={15} />
            </IconButton>
            <IconButton label={t("nav.addFolder")} onClick={onQuickAddFolder}>
              <FolderPlus size={15} />
            </IconButton>
          </span>

          {/* Compact toolbar (< 720px): unified '+' menu so buttons never crowd */}
          <span className="inline-flex @[720px]:hidden">
            <Menu
              align="end"
              trigger={
                <IconButton label={t("nav.addFolder")}>
                  <Plus size={15} />
                </IconButton>
              }
            >
              <MenuItem onSelect={onImport}>
                <Import size={14} /> {t("import.pick")}
              </MenuItem>
              <MenuItem onSelect={onQuickAddFolder}>
                <FolderPlus size={14} /> {t("nav.addFolder")}
              </MenuItem>
            </Menu>
          </span>
        </div>
      </div>

      {/* Physical non-overlapping reserve for Windows native-style caption buttons */}
      {hasWindowControls && (
        <div style={{ width: WINDOW_CONTROLS_WIDTH }} className="h-full shrink-0" aria-hidden />
      )}
    </header>
  );
});
