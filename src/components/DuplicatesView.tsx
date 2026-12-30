import { Check, CopyCheck, ScanSearch, Sparkles, Trash2 } from "lucide-react";
import { useState } from "react";
import { api, type DuplicateGroup, thumbUrl } from "../lib/api";
import { useT } from "../lib/i18n";
import { formatSize } from "../lib/platform";
import { toast } from "./Toast";
import { Badge, Button, cx, Select } from "./ui";

interface DuplicatesViewProps {
  onRefreshLibrary: () => void;
}

export function DuplicatesView({ onRefreshLibrary }: DuplicatesViewProps) {
  const t = useT();
  const [groups, setGroups] = useState<DuplicateGroup[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scannedOnce, setScannedOnce] = useState(false);
  const [maxHamming, setMaxHamming] = useState(6);
  const [selected, setSelected] = useState<string[]>([]);

  const runScan = async () => {
    setScanning(true);
    setSelected([]);
    try {
      const res = await api.scanDuplicates(maxHamming);
      setGroups(res);
      setScannedOnce(true);
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setScanning(false);
    }
  };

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
      toast(`${res.succeeded} moved to trash`);
      setSelected([]);
      onRefreshLibrary();
      await runScan();
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const totalReclaimable = groups.reduce((acc, g) => acc + g.reclaimable_bytes, 0);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[18px] font-semibold tracking-tight text-fg">{t("dup.title")}</h2>
          <p className="mt-0.5 text-[12.5px] text-fg-3">{t("dup.subtitle")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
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
          <Button variant="primary" busy={scanning} onClick={() => void runScan()}>
            <ScanSearch size={14} /> {t("dup.scan")}
          </Button>
        </div>
      </div>

      {groups.length > 0 && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3">
          <div className="flex items-center gap-3">
            <Badge tone="accent">{groups.length} groups</Badge>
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
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-line-strong py-20 text-center">
          <CopyCheck size={34} strokeWidth={1.5} className="mb-3 text-fg-3" />
          <p className="text-[13.5px] text-fg-2">
            {scannedOnce ? t("dup.empty") : t("dup.subtitle")}
          </p>
          {!scannedOnce && (
            <Button variant="primary" className="mt-4" busy={scanning} onClick={() => void runScan()}>
              <ScanSearch size={14} /> {t("dup.scan")}
            </Button>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {groups.map((g) => (
            <div key={g.group_key} className="rounded-xl border border-line bg-surface p-4">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Badge tone={g.match_type === "exact" ? "danger" : "warning"}>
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
                    <div
                      key={item.id}
                      onClick={() =>
                        setSelected((prev) =>
                          prev.includes(item.id)
                            ? prev.filter((x) => x !== item.id)
                            : [...prev, item.id],
                        )
                      }
                      className={cx(
                        "cursor-pointer overflow-hidden rounded-lg border bg-bg transition",
                        checked ? "border-danger ring-1 ring-danger" : "border-line hover:border-line-strong",
                      )}
                    >
                      <div className="relative aspect-[4/3] bg-hover">
                        <img
                          src={thumbUrl(item.id, "sm")}
                          alt={item.file_name}
                          className="size-full object-cover"
                        />
                        {idx === 0 && (
                          <span className="absolute left-2 top-2 rounded bg-emerald-600/90 px-1.5 py-0.5 text-[10.5px] font-medium text-white">
                            {t("dup.bestBadge")}
                          </span>
                        )}
                        <span
                          className={cx(
                            "absolute right-2 top-2 flex size-5 items-center justify-center rounded-full border",
                            checked
                              ? "border-danger bg-danger text-white"
                              : "border-white/80 bg-black/35 text-transparent",
                          )}
                        >
                          <Check size={11} strokeWidth={3} />
                        </span>
                      </div>
                      <div className="p-2.5 text-[12px]">
                        <div className="truncate font-medium text-fg">{item.file_name}</div>
                        <div className="tabular mt-0.5 text-[11px] text-fg-3">
                          {item.width}×{item.height} · {formatSize(item.size_bytes)}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[10.5px] text-fg-4">
                          {item.rel_path}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
