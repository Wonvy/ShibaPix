import { FolderOpen } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api, type GridItem, type MediaItem, mediaUrl, type PhotoInfo } from "../lib/api";
import { loadPicture } from "../lib/compose";
import { formatDateTime } from "../lib/format";
import { computeHistogram, type Histogram, histogramHeights } from "../lib/histogram";
import { type MessageKey, useLang, useT } from "../lib/i18n";
import { formatDuration, formatSize } from "../lib/platform";
import { revealMediaWithFeedback } from "../lib/reveal";
import { useUi } from "../lib/store";
import { PhotoColorCard } from "./ColorSwatches";
import { cx } from "./ui";

/** Shown on the photo at all times, so its colours are fixed rather than themed. */
const CHANNELS = { r: "#e5484d", g: "#46c47c", b: "#4c8dff", luma: "#d5d7dc" } as const;
type Channel = keyof typeof CHANNELS;

export const formatShutter = (s: number) => (s >= 0.4 ? `${+s.toFixed(1)}s` : `1/${Math.round(1 / s)}`);
const signed = (n: number, digits: number) => `${n > 0 ? "+" : ""}${+n.toFixed(digits)}`;
const percent = (n: number) => `${(n * 100).toFixed(n < 0.1 ? 1 : 0)}%`;

/** Measure the picture itself; nearest-neighbour sampling keeps clipped pixels clipped. */
async function measure(id: string): Promise<Histogram> {
  const img = await loadPicture(mediaUrl(id));
  const scale = Math.min(1, 900 / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return computeHistogram(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
}

function HistogramPlot({ data, channels, height }: { data: Histogram; channels: Channel[]; height: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const paths = useMemo(() => {
    const heights = histogramHeights(channels.map((c) => data[c]));
    return heights.map((h) => `M0 100 ${h.map((v, i) => `L${i} ${(100 - v * 100).toFixed(2)}`).join("")} L255 100Z`);
  }, [data, channels]);

  return (
    <div
      className="relative"
      onPointerMove={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        setHover(Math.max(0, Math.min(255, Math.round(((e.clientX - box.left) / box.width) * 255))));
      }}
      onPointerLeave={() => setHover(null)}
    >
      <svg
        viewBox="0 0 255 100"
        preserveAspectRatio="none"
        className="block w-full overflow-hidden rounded-md bg-white/[0.05]"
        style={{ height }}
        aria-hidden
      >
        {[64, 128, 191].map((x) => (
          <line key={x} x1={x} x2={x} y1="0" y2="100" stroke="rgb(255 255 255 / 0.08)" vectorEffect="non-scaling-stroke" />
        ))}
        {channels.map((c, i) => (
          <path
            key={c}
            d={paths[i]}
            fill={CHANNELS[c]}
            fillOpacity={channels.length > 1 ? 0.5 : 0.75}
            stroke={CHANNELS[c]}
            strokeWidth="1"
            vectorEffect="non-scaling-stroke"
            style={{ mixBlendMode: "screen" }}
          />
        ))}
        {hover !== null && (
          <line x1={hover} x2={hover} y1="0" y2="100" stroke="white" strokeOpacity="0.7" vectorEffect="non-scaling-stroke" />
        )}
      </svg>
      {hover !== null && (
        <div
          className="tabular pointer-events-none absolute top-1 whitespace-nowrap rounded bg-black/80 px-1.5 py-0.5 text-[10.5px] text-white"
          style={hover < 128 ? { left: `calc(${(hover / 255) * 100}% + 6px)` } : { right: `calc(${100 - (hover / 255) * 100}% + 6px)` }}
        >
          {hover}
          {channels.map((c) => (
            <span key={c} className="ml-1.5 text-white/70">
              {c === "luma" ? "Y" : c.toUpperCase()} {((data[c][hover]! / data.pixels) * 100).toFixed(2)}%
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  if (value === null || value === undefined || value === "") return null;
  return (
    <div className="flex items-baseline justify-between gap-4 py-[3px] text-[12px]">
      <span className="shrink-0 text-white/50">{label}</span>
      <span className="tabular min-w-0 break-words text-right text-white/90">{value}</span>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string | null }) {
  return (
    <div>
      <div className="tabular text-[15px] font-medium text-white">{value ?? "–"}</div>
      <div className="mt-0.5 text-[10.5px] text-white/50">{label}</div>
    </div>
  );
}

const RGB: Channel[] = ["r", "g", "b"];

export function PhotoInfoPanel({ item }: { item: GridItem }) {
  const t = useT();
  const lang = useLang();
  const advanced = useUi((s) => s.infoAdvanced);
  const setAdvanced = useUi((s) => s.setInfoAdvanced);
  const [detail, setDetail] = useState<MediaItem | null>(null);
  const [info, setInfo] = useState<PhotoInfo | null>(null);
  const [histogram, setHistogram] = useState<Histogram | "error" | null>(null);
  const isImage = item.media_type === "image";

  useEffect(() => {
    let alive = true;
    setDetail(null);
    setInfo(null);
    setHistogram(null);
    // Wait a moment, so paging quickly through photos does not queue work for each of them.
    const timer = setTimeout(() => {
      void api.getMediaDetail(item.id).then((d) => alive && setDetail(d.item)).catch(() => {});
      if (!isImage) return;
      void api.photoInfo(item.id).then((i) => alive && setInfo(i)).catch(() => {});
      measure(item.id)
        .then((h) => alive && setHistogram(h))
        .catch(() => alive && setHistogram("error"));
    }, 150);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [item.id, isImage]);

  const named = (group: string, value: number | null | undefined) => {
    if (value === null || value === undefined) return null;
    const key = `info.${group}.${value}`;
    const text = t(key as MessageKey);
    return text === key ? String(value) : text;
  };
  const megapixels = (item.width * item.height) / 1e6;
  const focal = info?.focal_length ? `${+info.focal_length.toFixed(1)}mm` : null;
  const measured = histogram && histogram !== "error" ? histogram : null;

  return (
    <aside
      className="anim-fade flex w-[300px] shrink-0 flex-col border-l border-white/[0.07] bg-[#141518] text-white"
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="flex h-11 shrink-0 items-center justify-between px-4">
        <span className="text-[13px] font-medium">{t("info.title")}</span>
        <div role="radiogroup" className="flex rounded-lg bg-white/[0.07] p-0.5">
          {[false, true].map((mode) => (
            <button
              key={String(mode)}
              type="button"
              role="radio"
              aria-checked={advanced === mode}
              onClick={() => setAdvanced(mode)}
              className={cx(
                "rounded-md px-2.5 py-0.5 text-[11.5px] transition-colors",
                advanced === mode ? "bg-white/15 text-white" : "text-white/55 hover:text-white",
              )}
            >
              {t(mode ? "info.advanced" : "info.basic")}
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 pb-6 pt-1">
        <div>
          <div className="break-all text-[13px] font-medium">{item.file_name}</div>
          <div className="tabular mt-1 text-[12px] text-white/55">{formatDateTime(item.taken_at, lang)}</div>
          {detail && (detail.camera_model || detail.lens_model) && (
            <div className="mt-2.5 text-[12.5px]">
              <div>{cameraName(detail)}</div>
              {detail.lens_model && <div className="mt-0.5 text-[11.5px] text-white/55">{detail.lens_model}</div>}
            </div>
          )}
        </div>

        {isImage && (
          <section>
            {measured ? (
              <>
                <HistogramPlot data={measured} channels={RGB} height={84} />
                <div className="mt-1.5 flex items-center justify-between text-[10.5px] text-white/50">
                  <span>{t("info.shadows")}</span>
                  <span className="flex gap-2.5">
                    {RGB.map((c) => (
                      <span key={c} className="flex items-center gap-1">
                        <span className="size-1.5 rounded-full" style={{ background: CHANNELS[c] }} />
                        {c.toUpperCase()}
                      </span>
                    ))}
                  </span>
                  <span>{t("info.highlights")}</span>
                </div>
              </>
            ) : (
              <div className="flex h-[84px] items-center justify-center rounded-md bg-white/[0.05] text-[11.5px] text-white/50">
                {histogram === "error" ? t("info.histogramFailed") : t("common.loading")}
              </div>
            )}
          </section>
        )}

        {detail?.color_palette && item.media_type !== "audio" && (
          <section className="space-y-1.5">
            <div className="text-[11px] text-white/50">{t("inspector.palette")}</div>
            <PhotoColorCard
              palette={detail.color_palette}
              buckets={detail.color_buckets}
              darkOverlay
            />
          </section>
        )}

        {isImage && (
          <section className="grid grid-cols-3 gap-x-2 gap-y-3">
            <Stat label={t("info.shutter")} value={info?.exposure_time ? formatShutter(info.exposure_time) : null} />
            <Stat label={t("info.aperture")} value={info?.f_number ? `f/${+info.f_number.toFixed(1)}` : null} />
            <Stat label="ISO" value={info?.iso ? String(info.iso) : null} />
            <Stat label={t("info.focal")} value={focal} />
            <Stat
              label={t("info.bias")}
              value={typeof info?.exposure_bias === "number" ? `${signed(info.exposure_bias, 1)} EV` : null}
            />
            <Stat
              label={t("info.lightValue")}
              value={typeof info?.light_value === "number" ? `${info.light_value.toFixed(1)}` : null}
            />
          </section>
        )}

        {advanced && measured && (
          <section className="space-y-2.5">
            {(["luma", "r", "g", "b"] as Channel[]).map((c) => (
              <div key={c}>
                <div className="mb-1 text-[10.5px] text-white/50">{t(`info.channel.${c}` as MessageKey)}</div>
                <HistogramPlot data={measured} channels={SINGLE[c]} height={40} />
              </div>
            ))}
            <div>
              <Row label={t("info.mean")} value={percent(measured.mean)} />
              <Row label={t("info.clippedShadows")} value={percent(measured.shadows)} />
              <Row label={t("info.clippedHighlights")} value={percent(measured.highlights)} />
            </div>
          </section>
        )}

        <section>
          {item.width > 0 && (
            <Row
              label={t("info.dimensions")}
              value={`${item.width} × ${item.height}${isImage ? ` · ${megapixels.toFixed(1)} MP` : ""}`}
            />
          )}
          {!isImage && item.duration_ms ? (
            <Row label={t("inspector.duration")} value={formatDuration(item.duration_ms)} />
          ) : null}
          {!isImage && detail?.video_codec && (
            <Row label={t("inspector.videoCodec")} value={detail.video_codec} />
          )}
          {!isImage && detail?.audio_codec && (
            <Row label={t("inspector.audioCodec")} value={detail.audio_codec} />
          )}
          {!isImage && detail?.bitrate ? (
            <Row label={t("inspector.bitrate")} value={`${Math.round(detail.bitrate / 1000)} kbps`} />
          ) : null}
          <Row label={t("info.file")} value={`${item.format.toUpperCase()} · ${formatSize(item.size_bytes)}`} />
          {advanced && (
            <>
              <Row label={t("info.focal35")} value={info?.focal_length_35mm ? `${info.focal_length_35mm}mm` : null} />
              <Row label={t("info.program")} value={named("program", info?.exposure_program)} />
              <Row label={t("info.metering")} value={named("metering", info?.metering_mode)} />
              <Row label={t("info.whiteBalance")} value={named("wb", info?.white_balance)} />
              <Row
                label={t("info.flash")}
                value={typeof info?.flash_fired === "boolean" ? t(info.flash_fired ? "info.flashOn" : "info.flashOff") : null}
              />
              <Row
                label={t("info.colorSpace")}
                value={info?.color_space === 1 ? "sRGB" : info?.color_space === 65535 ? t("info.uncalibrated") : info?.color_space}
              />
              <Row
                label="GPS"
                value={
                  detail?.gps_lat != null && detail.gps_lon != null
                    ? `${detail.gps_lat.toFixed(5)}, ${detail.gps_lon.toFixed(5)}`
                    : null
                }
              />
            </>
          )}
        </section>

        {detail && (
          <section className="space-y-2">
            {advanced && (
              <div>
                <div className="text-[10.5px] text-white/50">{t("info.path")}</div>
                <div className="mt-1 break-all text-[11.5px] leading-relaxed text-white/75">{detail.abs_path}</div>
              </div>
            )}
            <button
              type="button"
              onClick={() => void revealMediaWithFeedback(item.id, t, detail.abs_path)}
              className="flex h-8 w-full items-center justify-center gap-1.5 rounded-lg bg-white/[0.08] px-3 text-[12px] font-medium text-white/90 transition-colors hover:bg-white/[0.15] hover:text-white active:bg-white/[0.2]"
            >
              <FolderOpen size={13} />
              <span>{t("batch.reveal")}</span>
            </button>
          </section>
        )}

        {advanced && info && info.tags.length > 0 && (
          <details>
            <summary className="cursor-pointer text-[12px] text-white/70 hover:text-white">
              {t("info.allTags", { n: info.tags.length })}
            </summary>
            <div className="mt-2">
              {info.tags.map((tag, i) => (
                <Row key={`${tag.name}${i}`} label={tag.name} value={tag.value} />
              ))}
            </div>
          </details>
        )}
        {isImage && info && !info.f_number && !info.exposure_time && !info.iso && (
          <p className="text-[11.5px] leading-relaxed text-white/45">{t("info.noExif")}</p>
        )}
      </div>
    </aside>
  );
}

const SINGLE: Record<Channel, Channel[]> = { r: ["r"], g: ["g"], b: ["b"], luma: ["luma"] };

/** "Sony ILCE-7M4", without repeating a maker that the model name already contains. */
export function cameraName(m: Pick<MediaItem, "camera_make" | "camera_model">): string {
  const make = m.camera_make ?? "";
  const model = m.camera_model ?? "";
  if (!make || model.toLowerCase().startsWith(make.split(" ")[0]!.toLowerCase())) return model || make;
  return `${make} ${model}`.trim();
}
