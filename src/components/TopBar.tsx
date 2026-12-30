import {
  FolderPlus,
  Grid2x2,
  Info,
  LayoutGrid,
  ListFilter,
  Play,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Star,
  X,
} from "lucide-react";
import type { CategoryCounts } from "../lib/api";
import { useT } from "../lib/i18n";
import { hasWindowControls, WINDOW_CONTROLS_WIDTH } from "../lib/platform";
import { type CategoryFilter, type MediaSort, useUi } from "../lib/store";
import { cx, IconButton, Menu, MenuItem, MenuSeparator, Slider, Spinner } from "./ui";

interface TopBarProps {
  title: string;
  count?: number;
  showGalleryControls: boolean;
  scanning: boolean;
  /** Running background work, e.g. "Reading 120 / 4000". */
  activity: string | null;
  categoryCounts: CategoryCounts;
  canPlay: boolean;
  onPlay: () => void;
  onRescan: () => void;
  onQuickAddFolder: () => void;
}

export function TopBar({
  title,
  count,
  showGalleryControls,
  scanning,
  activity,
  categoryCounts,
  canPlay,
  onPlay,
  onRescan,
  onQuickAddFolder,
}: TopBarProps) {
  const t = useT();
  const searchQuery = useUi((s) => s.searchQuery);
  const setSearchQuery = useUi((s) => s.setSearchQuery);
  const mediaTypeFilter = useUi((s) => s.mediaTypeFilter);
  const setMediaTypeFilter = useUi((s) => s.setMediaTypeFilter);
  const formatFilter = useUi((s) => s.formatFilter);
  const setFormatFilter = useUi((s) => s.setFormatFilter);
  const categoryFilter = useUi((s) => s.categoryFilter);
  const setCategoryFilter = useUi((s) => s.setCategoryFilter);
  const ratingFilter = useUi((s) => s.ratingFilter);
  const setRatingFilter = useUi((s) => s.setRatingFilter);
  const chatShots = categoryCounts.chat_screenshot ?? 0;
  const categories: [CategoryFilter, string, number | null][] = [
    ["all", t("category.all"), null],
    ["screenshot", t("category.screenshot"), (categoryCounts.screenshot ?? 0) + chatShots],
    ["chat_screenshot", t("category.chat_screenshot"), chatShots],
    ["chat_media", t("category.chat_media"), categoryCounts.chat_media ?? 0],
  ];
  const sort = useUi((s) => s.sort);
  const setSort = useUi((s) => s.setSort);
  const gridMode = useUi((s) => s.gridMode);
  const setGridMode = useUi((s) => s.setGridMode);
  const gridSize = useUi((s) => s.gridSize);
  const setGridSize = useUi((s) => s.setGridSize);
  const inspectorOpen = useUi((s) => s.inspectorOpen);
  const setInspectorOpen = useUi((s) => s.setInspectorOpen);

  return (
    <header
      data-tauri-drag-region
      className="flex h-12 shrink-0 items-center gap-3 bg-bg px-6"
      style={{ paddingRight: hasWindowControls ? WINDOW_CONTROLS_WIDTH + 12 : 24 }}
    >
      {/* Title + count */}
      <div className="flex min-w-0 shrink-0 items-baseline gap-2" data-tauri-drag-region>
        <h1 className="max-w-[200px] truncate text-[15px] font-semibold tracking-tight text-fg">{title}</h1>
        {typeof count === "number" && (
          <span className="tabular text-[12px] text-fg-3">{count}</span>
        )}
      </div>

      {/* Gallery search & filter controls */}
      {showGalleryControls && (
        <>
          <div className="relative ml-2 w-[220px] min-w-[96px] shrink">
            <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-3" />
            <input
              id="library-search"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("topbar.searchPlaceholder")}
              className="h-8 w-full rounded-lg border border-transparent bg-hover pl-8 pr-7 text-[12.5px] text-fg placeholder:text-fg-3 outline-none transition-colors focus:border-accent focus:bg-bg"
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

          {/* Quiet text filters */}
          <div className="hidden shrink-0 items-center gap-0.5 lg:flex">
            {(
              [
                { id: "all", label: t("topbar.all"), active: mediaTypeFilter === "all" && formatFilter === "all", onClick: () => { setMediaTypeFilter("all"); setFormatFilter("all"); } },
                { id: "image", label: t("topbar.photos"), active: mediaTypeFilter === "image" && formatFilter === "all", onClick: () => { setMediaTypeFilter("image"); setFormatFilter("all"); } },
                { id: "video", label: t("topbar.videos"), active: mediaTypeFilter === "video" && formatFilter === "all", onClick: () => { setMediaTypeFilter("video"); setFormatFilter("all"); } },
                { id: "heic", label: t("topbar.heic"), active: formatFilter === "heic", onClick: () => { setMediaTypeFilter("image"); setFormatFilter("heic"); } },
                { id: "raw", label: t("topbar.raw"), active: formatFilter === "raw", onClick: () => { setMediaTypeFilter("image"); setFormatFilter("raw"); } },
              ] as const
            ).map((pill) => (
              <button
                key={pill.id}
                type="button"
                onClick={pill.onClick}
                className={cx(
                  "h-7 whitespace-nowrap rounded-lg px-2.5 text-[12px] font-medium transition-colors",
                  pill.active
                    ? "bg-active text-fg"
                    : "text-fg-3 hover:text-fg",
                )}
              >
                {pill.label}
              </button>
            ))}
          </div>

          <Menu
            trigger={
              <IconButton label={t("filter.label")} active={categoryFilter !== "all" || ratingFilter > 0}>
                <ListFilter size={15} />
              </IconButton>
            }
          >
            {categories.map(([value, label, n]) => (
              <MenuItem key={value} onSelect={() => setCategoryFilter(value)}>
                <span className={cx("size-1.5 rounded-full", categoryFilter === value ? "bg-accent" : "bg-transparent")} />
                {label}
                {n !== null && <span className="tabular ml-auto pl-6 text-[11.5px] text-fg-3">{n}</span>}
              </MenuItem>
            ))}
            <MenuSeparator />
            {[0, 5, 4, 3, 2, 1].map((n) => (
              <MenuItem key={n} onSelect={() => setRatingFilter(n)}>
                <span className={cx("size-1.5 rounded-full", ratingFilter === n ? "bg-accent" : "bg-transparent")} />
                {n === 0 ? (
                  t("rating.all")
                ) : (
                  <>
                    <span className="flex" aria-hidden>
                      {Array.from({ length: n }, (_, i) => (
                        <Star key={i} size={12} fill="currentColor" />
                      ))}
                    </span>
                    <span className="text-[12px] text-fg-3">{t(n === 5 ? "rating.exact" : "rating.atLeast", { n })}</span>
                  </>
                )}
              </MenuItem>
            ))}
          </Menu>
        </>
      )}

      <div className="flex-1" data-tauri-drag-region />

      {/* Right tools */}
      <div className="flex shrink-0 items-center gap-1">
        {activity && (
          <span className="tabular mr-2 hidden items-center gap-1.5 whitespace-nowrap text-[11.5px] text-fg-3 md:flex" role="status">
            <Spinner size={12} />
            {activity}
          </span>
        )}
        {showGalleryControls && (
          <>
            <IconButton label={t("slideshow.start")} shortcut="P" onClick={onPlay} disabled={!canPlay}>
              <Play size={15} />
            </IconButton>

            <div className="mr-2 hidden w-20 items-center xl:flex">
              <Slider
                value={gridSize}
                min={130}
                max={320}
                step={10}
                onChange={setGridSize}
                label="Thumbnail size"
              />
            </div>

            <IconButton
              label={gridMode === "justified" ? t("topbar.gridSquare") : t("topbar.gridJustified")}
              onClick={() => setGridMode(gridMode === "justified" ? "square" : "justified")}
            >
              {gridMode === "justified" ? <LayoutGrid size={15} /> : <Grid2x2 size={15} />}
            </IconButton>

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
          </>
        )}

        <IconButton label={t("topbar.rescan")} onClick={onRescan} disabled={scanning}>
          <RefreshCw size={15} className={cx(scanning && "animate-spin text-accent")} />
        </IconButton>

        <IconButton label={t("nav.addFolder")} onClick={onQuickAddFolder}>
          <FolderPlus size={15} />
        </IconButton>
      </div>
    </header>
  );
}
