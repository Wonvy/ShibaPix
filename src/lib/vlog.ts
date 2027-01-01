import type { CSSProperties } from "react";
import type { Job, Vlog, VlogEvent, VlogPlan, VlogShot, VlogTransition } from "./api";
import type { BaseLang } from "./langPack";

export const MIN_SHOT_MS = 500;
export const MAX_SHOT_MS = 60_000;
/** Half a second at 30 pictures a second. */
const FADE_MS = 500;

export const VLOG_TRANSITIONS: readonly VlogTransition[] = [
  "fade",
  "cut",
  "fade_black",
  "slide_left",
  "slide_right",
  "slide_up",
  "wipe_left",
  "zoom",
];

export function transitionOverlaps(t: VlogTransition): boolean {
  return t !== "cut";
}

/** Resolved transition entering shot `index` from `index - 1`. Shot 0 always has `"cut"`. */
export function effectiveTransition(plan: VlogPlan, index: number): VlogTransition {
  if (index <= 0) return "cut";
  return plan.shots[index]?.transition ?? plan.transition;
}

export interface ShotSegment {
  index: number;
  start_ms: number;
  end_ms: number;
  length_ms: number;
  fade_in_ms: number;
  fade_out_ms: number;
  transition_in: VlogTransition;
  transition_out: VlogTransition;
}

export interface ActiveShotFrame {
  index: number;
  shot: VlogShot;
  local_ms: number;
  /** 0..1 progress inside this shot. */
  progress: number;
  /** 0..1 compositing opacity (used for crossfade overlaps). */
  opacity: number;
  enterTransition?: { type: VlogTransition; progress: number };
  exitTransition?: { type: VlogTransition; progress: number };
}

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/** Exact timeline placement of every shot, matching `crates/media/src/film/mod.rs`. */
export function shotSegments(plan: VlogPlan): ShotSegment[] {
  const lengths = plan.shots.map((s) => Math.max(MIN_SHOT_MS, s.length_ms));
  const overlap = (i: number): { ms: number; tr: VlogTransition } => {
    if (i + 1 >= lengths.length) return { ms: 0, tr: "cut" };
    const tr = effectiveTransition(plan, i + 1);
    if (!transitionOverlaps(tr)) return { ms: 0, tr: "cut" };
    return {
      ms: Math.min(FADE_MS, (lengths[i] ?? 0) / 3, (lengths[i + 1] ?? 0) / 3),
      tr,
    };
  };
  let cursor = 0;
  let fadeIn = 0;
  let transitionIn: VlogTransition = "cut";
  return lengths.map((length_ms, i) => {
    const out = overlap(i);
    const seg: ShotSegment = {
      index: i,
      start_ms: cursor,
      end_ms: cursor + length_ms,
      length_ms,
      fade_in_ms: fadeIn,
      fade_out_ms: out.ms,
      transition_in: fadeIn > 0 ? transitionIn : "cut",
      transition_out: out.ms > 0 ? out.tr : "cut",
    };
    cursor += length_ms - out.ms;
    fadeIn = out.ms;
    transitionIn = out.tr;
    return seg;
  });
}

/** How long the video will be; the same rule as in crates/media/src/film. */
export function planDuration(plan: VlogPlan): number {
  const segs = shotSegments(plan);
  return segs.length > 0 ? segs[segs.length - 1]!.end_ms : 0;
}

/** Active shot(s) at `timeMs`, ordered bottom-to-top for live preview rendering. */
export function activeShotsAt(plan: VlogPlan, timeMs: number): ActiveShotFrame[] {
  const segs = shotSegments(plan);
  if (segs.length === 0) return [];
  const total = segs[segs.length - 1]!.end_ms;
  const t = Math.max(0, Math.min(timeMs, Math.max(0, total - 1)));
  const active: ActiveShotFrame[] = [];
  for (const seg of segs) {
    if (t >= seg.start_ms && (t < seg.end_ms || (seg.index === segs.length - 1 && t <= seg.end_ms))) {
      const local_ms = Math.max(0, Math.min(seg.length_ms, t - seg.start_ms));
      const progress = seg.length_ms > 0 ? local_ms / seg.length_ms : 0;
      let opacity = 1;
      let enterTransition: ActiveShotFrame["enterTransition"];
      let exitTransition: ActiveShotFrame["exitTransition"];

      if (seg.fade_in_ms > 0 && local_ms < seg.fade_in_ms) {
        const p = Math.max(0, Math.min(1, local_ms / seg.fade_in_ms));
        enterTransition = { type: seg.transition_in, progress: p };
        if (seg.transition_in === "fade") {
          opacity = p;
        } else if (seg.transition_in === "fade_black") {
          opacity = p < 0.5 ? 0 : (p - 0.5) * 2;
        } else if (seg.transition_in === "zoom") {
          opacity = smoothstep(p);
        }
      }

      const rem = seg.length_ms - local_ms;
      if (seg.fade_out_ms > 0 && rem < seg.fade_out_ms) {
        const p = Math.max(0, Math.min(1, 1 - rem / seg.fade_out_ms));
        exitTransition = { type: seg.transition_out, progress: p };
        if (seg.transition_out === "fade_black") {
          opacity = Math.min(opacity, p < 0.5 ? 1 - p * 2 : 0);
        }
      }

      active.push({
        index: seg.index,
        shot: plan.shots[seg.index]!,
        local_ms,
        progress,
        opacity,
        ...(enterTransition ? { enterTransition } : {}),
        ...(exitTransition ? { exitTransition } : {}),
      });
    }
  }
  if (active.length === 0) {
    const last = segs[segs.length - 1]!;
    active.push({
      index: last.index,
      shot: plan.shots[last.index]!,
      local_ms: last.length_ms,
      progress: 1,
      opacity: 1,
    });
  }
  return active;
}

/** CSS layer style matching `crates/media/src/film/paint.rs` for live stage preview. */
export function transitionLayerStyle(frame: ActiveShotFrame): CSSProperties {
  const style: CSSProperties = { opacity: frame.opacity };

  if (frame.enterTransition) {
    const { type, progress } = frame.enterTransition;
    const e = smoothstep(progress);
    if (type === "slide_left") {
      style.transform = `translate3d(${((1 - e) * 100).toFixed(3)}%, 0, 0)`;
    } else if (type === "slide_right") {
      style.transform = `translate3d(${(-(1 - e) * 100).toFixed(3)}%, 0, 0)`;
    } else if (type === "slide_up") {
      style.transform = `translate3d(0, ${((1 - e) * 100).toFixed(3)}%, 0)`;
    } else if (type === "wipe_left") {
      const feather = 6;
      const edge = (1 - e) * (100 + feather) - feather;
      const mask = `linear-gradient(to right, transparent ${edge.toFixed(2)}%, black ${(edge + feather).toFixed(2)}%)`;
      style.maskImage = mask;
      style.WebkitMaskImage = mask;
    } else if (type === "zoom") {
      const scale = 1.16 - 0.16 * e;
      style.transform = `scale(${scale.toFixed(4)})`;
      style.opacity = e;
    }
  } else if (frame.exitTransition) {
    const { type, progress } = frame.exitTransition;
    const e = smoothstep(progress);
    if (type === "slide_left") {
      style.transform = `translate3d(${(-e * 100).toFixed(3)}%, 0, 0)`;
    } else if (type === "slide_right") {
      style.transform = `translate3d(${(e * 100).toFixed(3)}%, 0, 0)`;
    } else if (type === "slide_up") {
      style.transform = `translate3d(0, ${(-e * 100).toFixed(3)}%, 0)`;
    } else if (type === "zoom") {
      const scale = 1 + 0.16 * e;
      style.transform = `scale(${scale.toFixed(4)})`;
    }
  }

  return style;
}

export function moveShot(shots: VlogShot[], from: number, to: number): VlogShot[] {
  const next = [...shots];
  const [shot] = next.splice(from, 1);
  if (!shot) return shots;
  next.splice(Math.max(0, Math.min(next.length, to)), 0, shot);
  return next;
}

/** Split shot `index` at `offsetMs` into two consecutive shots, advancing `start_ms` for video clips. */
export function splitShotAt(
  shots: VlogShot[],
  index: number,
  offsetMs: number,
  media?: Vlog["media"][string],
): VlogShot[] | null {
  const shot = shots[index];
  if (!shot) return null;
  const split = Math.round(offsetMs / 100) * 100;
  if (split < MIN_SHOT_MS || shot.length_ms - split < MIN_SHOT_MS) return null;
  const first: VlogShot = { ...shot, length_ms: split };
  const second: VlogShot = {
    media_id: shot.media_id,
    start_ms: media?.video ? shot.start_ms + split : 0,
    length_ms: shot.length_ms - split,
    caption: "",
    sound: shot.sound,
  };
  return [...shots.slice(0, index), first, second, ...shots.slice(index + 1)];
}

/** Insert an identical copy of shot `index` immediately after it. */
export function duplicateShot(shots: VlogShot[], index: number): VlogShot[] {
  const shot = shots[index];
  if (!shot) return shots;
  return [...shots.slice(0, index + 1), { ...shot }, ...shots.slice(index + 1)];
}

/** Trim the left handle of a video shot while keeping its end timestamp fixed. */
export function trimShotStart(
  shot: VlogShot,
  nextStartMs: number,
  media?: Vlog["media"][string],
): VlogShot {
  if (!media?.video) return shot;
  const endMs = shot.start_ms + shot.length_ms;
  const maxStart = endMs - MIN_SHOT_MS;
  const clampedStart = Math.max(0, Math.min(maxStart, Math.round(nextStartMs / 100) * 100));
  return {
    ...shot,
    start_ms: clampedStart,
    length_ms: Math.max(MIN_SHOT_MS, Math.min(MAX_SHOT_MS, endMs - clampedStart)),
  };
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
