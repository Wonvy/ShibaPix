import * as Dialog from "@radix-ui/react-dialog";
import { ClipboardPaste, Copy, FlipHorizontal2, RotateCcw, RotateCw, X } from "lucide-react";
import { type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { api, type GridItem, mediaUrl, renewPhoto } from "../lib/api";
import { loadPicture } from "../lib/compose";
import {
  applyLight,
  centredCrop,
  type Crop,
  type CropHandle,
  dragCrop,
  type Edit,
  hasLightChanges,
  isEdited,
  LIGHT,
  mirror,
  NO_EDIT,
  normalizeEdit,
  straightenZoom,
  turn,
} from "../lib/edit";
import { useT } from "../lib/i18n";
import { useUi } from "../lib/store";
import { toast } from "./Toast";
import { Badge, Button, cx, IconButton, Slider, Spinner } from "./ui";

const PREVIEW_EDGE = 1400;
const SHAPES = { free: null, "1:1": 1, "4:3": 4 / 3, "3:4": 3 / 4, "16:9": 16 / 9, "9:16": 9 / 16 } as const;
type Shape = keyof typeof SHAPES;
const CORNERS: [CropHandle, string][] = [
  ["nw", "-left-2 -top-2 cursor-nwse-resize"],
  ["ne", "-right-2 -top-2 cursor-nesw-resize"],
  ["sw", "-bottom-2 -left-2 cursor-nesw-resize"],
  ["se", "-bottom-2 -right-2 cursor-nwse-resize"],
];

/** Mounted only while open. */
export function EditDialog({ item, onSaved }: { item: GridItem; onSaved: (id: string) => void }) {
  const t = useT();
  const close = useUi((s) => s.closeEditor);
  const copiedEdit = useUi((s) => s.copiedEdit);
  const setCopiedEdit = useUi((s) => s.setCopiedEdit);
  const [edit, setEdit] = useState<Edit>(NO_EDIT);
  const [hadSavedEdit, setHadSavedEdit] = useState(Boolean(item.has_edit));
  const [shape, setShape] = useState<Shape>("free");
  const [picture, setPicture] = useState<HTMLImageElement | null>(null);
  const [comparing, setComparing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ handle: CropHandle; x: number; y: number; crop: Crop } | null>(null);

  // Always load untouched original pixels (`original=true`) + any saved non-destructive parameters!
  useEffect(() => {
    let alive = true;
    loadPicture(mediaUrl(item.id, false, 0, true))
      .then((img) => alive && setPicture(img))
      .catch(() => alive && toast(t("studio.loadFailed", { n: 1 }), "error"));
    void api
      .getPhotoEdit(item.id)
      .then(({ edit: saved }) => {
        if (!alive) return;
        if (saved) {
          setEdit(normalizeEdit(saved));
          setHadSavedEdit(true);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [item.id, t]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => entry && setRoom({ w: entry.contentRect.width, h: entry.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Turned, mirrored, and fine-angle straightened pixels; light and colour are applied on top at every change.
  const base = useMemo(() => {
    if (!picture) return null;
    const scale = Math.min(1, PREVIEW_EDGE / Math.max(picture.naturalWidth, picture.naturalHeight));
    const w = Math.round(picture.naturalWidth * scale);
    const h = Math.round(picture.naturalHeight * scale);
    const sideways = edit.rotate % 180 !== 0;
    const outW = sideways ? h : w;
    const outH = sideways ? w : h;
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [outW, outH];
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.translate(outW / 2, outH / 2);
    if (!comparing && Math.abs(edit.straighten) > 0.01) {
      const z = straightenZoom(outW, outH, edit.straighten);
      ctx.scale(z, z);
      ctx.rotate((edit.straighten * Math.PI) / 180);
    }
    ctx.rotate((edit.rotate * Math.PI) / 180);
    if (edit.flip) ctx.scale(-1, 1);
    ctx.drawImage(picture, -w / 2, -h / 2, w, h);
    return ctx.getImageData(0, 0, canvas.width, canvas.height);
  }, [picture, edit.rotate, edit.flip, edit.straighten, comparing]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!base || !canvas) return;
    const frame = requestAnimationFrame(() => {
      if (canvas.width !== base.width || canvas.height !== base.height) {
        canvas.width = base.width;
        canvas.height = base.height;
      }
      const out = new ImageData(base.width, base.height);
      applyLight(base.data, out.data, comparing ? NO_EDIT : edit);
      canvas.getContext("2d")!.putImageData(out, 0, 0);
    });
    return () => cancelAnimationFrame(frame);
  }, [base, edit, comparing]);

  const pictureAspect = base ? base.width / base.height : 1;
  const fit = base ? Math.min(room.w / base.width, room.h / base.height, 1.5) : 0;
  const size = base ? { width: base.width * fit, height: base.height * fit } : undefined;
  const aspect = SHAPES[shape] === null ? null : SHAPES[shape] / pictureAspect;
  const crop = edit.crop ?? ([0, 0, 1, 1] as Crop);

  const chooseShape = (next: Shape) => {
    setShape(next);
    const ratio = SHAPES[next];
    setEdit((e) => ({ ...e, crop: ratio === null ? e.crop : centredCrop(ratio / pictureAspect) }));
  };
  const rotate = () => {
    setEdit(turn);
    // An upright shape becomes a lying one.
    const [a, b] = shape.split(":");
    if (b) setShape(`${b}:${a}` as Shape);
  };

  const startDrag = (e: ReactPointerEvent, handle: CropHandle) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { handle, x: e.clientX, y: e.clientY, crop };
  };
  const moveDrag = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d || !size) return;
    const next = dragCrop(d.crop, d.handle, (e.clientX - d.x) / size.width, (e.clientY - d.y) / size.height, aspect);
    const whole = next[2] > 0.999 && next[3] > 0.999;
    setEdit((old) => ({ ...old, crop: whole ? null : next }));
  };
  const endDrag = () => {
    drag.current = null;
  };

  const copyAdjustments = () => {
    setCopiedEdit({ ...edit });
    toast(t("edit.copiedTone"));
  };

  const pasteAdjustments = () => {
    if (!copiedEdit) return;
    setEdit((prev) => ({
      ...prev,
      brightness: copiedEdit.brightness,
      contrast: copiedEdit.contrast,
      highlights: copiedEdit.highlights,
      shadows: copiedEdit.shadows,
      saturation: copiedEdit.saturation,
      warmth: copiedEdit.warmth,
    }));
    toast(t("edit.pastedTone"));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "c") {
        e.preventDefault();
        setCopiedEdit({ ...edit });
        toast(t("edit.copiedTone"));
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "v" && copiedEdit) {
        e.preventDefault();
        setEdit((prev) => ({
          ...prev,
          brightness: copiedEdit.brightness,
          contrast: copiedEdit.contrast,
          highlights: copiedEdit.highlights,
          shadows: copiedEdit.shadows,
          saturation: copiedEdit.saturation,
          warmth: copiedEdit.warmth,
        }));
        toast(t("edit.pastedTone"));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [edit, copiedEdit, setCopiedEdit, t]);

  const saveNonDestructive = async () => {
    setBusy(true);
    try {
      await api.saveNonDestructiveEdit(item.id, edit);
      renewPhoto(item.id);
      toast(t("edit.savedNonDestructive"));
      close();
      onSaved(item.id);
    } catch (err) {
      toast(String(err), "error");
      setBusy(false);
    }
  };

  const revertToOriginal = async () => {
    setBusy(true);
    try {
      await api.revertPhotoEdits([item.id]);
      renewPhoto(item.id);
      toast(t("edit.reverted"));
      close();
      onSaved(item.id);
    } catch (err) {
      toast(String(err), "error");
      setBusy(false);
    }
  };

  const save = async (replace: boolean) => {
    setBusy(true);
    try {
      const { id } = await api.editPhoto(item.id, edit, replace);
      if (replace) renewPhoto(id);
      toast(t(replace ? "edit.replaced" : "edit.saved"));
      close();
      onSaved(id);
    } catch (err) {
      toast(String(err), "error");
      setBusy(false);
      setAsking(false);
    }
  };

  const changed = isEdited(edit);
  const pct = (v: number) => `${v * 100}%`;

  return (
    <Dialog.Root open onOpenChange={(open) => !open && !busy && close()}>
      <Dialog.Portal>
        <Dialog.Content
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => e.preventDefault()}
          className="anim-fade fixed inset-0 z-[60] flex bg-bg text-fg outline-none max-md:flex-col"
        >
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="flex h-12 shrink-0 items-center gap-3 px-5">
              <Dialog.Title className="text-[14px] font-semibold">{t("edit.title")}</Dialog.Title>
              <span className="truncate text-[12.5px] text-fg-3">{item.file_name}</span>
              {hadSavedEdit && <Badge tone="accent">{t("edit.nonDestructiveBadge")}</Badge>}
            </div>
            <div ref={stageRef} className="relative m-6 mt-2 flex min-h-0 flex-1 items-center justify-center">
              {!base && <Spinner size={22} />}
              {base && (
                <div className="absolute select-none" style={size}>
                  <canvas ref={canvasRef} className="block size-full" />
                  {!comparing && (
                    <div className="absolute inset-0 overflow-hidden">
                      <div
                        className={cx("absolute", edit.crop && "shadow-[0_0_0_9999px_rgb(0_0_0/0.55)]")}
                        style={{ left: pct(crop[0]), top: pct(crop[1]), width: pct(crop[2]), height: pct(crop[3]) }}
                      />
                    </div>
                  )}
                  {!comparing && (
                    <div
                      onPointerDown={(e) => edit.crop && startDrag(e, "move")}
                      onPointerMove={moveDrag}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                      className={cx("absolute touch-none outline outline-1 outline-white/80", edit.crop && "cursor-move")}
                      style={{ left: pct(crop[0]), top: pct(crop[1]), width: pct(crop[2]), height: pct(crop[3]) }}
                    >
                      {CORNERS.map(([handle, place]) => (
                        <span
                          key={handle}
                          onPointerDown={(e) => startDrag(e, handle)}
                          className={cx("absolute size-4 rounded-full bg-white shadow", place)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex w-[300px] shrink-0 flex-col bg-surface max-md:max-h-[50vh] max-md:w-full">
            <div className="flex h-12 shrink-0 items-center justify-end px-3">
              <IconButton label={t("common.close")} shortcut="Esc" onClick={close} disabled={busy}>
                <X size={17} />
              </IconButton>
            </div>
            <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 pb-5">
              <section className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={rotate}>
                    <RotateCw size={14} /> {t("edit.rotate")}
                  </Button>
                  <Button size="sm" onClick={() => setEdit(mirror)}>
                    <FlipHorizontal2 size={14} /> {t("edit.mirror")}
                  </Button>
                </div>
                <div onDoubleClick={() => setEdit((e) => ({ ...e, straighten: 0 }))} title={t("edit.resetOne")}>
                  <div className="mb-1.5 flex justify-between text-[12.5px]">
                    <span className="text-fg-2">{t("edit.straighten")}</span>
                    <span className="tabular text-fg-3">
                      {edit.straighten > 0 ? `+${edit.straighten.toFixed(1)}°` : `${edit.straighten.toFixed(1)}°`}
                    </span>
                  </div>
                  <Slider
                    className="w-full"
                    label={t("edit.straighten")}
                    min={-45}
                    max={45}
                    step={0.5}
                    value={edit.straighten}
                    onChange={(v) => setEdit((e) => ({ ...e, straighten: v }))}
                  />
                </div>
                <div className="flex flex-wrap gap-0.5" role="group" aria-label={t("edit.crop")}>
                  {(Object.keys(SHAPES) as Shape[]).map((key) => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={shape === key}
                      onClick={() => chooseShape(key)}
                      className={cx(
                        "tabular rounded-full px-2 py-1 text-[12px] transition",
                        shape === key ? "bg-accent-soft font-medium text-accent" : "text-fg-2 hover:bg-hover",
                      )}
                    >
                      {key === "free" ? t("edit.free") : key}
                    </button>
                  ))}
                </div>
              </section>
              <section className="space-y-3.5">
                {LIGHT.map((key) => (
                  <div key={key} onDoubleClick={() => setEdit((e) => ({ ...e, [key]: 0 }))} title={t("edit.resetOne")}>
                    <div className="mb-1.5 flex justify-between text-[12.5px]">
                      <span className="text-fg-2">{t(`edit.${key}`)}</span>
                      <span className="tabular text-fg-3">{edit[key]}</span>
                    </div>
                    <Slider
                      className="w-full"
                      label={t(`edit.${key}`)}
                      min={-100}
                      max={100}
                      value={edit[key]}
                      onChange={(v) => setEdit((e) => ({ ...e, [key]: v }))}
                    />
                  </div>
                ))}
              </section>
              <div className="flex flex-wrap gap-1.5">
                <Button size="sm" variant="secondary" disabled={!hasLightChanges(edit)} onClick={copyAdjustments}>
                  <Copy size={13} /> {t("edit.copyTone")}
                </Button>
                <Button size="sm" variant="secondary" disabled={!copiedEdit} onClick={pasteAdjustments}>
                  <ClipboardPaste size={13} /> {t("edit.pasteTone")}
                </Button>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!changed}
                  onClick={() => {
                    setEdit(NO_EDIT);
                    setShape("free");
                  }}
                >
                  {t("edit.reset")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!changed}
                  onPointerDown={() => setComparing(true)}
                  onPointerUp={() => setComparing(false)}
                  onPointerLeave={() => setComparing(false)}
                >
                  {t("edit.compare")}
                </Button>
                {hadSavedEdit && (
                  <Button size="sm" variant="ghost" className="text-warning" disabled={busy} onClick={() => void revertToOriginal()}>
                    <RotateCcw size={13} /> {t("edit.revertOriginal")}
                  </Button>
                )}
              </div>
            </div>
            <div className="space-y-2 p-5 pt-3">
              {asking ? (
                <>
                  <p className="text-[12.5px] leading-relaxed text-fg-2">{t("edit.replaceHint")}</p>
                  <div className="flex justify-end gap-2">
                    <Button variant="ghost" disabled={busy} onClick={() => setAsking(false)}>
                      {t("common.cancel")}
                    </Button>
                    <Button variant="primary" disabled={busy} onClick={() => void save(true)}>
                      {busy && <Spinner />} {t("edit.replace")}
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <Button
                    variant="primary"
                    className="w-full"
                    disabled={(!changed && !hadSavedEdit) || busy}
                    onClick={() => void saveNonDestructive()}
                  >
                    {busy && <Spinner />} {t("edit.saveNonDestructive")}
                  </Button>
                  <div className="grid grid-cols-2 gap-1.5">
                    <Button variant="secondary" size="sm" disabled={!changed || busy} onClick={() => void save(false)}>
                      {t("edit.saveCopy")}
                    </Button>
                    <Button variant="ghost" size="sm" disabled={!changed || busy} onClick={() => setAsking(true)}>
                      {t("edit.replace")}
                    </Button>
                  </div>
                </>
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
