import { Activity, AudioLines, Clapperboard, Cloud, Copy, CopyCheck, Film, FolderHeart, FolderOpen, FolderPlus, FolderSync, HardDrive, Heart, Images, Keyboard, MapPin, Minimize2, PanelLeftClose, PanelLeftOpen, PawPrint, Pencil, RefreshCw, Server, Settings, Smartphone, Trash2, Users, Wifi } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import { api, type Job, type LanStatus, type SpaceStats, type StorageLocation } from "../lib/api";
import { useT } from "../lib/i18n";
import { hasInsetTitlebar, revealInDir } from "../lib/platform";
import { type ActiveView, useActivityStore, useUi } from "../lib/store";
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

  const activeJobs = jobs.filter((j) => j.status === "pending" || j.status === "running").length;

  const libraryItems: { view: ActiveView; label: string; icon: typeof Images; count?: number }[] = [
    { view: "timeline", label: t("nav.photos"), icon: Images, count: stats?.total_items },
    { view: "albums", label: t("nav.albums"), icon: FolderHeart, count: stats?.album_count },
    { view: "people", label: t("nav.people"), icon: Users, count: stats?.person_count },
    { view: "pets", label: t("nav.pets"), icon: PawPrint },
    { view: "map", label: t("nav.map"), icon: MapPin, count: geoCount },
    { view: "favorites", label: t("nav.favorites"), icon: Heart, count: stats?.favorite_count },
    { view: "videos", label: t("nav.videos"), icon: Film, count: stats?.video_count },
    { view: "audio", label: t("nav.audio"), icon: AudioLines, count: stats?.audio_count },
  ];

  const studioItems: { view: ActiveView; label: string; icon: typeof Minimize2; count?: number }[] = [
    { view: "vlog", label: t("vlog.nav"), icon: Clapperboard },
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
                          {st.kind !== "r2" && (
                            <ContextItem onSelect={() => setRelocating(st)}>
                              <FolderSync size={14} /> {t("storage.move")}
                            </ContextItem>
                          )}
                          <ContextItem onSelect={() => setRenaming(st)}>
                            <Pencil size={14} /> {t("storage.rename")}
                          </ContextItem>
                          <ContextSeparator />
                          {st.kind !== "r2" && (
                            <ContextItem
                              onSelect={() => {
                                void revealInDir(st.root_path).catch((err) => toast(String(err), "error"));
                              }}
                            >
                              <FolderOpen size={14} /> {t("batch.reveal")}
                            </ContextItem>
                          )}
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
                        title={st.root_path}
                        onClick={() => navigate("timeline", { storageId: st.id })}
                        className={cx(
                          "flex h-8 w-full items-center gap-2.5 rounded-lg px-2 text-[12.5px] transition-colors",
                          active
                            ? "bg-active font-medium text-fg"
                            : "text-fg-2 hover:bg-hover hover:text-fg",
                        )}
                      >
                        <Icon size={14} className={cx("shrink-0", (active || scanning) && "text-accent", scanning && "animate-pulse")} />
                        <span className="min-w-0 flex-1 truncate text-left">{st.name}</span>
                        <span className="tabular text-[11px] text-fg-3">{st.item_count}</span>
                      </button>
                    </ContextMenu>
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
