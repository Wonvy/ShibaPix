import {
  Aperture,
  Camera,
  FolderOpen,
  FolderSync,
  HardDrive,
  MapPin,
  Mountain,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  Sparkles,
  Trash2,
  Wifi,
} from "lucide-react";
import { useEffect, useState } from "react";
import { api, type PhotographyStats, type SpaceStats, type StatBucket, type StorageLocation } from "../lib/api";
import { formatLocation } from "../lib/format";
import { useLang, useT } from "../lib/i18n";
import { formatSize, revealInDir } from "../lib/platform";
import { RelocateStorageModal, RemoveStorageModal, RenameStorageModal } from "./StorageDialogs";
import { toast } from "./Toast";
import { Badge, Button, PageHeader } from "./ui";

interface StorageViewProps {
  stats: SpaceStats | null;
  onAddStorage: () => void;
  onRefresh: () => void;
  onOpenPhoto?: (id: string) => void;
}

export function StorageView({ stats, onAddStorage, onRefresh, onOpenPhoto }: StorageViewProps) {
  const t = useT();
  const lang = useLang();
  const [relocating, setRelocating] = useState<StorageLocation | null>(null);
  const [renaming, setRenaming] = useState<StorageLocation | null>(null);
  const [removing, setRemoving] = useState<StorageLocation | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [clearingCache, setClearingCache] = useState(false);
  const [photoStats, setPhotoStats] = useState<PhotographyStats | null>(null);

  useEffect(() => {
    let alive = true;
    void api
      .photographyStats()
      .then((res) => alive && setPhotoStats(res))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [stats?.total_items]);

  const testLocation = async (st: StorageLocation) => {
    setTestingId(st.id);
    try {
      const res = await api.testStorage({ id: st.id });
      toast(res.message, res.ok ? "normal" : "error");
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setTestingId(null);
    }
  };

  const clearCache = async () => {
    setClearingCache(true);
    try {
      const res = await api.clearThumbCache();
      toast(t("storage.cacheCleared", { size: formatSize(res.freed_bytes) }));
      onRefresh();
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setClearingCache(false);
    }
  };

  const maxFormatBytes = Math.max(1, ...(stats?.by_format.map((f) => f.bytes) ?? [1]));

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-10 pt-2">
      <PageHeader hint={t("storage.subtitle")}>
        <Button variant="primary" onClick={onAddStorage}>
          <Plus size={14} /> {t("storage.add")}
        </Button>
      </PageHeader>

      {/* Key figures */}
      <div className="mb-10 grid grid-cols-2 gap-x-6 gap-y-7 lg:grid-cols-4">
        <Stat
          label={t("storage.totalSpace")}
          value={formatSize(stats?.total_bytes ?? 0)}
          sub={t("storage.storagesCount", { n: stats?.storages.length ?? 0 })}
        />
        <Stat
          label={t("storage.totalFiles")}
          value={String(stats?.total_items ?? 0)}
          sub={
            (stats?.audio_count ?? 0) > 0
              ? t("storage.filesBreakdownAudio", {
                  photos: stats?.image_count ?? 0,
                  videos: stats?.video_count ?? 0,
                  audio: stats?.audio_count ?? 0,
                })
              : t("storage.filesBreakdown", {
                  photos: stats?.image_count ?? 0,
                  videos: stats?.video_count ?? 0,
                })
          }
        />
        <Stat
          label={t("storage.savedSpace")}
          value={formatSize(stats?.saved_bytes ?? 0)}
          sub={t("storage.compressedCount", { n: stats?.compressed_items ?? 0 })}
        />
        <Stat
          label={t("storage.cacheSpace")}
          value={formatSize(stats?.cache_bytes ?? 0)}
          sub={
            <button
              type="button"
              disabled={clearingCache}
              onClick={() => void clearCache()}
              className="underline decoration-line-strong underline-offset-3 transition-colors hover:text-fg disabled:opacity-50"
            >
              {t("storage.clearCache")}
            </button>
          }
        />
      </div>

      {/* Storage Locations */}
      <div className="mb-10">
        <div className="mb-1 text-[14px] font-medium text-fg">{t("storage.locations")}</div>

        {(stats?.storages ?? []).length === 0 ? (
          <div className="p-8 text-center text-[13px] text-fg-3">
            {t("storage.emptyLocations")}
          </div>
        ) : (
          <div className="divide-y divide-line">
            {(stats?.storages ?? []).map((st) => {
              const Icon = st.kind === "nas" ? Server : HardDrive;
              const kindLabel = st.kind === "nas" ? t("storage.nas") : t("storage.local");
              return (
                <div key={st.id} className="flex flex-wrap items-center justify-between gap-3 py-3.5">
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <Icon size={18} strokeWidth={1.5} className="mt-px shrink-0 text-fg-3" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[13px] font-medium text-fg">{st.name}</span>
                        <Badge tone="neutral">{kindLabel}</Badge>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11.5px] text-fg-3">
                        {st.root_path}
                      </div>
                      <div className="tabular mt-1 text-[12px] text-fg-2">
                        {t("storage.locationFiles", {
                          n: st.item_count,
                          size: formatSize(st.total_bytes),
                        })}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="ghost"
                      busy={testingId === st.id}
                      onClick={() => void testLocation(st)}
                    >
                      <Wifi size={12} /> {t("storage.test")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        void api
                          .scanStorage(st.id)
                          .then(() => toast(t("storage.scanStarted", { name: st.name })))
                          .catch((err) => toast(String(err), "error"));
                      }}
                    >
                      <RefreshCw size={12} /> {t("storage.scan")}
                    </Button>
                    <Button size="sm" variant="ghost" title={t("storage.moveHint")} onClick={() => setRelocating(st)}>
                      <FolderSync size={12} /> {t("storage.move")}
                    </Button>
                    <Button size="sm" variant="ghost" title={t("storage.rename")} onClick={() => setRenaming(st)}>
                      <Pencil size={12} />
                    </Button>
                    <Button size="sm" variant="ghost" title={t("batch.reveal")} onClick={() => void revealInDir(st.root_path)}>
                      <FolderOpen size={12} />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="hover:text-danger"
                      onClick={() => setRemoving(st)}
                    >
                      <Trash2 size={12} />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Format Breakdown */}
      {(stats?.by_format ?? []).length > 0 && (
        <div className="mb-10">
          <div className="mb-4 text-[14px] font-medium text-fg">{t("storage.formatBreakdown")}</div>
          <div className="space-y-2.5">
            {stats!.by_format.map((row) => (
              <div key={`${row.media_type}-${row.format}`} className="flex items-center gap-3">
                <span className="w-16 text-[12px] font-medium uppercase text-fg-2">{row.format}</span>
                <div className="h-1 flex-1 overflow-hidden rounded-full bg-hover">
                  <div
                    className="h-full rounded-full bg-accent"
                    style={{ width: `${Math.max(2, Math.round((row.bytes / maxFormatBytes) * 100))}%` }}
                  />
                </div>
                <span className="tabular w-24 text-right text-[12px] text-fg-2">
                  {formatSize(row.bytes)}
                </span>
                <span className="tabular w-14 text-right text-[11.5px] text-fg-3">
                  {row.count}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Personal Photography Overview Dashboard */}
      {photoStats && photoStats.total_photos > 0 && (
        <section className="space-y-5 border-t border-line pt-8">
          <div>
            <h2 className="text-[15px] font-semibold text-fg">{t("photoStats.title")}</h2>
            <p className="mt-0.5 text-[12px] text-fg-3">{t("photoStats.subtitle")}</p>
          </div>

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-xl border border-line bg-surface/60 p-3.5">
              <div className="flex items-center gap-1.5 text-[11.5px] text-fg-3">
                <MapPin size={13} className="text-sky-500" />
                <span>{t("photoStats.geotagged")}</span>
              </div>
              <div className="tabular mt-1.5 text-[20px] font-semibold text-fg">
                {photoStats.geotagged_count.toLocaleString()}
              </div>
              <div className="mt-0.5 text-[11px] text-fg-3">
                {Math.round((photoStats.geotagged_count / Math.max(1, photoStats.total_photos)) * 100)}%
              </div>
            </div>

            <div className="rounded-xl border border-line bg-surface/60 p-3.5">
              <div className="flex items-center gap-1.5 text-[11.5px] text-fg-3">
                <Camera size={13} className="text-accent" />
                <span>{t("photoStats.places")}</span>
              </div>
              <div className="tabular mt-1.5 text-[20px] font-semibold text-fg">
                {photoStats.unique_places.toLocaleString()}
              </div>
              <div className="mt-0.5 text-[11px] text-fg-3">
                {photoStats.cameras[0]?.label ?? "—"}
              </div>
            </div>

            <div className="rounded-xl border border-line bg-surface/60 p-3.5">
              <div className="flex items-center gap-1.5 text-[11.5px] text-fg-3">
                <Sparkles size={13} className="text-amber-500" />
                <span>{t("photoStats.edited")}</span>
              </div>
              <div className="tabular mt-1.5 text-[20px] font-semibold text-fg">
                {photoStats.edited_count.toLocaleString()}
              </div>
              <div className="mt-0.5 text-[11px] text-fg-3">
                {photoStats.lenses[0]?.label ?? "—"}
              </div>
            </div>

            {photoStats.highest_altitude ? (
              <button
                type="button"
                onClick={() => onOpenPhoto?.(photoStats.highest_altitude!.media_id)}
                className="group rounded-xl border border-line bg-surface/60 p-3.5 text-left transition-colors hover:border-accent/50 hover:bg-hover/60"
              >
                <div className="flex items-center justify-between text-[11.5px] text-fg-3">
                  <span className="flex items-center gap-1.5">
                    <Mountain size={13} className="text-emerald-500" />
                    <span>{t("photoStats.highestAlt")}</span>
                  </span>
                  <span className="text-[10.5px] text-accent opacity-0 transition-opacity group-hover:opacity-100">
                    {t("photoStats.highestAltHint")}
                  </span>
                </div>
                <div className="tabular mt-1.5 text-[20px] font-semibold text-fg">
                  {photoStats.highest_altitude.altitude_m.toLocaleString(undefined, {
                    maximumFractionDigits: 1,
                  })}{" "}
                  m
                </div>
                <div className="mt-0.5 truncate text-[11px] text-fg-3">
                  {formatLocation(photoStats.highest_altitude.location_name, lang) ||
                    photoStats.highest_altitude.file_name}
                </div>
              </button>
            ) : (
              <div className="rounded-xl border border-line bg-surface/60 p-3.5">
                <div className="flex items-center gap-1.5 text-[11.5px] text-fg-3">
                  <Aperture size={13} className="text-fg-3" />
                  <span>{t("photoStats.highestAlt")}</span>
                </div>
                <div className="tabular mt-1.5 text-[20px] font-semibold text-fg">—</div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {photoStats.focal_buckets.length > 0 && (
              <DistributionCard title={t("photoStats.focalDist")} buckets={photoStats.focal_buckets} />
            )}
            {photoStats.aperture_buckets.length > 0 && (
              <DistributionCard title={t("photoStats.apertureDist")} buckets={photoStats.aperture_buckets} />
            )}
            {photoStats.iso_buckets.length > 0 && (
              <DistributionCard title={t("photoStats.isoDist")} buckets={photoStats.iso_buckets} />
            )}
            {photoStats.years.length > 0 && (
              <YearTrendCard title={t("photoStats.yearDist")} buckets={photoStats.years} />
            )}
            {photoStats.cameras.length > 0 && (
              <DistributionCard title={t("photoStats.topCameras")} buckets={photoStats.cameras} wideLabel />
            )}
            {photoStats.lenses.length > 0 && (
              <DistributionCard title={t("photoStats.topLenses")} buckets={photoStats.lenses} wideLabel />
            )}
          </div>
        </section>
      )}

      <RelocateStorageModal storage={relocating} onClose={() => setRelocating(null)} onDone={onRefresh} />
      <RenameStorageModal storage={renaming} onClose={() => setRenaming(null)} onDone={onRefresh} />
      <RemoveStorageModal storage={removing} onClose={() => setRemoving(null)} onRemoved={() => onRefresh()} />
    </div>
  );
}

function DistributionCard({
  title,
  buckets,
  wideLabel = false,
}: {
  title: string;
  buckets: StatBucket[];
  wideLabel?: boolean;
}) {
  const max = Math.max(1, ...buckets.map((b) => b.count));
  return (
    <div className="rounded-xl border border-line bg-surface/50 p-4">
      <div className="mb-3 text-[12.5px] font-medium text-fg">{title}</div>
      <div className="space-y-2">
        {buckets.map((b) => (
          <div key={b.label} className="flex items-center gap-3 text-[12px]">
            <span
              title={b.label}
              className={wideLabel ? "w-36 shrink-0 truncate text-fg-2" : "tabular w-18 shrink-0 text-fg-2"}
            >
              {b.label}
            </span>
            <div className="h-2 flex-1 overflow-hidden rounded-full bg-hover">
              <div
                className="h-full rounded-full bg-accent/85 transition-all"
                style={{ width: `${b.count > 0 ? Math.max(3, Math.round((b.count / max) * 100)) : 0}%` }}
              />
            </div>
            <span className="tabular w-12 shrink-0 text-right text-[11.5px] text-fg-3">
              {b.count.toLocaleString()}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function YearTrendCard({ title, buckets }: { title: string; buckets: StatBucket[] }) {
  const max = Math.max(1, ...buckets.map((b) => b.count));
  return (
    <div className="rounded-xl border border-line bg-surface/50 p-4">
      <div className="mb-3 text-[12.5px] font-medium text-fg">{title}</div>
      <div className="flex h-32 items-end gap-2 pt-4">
        {buckets.map((b) => {
          const pct = Math.max(8, Math.round((b.count / max) * 100));
          return (
            <div key={b.label} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1">
              <span className="tabular text-[10px] text-fg-3">{b.count}</span>
              <div className="flex w-full flex-1 items-end justify-center">
                <div
                  className="w-full max-w-[34px] rounded-t-md bg-accent/85 transition-all"
                  style={{ height: `${pct}%` }}
                />
              </div>
              <span className="tabular text-[11px] font-medium text-fg-2">{b.label}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  sub,
}: {
  label: string;
  value: string;
  sub: React.ReactNode;
}) {
  return (
    <div>
      <div className="text-[12px] text-fg-3">{label}</div>
      <div className="tabular mt-1.5 text-[24px] font-semibold tracking-tight text-fg">{value}</div>
      <div className="mt-1 text-[11.5px] text-fg-3">{sub}</div>
    </div>
  );
}
