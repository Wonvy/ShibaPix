import {
  CheckCircle2,
  Columns2,
  Film,
  Image as ImageIcon,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { useState } from "react";
import {
  api,
  type AppStatus,
  type ImageCompressOptions,
  type Job,
  type MediaItem,
  type VideoTranscodeOptions,
} from "../lib/api";
import { useT } from "../lib/i18n";
import { formatSize } from "../lib/platform";
import { toast } from "./Toast";
import { Badge, Button, Field, Modal, Select, Slider, Switch } from "./ui";

interface CompressViewProps {
  items: MediaItem[];
  jobs: Job[];
  status: AppStatus | null;
  onRefresh: () => void;
  onOpenCompare: (mediaId: string) => void;
}

export function CompressView({
  items,
  jobs,
  status,
  onRefresh,
  onOpenCompare,
}: CompressViewProps) {
  const t = useT();
  const [imgOpts, setImgOpts] = useState<ImageCompressOptions>({
    jpeg_quality: 92,
    convert_heic_to_jpeg: true,
    png_lossless: true,
    max_dimension: 0,
  });
  const [vidOpts, setVidOpts] = useState<VideoTranscodeOptions>({
    codec: "h265",
    max_height: 1080,
    crf: 21,
    audio_bitrate_kbps: 192,
  });
  const [cleanTarget, setCleanTarget] = useState<{ mediaId: string; jobId: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const compressJobs = jobs.filter(
    (j) => j.kind === "compress_image" || j.kind === "transcode_video",
  );
  const totalSaved = compressJobs
    .filter((j) => j.status === "completed" && j.input_bytes > j.output_bytes && j.output_bytes > 0)
    .reduce((acc, j) => acc + (j.input_bytes - j.output_bytes), 0);

  const enqueueAll = async (kind: "image" | "video") => {
    const targets = items
      .filter((m) => m.media_type === kind && !m.compressed_path && !m.original_cleaned)
      .map((m) => m.id);
    if (targets.length === 0) {
      toast(t("empty.noMatches"));
      return;
    }
    setBusy(true);
    try {
      await api.enqueueCompress(targets, imgOpts, vidOpts);
      onRefresh();
      toast(`${targets.length} tasks queued`);
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const confirmClean = async () => {
    if (!cleanTarget) return;
    try {
      await api.confirmCleanOriginal(cleanTarget.mediaId, cleanTarget.jobId);
      setCleanTarget(null);
      onRefresh();
      toast(t("compress.originalCleaned"));
    } catch (err) {
      toast(String(err), "error");
    }
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[18px] font-semibold tracking-tight text-fg">{t("compress.title")}</h2>
          <p className="mt-0.5 flex items-center gap-1.5 text-[12.5px] text-fg-3">
            <ShieldCheck size={14} className="text-success" />
            {t("compress.subtitle")}
          </p>
        </div>
        <div className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-1.5">
          <Sparkles size={14} className="text-success" />
          <span className="text-[12px] text-fg-3">{t("compress.savedTotal")}:</span>
          <span className="tabular text-[13px] font-semibold text-success">{formatSize(totalSaved)}</span>
        </div>
      </div>

      {!status?.tools.ffmpeg_path && (
        <div className="mb-5 flex items-start gap-2.5 rounded-xl border border-warning/35 bg-warning/10 p-3.5 text-[12.5px] text-warning">
          <TriangleAlert size={16} className="mt-0.5 shrink-0" />
          <span>{t("compress.ffmpegWarn")}</span>
        </div>
      )}

      {/* Preset cards */}
      <div className="mb-6 grid gap-4 lg:grid-cols-2">
        {/* Image preset */}
        <div className="flex flex-col justify-between rounded-xl border border-line bg-surface p-4">
          <div>
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-[14px] font-semibold text-fg">
                <ImageIcon size={16} className="text-accent" />
                {t("compress.imagePreset")}
              </div>
              <Badge tone="accent">MozJPEG · oxipng</Badge>
            </div>
            <div className="space-y-3.5">
              <div>
                <div className="mb-1 flex justify-between text-[12px]">
                  <span className="text-fg-2">{t("compress.jpegQuality")}</span>
                  <span className="tabular font-semibold text-fg">{imgOpts.jpeg_quality}</span>
                </div>
                <Slider
                  value={imgOpts.jpeg_quality}
                  min={60}
                  max={100}
                  onChange={(v) => setImgOpts((o) => ({ ...o, jpeg_quality: v }))}
                />
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[12.5px] text-fg-2">{t("compress.heicConvert")}</span>
                <Switch
                  label={t("compress.heicConvert")}
                  checked={imgOpts.convert_heic_to_jpeg}
                  onChange={(v) => setImgOpts((o) => ({ ...o, convert_heic_to_jpeg: v }))}
                />
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[12.5px] text-fg-2">{t("compress.pngLossless")}</span>
                <Switch
                  label={t("compress.pngLossless")}
                  checked={imgOpts.png_lossless}
                  onChange={(v) => setImgOpts((o) => ({ ...o, png_lossless: v }))}
                />
              </div>
              <Field label={t("compress.maxDim")}>
                <Select
                  value={String(imgOpts.max_dimension)}
                  onChange={(e) => setImgOpts((o) => ({ ...o, max_dimension: Number(e.target.value) }))}
                >
                  <option value="0">Original (0)</option>
                  <option value="4096">4096 px</option>
                  <option value="2560">2560 px</option>
                  <option value="1920">1920 px</option>
                </Select>
              </Field>
            </div>
          </div>
          <div className="mt-4 border-t border-line pt-3">
            <Button variant="primary" busy={busy} onClick={() => void enqueueAll("image")}>
              {t("compress.enqueueAllImages")}
            </Button>
          </div>
        </div>

        {/* Video preset */}
        <div className="flex flex-col justify-between rounded-xl border border-line bg-surface p-4">
          <div>
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-[14px] font-semibold text-fg">
                <Film size={16} className="text-accent" />
                {t("compress.videoPreset")}
              </div>
              <Badge tone="accent">H.265 / HEVC · AAC 192k</Badge>
            </div>
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <Field label={t("compress.videoCodec")}>
                  <Select
                    value={vidOpts.codec}
                    onChange={(e) => setVidOpts((o) => ({ ...o, codec: e.target.value as "h265" | "h264" }))}
                  >
                    <option value="h265">H.265 / HEVC</option>
                    <option value="h264">H.264 / AVC</option>
                  </Select>
                </Field>
                <Field label={t("compress.videoMaxHeight")}>
                  <Select
                    value={String(vidOpts.max_height)}
                    onChange={(e) => setVidOpts((o) => ({ ...o, max_height: Number(e.target.value) }))}
                  >
                    <option value="1080">1080P (Recommended)</option>
                    <option value="2160">4K (2160P)</option>
                    <option value="720">720P</option>
                  </Select>
                </Field>
              </div>
              <div>
                <div className="mb-1 flex justify-between text-[12px]">
                  <span className="text-fg-2">{t("compress.videoCrf")}</span>
                  <span className="tabular font-semibold text-fg">CRF {vidOpts.crf}</span>
                </div>
                <Slider
                  value={vidOpts.crf}
                  min={16}
                  max={30}
                  onChange={(v) => setVidOpts((o) => ({ ...o, crf: v }))}
                />
              </div>
              <Field label={t("compress.videoAudio")}>
                <Select
                  value={String(vidOpts.audio_bitrate_kbps)}
                  onChange={(e) => setVidOpts((o) => ({ ...o, audio_bitrate_kbps: Number(e.target.value) }))}
                >
                  <option value="192">AAC 192 kbps (Recommended)</option>
                  <option value="128">AAC 128 kbps</option>
                  <option value="256">AAC 256 kbps</option>
                </Select>
              </Field>
            </div>
          </div>
          <div className="mt-4 border-t border-line pt-3">
            <Button variant="primary" busy={busy} onClick={() => void enqueueAll("video")}>
              {t("compress.enqueueAllVideos")}
            </Button>
          </div>
        </div>
      </div>

      {/* Queue section */}
      <div className="rounded-xl border border-line bg-surface">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <div className="text-[13.5px] font-semibold text-fg">
            {t("compress.queue")} ({compressJobs.length})
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              onClick={async () => {
                await api.setQueuePaused(!status?.queue_paused);
                onRefresh();
              }}
            >
              {status?.queue_paused ? <Play size={12} /> : <Pause size={12} />}
              {status?.queue_paused ? t("compress.resume") : t("compress.pause")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={async () => {
                await api.clearFinishedJobs();
                onRefresh();
              }}
            >
              {t("compress.clearDone")}
            </Button>
          </div>
        </div>

        {compressJobs.length === 0 ? (
          <div className="p-8 text-center text-[12.5px] text-fg-3">
            Select photos/videos from Timeline or click one of the batch buttons above to queue compression tasks.
          </div>
        ) : (
          <div className="divide-y divide-line">
            {compressJobs.map((job) => {
              const saved =
                job.status === "completed" && job.output_bytes > 0
                  ? Math.max(0, job.input_bytes - job.output_bytes)
                  : 0;
              const pct =
                job.input_bytes > 0 ? Math.round((saved / job.input_bytes) * 100) : 0;
              return (
                <div key={job.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[13px] font-medium text-fg">
                        {job.file_name || job.media_id || job.id}
                      </span>
                      <Badge
                        tone={
                          job.status === "completed"
                            ? "success"
                            : job.status === "failed"
                              ? "danger"
                              : job.status === "running"
                                ? "accent"
                                : "neutral"
                        }
                      >
                        {job.status}
                      </Badge>
                      {job.status === "completed" && (
                        <Badge tone={job.original_retained ? "neutral" : "success"}>
                          {job.original_retained
                            ? t("compress.originalRetained")
                            : t("compress.originalCleaned")}
                        </Badge>
                      )}
                    </div>
                    <div className="tabular mt-1 text-[12px] text-fg-3">
                      {formatSize(job.input_bytes)}
                      {job.output_bytes > 0 && (
                        <>
                          {" → "}
                          <span className="font-medium text-fg-2">{formatSize(job.output_bytes)}</span>
                          {saved > 0 && (
                            <span className="ml-1.5 text-success">
                              (-{pct}% / {formatSize(saved)})
                            </span>
                          )}
                        </>
                      )}
                    </div>
                    {job.error && <div className="mt-1 text-[11.5px] text-danger">{job.error}</div>}
                  </div>

                  <div className="flex items-center gap-1.5">
                    {job.status === "failed" && (
                      <Button
                        size="sm"
                        onClick={async () => {
                          await api.retryJob(job.id);
                          onRefresh();
                        }}
                      >
                        <RotateCcw size={12} /> {t("compress.retry")}
                      </Button>
                    )}
                    {job.status === "completed" && job.media_id && job.kind === "compress_image" && job.original_retained && (
                      <Button size="sm" onClick={() => onOpenCompare(job.media_id!)}>
                        <Columns2 size={12} /> {t("compress.compare")}
                      </Button>
                    )}
                    {job.status === "completed" && job.media_id && job.original_retained && (
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() => setCleanTarget({ mediaId: job.media_id!, jobId: job.id })}
                      >
                        <Trash2 size={12} /> {t("compress.cleanOriginal")}
                      </Button>
                    )}
                    {job.status === "completed" && !job.original_retained && (
                      <CheckCircle2 size={16} className="text-success" />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Confirm Clean Original Modal */}
      <Modal
        open={Boolean(cleanTarget)}
        onClose={() => setCleanTarget(null)}
        title={t("compress.cleanConfirmTitle")}
        width="max-w-md"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCleanTarget(null)}>
              {t("common.cancel")}
            </Button>
            <Button variant="danger" onClick={() => void confirmClean()}>
              {t("common.confirm")}
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-fg-2">{t("compress.cleanConfirmBody")}</p>
      </Modal>
    </div>
  );
}
