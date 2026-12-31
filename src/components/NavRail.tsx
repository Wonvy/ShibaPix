import { Activity, Cloud, CopyCheck, Film, FolderHeart, FolderPlus, HardDrive, Heart, Images, Keyboard, MapPin, Minimize2, PanelLeftClose, PanelLeftOpen, PawPrint, Server, Settings, Smartphone, Trash2, Users } from "lucide-react";
import type { Job, SpaceStats, StorageLocation } from "../lib/api";
import { useT } from "../lib/i18n";
import { hasInsetTitlebar } from "../lib/platform";
import { type ActiveView, useUi } from "../lib/store";
import { UpdateButton } from "./UpdateDialog";
import { cx, ICON, IconButton, Tip } from "./ui";

interface NavRailProps {
  storages: StorageLocation[];
  stats: SpaceStats | null;
  geoCount: number;
  jobs: Job[];
  scanningStorageId: string | null;
  onQuickAddLocalFolder: () => void;
}

export function NavRail({
  storages,
  stats,
  geoCount,
  jobs,
  scanningStorageId,
  onQuickAddLocalFolder,
}: NavRailProps) {
  const t = useT();
  const collapsed = useUi((s) => s.sidebarCollapsed);
  const toggleSidebar = useUi((s) => s.toggleSidebar);
  const activeView = useUi((s) => s.activeView);
  const activeStorageId = useUi((s) => s.activeStorageId);
  const navigate = useUi((s) => s.navigate);
  const openSettings = useUi((s) => s.openSettings);
  const setAddStorageOpen = useUi((s) => s.setAddStorageOpen);
  const setTaskDrawerOpen = useUi((s) => s.setTaskDrawerOpen);

  const phoneRunning = useUi((s) => s.phoneRunning);

  const activeJobs = jobs.filter((j) => j.status === "pending" || j.status === "running").length;

  const libraryItems: { view: ActiveView; label: string; icon: typeof Images; count?: number }[] = [
    { view: "timeline", label: t("nav.photos"), icon: Images, count: stats?.total_items },
    { view: "albums", label: t("nav.albums"), icon: FolderHeart, count: stats?.album_count },
    { view: "people", label: t("nav.people"), icon: Users, count: stats?.person_count },
    { view: "pets", label: t("nav.pets"), icon: PawPrint },
    { view: "map", label: t("nav.map"), icon: MapPin, count: geoCount },
    { view: "favorites", label: t("nav.favorites"), icon: Heart, count: stats?.favorite_count },
    { view: "videos", label: t("nav.videos"), icon: Film, count: stats?.video_count },
  ];

  const studioItems: { view: ActiveView; label: string; icon: typeof Minimize2; count?: number }[] = [
    { view: "compress", label: t("nav.compress"), icon: Minimize2 },
    { view: "duplicates", label: t("nav.duplicates"), icon: CopyCheck },
    { view: "storage", label: t("nav.storage"), icon: HardDrive },
    { view: "trash", label: t("trash.title"), icon: Trash2, count: stats?.trash_count },
  ];

  const StorageIcon = (kind: StorageLocation["kind"]) =>
    kind === "r2" ? Cloud : kind === "nas" ? Server : HardDrive;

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
            <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-accent text-white">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <rect x="3" y="6" width="18" height="13" rx="3" />
                <circle cx="12" cy="12.5" r="3.2" />
                <path d="M8 6l1.3-2h5.4L16 6" />
              </svg>
            </span>
            <span className="truncate text-[13.5px] font-semibold tracking-tight text-fg">
              {t("app.name")}
            </span>
          </div>
        )}
        <div className="flex items-center gap-0.5">
          {!collapsed && <UpdateButton />}
          <IconButton
            label={collapsed ? t("nav.expand") : t("nav.collapse")}
            onClick={toggleSidebar}
            muted
          >
            {collapsed ? <PanelLeftOpen {...ICON} /> : <PanelLeftClose {...ICON} />}
          </IconButton>
        </div>
      </div>

      {/* Navigation groups */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        <nav aria-label={t("nav.library")} className="flex flex-col gap-0.5 pt-1">
          {libraryItems.map(({ view, label, icon: Icon, count }) => {
            const active = activeView === view && !activeStorageId;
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
                {!collapsed && (
                  <>
                    <span className="min-w-0 flex-1 truncate text-left">{label}</span>
                    {typeof count === "number" && count > 0 && (
                      <span className="tabular text-[11px] text-fg-3">{count}</span>
                    )}
                  </>
                )}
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

        {collapsed ? (
          <div className="h-5" />
        ) : (
          <div className="px-2 pb-1.5 pt-6 text-[11.5px] text-fg-3">{t("nav.tools")}</div>
        )}
        <nav aria-label={t("nav.tools")} className="flex flex-col gap-0.5">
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

        {/* Referenced Folders / Storages */}
        {!collapsed && (
          <>
            <div className="flex items-center justify-between px-2 pb-1 pt-6">
              <span className="text-[11.5px] text-fg-3">{t("nav.folders")}</span>
              <div className="flex items-center gap-0.5">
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
            <div className="flex flex-col gap-0.5">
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
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => navigate("timeline", { storageId: st.id })}
                      className={cx(
                        "flex h-8 items-center gap-2.5 rounded-lg px-2 text-[12.5px] transition-colors",
                        active
                          ? "bg-active font-medium text-fg"
                          : "text-fg-2 hover:bg-hover hover:text-fg",
                      )}
                    >
                      <Icon size={14} className={cx("shrink-0", (active || scanning) && "text-accent", scanning && "animate-pulse")} />
                      <span className="min-w-0 flex-1 truncate text-left">{st.name}</span>
                      <span className="tabular text-[11px] text-fg-3">{st.item_count}</span>
                    </button>
                  );
                })
              )}
            </div>
          </>
        )}
      </div>

      {/* Bottom footer: Task Queue + Settings */}
      <div className="flex shrink-0 flex-col gap-0.5 p-2">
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
        <button
          type="button"
          onClick={() => useUi.getState().setPhoneOpen(true)}
          title={collapsed ? t("phone.title") : undefined}
          className={cx(
            "flex h-8 items-center gap-2.5 rounded-lg px-2 text-[12.5px] text-fg-2 transition-colors hover:bg-hover hover:text-fg",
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
      </div>
    </aside>
  );
}
