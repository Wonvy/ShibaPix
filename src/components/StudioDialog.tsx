import { ClipboardCopy, Download, Shuffle } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, type GridItem, type MediaItem, mediaUrl, type PhotoInfo, thumbUrl } from "../lib/api";
import {
  canvasToBlob,
  type CardOptions,
  type CardTemplate,
  type CollageLayout,
  type CollageOptions,
  type DateStyle,
  drawCard,
  drawCollage,
  formatDateRange,
  formatStamp,
  loadPicture,
  MAX_COLLAGE,
  type Rect,
  type Tone,
} from "../lib/compose";
import { useT } from "../lib/i18n";
import { copyImage, pickDirectory, saveImage, writeImage } from "../lib/platform";
import { useUi } from "../lib/store";
import { SmartThumb } from "./MediaThumb";
import { cameraName, formatShutter } from "./PhotoInfoPanel";
import { toast } from "./Toast";
import { Button, cx, Field, Modal, Segmented, Select, Slider, Spinner, Switch, TextInput } from "./ui";

const BACKGROUNDS = ["#ffffff", "#f3ede2", "#f7dfe3", "#dfe8e4", "#22262e", "#111214"];
const RATIOS = { "1:1": 1, "3:4": 3 / 4, "4:3": 4 / 3, "9:16": 9 / 16, "16:9": 16 / 9 } as const;
type RatioKey = keyof typeof RATIOS;
const EXPORT_EDGE = 2560;
const PREVIEW_EDGE = 1000;

type Details = { item: MediaItem; info: PhotoInfo | null };

const baseName = (name: string) => name.replace(/\.[^.]+$/, "");
/** The cached 1600 px version is quick; the original is the fallback. */
const loadQuick = (id: string) => loadPicture(thumbUrl(id, "lg"), mediaUrl(id));

/** Mounted only while open. */
export function StudioDialog({ items }: { items: GridItem[] }) {
  const t = useT();
  const request = useUi((s) => s.studio)!;
  const close = useUi((s) => s.closeStudio);

  const [all] = useState(() => {
    const wanted = new Set(request.ids);
    return items.filter((m) => wanted.has(m.id) && m.media_type === "image");
  });
  const [mode, setMode] = useState<"card" | "collage">(all.length > 1 ? "collage" : "card");
  const [busy, setBusy] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // ---- card
  const [template, setTemplate] = useState<CardTemplate>("polaroid");
  const [square, setSquare] = useState(true);
  const [tone, setTone] = useState<Tone>("none");
  const [caption, setCaption] = useState("");
  const [showDate, setShowDate] = useState(true);
  const [dateStyle, setDateStyle] = useState<DateStyle | "auto">("auto");
  const [cardIndex, setCardIndex] = useState(0);
  const [cardImage, setCardImage] = useState<HTMLImageElement | null>(null);
  const [details, setDetails] = useState<Details | null>(null);
  const cardItem = all[cardIndex];

  // ---- collage
  const [order, setOrder] = useState(() => all.slice(0, MAX_COLLAGE).map((m) => m.id));
  const [pictures, setPictures] = useState<Map<string, HTMLImageElement>>(new Map());
  const [collageReady, setCollageReady] = useState(false);
  const [layout, setLayout] = useState<CollageLayout>("justified");
  const [ratio, setRatio] = useState<RatioKey>("3:4");
  const [gap, setGap] = useState(10);
  const [radius, setRadius] = useState(0);
  const [background, setBackground] = useState(BACKGROUNDS[0]!);
  const [title, setTitle] = useState("");
  const [showRange, setShowRange] = useState(false);
  const [picked, setPicked] = useState<number | null>(null);
  const rects = useRef<Rect[]>([]);

  const cardOptions = (item: GridItem, d: Details | null): CardOptions => {
    const style: DateStyle = dateStyle === "auto" ? (template === "date" ? "film" : "dots") : dateStyle;
    const i = d?.info;
    return {
      template,
      square,
      tone,
      caption: caption.trim(),
      date: showDate ? formatStamp(item.taken_at, style) : "",
      camera: d ? cameraName(d.item) : "",
      exposure: [
        i?.focal_length && `${Math.round(i.focal_length_35mm ?? i.focal_length)}mm`,
        i?.f_number && `f/${+i.f_number.toFixed(1)}`,
        i?.exposure_time && `${formatShutter(i.exposure_time)}`,
        i?.iso && `ISO${i.iso}`,
      ]
        .filter(Boolean)
        .join("  "),
    };
  };

  const loadDetails = async (id: string): Promise<Details | null> => {
    const [d, info] = await Promise.all([api.getMediaDetail(id).catch(() => null), api.photoInfo(id).catch(() => null)]);
    return d ? { item: d.item, info } : null;
  };

  useEffect(() => {
    if (mode !== "card" || !cardItem) return;
    let alive = true;
    setCardImage(null);
    setDetails(null);
    void loadDetails(cardItem.id).then((d) => alive && setDetails(d));
    loadQuick(cardItem.id)
      .then((img) => alive && setCardImage(img))
      .catch(() => alive && toast(t("studio.loadFailed", { n: 1 }), "error"));
    return () => {
      alive = false;
    };
  }, [mode, cardItem, t]);

  useEffect(() => {
    if (mode !== "collage" || collageReady) return;
    let alive = true;
    void (async () => {
      const loaded = new Map<string, HTMLImageElement>();
      const queue = all.slice(0, MAX_COLLAGE);
      let failed = 0;
      // A few at a time: each may still have to be read from the NAS.
      const worker = async () => {
        for (let m = queue.shift(); m && alive; m = queue.shift()) {
          try {
            loaded.set(m.id, await loadQuick(m.id));
          } catch {
            failed++;
          }
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
      if (!alive) return;
      setPictures(loaded);
      setOrder((ids) => ids.filter((id) => loaded.has(id)));
      setCollageReady(true);
      if (failed > 0) toast(t("studio.loadFailed", { n: failed }), "error");
    })();
    return () => {
      alive = false;
    };
  }, [mode, collageReady, all, t]);

  const range = useMemo(() => {
    const used = new Set(order);
    return formatDateRange(all.filter((m) => used.has(m.id)).map((m) => m.taken_at));
  }, [all, order]);
  const collageOptions: CollageOptions = {
    layout,
    ratio: RATIOS[ratio],
    gap: gap / 1000,
    margin: gap / 1000,
    radius: radius / 1000,
    background,
    title: title.trim(),
    subtitle: showRange ? range : "",
  };
  const collageImages = () => order.map((id) => pictures.get(id)!);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (mode === "card" && cardImage && cardItem) {
      drawCard(canvas, cardImage, cardOptions(cardItem, details), PREVIEW_EDGE);
    } else if (mode === "collage" && collageReady && order.length > 0) {
      rects.current = drawCollage(canvas, collageImages(), collageOptions, PREVIEW_EDGE);
      const r = picked === null ? undefined : rects.current[picked];
      if (r) {
        const ctx = canvas.getContext("2d")!;
        ctx.save();
        ctx.translate(r.x + r.w / 2, r.y + r.h / 2);
        ctx.rotate(r.rot ?? 0);
        ctx.strokeStyle = "#e4304d";
        ctx.lineWidth = 8;
        ctx.strokeRect(-r.w / 2 + 4, -r.h / 2 + 4, r.w - 8, r.h - 8);
        ctx.restore();
      }
    }
  });

  const pickCell = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (mode !== "collage" || order.length < 2) return;
    const canvas = e.currentTarget;
    const box = canvas.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * canvas.width;
    const y = ((e.clientY - box.top) / box.height) * canvas.height;
    // The last match is the one drawn on top.
    const hit = rects.current.reduce(
      (found, r, i) => (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h ? i : found),
      -1,
    );
    if (hit < 0) return setPicked(null);
    if (picked === null) return setPicked(hit);
    const next = [...order];
    [next[picked], next[hit]] = [next[hit]!, next[picked]!];
    setOrder(next);
    setPicked(null);
  };

  /** Full-size version of what the preview shows. */
  const render = async (item?: GridItem): Promise<HTMLCanvasElement> => {
    const canvas = document.createElement("canvas");
    if (mode === "collage") {
      drawCollage(canvas, collageImages(), collageOptions, EXPORT_EDGE);
    } else {
      const target = item ?? cardItem!;
      const [img, d] = await Promise.all([
        loadPicture(mediaUrl(target.id), thumbUrl(target.id, "lg")),
        target.id === cardItem?.id && details ? details : loadDetails(target.id),
      ]);
      drawCard(canvas, img, cardOptions(target, d), EXPORT_EDGE);
    }
    return canvas;
  };

  const run = async (job: () => Promise<string | null>) => {
    setBusy(true);
    try {
      const message = await job();
      if (message) toast(message);
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const exportOne = () =>
    run(async () => {
      const name = mode === "collage" ? `ShibaPix_${t("studio.collage")}` : `${baseName(cardItem!.file_name)}_${t(`studio.${template}`)}`;
      return (await saveImage(`${name}.jpg`, async () => canvasToBlob(await render()))) ? t("studio.saved") : null;
    });

  const exportEach = () =>
    run(async () => {
      const dir = await pickDirectory();
      if (!dir) return null;
      const used = new Set<string>();
      for (const m of all) {
        const stem = `${baseName(m.file_name)}_${t(`studio.${template}`)}`;
        let name = stem;
        for (let i = 2; used.has(name.toLowerCase()); i++) name = `${stem}_${i}`;
        used.add(name.toLowerCase());
        await writeImage(`${dir}/${name}.jpg`, await canvasToBlob(await render(m)));
      }
      return t("studio.savedMany", { n: all.length });
    });

  const copy = () =>
    run(async () => {
      await copyImage(async () => canvasToBlob(await render(), "image/png"));
      return t("studio.copied");
    });

  const ready = mode === "card" ? cardImage !== null : collageReady && order.length > 0;
  const swatch = (color: string) => (
    <button
      key={color}
      type="button"
      aria-label={color}
      aria-pressed={background === color}
      onClick={() => setBackground(color)}
      className={cx("size-6 rounded-full border border-line-strong", background === color && "ring-2 ring-accent ring-offset-2 ring-offset-surface")}
      style={{ background: color }}
    />
  );

  return (
    <Modal
      open
      onClose={close}
      title={t("studio.title")}
      width="max-w-[980px]"
      footer={
        <>
          {mode === "card" && all.length > 1 && (
            <Button variant="ghost" disabled={busy || !ready} onClick={() => void exportEach()}>
              {t("studio.saveEach", { n: all.length })}
            </Button>
          )}
          <Button disabled={busy || !ready} onClick={() => void copy()}>
            <ClipboardCopy size={14} /> {t("studio.copy")}
          </Button>
          <Button variant="primary" busy={busy} disabled={!ready} onClick={() => void exportOne()}>
            <Download size={14} /> {t("studio.save")}
          </Button>
        </>
      }
    >
      {all.length === 0 ? (
        <p className="py-16 text-center text-[13px] text-fg-3">{t("studio.noImages")}</p>
      ) : (
        <div className="flex flex-col gap-6 md:flex-row">
          <div className="flex h-[min(56vh,560px)] min-w-0 flex-1 items-center justify-center rounded-xl bg-hover p-4">
            {ready ? (
              <div className={cx("h-full w-full", mode === "collage" && layout === "strip" && "overflow-y-auto")}>
                <canvas
                  ref={canvasRef}
                  onClick={pickCell}
                  className={cx(
                    "mx-auto shadow-pop",
                    mode === "collage" && layout === "strip"
                      ? "w-[260px]"
                      : "relative top-1/2 max-h-full max-w-full -translate-y-1/2",
                    mode === "collage" && order.length > 1 && "cursor-pointer",
                  )}
                />
              </div>
            ) : (
              <span className="flex items-center gap-2 text-[12.5px] text-fg-3">
                <Spinner /> {t("common.loading")}
              </span>
            )}
          </div>

          <div className="w-full shrink-0 space-y-4 md:w-[270px]">
            <Segmented
              value={mode}
              onChange={setMode}
              options={[
                { value: "card", label: t("studio.card") },
                { value: "collage", label: t("studio.collage") },
              ]}
            />

            {mode === "card" ? (
              <>
                {all.length > 1 && (
                  <div className="no-scrollbar flex gap-1.5 overflow-x-auto p-0.5">
                    {all.slice(0, 60).map((m, i) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setCardIndex(i)}
                        className={cx("size-11 shrink-0 overflow-hidden rounded-md", i === cardIndex ? "ring-2 ring-accent" : "opacity-60 hover:opacity-100")}
                      >
                        <SmartThumb
                          id={m.id}
                          mediaType={m.media_type}
                          fileName={m.file_name}
                          format={m.format}
                          micro
                        />
                      </button>
                    ))}
                  </div>
                )}
                <Field label={t("studio.template")}>
                  <Select value={template} onChange={(e) => setTemplate(e.target.value as CardTemplate)}>
                    <option value="polaroid">{t("studio.polaroid")}</option>
                    <option value="date">{t("studio.date")}</option>
                    <option value="frame">{t("studio.frame")}</option>
                  </Select>
                </Field>
                <Field label={t("studio.tone")}>
                  <Select value={tone} onChange={(e) => setTone(e.target.value as Tone)}>
                    <option value="none">{t("studio.toneNone")}</option>
                    <option value="warm">{t("studio.toneWarm")}</option>
                    <option value="fade">{t("studio.toneFade")}</option>
                    <option value="mono">{t("studio.toneMono")}</option>
                  </Select>
                </Field>
                {template !== "date" && (
                  <Field label={t("studio.caption")}>
                    <TextInput value={caption} maxLength={40} placeholder={t("studio.captionHint")} onChange={(e) => setCaption(e.target.value)} />
                  </Field>
                )}
                <Option label={t("studio.showDate")} checked={showDate} onChange={setShowDate} />
                {showDate && (
                  <Select value={dateStyle} aria-label={t("studio.showDate")} onChange={(e) => setDateStyle(e.target.value as DateStyle | "auto")}>
                    <option value="auto">{t("studio.dateAuto")}</option>
                    {(["film", "dots", "time", "cn"] as DateStyle[]).map((s) => (
                      <option key={s} value={s}>
                        {formatStamp(cardItem?.taken_at ?? 0, s)}
                      </option>
                    ))}
                  </Select>
                )}
                {template === "polaroid" && <Option label={t("studio.square")} checked={square} onChange={setSquare} />}
              </>
            ) : (
              <>
                <Field label={t("studio.layout")}>
                  <Select
                    value={layout}
                    onChange={(e) => {
                      setLayout(e.target.value as CollageLayout);
                      setPicked(null);
                    }}
                  >
                    {(["justified", "grid", "feature", "scatter", "strip"] as CollageLayout[]).map((l) => (
                      <option key={l} value={l}>
                        {t(`studio.layout.${l}`)}
                      </option>
                    ))}
                  </Select>
                </Field>
                {layout !== "strip" && (
                  <Segmented
                    value={ratio}
                    onChange={setRatio}
                    options={(Object.keys(RATIOS) as RatioKey[]).map((r) => ({ value: r, label: r }))}
                  />
                )}
                <Field label={t("studio.gap")}>
                  <Slider value={gap} min={0} max={40} onChange={setGap} label={t("studio.gap")} />
                </Field>
                {layout !== "scatter" && (
                  <Field label={t("studio.radius")}>
                    <Slider value={radius} min={0} max={40} onChange={setRadius} label={t("studio.radius")} />
                  </Field>
                )}
                <div>
                  <div className="mb-2 text-[12px] font-medium text-fg-2">{t("studio.background")}</div>
                  <div className="flex gap-2.5">{BACKGROUNDS.map(swatch)}</div>
                </div>
                <Field label={t("studio.collageTitle")}>
                  <TextInput value={title} maxLength={40} placeholder={t("studio.captionHint")} onChange={(e) => setTitle(e.target.value)} />
                </Field>
                <Option label={t("studio.showDate")} checked={showRange} onChange={setShowRange} />
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[12px] leading-relaxed text-fg-3">{t("studio.swapHint")}</span>
                  <Button
                    size="sm"
                    onClick={() => {
                      setPicked(null);
                      setOrder((ids) =>
                        ids
                          .map((id) => [Math.random(), id] as const)
                          .sort((a, b) => a[0] - b[0])
                          .map(([, id]) => id),
                      );
                    }}
                  >
                    <Shuffle size={13} /> {t("studio.shuffle")}
                  </Button>
                </div>
                {all.length > MAX_COLLAGE && (
                  <p className="text-[12px] text-fg-3">{t("studio.limit", { n: MAX_COLLAGE })}</p>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

function Option({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-[12.5px] text-fg">{label}</span>
      <Switch checked={checked} onChange={onChange} label={label} />
    </div>
  );
}
