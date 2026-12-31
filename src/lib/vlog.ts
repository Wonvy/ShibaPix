import type { Job, Vlog, VlogEvent, VlogPlan, VlogShot } from "./api";
import type { BaseLang } from "./langPack";

export const MIN_SHOT_MS = 500;
export const MAX_SHOT_MS = 60_000;
/** Half a second at 30 pictures a second. */
const FADE_MS = 500;

/** How long the video will be; the same rule as in crates/media/src/film. */
export function planDuration(plan: VlogPlan): number {
  const lengths = plan.shots.map((s) => s.length_ms);
  const overlap = (i: number) =>
    plan.transition === "fade" && i + 1 < lengths.length
      ? Math.min(FADE_MS, (lengths[i] ?? 0) / 3, (lengths[i + 1] ?? 0) / 3)
      : 0;
  return lengths.reduce((sum, ms, i) => sum + ms - overlap(i), 0);
}

export function moveShot(shots: VlogShot[], from: number, to: number): VlogShot[] {
  const next = [...shots];
  const [shot] = next.splice(from, 1);
  if (!shot) return shots;
  next.splice(Math.max(0, Math.min(next.length, to)), 0, shot);
  return next;
}

/** The longest a shot can be: a clip ends with its video. */
export function longest(shot: VlogShot, media: Vlog["media"][string] | undefined): number {
  const left = media?.video && media.duration_ms ? media.duration_ms - shot.start_ms : MAX_SHOT_MS;
  return Math.max(MIN_SHOT_MS, Math.min(MAX_SHOT_MS, left));
}

/** One day or the days from the first to the last. */
export function eventDays(event: Pick<VlogEvent, "from" | "to">, lang: BaseLang): string {
  const format = new Intl.DateTimeFormat(lang === "zh" ? "zh-CN" : "en-US", { year: "numeric", month: "long", day: "numeric" });
  const [from, to] = [new Date(event.from * 1000), new Date(event.to * 1000)];
  // Up to four in the morning is still the evening before.
  const last = new Date(to.getTime() - 4 * 3600_000);
  return last <= from || format.format(from) === format.format(last) ? format.format(from) : format.formatRange(from, last);
}

/** The last video job of a draft. */
export function vlogJob(jobs: Job[], vlogId: string): Job | undefined {
  return jobs
    .filter((j) => j.kind === "vlog" && j.params.vlog_id === vlogId)
    .reduce<Job | undefined>((a, b) => (a && a.created_at >= b.created_at ? a : b), undefined);
}
