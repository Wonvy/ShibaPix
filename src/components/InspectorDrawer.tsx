import {
  Columns2,
  FolderOpen,
  MapPin,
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
  type Sighting,
  type StorageLocation,
} from "../lib/api";
import { toggleColorFilter } from "../lib/colors";
import { formatDateTime, formatLocation } from "../lib/format";
import { useLang, useT } from "../lib/i18n";
import { formatDuration, formatSize } from "../lib/platform";
import { revealPathWithFeedback } from "../lib/reveal";
import { useUi } from "../lib/store";
import { PhotoColorCard } from "./ColorSwatches";
import { TagEditor } from "./TagEditor";
import { Badge, Button, IconButton } from "./ui";

interface InspectorDrawerProps {
  storages: StorageLocation[];
  onOpenCompare: (mediaId: string) => void;
  onConfirmCleanOriginal: (mediaId: string) => void;
  onSelectPerson: (personId: string) => void;
  onSelectPet: (petId: string) => void;
  onViewOnMap: (lat: number, lon: number, mediaId: string) => void;
}

export function InspectorDrawer({
  storages,
  onOpenCompare,
  onConfirmCleanOriginal,
  onSelectPerson,
  onSelectPet,
  onViewOnMap,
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

  const [detail, setDetail] = useState<{
    item: MediaItem;
    albums: Album[];
    faces: FaceDetection[];
  } | null>(null);

  const [pets, setPets] = useState<Sighting[]>([]);

  useEffect(() => {
    setPets([]);
    if (!open || !mediaId) {
      setDetail(null);
      return;
    }
    let current = true;
    void api
      .petsInPhoto(mediaId)
      .then((list) => current && setPets(list))
      .catch(console.error);
    void api.getMediaDetail(mediaId).then(setDetail).catch(() => setDetail(null));
    return () => {
      current = false;
    };
  }, [open, mediaId]);

  if (!open) return null;

  const item = detail?.item;
  const storage = item ? storages.find((s) => s.id === item.storage_id) : null;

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
          {/* File name + date */}
          <div>
            <div className="break-all text-[13.5px] font-medium text-fg">{item.file_name}</div>
            <div className="tabular mt-1 text-[12px] text-fg-3">
              {formatDateTime(item.taken_at, lang)}
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Badge tone="neutral">{item.format.toUpperCase()}</Badge>
              {item.width > 0 && (
                <Badge tone="neutral">
                  {item.width} × {item.height}
                </Badge>
              )}
              <Badge tone="neutral">{formatSize(item.size_bytes)}</Badge>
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
          {(item.camera_model || item.lens_model || item.aperture || item.iso) && (
            <section className="space-y-1.5">
              <div className="text-[11.5px] text-fg-3">
                {t("inspector.camera")}
              </div>
              <div className="text-[12.5px]">
                <div className="font-medium text-fg">
                  {[item.camera_make, item.camera_model].filter(Boolean).join(" ") || "—"}
                </div>
                {item.lens_model && <div className="mt-0.5 text-[11.5px] text-fg-3">{item.lens_model}</div>}
                <div className="tabular mt-2.5 flex flex-wrap gap-2 text-[11.5px] text-fg-2">
                  {item.focal_length && <span>{item.focal_length}</span>}
                  {item.aperture && <span>{item.aperture}</span>}
                  {item.shutter_speed && <span>{item.shutter_speed}</span>}
                  {item.iso && <span>ISO {item.iso}</span>}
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
                <div>{t("inspector.videoCodec")}: {item.video_codec ?? "—"}</div>
                <div>{t("inspector.audioCodec")}: {item.audio_codec ?? "—"}</div>
                {item.bitrate && (
                  <div className="tabular">{t("inspector.bitrate")}: {Math.round(item.bitrate / 1000)} kbps</div>
                )}
              </div>
            </section>
          )}
          {item.media_type === "audio" && (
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
          {item.gps_lat !== null && item.gps_lon !== null && (
            <section className="space-y-1.5">
              <div className="text-[11.5px] text-fg-3">
                {t("inspector.location")}
              </div>
              <div className="text-[12px]">
                {formatLocation(item.location_name, lang) && (
                  <div className="mb-0.5 font-medium text-fg">
                    {formatLocation(item.location_name, lang)}
                  </div>
                )}
                <div className="tabular font-mono text-[11.5px] text-fg-3">
                  {item.gps_lat.toFixed(5)}, {item.gps_lon.toFixed(5)}
                </div>
                <Button
                  size="sm"
                  className="mt-2.5 w-full"
                  onClick={() => onViewOnMap(item.gps_lat!, item.gps_lon!, item.id)}
                >
                  <MapPin size={13} /> {t("inspector.viewOnMap")}
                </Button>
              </div>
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
