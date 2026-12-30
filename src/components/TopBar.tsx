import {
  FolderPlus,
  Grid2x2,
  Info,
  LayoutGrid,
  RefreshCw,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useT } from "../lib/i18n";
import { hasWindowControls, WINDOW_CONTROLS_WIDTH } from "../lib/platform";
import { type MediaSort, useUi } from "../lib/store";
import { Button, cx, IconButton, Menu, MenuItem, Slider } from "./ui";

interface TopBarProps {
  title: string;
  count?: number;
  showGalleryControls: boolean;
  scanning: boolean;
  onRescan: () => void;
  onQuickAddFolder: () => void;
}

export function TopBar({
  title,
  count,
  showGalleryControls,
  scanning,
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
      className="flex h-12 shrink-0 items-center gap-3 border-b border-line bg-bg/90 px-4 backdrop-blur-md"
      style={{ paddingRight: hasWindowControls ? WINDOW_CONTROLS_WIDTH + 12 : 16 }}
    >
      {/* Title + count */}
      <div className="flex min-w-0 items-baseline gap-2" data-tauri-drag-region>
        <h1 className="truncate text-[14px] font-semibold tracking-tight text-fg">{title}</h1>
        {typeof count === "number" && (
          <span className="tabular text-[12px] text-fg-3">{count}</span>
        )}
      </div>

      {/* Gallery search & filter controls */}
      {showGalleryControls && (
        <>
          <div className="relative ml-2 w-[220px] max-w-[30vw]">
            <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-3" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("topbar.searchPlaceholder")}
              className="h-7 w-full rounded-md border border-line bg-hover/60 pl-8 pr-7 text-[12.5px] text-fg placeholder:text-fg-3 outline-none transition-colors focus:border-accent focus:bg-bg"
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

          {/* Subtle pill filters */}
          <div className="hidden items-center gap-1 lg:flex">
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
                  "h-6 rounded-full px-2.5 text-[12px] font-medium transition-colors",
                  pill.active
                    ? "bg-accent-soft text-accent"
                    : "text-fg-2 hover:bg-hover hover:text-fg",
                )}
              >
                {pill.label}
              </button>
            ))}
          </div>
        </>
      )}

      <div className="flex-1" data-tauri-drag-region />

      {/* Right tools */}
      <div className="flex items-center gap-1.5">
        {showGalleryControls && (
          <>
            <div className="hidden w-20 items-center xl:flex">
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

        <Button variant="primary" onClick={onQuickAddFolder}>
          <FolderPlus size={14} />
          <span className="hidden sm:inline">{t("nav.addFolder")}</span>
        </Button>
      </div>
    </header>
  );
}
