import { Activity, AudioLines, Check, ChevronDown, ChevronLeft, Clapperboard, Copy, CopyCheck, EyeOff, Film, FolderHeart, FolderOpen, FolderPlus, FolderSync, GripVertical, HardDrive, Heart, Images, Keyboard, MapPin, Minimize2, PawPrint, Pencil, RefreshCw, RotateCcw, Server, Settings, Smartphone, Trash2, Users, Wifi } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { api, type Job, type LanStatus, type SpaceStats, type StorageLocation } from "../lib/api";
import { useT } from "../lib/i18n";
import { hasInsetTitlebar, revealInDir } from "../lib/platform";
import { type ActiveView, DEFAULT_LIBRARY_NAV_ORDER, type LibrarySubView, useActivityStore, useUi } from "../lib/store";
import { QrCode } from "./PhoneDialog";
import { RelocateStorageModal, RemoveStorageModal, RenameStorageModal } from "./StorageDialogs";
import { toast } from "./Toast";
import { VersionUpdatePill } from "./UpdateDialog";
import { Button, ContextItem, ContextMenu, ContextSeparator, cx, ICON, IconButton, Spinner, Tip } from "./ui";

interface NavRailProps {
  appVersion: string;
  storages: StorageLocation[];
  stats: SpaceStats | null;
  geoCount: number;
  jobs: Job[];
  onQuickAddLocalFolder: () => void;
  onRefresh: () => void;
}

export const NavRail = memo(function NavRail({
  appVersion,
  storages,
  stats,
  geoCount,
  jobs,
  onQuickAddLocalFolder,
  onRefresh,
}: NavRailProps) {
  const t = useT();
  const scanningStorageId = useActivityStore((s) => s.scan?.storageId ?? null);
  const collapsed = useUi((s) => s.sidebarCollapsed);
  const toggleSidebar = useUi((s) => s.toggleSidebar);
  const toolsCollapsed = useUi((s) => s.toolsCollapsed);
  const toggleToolsCollapsed = useUi((s) => s.toggleToolsCollapsed);
  const foldersCollapsed = useUi((s) => s.foldersCollapsed);
  const toggleFoldersCollapsed = useUi((s) => s.toggleFoldersCollapsed);
  const libraryNavOrder = useUi((s) => s.libraryNavOrder);
  const hiddenLibraryViews = useUi((s) => s.hiddenLibraryViews);
  const setLibraryNavOrder = useUi((s) => s.setLibraryNavOrder);
  const toggleLibraryViewVisible = useUi((s) => s.toggleLibraryViewVisible);
  const resetLibraryNav = useUi((s) => s.resetLibraryNav);
  const activeView = useUi((s) => s.activeView);
  const activeStorageId = useUi((s) => s.activeStorageId);
  const navigate = useUi((s) => s.navigate);
  const openSettings = useUi((s) => s.openSettings);
  const setAddStorageOpen = useUi((s) => s.setAddStorageOpen);
  const setTaskDrawerOpen = useUi((s) => s.setTaskDrawerOpen);

  const phoneRunning = useUi((s) => s.phoneRunning);
  const [relocating, setRelocating] = useState<StorageLocation | null>(null);
  const [renaming, setRenaming] = useState<StorageLocation | null>(null);
  const [removing, setRemoving] = useState<StorageLocation | null>(null);
  const [draggingView, setDraggingView] = useState<LibrarySubView | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const navListRef = useRef<HTMLElement>(null);
  const suppressClickRef = useRef(false);

  const activeJobs = jobs.filter((j) => j.status === "pending" || j.status === "running").length;

  const subItemMeta: Record<
    LibrarySubView,
    { view: LibrarySubView; label: string; icon: typeof Images; count?: number }
  > = {
    albums: { view: "albums", label: t("nav.albums"), icon: FolderHeart, count: stats?.album_count },
    people: { view: "people", label: t("nav.people"), icon: Users, count: stats?.person_count },
    pets: { view: "pets", label: t("nav.pets"), icon: PawPrint },
    map: { view: "map", label: t("nav.map"), icon: MapPin, count: geoCount },
    favorites: { view: "favorites", label: t("nav.favorites"), icon: Heart, count: stats?.favorite_count },
    videos: { view: "videos", label: t("nav.videos"), icon: Film, count: stats?.video_count },
    audio: { view: "audio", label: t("nav.audio"), icon: AudioLines, count: stats?.audio_count },
  };

  const normalizedOrder = useMemo<LibrarySubView[]>(() => {
    const valid = new Set<LibrarySubView>(DEFAULT_LIBRARY_NAV_ORDER);
    const out: LibrarySubView[] = [];
    for (const v of libraryNavOrder ?? []) {
      if (valid.has(v) && !out.includes(v)) out.push(v);
    }
    for (const v of DEFAULT_LIBRARY_NAV_ORDER) {
      if (!out.includes(v)) out.push(v);
    }
    return out;
  }, [libraryNavOrder]);

  const hiddenSet = useMemo(() => new Set<LibrarySubView>(hiddenLibraryViews), [hiddenLibraryViews]);
  const visibleSubItems = useMemo(
    () => normalizedOrder.filter((v) => !hiddenSet.has(v)).map((v) => subItemMeta[v]),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [normalizedOrder, hiddenSet, stats, geoCount, t],
  );
  const isCustomNav =
    hiddenLibraryViews.length > 0 ||
    normalizedOrder.some((v, i) => v !== DEFAULT_LIBRARY_NAV_ORDER[i]);

  const startReorderDrag = (e: React.PointerEvent, source: LibrarySubView) => {
    if (e.button !== 0 || collapsed) return;
    const list = navListRef.current;
    const sourceNode = list?.querySelector<HTMLElement>(`[data-library-view="${source}"]`);
    if (!list || !sourceNode) return;

    const allNodes = Array.from(list.querySelectorAll<HTMLElement>("[data-library-view]"));
    if (allNodes.length < 2) return;

    const initialRect = sourceNode.getBoundingClientRect();
    const firstRect = allNodes[0]!.getBoundingClientRect();
    const lastRect = allNodes[allNodes.length - 1]!.getBoundingClientRect();
    const stride =
      allNodes.length >= 2
        ? Math.max(24, allNodes[1]!.getBoundingClientRect().top - firstRect.top)
        : initialRect.height + 2;
    const itemHeight = initialRect.height;
    const grabOffsetY = e.clientY - initialRect.top;
    const startY = e.clientY;
    const pointerId = e.pointerId;

    let started = false;
    let slotTop = initialRect.top;
    let order = [...normalizedOrder];
    let visible = order.filter((v) => !hiddenSet.has(v));
    let curVisIdx = visible.indexOf(source);
    if (curVisIdx < 0) return;

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
    };

    const swapVisible = (fromIdx: number, toIdx: number) => {
      const a = visible[fromIdx]!;
      const b = visible[toIdx]!;
      const ia = order.indexOf(a);
      const ib = order.indexOf(b);
      if (ia < 0 || ib < 0) return;
      const nextOrder = [...order];
      nextOrder[ia] = b;
      nextOrder[ib] = a;
      order = nextOrder;
      visible = order.filter((v) => !hiddenSet.has(v));
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (!started) {
        if (Math.abs(ev.clientY - startY) < 4) return;
        started = true;
        document.body.style.userSelect = "none";
        document.body.style.cursor = "grabbing";
        setDraggingView(source);
      }

      const clampedTop = Math.max(
        firstRect.top - 6,
        Math.min(lastRect.top + 6, ev.clientY - grabOffsetY),
      );
      const visualCenter = clampedTop + itemHeight / 2;
      let orderChanged = false;

      // Live real-time swap as soon as the dragged row crosses an adjacent row's midpoint.
      while (curVisIdx > 0 && visualCenter < slotTop - stride * 0.42) {
        swapVisible(curVisIdx, curVisIdx - 1);
        curVisIdx -= 1;
        slotTop -= stride;
        orderChanged = true;
      }
      while (curVisIdx < visible.length - 1 && visualCenter > slotTop + itemHeight + stride * 0.42) {
        swapVisible(curVisIdx, curVisIdx + 1);
        curVisIdx += 1;
        slotTop += stride;
        orderChanged = true;
      }

      if (orderChanged) {
        setLibraryNavOrder(order);
      }
      setDragOffsetY(clampedTop - slotTop);
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      cleanup();
      if (started) {
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 160);
      }
      setDraggingView(null);
      setDragOffsetY(0);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const renderLibraryContextMenu = (targetSubView?: LibrarySubView) => (
    <>
      {targetSubView && (
        <>
          <ContextItem onSelect={() => toggleLibraryViewVisible(targetSubView)}>
            <EyeOff size={14} /> {t("nav.hideItem", { name: subItemMeta[targetSubView].label })}
          </ContextItem>
          <ContextSeparator />
        </>
      )}
      {normalizedOrder.map((v) => {
        const meta = subItemMeta[v];
        const visible = !hiddenSet.has(v);
        return (
          <ContextItem key={v} onSelect={() => toggleLibraryViewVisible(v)}>
            <Check size={13} className={cx("shrink-0", visible ? "text-accent opacity-100" : "opacity-0")} />
            <span>{meta.label}</span>
          </ContextItem>
        );
      })}
      <ContextSeparator />
      <ContextItem disabled={!isCustomNav} onSelect={resetLibraryNav}>
        <RotateCcw size={13.5} /> {t("nav.resetNav")}
      </ContextItem>
    </>
  );

  const studioItems: { view: ActiveView; label: string; icon: typeof Minimize2; count?: number }[] = [
    { view: "vlog", label: t("vlog.nav"), icon: Clapperboard },
    { view: "compress", label: t("nav.compress"), icon: Minimize2 },
    { view: "duplicates", label: t("nav.duplicates"), icon: CopyCheck },
    { view: "storage", label: t("nav.storage"), icon: HardDrive },
  ];

  const StorageIcon = (kind: StorageLocation["kind"]) =>
    kind === "nas" ? Server : HardDrive;

  return (
    <aside
      className={cx(
        "flex h-full shrink-0 flex-col bg-sidebar transition-[width] duration-150",
        collapsed ? "w-[56px]" : "w-[216px]",
      )}
    >
      {/* Brand + drag region */}
      <div
        data-tauri-drag-region
        className={cx(
          "flex h-12 shrink-0 items-center justify-between px-3",
          hasInsetTitlebar && "pl-[76px]",
        )}
      >
        {!collapsed && (
          <div className="flex items-center gap-2 overflow-hidden" data-tauri-drag-region>
            <img
              src="/app-logo.png"
              alt={t("app.name")}
              draggable={false}
              className="size-6 shrink-0 object-contain"
            />
            <span className="truncate text-[13.5px] font-semibold tracking-tight text-fg">
              {t("app.name")}
            </span>
          </div>
        )}
        <div className="flex items-center gap-0.5">
          <IconButton
            label={collapsed ? t("nav.expand") : t("nav.collapse")}
            onClick={toggleSidebar}
            muted
          >
            <ChevronLeft
              {...ICON}
              className={cx("transition-transform duration-150", collapsed && "rotate-180")}
            />
          </IconButton>
        </div>
      </div>

      {/* Navigation groups */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        <nav ref={navListRef} aria-label={t("nav.library")} className="flex flex-col gap-0.5 pt-1">
          {/* Primary Timeline item (pinned at top; right-click manages all sections below) */}
          {(() => {
            const active = activeView === "timeline" && !activeStorageId;
            const timelineBtn = (
              <button
                type="button"
                onClick={() => navigate("timeline")}
                className={cx(
                  "flex h-8 w-full items-center gap-2.5 rounded-lg px-2 text-[13px] font-medium transition-colors",
                  collapsed && "justify-center px-0",
                  active ? "bg-active text-fg" : "text-fg-2 hover:bg-hover hover:text-fg",
                )}
              >
                <Images size={16} strokeWidth={1.75} className={cx("shrink-0", active && "text-accent")} />
                {!collapsed && (
                  <>
                    <span className="min-w-0 flex-1 truncate text-left">{t("nav.photos")}</span>
                    {stats && stats.image_count + stats.video_count > 0 && (
                      <span className="tabular text-[11px] text-fg-3">
                        {stats.image_count + stats.video_count}
                      </span>
                    )}
                  </>
                )}
              </button>
            );
            return (
              <ContextMenu items={renderLibraryContextMenu()}>
                <div className="w-full">
                  {collapsed ? (
                    <Tip label={t("nav.photos")} side="right">
                      {timelineBtn}
                    </Tip>
                  ) : (
                    timelineBtn
                  )}
                </div>
              </ContextMenu>
            );
          })()}

          {/* Customizable & real-time drag-reorderable sections under Timeline */}
          {visibleSubItems.map(({ view, label, icon: Icon, count }) => {
            const active = activeView === view && !activeStorageId;
            const isDragging = draggingView === view;
            const btn = (
              <button
                type="button"
                title={!collapsed ? t("nav.dragHint") : undefined}
                onPointerDown={(e) => startReorderDrag(e, view)}
                onClick={() => {
                  if (suppressClickRef.current) return;
                  navigate(view);
                }}
                className={cx(
                  "group flex h-8 w-full select-none items-center gap-2.5 rounded-lg px-2 text-[13px] font-medium transition-colors",
                  collapsed && "justify-center px-0",
                  isDragging
                    ? "cursor-grabbing bg-surface text-fg shadow-pop ring-1 ring-accent/45"
                    : active
                      ? "bg-active text-fg"
                      : "text-fg-2 hover:bg-hover hover:text-fg",
                )}
              >
                <Icon size={16} strokeWidth={1.75} className={cx("shrink-0", (active || isDragging) && "text-accent")} />
                {!collapsed && (
                  <>
                    <span className="min-w-0 flex-1 truncate text-left">{label}</span>
                    <GripVertical
                      size={12}
                      className={cx(
                        "shrink-0 text-fg-3/60 transition-opacity",
                        isDragging ? "opacity-100 text-accent" : "opacity-0 group-hover:opacity-100",
                      )}
                    />
                    {typeof count === "number" && count > 0 && (
                      <span className="tabular text-[11px] text-fg-3">{count}</span>
                    )}
                  </>
                )}
              </button>
            );
            return (
              <ContextMenu key={view} items={renderLibraryContextMenu(view)}>
                <div
                  data-library-view={view}
                  className={cx("relative", isDragging ? "z-30" : "transition-transform duration-150")}
                  style={
                    isDragging
                      ? { transform: `translate3d(0, ${dragOffsetY}px, 0)` }
                      : undefined
                  }
                >
                  {collapsed ? (
                    <Tip label={label} side="right">
                      {btn}
                    </Tip>
                  ) : (
                    btn
                  )}
                </div>
              </ContextMenu>
            );
          })}
        </nav>

        {/* Collapsible Tools Group ("工具箱") */}
        {collapsed ? (
          <div className="h-5" />
        ) : (
          <button
            type="button"
            aria-expanded={!toolsCollapsed}
            onClick={toggleToolsCollapsed}
            className="mt-5 flex w-full items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium text-fg-3 transition-colors hover:bg-hover/70 hover:text-fg-2"
          >
            <ChevronDown
              size={12}
              className={cx("shrink-0 transition-transform duration-150", toolsCollapsed && "-rotate-90")}
            />
            <span className="flex-1 text-left">{t("nav.tools")}</span>
          </button>
        )}
        {(collapsed || !toolsCollapsed) && (
          <nav aria-label={t("nav.tools")} className="mt-0.5 flex flex-col gap-0.5">
            {studioItems.map(({ view, label, icon: Icon, count }) => {
              const active = activeView === view;
              const btn = (
                <button
                  key={view}
                  type="button"
                  onClick={() => navigate(view)}
                  className={cx(
                    "flex h-8 items-center gap-2.5 rounded-lg px-2 text-[13px] font-medium transition-colors",
                    collapsed && "justify-center px-0",
                    active ? "bg-active text-fg" : "text-fg-2 hover:bg-hover hover:text-fg",
                  )}
                >
                  <Icon size={16} strokeWidth={1.75} className={cx("shrink-0", active && "text-accent")} />
                  {!collapsed && <span className="min-w-0 flex-1 truncate text-left">{label}</span>}
                  {!collapsed && Boolean(count) && <span className="tabular text-[11px] text-fg-3">{count}</span>}
                </button>
              );
              return collapsed ? (
                <Tip key={view} label={label} side="right">
                  {btn}
                </Tip>
              ) : (
                btn
              );
            })}
          </nav>
        )}

        {/* Collapsible Referenced Folders / Storages Group ("引用位置") */}
        {!collapsed && (
          <>
            <div className="mt-5 flex items-center justify-between gap-1 px-1 py-0.5">
              <button
                type="button"
                aria-expanded={!foldersCollapsed}
                onClick={toggleFoldersCollapsed}
                className="flex min-w-0 flex-1 items-center gap-1 rounded-md px-1 py-0.5 text-[11.5px] font-medium text-fg-3 transition-colors hover:bg-hover/70 hover:text-fg-2"
              >
                <ChevronDown
                  size={12}
                  className={cx("shrink-0 transition-transform duration-150", foldersCollapsed && "-rotate-90")}
                />
                <span className="truncate text-left">{t("nav.folders")}</span>
                {foldersCollapsed && storages.length > 0 && (
                  <span className="tabular ml-auto text-[10.5px] text-fg-3">{storages.length}</span>
                )}
              </button>
              <div className="flex shrink-0 items-center gap-0.5">
                <IconButton
                  label={t("nav.addFolder")}
                  onClick={onQuickAddLocalFolder}
                  muted
                  className="size-5"
                >
                  <FolderPlus size={13} />
                </IconButton>
              </div>
            </div>
            {!foldersCollapsed && (
              <div className="mt-0.5 flex flex-col gap-0.5">
              {storages.length === 0 ? (
                <button
                  type="button"
                  onClick={() => setAddStorageOpen(true)}
                  className="flex items-center h-8 gap-2.5 rounded-lg px-2 text-[12.5px] text-fg-3 transition-colors hover:bg-hover hover:text-fg"
                >
                  <FolderPlus size={14} />
                  <span className="truncate">{t("nav.addFolder")}</span>
                </button>
              ) : (
                storages.map((st) => {
                  const Icon = StorageIcon(st.kind);
                  const active = activeView === "timeline" && activeStorageId === st.id;
                  const scanning = scanningStorageId === st.id;
                  return (
                    <ContextMenu
                      key={st.id}
                      items={
                        <>
                          <ContextItem
                            disabled={scanning}
                            onSelect={() => {
                              void api
                                .scanStorage(st.id)
                                .then(() => toast(t("storage.scanStarted", { name: st.name })))
                                .catch((err) => toast(String(err), "error"));
                            }}
                          >
                            <RefreshCw size={14} /> {t("storage.scan")}
                          </ContextItem>
                          <ContextItem onSelect={() => setRelocating(st)}>
                            <FolderSync size={14} /> {t("storage.move")}
                          </ContextItem>
                          <ContextItem onSelect={() => setRenaming(st)}>
                            <Pencil size={14} /> {t("storage.rename")}
                          </ContextItem>
                          <ContextSeparator />
                          <ContextItem
                            onSelect={() => {
                              void revealInDir(st.root_path).catch((err) => toast(String(err), "error"));
                            }}
                          >
                            <FolderOpen size={14} /> {t("batch.reveal")}
                          </ContextItem>
                          <ContextItem
                            onSelect={() => {
                              void navigator.clipboard.writeText(st.root_path).then(
                                () => toast(t("storage.pathCopied")),
                                (err) => toast(String(err), "error"),
                              );
                            }}
                          >
                            <Copy size={14} /> {t("storage.copyPath")}
                          </ContextItem>
                          <ContextItem
                            onSelect={() => {
                              void api
                                .testStorage({ id: st.id })
                                .then((res) => toast(res.message, res.ok ? "normal" : "error"))
                                .catch((err) => toast(String(err), "error"));
                            }}
                          >
                            <Wifi size={14} /> {t("storage.test")}
                          </ContextItem>
                          <ContextSeparator />
                          <ContextItem danger onSelect={() => setRemoving(st)}>
                            <Trash2 size={14} /> {t("storage.remove")}
                          </ContextItem>
                        </>
                      }
                    >
                      <button
                        type="button"
                        title={`${st.root_path} · ${st.enabled && st.last_scanned_at ? t("nav.online") : t("nav.offline")}`}
                        onClick={() => navigate("timeline", { storageId: st.id })}
                        className={cx(
                          "flex h-8 w-full items-center gap-2 rounded-lg px-2 text-[12.5px] transition-colors",
                          active
                            ? "bg-active font-medium text-fg"
                            : "text-fg-2 hover:bg-hover hover:text-fg",
                        )}
                      >
                        <span className="relative inline-flex shrink-0">
                          <Icon size={14} className={cx((active || scanning) && "text-accent", scanning && "animate-pulse")} />
                          <span
                            className={cx(
                              "absolute -bottom-0.5 -right-0.5 size-1.5 rounded-full ring-1 ring-sidebar",
                              scanning
                                ? "animate-ping bg-accent"
                                : st.enabled && st.last_scanned_at
                                  ? "bg-emerald-500"
                                  : st.enabled
                                    ? "bg-amber-400"
                                    : "bg-fg-3/50",
                            )}
                          />
                        </span>
                        <span className="min-w-0 flex-1 truncate text-left">{st.name}</span>
                        <span className="tabular text-[11px] text-fg-3">{st.item_count}</span>
                      </button>
                    </ContextMenu>
                  );
                })
              )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Bottom footer: Recycle Bin + Task Queue + Settings */}
      <div className="flex shrink-0 flex-col gap-0.5 p-2">
        {(() => {
          const trashActive = activeView === "trash";
          const trashBtn = (
            <button
              type="button"
              onClick={() => navigate("trash")}
              className={cx(
                "flex h-8 w-full items-center gap-2.5 rounded-lg px-2 text-[12.5px] transition-colors",
                collapsed && "justify-center px-0",
                trashActive
                  ? "bg-active font-medium text-fg"
                  : "text-fg-2 hover:bg-hover hover:text-fg",
              )}
            >
              <Trash2 size={15} className={cx("shrink-0", trashActive && "text-accent")} />
              {!collapsed && (
                <>
                  <span className="min-w-0 flex-1 truncate text-left">{t("trash.title")}</span>
                  {Boolean(stats?.trash_count) && (
                    <span className="tabular text-[11px] text-fg-3">{stats?.trash_count}</span>
                  )}
                </>
              )}
            </button>
          );
          return collapsed ? (
            <Tip label={t("trash.title")} side="right">
              {trashBtn}
            </Tip>
          ) : (
            trashBtn
          );
        })()}
        <button
          type="button"
          onClick={() => setTaskDrawerOpen(true)}
          className={cx(
            "flex h-8 items-center gap-2.5 rounded-lg px-2 text-[12.5px] text-fg-2 transition-colors hover:bg-hover hover:text-fg",
            collapsed && "justify-center px-0",
          )}
        >
          <Activity size={15} className={cx("shrink-0", activeJobs > 0 && "text-accent animate-pulse")} />
          {!collapsed && (
            <>
              <span className="min-w-0 flex-1 truncate text-left">{t("nav.tasks")}</span>
              {activeJobs > 0 && (
                <span className="tabular text-[11px] font-medium text-accent">
                  {activeJobs}
                </span>
              )}
            </>
          )}
        </button>
        <PhoneHoverButton collapsed={collapsed} phoneRunning={phoneRunning} />
        <button
          type="button"
          onClick={() => useUi.getState().setShortcutsOpen(true)}
          title={collapsed ? t("keys.title") : undefined}
          className={cx(
            "flex h-8 items-center gap-2.5 rounded-lg px-2 text-[12.5px] text-fg-2 transition-colors hover:bg-hover hover:text-fg",
            collapsed && "justify-center px-0",
          )}
        >
          <Keyboard size={15} className="shrink-0" />
          {!collapsed && <span className="min-w-0 flex-1 truncate text-left">{t("keys.title")}</span>}
        </button>
        <button
          type="button"
          onClick={() => openSettings(true)}
          className={cx(
            "flex h-8 items-center gap-2.5 rounded-lg px-2 text-[12.5px] text-fg-2 transition-colors hover:bg-hover hover:text-fg",
            collapsed && "justify-center px-0",
          )}
        >
          <Settings size={15} className="shrink-0" />
          {!collapsed && <span className="min-w-0 flex-1 truncate text-left">{t("nav.settings")}</span>}
        </button>
        <div className="mt-1 border-t border-line pt-1.5">
          <VersionUpdatePill currentVersion={appVersion} collapsed={collapsed} />
        </div>
      </div>

      <RelocateStorageModal storage={relocating} onClose={() => setRelocating(null)} onDone={onRefresh} />
      <RenameStorageModal storage={renaming} onClose={() => setRenaming(null)} onDone={onRefresh} />
      <RemoveStorageModal
        storage={removing}
        onClose={() => setRemoving(null)}
        onRemoved={(removedId) => {
          if (useUi.getState().activeStorageId === removedId) {
            navigate("timeline");
          }
          onRefresh();
        }}
      />
    </aside>
  );
});

/** Phone access nav button with an instant hover QR popover (always floats above Map/Gallery). */
function PhoneHoverButton({ collapsed, phoneRunning }: { collapsed: boolean; phoneRunning: boolean }) {
  const t = useT();
  const phoneOpen = useUi((s) => s.phoneOpen);
  const setPhoneOpen = useUi((s) => s.setPhoneOpen);
  const setPhoneRunning = useUi((s) => s.setPhoneRunning);
  const btnRef = useRef<HTMLButtonElement>(null);
  const enterTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const [hovered, setHovered] = useState(false);
  const [pos, setPos] = useState<{ left: number; bottom: number } | null>(null);
  const [status, setStatus] = useState<LanStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [starting, setStarting] = useState(false);

  const clearTimers = () => {
    clearTimeout(enterTimer.current);
    clearTimeout(leaveTimer.current);
  };

  useEffect(() => clearTimers, []);

  useEffect(() => {
    if (phoneOpen) setHovered(false);
  }, [phoneOpen]);

  const openPopover = () => {
    clearTimers();
    if (phoneOpen) return;
    enterTimer.current = setTimeout(() => {
      const rect = btnRef.current?.getBoundingClientRect();
      if (rect) {
        setPos({
          left: rect.right + 10,
          bottom: Math.max(12, window.innerHeight - rect.bottom),
        });
      }
      setHovered(true);
      setLoading(true);
      void api
        .lanStatus()
        .then((next) => {
          setStatus(next);
          setPhoneRunning(next.running);
        })
        .catch(() => {})
        .finally(() => setLoading(false));
    }, 120);
  };

  const scheduleClose = () => {
    clearTimers();
    leaveTimer.current = setTimeout(() => setHovered(false), 180);
  };

  const startFromHover = async () => {
    setStarting(true);
    try {
      const next = await api.lanStart();
      setStatus(next);
      setPhoneRunning(next.running);
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setStarting(false);
    }
  };

  const addr = status?.addresses[0];

  return (
    <div onMouseEnter={openPopover} onMouseLeave={scheduleClose}>
      <button
        ref={btnRef}
        type="button"
        onClick={() => {
          setHovered(false);
          setPhoneOpen(true);
        }}
        title={collapsed ? t("phone.title") : undefined}
        className={cx(
          "flex h-8 w-full items-center gap-2.5 rounded-lg px-2 text-[12.5px] text-fg-2 transition-colors hover:bg-hover hover:text-fg",
          collapsed && "justify-center px-0",
        )}
      >
        <Smartphone size={15} className={cx("shrink-0", phoneRunning && "text-accent")} />
        {!collapsed && (
          <>
            <span className="min-w-0 flex-1 truncate text-left">{t("phone.title")}</span>
            {phoneRunning && <span className="text-[11px] font-medium text-accent">{t("phone.on")}</span>}
          </>
        )}
      </button>

      {hovered && !phoneOpen && pos && (
        <div
          onMouseEnter={clearTimers}
          onMouseLeave={scheduleClose}
          style={{ left: pos.left, bottom: pos.bottom }}
          className="anim-fade fixed z-[65] w-60 rounded-2xl border border-line bg-surface p-3.5 shadow-pop"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-semibold text-fg">{t("phone.title")}</span>
            {status?.running && (
              <span className="tabular text-[11px] text-accent">{t("phone.devices", { n: status.devices })}</span>
            )}
          </div>

          {loading && !status ? (
            <div className="flex justify-center py-8 text-fg-3">
              <Spinner size={16} />
            </div>
          ) : status?.running && addr ? (
            <div className="space-y-2.5">
              <div className="mx-auto w-44">
                <QrCode rows={addr.qr} label={t("phone.scan")} />
              </div>
              <p className="text-center text-[11.5px] text-fg-2">{t("phone.scan")}</p>
              <div className="flex items-center gap-1.5">
                <span className="tabular min-w-0 flex-1 truncate text-[11px] text-fg-3" title={addr.url}>
                  {addr.ip}
                </span>
                <IconButton
                  label={t("phone.copy")}
                  onClick={() =>
                    void navigator.clipboard.writeText(addr.url).then(
                      () => toast(t("phone.copied")),
                      (err) => toast(String(err), "error"),
                    )
                  }
                >
                  <Copy size={13} />
                </IconButton>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setHovered(false);
                    setPhoneOpen(true);
                  }}
                >
                  {t("phone.hoverSettings")}
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              <p className="text-[12px] leading-relaxed text-fg-3">{t("phone.intro")}</p>
              <div className="flex items-center gap-1.5">
                <Button size="sm" variant="primary" className="flex-1" busy={starting} onClick={() => void startFromHover()}>
                  <Smartphone size={13} /> {t("phone.hoverStart")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setHovered(false);
                    setPhoneOpen(true);
                  }}
                >
                  {t("phone.hoverSettings")}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
