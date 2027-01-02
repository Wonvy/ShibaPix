import {
  Check,
  Clock,
  Columns2,
  Compass,
  Copy,
  FileText,
  FolderOpen,
  MapPin,
  Mic,
  Mountain,
  Pencil,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  type Album,
  api,
  type FaceDetection,
  faceUrl,
  type MediaItem,
  petUrl,
  type PhotoInfo,
  type Sighting,
  type StorageLocation,
} from "../lib/api";
import { toggleColorFilter } from "../lib/colors";
import { formatDateTime, formatLocation } from "../lib/format";
import { type MessageKey, useLang, useT } from "../lib/i18n";
import { formatDuration, formatSize } from "../lib/platform";
import { revealPathWithFeedback } from "../lib/reveal";
import { useActivityStore, useUi } from "../lib/store";
import { PhotoColorCard } from "./ColorSwatches";
import { toast } from "./Toast";
import { PhotoExposureVisual } from "./PhotoExposureVisual";
import {
  cameraName,
  formatAltitude,
  formatAspectRatio,
  formatColorSpaceLabel,
  formatCompassHeading,
  getCachedPhotoMeta,
  parseDatetimeLocalValue,
  patchPhotoMetaCache,
  splitStemExt,
  toDatetimeLocalValue,
} from "./PhotoInfoPanel";
import { TagEditor } from "./TagEditor";
import { Badge, Button, cx, IconButton } from "./ui";

interface InspectorDrawerProps {
  storages: StorageLocation[];
  version?: number;
  onOpenCompare: (mediaId: string) => void;
  onConfirmCleanOriginal: (mediaId: string) => void;
  onSelectPerson: (personId: string) => void;
  onSelectPet: (petId: string) => void;
  onViewOnMap: (lat: number, lon: number, mediaId: string) => void;
  onEditTime?: (mediaId: string, currentTs: number) => void;
  onEditLocation?: (
    mediaId: string,
    lat: number | null,
    lon: number | null,
    place: string | null,
  ) => void;
  onMatchGpx?: (mediaId: string) => void;
}

export function InspectorDrawer({
  storages,
  version = 0,
  onOpenCompare,
  onConfirmCleanOriginal,
  onSelectPerson,
  onSelectPet,
  onViewOnMap,
  onEditTime,
  onEditLocation,
  onMatchGpx,
}: InspectorDrawerProps) {
  const t = useT();
  const lang = useLang();
  const open = useUi((s) => s.inspectorOpen);
  const mediaId = useUi((s) => s.inspectorMediaId);
  const setInspectorOpen = useUi((s) => s.setInspectorOpen);
  const activeColor = useUi((s) => s.moreFilters.color);
  const setMoreFilters = useUi((s) => s.setMoreFilters);
  const activeView = useUi((s) => s.activeView);
  const navigate = useUi((s) => s.navigate);
  const visualMode = useUi((s) => s.infoVisual);
  const setVisualMode = useUi((s) => s.setInfoVisual);
  const openSettings = useUi((s) => s.openSettings);
  const audioTranscript = useActivityStore((s) => (mediaId ? s.audioTranscripts[mediaId] : undefined));
  const [copiedTranscript, setCopiedTranscript] = useState(false);

  const [detail, setDetail] = useState<{
    item: MediaItem;
    albums: Album[];
    faces: FaceDetection[];
  } | null>(null);

  const [pets, setPets] = useState<Sighting[]>([]);
  const [info, setInfo] = useState<PhotoInfo | null>(null);
  const [editingField, setEditingField] = useState<"name" | "time" | null>(null);
  const [draftValue, setDraftValue] = useState("");
  const [savingField, setSavingField] = useState(false);

  // Stale-while-revalidate: hydrate from cache immediately & never flash blank on selection or edit refresh.
  useEffect(() => {
    setEditingField(null);
    if (!open || !mediaId) {
      setDetail(null);
      setPets([]);
      setInfo(null);
      return;
    }
    const cached = getCachedPhotoMeta(mediaId);
    if (cached?.detail) {
      setDetail({
        item: cached.detail,
        albums: cached.albums ?? [],
        faces: cached.faces ?? [],
      });
    }
    if (cached?.info !== undefined) setInfo(cached.info);
    if (cached?.pets !== undefined) setPets(cached.pets);

    let current = true;
    void api
      .petsInPhoto(mediaId)
      .then((list) => {
        if (!current) return;
        setPets(list);
        patchPhotoMetaCache(mediaId, { pets: list });
      })
      .catch(console.error);
    void api
      .getMediaDetail(mediaId)
      .then((d) => {
        if (!current) return;
        setDetail(d);
        patchPhotoMetaCache(mediaId, {
          detail: d.item,
          albums: d.albums ?? [],
          faces: d.faces ?? [],
          tags: d.tags ?? [],
        });
      })
      .catch(() => current && setDetail(null));
    void api
      .photoInfo(mediaId)
      .then((i) => {
        if (!current) return;
        setInfo(i);
        patchPhotoMetaCache(mediaId, { info: i });
      })
      .catch(() => {});
    void api
      .getAudioTranscript(mediaId)
      .then((res) => {
        if (!current || res.state === "idle") return;
        useActivityStore.setState((s) => ({
          audioTranscripts: { ...s.audioTranscripts, [mediaId]: res },
        }));
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [open, mediaId, version]);

  const commitInlineEdit = async () => {
    const cur = detail?.item;
    if (!cur || !editingField || savingField) return;
    setSavingField(true);
    try {
      if (editingField === "name") {
        const { stem: curStem, ext } = splitStemExt(cur.file_name);
        let nextStem = draftValue.trim();
        if (ext && nextStem.toLowerCase().endsWith(ext.toLowerCase())) {
          nextStem = nextStem.slice(0, -ext.length).trim();
        }
        if (!nextStem || nextStem === curStem) {
          setEditingField(null);
          return;
        }
        const res = await api.batchRename([cur.id], nextStem);
        if (res.failed.length > 0) {
          toast(res.failed[0]!, "error");
          return;
        }
        const nextName = ext ? `${nextStem}${ext}` : nextStem;
        const updatedItem = { ...cur, file_name: nextName };
        setDetail((prev) => (prev ? { ...prev, item: updatedItem } : prev));
        patchPhotoMetaCache(cur.id, { detail: updatedItem });
        setEditingField(null);
        toast(t("info.saved"));
      } else if (editingField === "time") {
        const nextTs = parseDatetimeLocalValue(draftValue);
        if (!nextTs) {
          setEditingField(null);
          return;
        }
        await api.adjustMediaTime({ ids: [cur.id], mode: "set", base_ts: nextTs, update_mtime: true });
        const updatedItem = { ...cur, taken_at: nextTs };
        setDetail((prev) => (prev ? { ...prev, item: updatedItem } : prev));
        patchPhotoMetaCache(cur.id, { detail: updatedItem });
        setEditingField(null);
        toast(t("info.saved"));
      }
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setSavingField(false);
    }
  };

  if (!open) return null;

  const item = detail?.item;
  const storage = item ? storages.find((s) => s.id === item.storage_id) : null;
  const colorSpaceLabel = formatColorSpaceLabel(info, t);
  const aspectRatio = item ? formatAspectRatio(item.width, item.height) : null;
  const named = (group: string, value: number | null | undefined) => {
    if (value === null || value === undefined) return null;
    const key = `info.${group}.${value}` as MessageKey;
    const text = t(key);
    return text === key ? String(value) : text;
  };

  return (
    <aside className="anim-fade flex h-full w-[300px] shrink-0 flex-col bg-sidebar">
      <div className="flex h-12 shrink-0 items-center justify-between pl-5 pr-3">
        <span className="text-[13px] font-medium text-fg">{t("inspector.title")}</span>
        <IconButton label={t("common.close")} onClick={() => setInspectorOpen(false)}>
          <X size={15} />
        </IconButton>
      </div>

      {!item ? (
        <div className="flex flex-1 items-center justify-center p-6 text-center text-[12.5px] text-fg-3">
          {t("app.slogan")}
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 pb-6 pt-1">
          {/* File name + date (click to edit inline) */}
          <div>
            {editingField === "name" ? (
              <div className="flex items-center gap-1">
                <input
                  autoFocus
                  type="text"
                  value={draftValue}
                  disabled={savingField}
                  onChange={(e) => setDraftValue(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter") void commitInlineEdit();
                    else if (e.key === "Escape") setEditingField(null);
                  }}
                  className="h-7 min-w-0 flex-1 rounded-md border border-line-strong bg-surface px-2 text-[12.5px] font-medium text-fg outline-none focus:border-accent"
                />
                <button
                  type="button"
                  disabled={savingField}
                  title={t("common.save")}
                  onClick={() => void commitInlineEdit()}
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded bg-accent text-white"
                >
                  <Check size={12} />
                </button>
                <button
                  type="button"
                  title={t("common.cancel")}
                  onClick={() => setEditingField(null)}
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded text-fg-3 hover:bg-hover hover:text-fg"
                >
                  <X size={12} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                title={t("info.inlineEditHint")}
                onClick={() => {
                  setDraftValue(splitStemExt(item.file_name).stem);
                  setEditingField("name");
                }}
                className="group flex w-full items-start justify-between gap-1.5 rounded-md px-1 -mx-1 py-0.5 text-left transition hover:bg-hover"
              >
                <span className="break-all text-[13.5px] font-medium text-fg">{item.file_name}</span>
                <Pencil size={11} className="mt-1 shrink-0 text-fg-3 opacity-0 transition group-hover:opacity-100" />
              </button>
            )}

            {editingField === "time" ? (
              <div className="mt-1.5 flex items-center gap-1">
                <input
                  autoFocus
                  type="datetime-local"
                  step="1"
                  value={draftValue}
                  disabled={savingField}
                  onChange={(e) => setDraftValue(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter") void commitInlineEdit();
                    else if (e.key === "Escape") setEditingField(null);
                  }}
                  className="h-7 min-w-0 flex-1 rounded-md border border-line-strong bg-surface px-2 text-[11.5px] text-fg outline-none focus:border-accent"
                />
                <button
                  type="button"
                  disabled={savingField}
                  title={t("common.save")}
                  onClick={() => void commitInlineEdit()}
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded bg-accent text-white"
                >
                  <Check size={12} />
                </button>
                <button
                  type="button"
                  title={t("common.cancel")}
                  onClick={() => setEditingField(null)}
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded text-fg-3 hover:bg-hover hover:text-fg"
                >
                  <X size={12} />
                </button>
              </div>
            ) : (
              <div className="mt-1 flex items-center gap-1.5">
                <button
                  type="button"
                  title={t("info.inlineEditHint")}
                  onClick={() => {
                    setDraftValue(toDatetimeLocalValue(item.taken_at));
                    setEditingField("time");
                  }}
                  className="group inline-flex items-center gap-1 rounded px-1 -ml-1 py-0.5 text-left transition hover:bg-hover"
                >
                  <span className="tabular text-[12px] text-fg-3 group-hover:text-fg">
                    {formatDateTime(item.taken_at, lang)}
                  </span>
                  <Pencil size={10.5} className="text-fg-3 opacity-0 transition group-hover:opacity-100" />
                </button>
                {onEditTime && (
                  <button
                    type="button"
                    title={t("batch.adjustTime")}
                    onClick={() => onEditTime(item.id, item.taken_at)}
                    className="inline-flex size-5 items-center justify-center rounded text-fg-3 transition hover:bg-hover hover:text-fg"
                  >
                    <Clock size={12} />
                  </button>
                )}
              </div>
            )}
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Badge tone="neutral">{item.format.toUpperCase()}</Badge>
              {item.width > 0 && (
                <Badge tone="neutral">
                  {item.width} × {item.height}
                  {aspectRatio ? ` (${aspectRatio})` : ""}
                </Badge>
              )}
              <Badge tone="neutral">{formatSize(item.size_bytes)}</Badge>
              {colorSpaceLabel && <Badge tone="neutral">{colorSpaceLabel}</Badge>}
              {item.duration_ms && <Badge>{formatDuration(item.duration_ms)}</Badge>}
            </div>
          </div>

          {/* Photo Color Card ("照片色卡") */}
          {item.media_type !== "audio" && item.color_palette && (
            <section className="space-y-1.5">
              <div className="text-[11.5px] text-fg-3">{t("inspector.palette")}</div>
              <PhotoColorCard
                palette={item.color_palette}
                buckets={item.color_buckets}
                activeColor={activeColor}
                onFilterColor={(colorId) => {
                  const next = toggleColorFilter(activeColor, colorId);
                  if (activeView === "map") {
                    navigate("timeline");
                  }
                  setMoreFilters({ color: next });
                }}
              />
            </section>
          )}

          {/* Camera EXIF */}
          {(item.camera_model ||
            info?.camera_model ||
            item.lens_model ||
            info?.lens_model ||
            item.aperture ||
            item.iso ||
            info?.software) && (
            <section className="space-y-2">
              <div className="flex items-center justify-between text-[11.5px] text-fg-3">
                <span>{t("inspector.camera")}</span>
                {(item.aperture || item.shutter_speed || item.iso || item.focal_length || info?.f_number || info?.exposure_time) && (
                  <div role="radiogroup" className="flex rounded-md bg-hover p-0.5">
                    {([true, false] as const).map((vis) => (
                      <button
                        key={String(vis)}
                        type="button"
                        role="radio"
                        aria-checked={visualMode === vis}
                        onClick={() => setVisualMode(vis)}
                        className={cx(
                          "rounded px-1.5 py-0.5 text-[10px] transition-colors",
                          visualMode === vis
                            ? "bg-active font-medium text-fg shadow-2xs"
                            : "text-fg-3 hover:text-fg",
                        )}
                      >
                        {t(vis ? "info.vis.visual" : "info.vis.numeric")}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="text-[12.5px]">
                <div className="font-medium text-fg">
                  {cameraName({
                    camera_make: item.camera_make ?? info?.camera_make ?? null,
                    camera_model: item.camera_model ?? info?.camera_model ?? null,
                  }) || "—"}
                </div>
                {(item.lens_model ?? info?.lens_model ?? info?.lens_spec) && (
                  <div className="mt-0.5 text-[11.5px] text-fg-3">
                    {item.lens_model ?? info?.lens_model ?? info?.lens_spec}
                  </div>
                )}

                {visualMode && item.media_type === "image" ? (
                  <div className="mt-2.5">
                    <PhotoExposureVisual
                      fNumber={info?.f_number}
                      apertureText={item.aperture}
                      exposureTime={info?.exposure_time}
                      shutterText={item.shutter_speed}
                      iso={info?.iso ?? item.iso}
                      focalLength={info?.focal_length}
                      focalText={item.focal_length}
                      focalLength35mm={info?.focal_length_35mm}
                      exposureBias={info?.exposure_bias}
                      lightValue={info?.light_value}
                      dark={false}
                    />
                  </div>
                ) : (
                  <div className="tabular mt-2.5 flex flex-wrap gap-2 text-[11.5px] text-fg-2">
                    {item.focal_length && (
                      <span>
                        {item.focal_length}
                        {info?.focal_length_35mm ? ` (${info.focal_length_35mm}mm)` : ""}
                      </span>
                    )}
                    {item.aperture && <span>{item.aperture}</span>}
                    {item.shutter_speed && <span>{item.shutter_speed}</span>}
                    {item.iso && <span>ISO {item.iso}</span>}
                    {typeof info?.exposure_bias === "number" && (
                      <span>
                        {info.exposure_bias > 0 ? "+" : ""}
                        {+info.exposure_bias.toFixed(1)} EV
                      </span>
                    )}
                  </div>
                )}
                <div className="mt-2 space-y-0.5 text-[11.5px] text-fg-3">
                  {info?.exposure_program != null && (
                    <div>
                      {t("info.program")}: {named("program", info.exposure_program)}
                    </div>
                  )}
                  {info?.metering_mode != null && (
                    <div>
                      {t("info.metering")}: {named("metering", info.metering_mode)}
                    </div>
                  )}
                  {info?.white_balance != null && (
                    <div>
                      {t("info.whiteBalance")}: {named("wb", info.white_balance)}
                    </div>
                  )}
                  {typeof info?.flash_fired === "boolean" && (
                    <div>
                      {t("info.flash")}: {t(info.flash_fired ? "info.flashOn" : "info.flashOff")}
                    </div>
                  )}
                  {info?.software && (
                    <div>
                      {t("info.software")}: {info.software}
                    </div>
                  )}
                </div>
              </div>
            </section>
          )}

          {/* Video / Audio Codec Info */}
          {item.media_type === "video" && (
            <section className="space-y-1.5">
              <div className="text-[11.5px] text-fg-3">
                {t("inspector.videoInfo")}
              </div>
              <div className="text-[12px] text-fg-2 space-y-1">
                <div>
                  {t("inspector.videoCodec")}:{" "}
                  {item.video_codec
                    ? info?.video_profile
                      ? `${item.video_codec} (${info.video_profile})`
                      : item.video_codec
                    : "—"}
                </div>
                {info?.frame_rate && (
                  <div className="tabular">
                    {t("info.frameRate")}: {+info.frame_rate.toFixed(2)} fps
                  </div>
                )}
                <div>{t("inspector.audioCodec")}: {item.audio_codec ?? "—"}</div>
                {item.bitrate && (
                  <div className="tabular">{t("inspector.bitrate")}: {Math.round(item.bitrate / 1000)} kbps</div>
                )}
              </div>
            </section>
          )}
          {item.media_type === "audio" && (
            <>
            <section className="space-y-1.5">
              <div className="text-[11.5px] text-fg-3">
                {t("inspector.audioInfo")}
              </div>
              <div className="text-[12px] text-fg-2 space-y-1">
                {item.duration_ms ? (
                  <div className="tabular">{t("inspector.duration")}: {formatDuration(item.duration_ms)}</div>
                ) : null}
                <div>{t("inspector.audioCodec")}: {item.audio_codec ?? item.format.toUpperCase()}</div>
                {item.bitrate && (
                  <div className="tabular">{t("inspector.bitrate")}: {Math.round(item.bitrate / 1000)} kbps</div>
                )}
              </div>
            </section>

            <section className="space-y-2">
              <div className="flex items-center justify-between text-[11.5px] text-fg-3">
                <span className="inline-flex items-center gap-1">
                  <FileText size={12} className="text-accent" />
                  {t("audio.transcriptTitle")}
                </span>
                <div className="flex items-center gap-1">
                  {audioTranscript?.full_text?.trim() && (
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(audioTranscript.full_text).then(
                          () => {
                            setCopiedTranscript(true);
                            toast(t("audio.textCopied"));
                            setTimeout(() => setCopiedTranscript(false), 1500);
                          },
                          (err) => toast(String(err), "error"),
                        );
                      }}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-fg-3 transition hover:bg-hover hover:text-fg"
                    >
                      {copiedTranscript ? <Check size={11} className="text-success" /> : <Copy size={11} />}
                      <span>{t("audio.copyText")}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={audioTranscript?.state === "loading" || audioTranscript?.state === "running"}
                    onClick={async () => {
                      try {
                        const res = await api.transcribeAudio(item.id, audioTranscript?.state === "done");
                        useActivityStore.setState((s) => ({
                          audioTranscripts: { ...s.audioTranscripts, [item.id]: res },
                        }));
                      } catch (err) {
                        const msg = String(err);
                        if (msg.includes("SPEECH_MODEL_MISSING")) {
                          toast(t("speech.needModelToast"));
                          openSettings(true, "speech");
                        } else {
                          toast(msg, "error");
                        }
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-accent transition hover:bg-accent-soft disabled:opacity-50"
                  >
                    {audioTranscript?.state === "done" ? <RefreshCw size={11} /> : <Mic size={11} />}
                    <span>
                      {audioTranscript?.state === "done"
                        ? t("audio.retranscribeShort")
                        : t("audio.transcribe")}
                    </span>
                  </button>
                </div>
              </div>
              {audioTranscript?.full_text?.trim() ? (
                <p className="max-h-56 select-text overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-line bg-hover/50 p-2.5 text-[12px] leading-relaxed text-fg-2">
                  {audioTranscript.full_text}
                </p>
              ) : audioTranscript?.state === "loading" || audioTranscript?.state === "running" ? (
                <p className="text-[12px] text-fg-3">{t("audio.recognizingHint")}</p>
              ) : audioTranscript?.state === "done" ? (
                <p className="text-[12px] italic text-fg-3">{t("audio.noSpeech")}</p>
              ) : (
                <p className="text-[12px] text-fg-3">{t("audio.transcribeEmptyHint")}</p>
              )}
            </section>
            </>
          )}

          {/* Compression Status */}
          {item.compressed_path && item.compressed_size && (
            <section className="space-y-1.5">
              <div className="text-[11.5px] text-fg-3">
                {t("inspector.compression")}
              </div>
              <div>
                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="text-fg-2">{t("compress.originalRetained")}</span>
                  <span className="tabular font-semibold text-success">
                    -{Math.round(((item.size_bytes - item.compressed_size) / Math.max(1, item.size_bytes)) * 100)}%
                  </span>
                </div>
                <div className="tabular mt-1 text-[11.5px] text-fg-3">
                  {formatSize(item.size_bytes)} → {formatSize(item.compressed_size)}
                </div>
                <div className="mt-2.5 flex gap-1.5">
                  {item.media_type === "image" && (
                    <Button size="sm" onClick={() => onOpenCompare(item.id)}>
                      <Columns2 size={12} /> {t("inspector.comparePreview")}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => onConfirmCleanOriginal(item.id)}
                  >
                    <Trash2 size={12} /> {t("inspector.cleanOriginal")}
                  </Button>
                </div>
              </div>
            </section>
          )}

          {/* Detected Faces */}
          {item.media_type !== "audio" && (
            <section className="space-y-1.5">
              <div className="text-[11.5px] text-fg-3">
                {t("inspector.faces")}
              </div>
              {detail.faces.length === 0 ? (
                <p className="text-[12px] text-fg-3">{t("inspector.noFaces")}</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {detail.faces.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => f.person_id && onSelectPerson(f.person_id)}
                      className="flex items-center gap-1.5 rounded-full bg-hover py-0.5 pl-0.5 pr-2.5 text-[12px] text-fg transition-colors hover:bg-active"
                    >
                      <img
                        src={faceUrl(f.id)}
                        alt={f.person_name ?? "Face"}
                        className="size-6 rounded-full object-cover"
                      />
                      <span>{f.person_name ?? "?"}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* Pets */}
          {pets.length > 0 && (
            <section className="space-y-1.5">
              <div className="text-[11.5px] text-fg-3">{t("pets.inPhoto")}</div>
              <div className="flex flex-wrap gap-2">
                {pets.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    disabled={!p.pet_id}
                    onClick={() => p.pet_id && onSelectPet(p.pet_id)}
                    className="flex items-center gap-1.5 rounded-full bg-hover py-0.5 pl-0.5 pr-2.5 text-[12px] text-fg transition-colors enabled:hover:bg-active"
                  >
                    <img src={petUrl(p.id)} alt="" className="size-6 rounded-full object-cover" />
                    <span>{p.pet_name ?? t(`pets.${p.species}`)}</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* Tags */}
          <section className="space-y-1.5">
            <div className="text-[11.5px] text-fg-3">{t("tags.label")}</div>
            <TagEditor ids={[item.id]} />
          </section>

          {/* Albums */}
          <section className="space-y-1.5">
            <div className="text-[11.5px] text-fg-3">
              {t("inspector.albums")}
            </div>
            {detail.albums.length === 0 ? (
              <p className="text-[12px] text-fg-3">{t("inspector.noAlbums")}</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {detail.albums.map((a) => (
                  <Badge key={a.id}>
                    {a.name}
                  </Badge>
                ))}
              </div>
            )}
          </section>

          {/* GPS Location */}
          {item.media_type !== "audio" && (
            <section className="space-y-1.5">
              <div className="flex items-center justify-between text-[11.5px] text-fg-3">
                <span>{t("inspector.location")}</span>
                {onEditLocation && (
                  <button
                    type="button"
                    onClick={() =>
                      onEditLocation(
                        item.id,
                        item.gps_lat,
                        item.gps_lon,
                        formatLocation(item.location_name, lang),
                      )
                    }
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-fg-3 transition hover:bg-hover hover:text-fg"
                  >
                    <Pencil size={11} />
                    <span>{item.gps_lat !== null ? t("geo.edit") : t("geo.set")}</span>
                  </button>
                )}
              </div>
              {item.gps_lat !== null && item.gps_lon !== null ? (
                <div className="space-y-1 text-[12px]">
                  {formatLocation(item.location_name, lang) && (
                    <div className="font-medium text-fg">
                      {formatLocation(item.location_name, lang)}
                    </div>
                  )}
                  <div className="tabular font-mono text-[11.5px] text-fg-3">
                    {item.gps_lat.toFixed(5)}, {item.gps_lon.toFixed(5)}
                  </div>
                  {typeof info?.gps_altitude === "number" && (
                    <div className="tabular flex items-center gap-1 text-[11.5px] text-fg-2">
                      <Mountain size={12} className="text-fg-3" />
                      <span>
                        {t("info.altitude")}: {formatAltitude(info.gps_altitude, t)}
                      </span>
                    </div>
                  )}
                  {typeof info?.relative_altitude === "number" && (
                    <div className="tabular text-[11.5px] text-fg-3">
                      {t("info.relativeAltitude")}: {info.relative_altitude > 0 ? "+" : ""}
                      {+info.relative_altitude.toFixed(1)} m
                    </div>
                  )}
                  {typeof info?.gps_direction === "number" && (
                    <div className="tabular flex items-center gap-1 text-[11.5px] text-fg-3">
                      <Compass size={11.5} />
                      <span>
                        {t("info.direction")}:{" "}
                        {formatCompassHeading(info.gps_direction, info.gps_direction_ref, t)}
                      </span>
                    </div>
                  )}
                  {typeof info?.gps_speed_kmh === "number" && (
                    <div className="tabular text-[11.5px] text-fg-3">
                      {t("info.speed")}: {+info.gps_speed_kmh.toFixed(1)} km/h
                    </div>
                  )}
                  {typeof info?.gps_h_error === "number" && (
                    <div className="tabular text-[11.5px] text-fg-3">
                      {t("info.gpsAccuracy")}: ±{+info.gps_h_error.toFixed(1)} m
                    </div>
                  )}
                  <Button
                    size="sm"
                    className="!mt-2.5 w-full"
                    onClick={() => onViewOnMap(item.gps_lat!, item.gps_lon!, item.id)}
                  >
                    <MapPin size={13} /> {t("inspector.viewOnMap")}
                  </Button>
                </div>
              ) : (
                <div className="space-y-2 text-[12px]">
                  {formatLocation(item.location_name, lang) ? (
                    <div className="font-medium text-fg">
                      {formatLocation(item.location_name, lang)}
                    </div>
                  ) : (
                    <p className="text-fg-3">{t("geo.none")}</p>
                  )}
                  {typeof info?.gps_altitude === "number" && (
                    <div className="tabular flex items-center gap-1 text-[11.5px] text-fg-2">
                      <Mountain size={12} className="text-fg-3" />
                      <span>
                        {t("info.altitude")}: {formatAltitude(info.gps_altitude, t)}
                      </span>
                    </div>
                  )}
                  <div className="flex flex-wrap gap-1.5">
                    {onEditLocation && (
                      <Button
                        size="sm"
                        onClick={() => onEditLocation(item.id, null, null, item.location_name ?? null)}
                      >
                        <MapPin size={12.5} /> {t("geo.pickOnMap")}
                      </Button>
                    )}
                    {onMatchGpx && (
                      <Button size="sm" variant="secondary" onClick={() => onMatchGpx(item.id)}>
                        <Compass size={12.5} /> {t("gpx.short")}
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Expandable Full Raw EXIF Tags */}
          {info && info.tags.length > 0 && (
            <section>
              <details className="rounded-xl border border-line bg-hover/40 px-3 py-2">
                <summary className="cursor-pointer select-none text-[11.5px] font-medium text-fg-2 hover:text-fg">
                  {t("info.allTags", { n: info.tags.length })}
                </summary>
                <div className="mt-2 max-h-60 divide-y divide-line/60 overflow-y-auto text-[11px]">
                  {info.tags.map((tag, idx) => (
                    <div key={`${tag.name}-${idx}`} className="flex items-baseline justify-between gap-2 py-1">
                      <span className="shrink-0 text-fg-3">{tag.name}</span>
                      <span className="tabular min-w-0 break-all text-right text-fg-2">{tag.value}</span>
                    </div>
                  ))}
                </div>
              </details>
            </section>
          )}

          {/* Referenced Storage Path */}
          <section className="space-y-1.5">
            <div className="text-[11.5px] text-fg-3">
              {t("inspector.file")}
            </div>
            <div className="text-[12px]">
              {storage && <div className="font-medium text-fg">{storage.name}</div>}
              <div className="mt-0.5 text-[11.5px] text-fg-3">{t("inspector.referenceMode")}</div>
              <div className="mt-1 break-all font-mono text-[11px] text-fg-3">{item.abs_path}</div>
              <Button
                size="sm"
                className="mt-2.5 w-full"
                onClick={() => void revealPathWithFeedback(item.abs_path, t)}
              >
                <FolderOpen size={13} /> {t("batch.reveal")}
              </Button>
            </div>
          </section>
        </div>
      )}
    </aside>
  );
}
