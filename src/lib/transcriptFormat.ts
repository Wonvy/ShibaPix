import type { TranscriptCue } from "./api";

/** Format seconds as `m:ss` or `h:mm:ss`. */
export function formatCueClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Format seconds as SRT timestamp `HH:MM:SS,mmm`. */
export function formatSrtTime(sec: number): string {
  const ms = Math.max(0, Math.round((Number.isFinite(sec) ? sec : 0) * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const frac = ms % 1000;
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(frac, 3)}`;
}

/** Export timestamped cues as SubRip (.srt). */
export function cuesToSrt(cues: TranscriptCue[]): string {
  return cues
    .filter((c) => c.text.trim().length > 0)
    .map((c, idx) => {
      const end = Math.max(c.end, c.start + 0.1);
      return `${idx + 1}\n${formatSrtTime(c.start)} --> ${formatSrtTime(end)}\n${c.text.trim()}`;
    })
    .join("\n\n");
}

/** Export transcript as plain text (with optional timestamps per line). */
export function cuesToTxt(cues: TranscriptCue[], fullText: string, withTimestamps = false): string {
  if (!withTimestamps || cues.length === 0) {
    return fullText.trim() || cues.map((c) => c.text.trim()).filter(Boolean).join("\n");
  }
  return cues
    .filter((c) => c.text.trim().length > 0)
    .map((c) => `[${formatCueClock(c.start)}] ${c.text.trim()}`)
    .join("\n");
}

/** Find index of the active cue at `timeSec` (seconds), or -1 if none. */
export function activeCueIndex(cues: TranscriptCue[], timeSec: number): number {
  if (!Number.isFinite(timeSec) || cues.length === 0) return -1;
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i]!;
    if (timeSec >= c.start - 0.05 && timeSec <= c.end + 0.05) {
      return i;
    }
  }
  return -1;
}

/** Deterministic pseudo-random waveform heights in [0.18, 1.0] seeded from the media ID. */
export function makeWaveformBars(seed: string, count: number): number[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    const raw = ((h >>> 0) % 1000) / 1000;
    const pos = count > 1 ? i / (count - 1) : 0.5;
    const env = 0.52 + 0.48 * Math.sin(pos * Math.PI);
    out.push(Math.max(0.18, Math.min(1, (0.24 + raw * 0.76) * env)));
  }
  return out;
}

export function stripFileExt(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}
