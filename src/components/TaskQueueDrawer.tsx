import { Pause, Play, RotateCcw, Trash2 } from "lucide-react";
import { api, type Job } from "../lib/api";
import { useT } from "../lib/i18n";
import { formatSize } from "../lib/platform";
import { Badge, Button, Modal } from "./ui";

interface TaskQueueDrawerProps {
  open: boolean;
  onClose: () => void;
  jobs: Job[];
  paused: boolean;
  onRefresh: () => void;
}

export function TaskQueueDrawer({
  open,
  onClose,
  jobs,
  paused,
  onRefresh,
}: TaskQueueDrawerProps) {
  const t = useT();

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`${t("nav.tasks")} (${jobs.length})`}
      width="max-w-2xl"
      footer={
        <>
          <Button
            size="sm"
            onClick={async () => {
              await api.setQueuePaused(!paused);
              onRefresh();
            }}
          >
            {paused ? <Play size={13} /> : <Pause size={13} />}
            {paused ? t("compress.resume") : t("compress.pause")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={async () => {
              await api.clearFinishedJobs();
              onRefresh();
            }}
          >
            <Trash2 size={13} /> {t("compress.clearDone")}
          </Button>
          <div className="flex-1" />
          <Button variant="secondary" onClick={onClose}>
            {t("common.close")}
          </Button>
        </>
      }
    >
      {jobs.length === 0 ? (
        <div className="py-12 text-center text-[13px] text-fg-3">No background jobs in queue.</div>
      ) : (
        <div className="divide-y divide-line">
          {jobs.map((job) => (
            <div key={job.id} className="flex items-center justify-between gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <Badge tone="neutral">{job.kind}</Badge>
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
                </div>
                <div className="tabular mt-0.5 text-[11.5px] text-fg-3">
                  {formatSize(job.input_bytes)}
                  {job.output_bytes > 0 && ` → ${formatSize(job.output_bytes)}`}
                  {job.retries > 0 && ` · retries: ${job.retries}`}
                </div>
                {job.error && <div className="mt-0.5 text-[11.5px] text-danger">{job.error}</div>}
              </div>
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
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
