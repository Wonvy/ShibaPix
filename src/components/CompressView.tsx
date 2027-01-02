import {
  CheckCircle2,
  Columns2,
  Film,
  Image as ImageIcon,
  Pause,
  Play,
  RotateCcw,
  Smartphone,
  Sparkles,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { useMemo, useState } from "react";
import {
  api,
  type AppStatus,
  type CategoryCounts,
  type ImageCompressOptions,
  type Job,
  type GridItem,
  type VideoTranscodeOptions,
} from "../lib/api";
import { useT } from "../lib/i18n";
import { formatSize } from "../lib/platform";
import { useUi } from "../lib/store";
import { toast } from "./Toast";
import { Badge, Button, Field, Modal, PageHeader, Select, Slider, Switch } from "./ui";

const LARGE_IMAGE_BYTES = 5 * 1024 * 1024;
const LARGE_VIDEO_BYTES = 50 * 1024 * 1024;

interface CompressViewProps {
  items: GridItem[];
  jobs: Job[];
  status: AppStatus | null;
  categoryCounts: CategoryCounts;
  onRefresh: () => void;
  onOpenCompare: (mediaId: string) => void;
}

export function CompressView({
  items,
  jobs,
  status,
  categoryCounts,
  onRefresh,
  onOpenCompare,
}: CompressViewProps) {
  const t = useT();
  const navigate = useUi((s) => s.navigate);
  const clearFilters = useUi((s) => s.clearFilters);
  const setCategoryFilter = useUi((s) => s.setCategoryFilter);
  const setQuickSelect = useUi((s) => s.setQuickSelect);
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
    hardware_accel: true,
  });
  const [cleanTarget, setCleanTarget] = useState<{ mediaId: string; jobId: string } | null>(null);
  const [cleanAllOpen, setCleanAllOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const compressJobs = jobs.filter(
    (j) => j.kind === "compress_image" || j.kind === "transcode_video",
  );
  const totalSaved = compressJobs
    .filter((j) => j.status === "completed" && j.input_bytes > j.output_bytes && j.output_bytes > 0)
    .reduce((acc, j) => acc + (j.input_bytes - j.output_bytes), 0);

  // Smart cleanup quick-filter buckets computed directly from the library grid.
  const guide = useMemo(() => {
    const largeImages = items.filter(
      (m) =>
        m.media_type === "image" &&
        !m.has_compressed &&
        !m.original_cleaned &&
        m.size_bytes >= LARGE_IMAGE_BYTES,
    );
    const largeVideos = items.filter(
      (m) =>
        m.media_type === "video" &&
        !m.has_compressed &&
        !m.original_cleaned &&
        m.size_bytes >= LARGE_VIDEO_BYTES,
    );
    const pendingClean = items.filter(
      (m) => m.has_compressed && !m.original_cleaned && m.compressed_size !== null,
    );
    const largeImageBytes = largeImages.reduce((s, m) => s + m.size_bytes, 0);
    const largeVideoBytes = largeVideos.reduce((s, m) => s + m.size_bytes, 0);
    const cleanableBytes = pendingClean.reduce(
      (s, m) => s + Math.max(0, m.size_bytes - (m.compressed_size ?? m.size_bytes)),
      0,
    );
    const screenshots = (categoryCounts.screenshot ?? 0) + (categoryCounts.chat_screenshot ?? 0);
    return {
      largeImages,
      largeImageBytes,
      largeVideos,
      largeVideoBytes,
      pendingClean,
      cleanableBytes,
      screenshots,
    };
  }, [items, categoryCounts]);

  const enqueueIds = async (targets: string[]) => {
    if (targets.length === 0) {
      toast(t("empty.noMatches"));
      return;
    }
    setBusy(true);
    try {
      await api.enqueueCompress(targets, imgOpts, vidOpts);
      onRefresh();
      toast(t("compress.queuedCount", { n: targets.length }));
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const enqueueAll = async (kind: "image" | "video") => {
    const targets = items
      .filter((m) => m.media_type === kind && !m.has_compressed && !m.original_cleaned)
      .map((m) => m.id);
    await enqueueIds(targets);
  };

  const cleanAllOriginals = async () => {
    if (guide.pendingClean.length === 0) return;
    setBusy(true);
    let ok = 0;
    let failed = 0;
    for (const m of guide.pendingClean) {
      const matchJob = compressJobs.find(
        (j) => j.media_id === m.id && j.status === "completed" && j.original_retained,
      );
      try {
        await api.confirmCleanOriginal(m.id, matchJob?.id);
        ok++;
      } catch {
        failed++;
      }
    }
    setCleanAllOpen(false);
    setBusy(false);
    onRefresh();
    if (ok > 0) toast(t("compress.cleanedMany", { n: ok }));
    if (failed > 0) toast(t("compress.cleanedFailed", { n: failed }), "error");
  };

  const openScreenshotCleanup = () => {
    clearFilters();
    navigate("timeline");
    setCategoryFilter("screenshot");
    setQuickSelect(true);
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
    <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-10 pt-2">
      <PageHeader hint={t("compress.subtitle")}>
        <span className="text-[12px] text-fg-3">{t("compress.savedTotal")}</span>
        <span className="tabular text-[13px] font-medium text-fg">{formatSize(totalSaved)}</span>
      </PageHeader>

      {!status?.tools.ffmpeg_path && (
        <div className="mb-6 flex items-start gap-2.5 text-[12.5px] leading-relaxed text-warning">
          <TriangleAlert size={16} className="mt-0.5 shrink-0" />
          <span>{t("compress.ffmpegWarn")}</span>
        </div>
      )}

      {/* Smart Space Cleanup Guide */}
      <div className="mb-8">
        <div className="mb-3 flex items-center gap-2 text-[14px] font-medium text-fg">
          <Sparkles size={15} className="text-accent" />
          <span>{t("compress.guideTitle")}</span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <div className="flex flex-col justify-between rounded-xl bg-panel p-4">
            <div>
              <div className="flex items-center justify-between text-[12.5px] font-medium text-fg">
                <span className="flex items-center gap-1.5">
                  <ImageIcon size={14} className="text-accent" />
                  {t("compress.guideLargeImages")}
                </span>
                <span className="tabular text-fg-3">{guide.largeImages.length}</span>
              </div>
              <div className="tabular mt-2 text-[12px] text-fg-2">
                {formatSize(guide.largeImageBytes)}
              </div>
              <div className="tabular mt-0.5 text-[11.5px] text-success">
                {t("compress.guideEstSave", { size: formatSize(Math.round(guide.largeImageBytes * 0.55)) })}
              </div>
            </div>
            <Button
              size="sm"
              className="mt-3.5 w-full"
              busy={busy}
              disabled={guide.largeImages.length === 0}
              onClick={() => void enqueueIds(guide.largeImages.map((m) => m.id))}
            >
              {t("compress.guideCompressNow")}
            </Button>
          </div>

          <div className="flex flex-col justify-between rounded-xl bg-panel p-4">
            <div>
              <div className="flex items-center justify-between text-[12.5px] font-medium text-fg">
                <span className="flex items-center gap-1.5">
                  <Film size={14} className="text-accent" />
                  {t("compress.guideLargeVideos")}
                </span>
                <span className="tabular text-fg-3">{guide.largeVideos.length}</span>
              </div>
              <div className="tabular mt-2 text-[12px] text-fg-2">
                {formatSize(guide.largeVideoBytes)}
              </div>
              <div className="tabular mt-0.5 text-[11.5px] text-success">
                {t("compress.guideEstSave", { size: formatSize(Math.round(guide.largeVideoBytes * 0.5)) })}
              </div>
            </div>
            <Button
              size="sm"
              className="mt-3.5 w-full"
              busy={busy}
              disabled={guide.largeVideos.length === 0 || !status?.tools.ffmpeg_path}
              onClick={() => void enqueueIds(guide.largeVideos.map((m) => m.id))}
            >
              {t("compress.guideTranscodeNow")}
            </Button>
          </div>

          <div className="flex flex-col justify-between rounded-xl bg-panel p-4">
            <div>
              <div className="flex items-center justify-between text-[12.5px] font-medium text-fg">
                <span className="flex items-center gap-1.5">
                  <Smartphone size={14} className="text-accent" />
                  {t("compress.guideScreenshots")}
                </span>
                <span className="tabular text-fg-3">{guide.screenshots}</span>
              </div>
              <p className="mt-2 text-[11.5px] leading-relaxed text-fg-3">
                {t("compress.guideScreenshotsHint")}
              </p>
            </div>
            <Button
              size="sm"
              className="mt-3.5 w-full"
              disabled={guide.screenshots === 0}
              onClick={openScreenshotCleanup}
            >
              {t("compress.guideReviewScreenshots")}
            </Button>
          </div>

          <div className="flex flex-col justify-between rounded-xl bg-panel p-4">
            <div>
              <div className="flex items-center justify-between text-[12.5px] font-medium text-fg">
                <span className="flex items-center gap-1.5">
                  <Trash2 size={14} className="text-success" />
                  {t("compress.guidePendingClean")}
                </span>
                <span className="tabular text-fg-3">{guide.pendingClean.length}</span>
              </div>
              <div className="tabular mt-2 text-[12px] text-success">
                {t("compress.guideReclaimNow", { size: formatSize(guide.cleanableBytes) })}
              </div>
              <p className="mt-0.5 text-[11.5px] text-fg-3">
                {t("compress.guidePendingHint")}
              </p>
            </div>
            <Button
              size="sm"
              variant={guide.pendingClean.length > 0 ? "danger" : "secondary"}
              className="mt-3.5 w-full"
              busy={busy}
              disabled={guide.pendingClean.length === 0}
              onClick={() => setCleanAllOpen(true)}
            >
              {t("compress.guideCleanAll")}
            </Button>
          </div>
        </div>
      </div>

      {/* Preset cards */}
      <div className="mb-10 grid gap-4 lg:grid-cols-2">
        {/* Image preset */}
        <div className="flex flex-col justify-between rounded-xl bg-panel p-5">
          <div>
            <div className="mb-5 flex items-center justify-between">
              <div className="text-[14px] font-medium text-fg">{t("compress.imagePreset")}</div>
              <span className="text-[11.5px] text-fg-3">MozJPEG · oxipng</span>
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
                  <option value="0">{t("compress.dimOriginal")}</option>
                  <option value="4096">4096 px</option>
                  <option value="2560">2560 px</option>
                  <option value="1920">1920 px</option>
                </Select>
              </Field>
              <div className="flex items-center justify-between pt-1">
                <div>
                  <div className="text-[12.5px] text-fg-2">{t("compress.hwAccel")}</div>
                  <div className="text-[11px] text-fg-3">
                    {(vidOpts.codec === "h264" ? status?.tools.hw_h264_encoder : status?.tools.hw_h265_encoder)
                      ? t("compress.hwAccelDetected", {
                          encoder:
                            (vidOpts.codec === "h264"
                              ? status?.tools.hw_h264_encoder
                              : status?.tools.hw_h265_encoder) ?? "",
                        })
                      : t("compress.hwAccelCpu")}
                  </div>
                </div>
                <Switch
                  label={t("compress.hwAccel")}
                  checked={vidOpts.hardware_accel !== false}
                  onChange={(v) => setVidOpts((o) => ({ ...o, hardware_accel: v }))}
                />
              </div>
            </div>
          </div>
          <div className="mt-6">
            <Button variant="primary" busy={busy} onClick={() => void enqueueAll("image")}>
              {t("compress.enqueueAllImages")}
            </Button>
          </div>
        </div>

        {/* Video preset */}
        <div className="flex flex-col justify-between rounded-xl bg-panel p-5">
          <div>
            <div className="mb-5 flex items-center justify-between">
              <div className="text-[14px] font-medium text-fg">{t("compress.videoPreset")}</div>
              <span className="text-[11.5px] text-fg-3">H.265 / HEVC · AAC 192k</span>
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
                    <option value="1080">{t("compress.res1080")}</option>
                    <option value="2160">{t("compress.res4k")}</option>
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
                  <option value="192">{t("compress.aac192")}</option>
                  <option value="128">AAC 128 kbps</option>
                  <option value="256">AAC 256 kbps</option>
                </Select>
              </Field>
              <div className="flex items-center justify-between pt-1">
                <div>
                  <div className="text-[12.5px] text-fg-2">{t("compress.hwAccel")}</div>
                  <div className="text-[11px] text-fg-3">
                    {(vidOpts.codec === "h264" ? status?.tools.hw_h264_encoder : status?.tools.hw_h265_encoder)
                      ? t("compress.hwAccelDetected", {
                          encoder:
                            (vidOpts.codec === "h264"
                              ? status?.tools.hw_h264_encoder
                              : status?.tools.hw_h265_encoder) ?? "",
                        })
                      : t("compress.hwAccelCpu")}
                  </div>
                </div>
                <Switch
                  label={t("compress.hwAccel")}
                  checked={vidOpts.hardware_accel !== false}
                  onChange={(v) => setVidOpts((o) => ({ ...o, hardware_accel: v }))}
                />
              </div>
            </div>
          </div>
          <div className="mt-6">
            <Button variant="primary" busy={busy} onClick={() => void enqueueAll("video")}>
              {t("compress.enqueueAllVideos")}
            </Button>
          </div>
        </div>
      </div>

      {/* Queue section */}
      <div>
        <div className="mb-1 flex items-center justify-between">
          <div className="text-[14px] font-medium text-fg">
            {t("compress.queue")} <span className="tabular text-[12px] font-normal text-fg-3">{compressJobs.length}</span>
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
                <div key={job.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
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

      {/* Confirm Clean All Originals Modal */}
      <Modal
        open={cleanAllOpen}
        onClose={() => setCleanAllOpen(false)}
        title={t("compress.cleanAllTitle", { n: guide.pendingClean.length })}
        width="max-w-md"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCleanAllOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button variant="danger" busy={busy} onClick={() => void cleanAllOriginals()}>
              {t("common.confirm")}
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-fg-2">
          {t("compress.cleanAllBody", {
            n: guide.pendingClean.length,
            size: formatSize(guide.cleanableBytes),
          })}
        </p>
      </Modal>
    </div>
  );
}
