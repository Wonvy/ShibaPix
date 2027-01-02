import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Clock, Compass, FileUp, MapPin, RotateCcw, Trash2 } from "lucide-react";
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import { api, mapTileUrl } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { isInGcj02Region, projectDisplayCoord, unprojectDisplayCoord } from "../lib/geoCoord";
import { useLang, useT } from "../lib/i18n";
import { isTauri, pickFile } from "../lib/platform";
import { useUi } from "../lib/store";
import { toast } from "./Toast";
import { Button, cx, Field, Modal, Segmented, Select, SettingRow, Switch, TextInput } from "./ui";

type TimeAdjustMode = "shift" | "set" | "filename";

function toLocalDatetimeInput(tsSec: number): string {
  const d = new Date((tsSec > 0 ? tsSec : Math.floor(Date.now() / 1000)) * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function parseLocalDatetimeInput(val: string): number {
  const ms = Date.parse(val);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

export function AdjustTimeModal({
  ids,
  initialTs,
  onClose,
  onDone,
}: {
  ids: string[];
  initialTs?: number;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useT();
  const lang = useLang();
  const [mode, setMode] = useState<TimeAdjustMode>("shift");
  const [sign, setSign] = useState<1 | -1>(1);
  const [days, setDays] = useState(0);
  const [hours, setHours] = useState(8);
  const [minutes, setMinutes] = useState(0);
  const [targetDate, setTargetDate] = useState(() =>
    toLocalDatetimeInput(initialTs ?? Math.floor(Date.now() / 1000)),
  );
  const [stepSecs, setStepSecs] = useState(1);
  const [updateMtime, setUpdateMtime] = useState(false);
  const [preview, setPreview] = useState<{
    updated: number;
    skipped: number;
    previews: { id: string; file_name: string; old_ts: number; new_ts: number }[];
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const offsetSecs = sign * ((days * 86400) + (hours * 3600) + (minutes * 60));
  const baseTs = useMemo(() => parseLocalDatetimeInput(targetDate), [targetDate]);

  useEffect(() => {
    let alive = true;
    const timer = setTimeout(() => {
      void api
        .adjustMediaTime({
          ids,
          mode,
          offset_secs: offsetSecs,
          base_ts: baseTs,
          step_secs: stepSecs,
          dry_run: true,
        })
        .then((res) => {
          if (alive) setPreview(res);
        })
        .catch(() => {
          if (alive) setPreview(null);
        });
    }, 120);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [ids, mode, offsetSecs, baseTs, stepSecs]);

  const applyPresetShift = (totalHours: number) => {
    setSign(totalHours >= 0 ? 1 : -1);
    const absH = Math.abs(totalHours);
    setDays(Math.floor(absH / 24));
    setHours(absH % 24);
    setMinutes(0);
  };

  const submit = async () => {
    setBusy(true);
    try {
      const res = await api.adjustMediaTime({
        ids,
        mode,
        offset_secs: offsetSecs,
        base_ts: baseTs,
        step_secs: stepSecs,
        update_mtime: updateMtime,
        dry_run: false,
      });
      toast(t("time.done", { n: res.updated }));
      onDone();
      onClose();
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const canApply =
    (mode !== "shift" || offsetSecs !== 0) &&
    (mode !== "set" || baseTs > 0) &&
    (preview === null || preview.updated > 0);

  return (
    <Modal
      open
      onClose={onClose}
      title={t("time.title", { n: ids.length })}
      width="max-w-lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" busy={busy} disabled={!canApply} onClick={() => void submit()}>
            {t("common.apply")}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex justify-center">
          <Segmented<TimeAdjustMode>
            value={mode}
            onChange={setMode}
            options={[
              { value: "shift", label: t("time.modeShift") },
              { value: "set", label: t("time.modeSet") },
              { value: "filename", label: t("time.modeFilename") },
            ]}
          />
        </div>

        {mode === "shift" && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {[-24, -8, -1, 1, 8, 24].map((h) => (
                <button
                  key={h}
                  type="button"
                  onClick={() => applyPresetShift(h)}
                  className="tabular rounded-lg bg-hover px-2.5 py-1 text-[11.5px] font-medium text-fg-2 transition hover:bg-active hover:text-fg"
                >
                  {h > 0 ? `+${h}h` : `${h}h`}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-4 gap-2.5">
              <Field label={t("time.direction")}>
                <Select
                  value={String(sign)}
                  onChange={(e) => setSign(Number(e.target.value) < 0 ? -1 : 1)}
                >
                  <option value="1">+ {t("time.forward")}</option>
                  <option value="-1">− {t("time.backward")}</option>
                </Select>
              </Field>
              <Field label={t("time.days")}>
                <TextInput
                  type="number"
                  min={0}
                  value={String(days)}
                  onChange={(e) => setDays(Math.max(0, Number(e.target.value) || 0))}
                />
              </Field>
              <Field label={t("time.hours")}>
                <TextInput
                  type="number"
                  min={0}
                  max={23}
                  value={String(hours)}
                  onChange={(e) => setHours(Math.max(0, Number(e.target.value) || 0))}
                />
              </Field>
              <Field label={t("time.minutes")}>
                <TextInput
                  type="number"
                  min={0}
                  max={59}
                  value={String(minutes)}
                  onChange={(e) => setMinutes(Math.max(0, Number(e.target.value) || 0))}
                />
              </Field>
            </div>
          </div>
        )}

        {mode === "set" && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={t("time.targetDate")}>
              <TextInput
                type="datetime-local"
                step="1"
                value={targetDate}
                onChange={(e) => setTargetDate(e.target.value)}
              />
            </Field>
            {ids.length > 1 && (
              <Field label={t("time.stepSecs")} hint={t("time.stepHint")}>
                <Select value={String(stepSecs)} onChange={(e) => setStepSecs(Number(e.target.value))}>
                  <option value="0">{t("time.stepSame")}</option>
                  <option value="1">+1s</option>
                  <option value="60">+1m</option>
                </Select>
              </Field>
            )}
          </div>
        )}

        {mode === "filename" && (
          <p className="rounded-xl bg-hover px-3.5 py-2.5 text-[12px] leading-relaxed text-fg-2">
            {t("time.filenameHint")}
          </p>
        )}

        <SettingRow label={t("time.updateMtime")} hint={t("time.updateMtimeHint")}>
          <Switch label={t("time.updateMtime")} checked={updateMtime} onChange={setUpdateMtime} />
        </SettingRow>

        {preview && (
          <div>
            <div className="mb-1.5 flex items-center justify-between text-[12px]">
              <span className="font-medium text-fg-2">{t("rename.preview")}</span>
              <span className="tabular text-fg-3">
                {t("time.previewSummary", { updated: preview.updated, skipped: preview.skipped })}
              </span>
            </div>
            {preview.previews.length > 0 ? (
              <div className="max-h-40 space-y-1 overflow-y-auto rounded-xl bg-hover p-3 text-[11.5px]">
                {preview.previews.map((row) => (
                  <div key={row.id} className="flex items-center justify-between gap-2">
                    <span className="min-w-0 flex-1 truncate font-mono text-fg-2">{row.file_name}</span>
                    <span className="tabular shrink-0 text-fg-3">
                      {formatDateTime(row.old_ts, lang)}
                    </span>
                    <span className="text-fg-4">→</span>
                    <span className="tabular shrink-0 font-medium text-accent">
                      {formatDateTime(row.new_ts, lang)}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-xl bg-hover p-3 text-center text-[12px] text-fg-3">
                {t("time.noFilenameMatch")}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

export function LocationPickerModal({
  ids,
  initialLat,
  initialLon,
  initialPlace,
  onClose,
  onDone,
}: {
  ids: string[];
  initialLat?: number | null;
  initialLon?: number | null;
  initialPlace?: string | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useT();
  const lang = useLang();
  const theme = useUi((s) => s.theme);
  const isDark =
    theme === "dark" ||
    (theme === "system" &&
      typeof window !== "undefined" &&
      !window.matchMedia("(prefers-color-scheme: light)").matches);

  const hasInitial =
    typeof initialLat === "number" &&
    typeof initialLon === "number" &&
    Number.isFinite(initialLat) &&
    Number.isFinite(initialLon);

  const [lat, setLat] = useState<number | null>(hasInitial ? initialLat! : null);
  const [lon, setLon] = useState<number | null>(hasInitial ? initialLon! : null);
  const [coordInput, setCoordInput] = useState(
    hasInitial ? `${initialLat!.toFixed(6)}, ${initialLon!.toFixed(6)}` : "",
  );
  const [placeName, setPlaceName] = useState(initialPlace ?? "");
  const [busy, setBusy] = useState(false);

  const mapBoxRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const useGcj02 = lang === "zh" && (lat === null || lon === null || isInGcj02Region(lat, lon));
  const useGcjRef = useRef(useGcj02);
  useGcjRef.current = useGcj02;

  const updatePickedWgs = (wLat: number, wLon: number, panMap = false) => {
    const cLat = Math.max(-85, Math.min(85, wLat));
    const cLon = Math.max(-180, Math.min(180, wLon));
    setLat(cLat);
    setLon(cLon);
    setCoordInput(`${cLat.toFixed(6)}, ${cLon.toFixed(6)}`);
    if (mapRef.current && panMap) {
      const [dLat, dLon] = projectDisplayCoord(cLat, cLon, useGcjRef.current);
      mapRef.current.setView([dLat, dLon], Math.max(mapRef.current.getZoom(), 11));
    }
  };

  useEffect(() => {
    const el = mapBoxRef.current;
    if (!el) return;
    const defaultCenter: [number, number] =
      lat !== null && lon !== null
        ? projectDisplayCoord(lat, lon, useGcjRef.current)
        : lang === "zh"
          ? [34.5, 108.9]
          : [25, 10];
    const defaultZoom = lat !== null && lon !== null ? 13 : lang === "zh" ? 4 : 2;
    const provider = useGcjRef.current
      ? isDark
        ? "amap_dark"
        : "amap"
      : isDark
        ? "osm_dark"
        : "osm";

    const map = L.map(el, {
      center: defaultCenter,
      zoom: defaultZoom,
      zoomControl: true,
      attributionControl: false,
    });
    L.tileLayer(mapTileUrl(provider), { maxZoom: 18 }).addTo(map);
    map.on("click", (ev: L.LeafletMouseEvent) => {
      const [wLat, wLon] = unprojectDisplayCoord(ev.latlng.lat, ev.latlng.lng, useGcjRef.current);
      updatePickedWgs(wLat, wLon, false);
    });
    mapRef.current = map;
    const timer = setTimeout(() => map.invalidateSize(), 60);
    return () => {
      clearTimeout(timer);
      markerRef.current = null;
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDark, lang]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (lat === null || lon === null) {
      if (markerRef.current) {
        markerRef.current.remove();
        markerRef.current = null;
      }
      return;
    }
    const [dLat, dLon] = projectDisplayCoord(lat, lon, useGcj02);
    if (!markerRef.current) {
      const icon = L.divIcon({
        className: "",
        html: `<div style="width:22px;height:22px;border-radius:9999px;background:var(--accent,#e4304d);border:3px solid #fff;box-shadow:0 3px 10px rgba(0,0,0,.38);cursor:grab"></div>`,
        iconSize: [22, 22],
        iconAnchor: [11, 11],
      });
      const mk = L.marker([dLat, dLon], { icon, draggable: true }).addTo(map);
      mk.on("dragend", () => {
        const pos = mk.getLatLng();
        const [wLat, wLon] = unprojectDisplayCoord(pos.lat, pos.lng, useGcjRef.current);
        updatePickedWgs(wLat, wLon, false);
      });
      markerRef.current = mk;
    } else {
      markerRef.current.setLatLng([dLat, dLon]);
    }
  }, [lat, lon, useGcj02]);

  const handleCoordBlur = () => {
    const parts = coordInput
      .split(/[,，\s]+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n));
    if (parts.length >= 2 && Math.abs(parts[0]!) <= 90 && Math.abs(parts[1]!) <= 180) {
      updatePickedWgs(parts[0]!, parts[1]!, true);
    }
  };

  const saveLocation = async () => {
    setBusy(true);
    try {
      const custom = placeName.trim();
      if (lat !== null && lon !== null) {
        await api.setMediaGps(ids, lat, lon, custom || null);
      } else if (custom) {
        await api.setMediaLocation(ids, custom);
      } else {
        await api.setMediaGps(ids, null, null, null);
      }
      toast(t("geo.saved", { n: ids.length }));
      onDone();
      onClose();
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const clearGps = async () => {
    setBusy(true);
    try {
      await api.setMediaGps(ids, null, null, null);
      toast(t("geo.cleared", { n: ids.length }));
      onDone();
      onClose();
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={t("geo.title", { n: ids.length })}
      width="max-w-xl"
      footer={
        <>
          {hasInitial && (
            <Button variant="danger" size="sm" busy={busy} onClick={() => void clearGps()}>
              <Trash2 size={13} /> {t("geo.clear")}
            </Button>
          )}
          <div className="flex-1" />
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            busy={busy}
            disabled={lat === null && !placeName.trim()}
            onClick={() => void saveLocation()}
          >
            {t("common.save")}
          </Button>
        </>
      }
    >
      <div className="space-y-3.5">
        <div className="text-[12px] text-fg-3">{t("geo.pickHint")}</div>
        <div
          ref={mapBoxRef}
          className="h-[260px] w-full overflow-hidden rounded-xl border border-line bg-hover"
        />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t("geo.coordsLabel")}>
            <TextInput
              value={coordInput}
              onChange={(e) => setCoordInput(e.target.value)}
              onBlur={handleCoordBlur}
              onKeyDown={(e) => e.key === "Enter" && handleCoordBlur()}
              placeholder="30.2592, 120.1302"
              className="font-mono text-[12px]"
            />
          </Field>
          <Field label={t("geo.placeNameLabel")} hint={t("geo.placeNameHint")}>
            <div className="flex gap-1.5">
              <TextInput
                value={placeName}
                onChange={(e) => setPlaceName(e.target.value)}
                placeholder={t("geo.placeNamePlaceholder")}
              />
              {placeName.trim() && (
                <Button
                  size="sm"
                  variant="ghost"
                  title={t("geo.resetAutoPlace")}
                  onClick={() => setPlaceName("")}
                >
                  <RotateCcw size={13} />
                </Button>
              )}
            </div>
          </Field>
        </div>
      </div>
    </Modal>
  );
}

export function GpxMatchModal({
  ids,
  onClose,
  onDone,
}: {
  ids?: string[];
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useT();
  const [gpxName, setGpxName] = useState("");
  const [gpxPath, setGpxPath] = useState<string | null>(null);
  const [gpxXml, setGpxXml] = useState<string | null>(null);
  const [maxGapSecs, setMaxGapSecs] = useState(3600);
  const [offsetMinutes, setOffsetMinutes] = useState(0);
  const [overwrite, setOverwrite] = useState(false);
  const [preview, setPreview] = useState<{
    track_points: number;
    candidates: number;
    matched: number;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const chooseGpx = async () => {
    if (isTauri) {
      const picked = await pickFile([{ name: "GPX Track", extensions: ["gpx", "xml"] }]);
      if (picked) {
        setGpxPath(picked);
        setGpxXml(null);
        setGpxName(picked.split(/[\\/]/).pop() ?? picked);
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const onBrowserFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setGpxXml(text);
    setGpxPath(null);
    setGpxName(file.name);
  };

  useEffect(() => {
    if (!gpxPath && !gpxXml) {
      setPreview(null);
      setErrorMsg(null);
      return;
    }
    let alive = true;
    setErrorMsg(null);
    const timer = setTimeout(() => {
      void api
        .matchGpx({
          ...(gpxPath ? { gpx_path: gpxPath } : {}),
          ...(gpxXml ? { gpx_xml: gpxXml } : {}),
          ...(ids && ids.length > 0 ? { ids } : {}),
          max_gap_secs: maxGapSecs,
          camera_offset_secs: offsetMinutes * 60,
          overwrite_existing: overwrite,
          dry_run: true,
        })
        .then((res) => {
          if (alive) setPreview(res);
        })
        .catch((err) => {
          if (alive) {
            setPreview(null);
            setErrorMsg(String(err));
          }
        });
    }, 150);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [gpxPath, gpxXml, ids, maxGapSecs, offsetMinutes, overwrite]);

  const apply = async () => {
    if (!gpxPath && !gpxXml) return;
    setBusy(true);
    try {
      const res = await api.matchGpx({
        ...(gpxPath ? { gpx_path: gpxPath } : {}),
        ...(gpxXml ? { gpx_xml: gpxXml } : {}),
        ...(ids && ids.length > 0 ? { ids } : {}),
        max_gap_secs: maxGapSecs,
        camera_offset_secs: offsetMinutes * 60,
        overwrite_existing: overwrite,
        dry_run: false,
      });
      toast(t("gpx.done", { n: res.updated }));
      onDone();
      onClose();
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={t("gpx.title")}
      width="max-w-md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            busy={busy}
            disabled={!preview || preview.matched === 0}
            onClick={() => void apply()}
          >
            {t("gpx.apply", { n: preview?.matched ?? 0 })}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-[12px] leading-relaxed text-fg-3">{t("gpx.hint")}</p>

        <div className="flex items-center gap-2">
          <Button onClick={() => void chooseGpx()} className="shrink-0">
            <FileUp size={14} /> {t("gpx.chooseFile")}
          </Button>
          <span className={cx("min-w-0 flex-1 truncate font-mono text-[12px]", gpxName ? "text-fg" : "text-fg-3")}>
            {gpxName || t("gpx.noFile")}
          </span>
          <input
            ref={fileInputRef}
            type="file"
            accept=".gpx,.xml"
            className="hidden"
            onChange={(e) => void onBrowserFile(e)}
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label={t("gpx.maxGap")}>
            <Select value={String(maxGapSecs)} onChange={(e) => setMaxGapSecs(Number(e.target.value))}>
              <option value="900">15 min</option>
              <option value="3600">1 h</option>
              <option value="21600">6 h</option>
              <option value="86400">24 h</option>
            </Select>
          </Field>
          <Field label={t("gpx.cameraOffset")}>
            <TextInput
              type="number"
              value={String(offsetMinutes)}
              onChange={(e) => setOffsetMinutes(Number(e.target.value) || 0)}
            />
          </Field>
        </div>

        <SettingRow label={t("gpx.overwrite")} hint={t("gpx.overwriteHint")}>
          <Switch label={t("gpx.overwrite")} checked={overwrite} onChange={setOverwrite} />
        </SettingRow>

        {errorMsg && (
          <div className="rounded-xl bg-danger/10 px-3 py-2 text-[12px] text-danger">{errorMsg}</div>
        )}

        {preview && (
          <div className="flex items-center gap-3 rounded-xl bg-hover px-3.5 py-3 text-[12px]">
            <Compass size={18} className="shrink-0 text-accent" />
            <div className="space-y-0.5">
              <div className="font-medium text-fg">
                {t("gpx.previewMatched", { matched: preview.matched, candidates: preview.candidates })}
              </div>
              <div className="text-[11.5px] text-fg-3">
                {t("gpx.previewPoints", { points: preview.track_points })}
              </div>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

export { Clock, MapPin };
