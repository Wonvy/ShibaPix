import type { Job } from "./api";
import type { MessageKey } from "./i18n";

type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string;

export function jobKind(kind: string): MessageKey {
  switch (kind) {
    case "export":
      return "jobs.kind.export";
    case "import":
      return "jobs.kind.import";
    case "vlog":
      return "jobs.kind.vlog";
    case "compress_image":
      return "jobs.kind.compress";
    case "transcode_video":
      return "jobs.kind.transcode";
    default:
      return "jobs.kind.transfer";
  }
}

const isOver = (job: Job) => job.status !== "pending" && job.status !== "running" && job.status !== "paused";

/** Jobs that ended since the last look, also those that came and went in between. */
export function justOver(before: Job[] | null, now: Job[]): Job[] {
  if (!before) return [];
  const known = new Set(before.filter(isOver).map((j) => j.id));
  return now.filter((j) => isOver(j) && !known.has(j.id));
}

/** The file name of a finished vlog. */
export function vlogName(job: Job): string | undefined {
  return job.kind === "vlog" ? job.output_path?.split(/[\\/]/).pop() : undefined;
}

/** What to tell once an export, import or vlog is over; other jobs come by the hundred and stay quiet. */
export function jobMessage(job: Job, t: Translate): string | null {
  if (job.kind !== "export" && job.kind !== "import" && job.kind !== "vlog") return null;
  if (job.status === "failed") return t("jobs.failed", { kind: t(jobKind(job.kind)), error: job.error ?? "" });
  if (job.status !== "completed") return null;
  if (job.kind === "vlog") return t(job.error ? "vlog.partly" : "vlog.done", { name: vlogName(job) ?? "" });
  const result = (job.params.result ?? {}) as { files?: number; added?: number; already_there?: number; failed?: number };
  const failed = result.failed ?? 0;
  if (job.kind === "export") {
    const n = result.files ?? 0;
    return failed > 0 ? t("export.partly", { n, failed }) : t("export.done", { n });
  }
  const [n, known] = [result.added ?? 0, result.already_there ?? 0];
  if (failed > 0) return t("import.partly", { n, failed });
  return known > 0 ? t("import.doneKnown", { n, known }) : t("import.done", { n });
}
