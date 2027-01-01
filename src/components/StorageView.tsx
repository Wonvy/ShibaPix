import {
  Cloud,
  FolderOpen,
  FolderSync,
  HardDrive,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  Wifi,
} from "lucide-react";
import { useState } from "react";
import { api, type SpaceStats, type StorageLocation } from "../lib/api";
import { useT } from "../lib/i18n";
import { formatSize, pickDirectory, revealInDir } from "../lib/platform";
import { toast } from "./Toast";
import { Badge, Button, Modal, PageHeader } from "./ui";

interface StorageViewProps {
  stats: SpaceStats | null;
  onAddStorage: () => void;
  onRefresh: () => void;
}

export function StorageView({ stats, onAddStorage, onRefresh }: StorageViewProps) {
  const t = useT();
  const [removing, setRemoving] = useState<StorageLocation | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [clearingCache, setClearingCache] = useState(false);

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

  const relocate = async (st: StorageLocation) => {
    const path = await pickDirectory();
    if (!path) return;
    try {
      const { ok } = await api.relocateStorage(st.id, path);
      toast(t(ok ? "storage.moved" : "storage.notThere"), ok ? "normal" : "error");
      onRefresh();
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const clearCache = async () => {
    setClearingCache(true);
    try {
      const res = await api.clearThumbCache();
      toast(`Cleared ${formatSize(res.freed_bytes)}`);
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
          sub={`${stats?.storages.length ?? 0} storages`}
        />
        <Stat
          label={t("storage.totalFiles")}
          value={String(stats?.total_items ?? 0)}
          sub={
            (stats?.audio_count ?? 0) > 0
              ? `${stats?.image_count ?? 0} photos · ${stats?.video_count ?? 0} videos · ${stats?.audio_count ?? 0} audio`
              : `${stats?.image_count ?? 0} photos · ${stats?.video_count ?? 0} videos`
          }
        />
        <Stat
          label={t("storage.savedSpace")}
          value={formatSize(stats?.saved_bytes ?? 0)}
          sub={`${stats?.compressed_items ?? 0} compressed`}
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
            No storage locations added yet. Click &ldquo;{t("storage.add")}&rdquo; to reference a local folder, NAS, or Cloudflare R2 bucket.
          </div>
        ) : (
          <div className="divide-y divide-line">
            {(stats?.storages ?? []).map((st) => {
              const Icon = st.kind === "r2" ? Cloud : st.kind === "nas" ? Server : HardDrive;
              const kindLabel =
                st.kind === "r2"
                  ? t("storage.r2")
                  : st.kind === "nas"
                    ? t("storage.nas")
                    : t("storage.local");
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
                        {st.item_count} files · {formatSize(st.total_bytes)}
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
                      onClick={async () => {
                        await api.scanStorage(st.id);
                        toast("Scanning started");
                      }}
                    >
                      <RefreshCw size={12} /> {t("storage.scan")}
                    </Button>
                    {st.kind !== "r2" && (
                      <Button size="sm" variant="ghost" title={t("storage.moveHint")} onClick={() => void relocate(st)}>
                        <FolderSync size={12} /> {t("storage.move")}
                      </Button>
                    )}
                    {st.kind !== "r2" && (
                      <Button size="sm" variant="ghost" onClick={() => void revealInDir(st.root_path)}>
                        <FolderOpen size={12} />
                      </Button>
                    )}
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
        <div>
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

      {/* Confirm remove storage reference */}
      <Modal
        open={Boolean(removing)}
        onClose={() => setRemoving(null)}
        title={t("storage.remove")}
        width="max-w-sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setRemoving(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              onClick={async () => {
                if (!removing) return;
                await api.removeStorage(removing.id);
                setRemoving(null);
                onRefresh();
              }}
            >
              {t("common.confirm")}
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-fg-2">{t("storage.removeConfirm")}</p>
      </Modal>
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
