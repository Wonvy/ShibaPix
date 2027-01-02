import { create } from "zustand";
import { type GridItem, mediaUrl } from "./api";

export const AUDIO_SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;

export interface AudioPlayTarget {
  id: string;
  file_name?: string;
  duration_ms?: number | null;
}

interface AudioPlaybackState {
  activeId: string | null;
  playing: boolean;
  loading: boolean;
  converting: boolean;
  failed: boolean;
  currentTime: number;
  duration: number;
  speed: number;
  volume: number;
  muted: boolean;

  toggle: (item: AudioPlayTarget) => void;
  play: (item: AudioPlayTarget, startSec?: number) => void;
  pause: () => void;
  stop: () => void;
  seek: (sec: number) => void;
  seekBy: (delta: number) => void;
  cycleSpeed: () => void;
  setVolume: (v: number) => void;
  toggleMute: () => void;
}

let audioEl: HTMLAudioElement | null = null;
let loadedId: string | null = null;
let loadedConverted = false;
let pendingSeek: number | null = null;

function ensureAudio(): HTMLAudioElement | null {
  if (typeof Audio === "undefined") return null;
  if (audioEl) return audioEl;
  const el = new Audio();
  el.preload = "metadata";

  el.addEventListener("loadstart", () => {
    useAudioPlayback.setState({ loading: true });
  });
  el.addEventListener("canplay", () => {
    useAudioPlayback.setState({ loading: false, failed: false });
    if (pendingSeek !== null) {
      const target = pendingSeek;
      pendingSeek = null;
      const max = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : target;
      el.currentTime = Math.max(0, Math.min(max, target));
      useAudioPlayback.setState({ currentTime: el.currentTime });
    }
  });
  el.addEventListener("loadedmetadata", () => {
    const d = el.duration;
    if (Number.isFinite(d) && d > 0) {
      useAudioPlayback.setState({ duration: d });
    }
    const { speed, volume, muted } = useAudioPlayback.getState();
    el.playbackRate = speed;
    el.volume = volume;
    el.muted = muted;
  });
  el.addEventListener("timeupdate", () => {
    useAudioPlayback.setState({ currentTime: el.currentTime });
  });
  el.addEventListener("play", () => {
    useAudioPlayback.setState({ playing: true, failed: false });
  });
  el.addEventListener("pause", () => {
    useAudioPlayback.setState({ playing: false });
  });
  el.addEventListener("ended", () => {
    useAudioPlayback.setState({ playing: false, currentTime: 0 });
  });
  el.addEventListener("error", () => {
    const id = loadedId;
    if (!id) return;
    if (!loadedConverted) {
      loadedConverted = true;
      useAudioPlayback.setState({ converting: true, loading: true, failed: false });
      el.src = mediaUrl(id, true);
      el.load();
      void el.play().catch(() => {});
    } else {
      useAudioPlayback.setState({ loading: false, converting: false, playing: false, failed: true });
    }
  });

  audioEl = el;
  return el;
}

export const useAudioPlayback = create<AudioPlaybackState>((set, get) => ({
  activeId: null,
  playing: false,
  loading: false,
  converting: false,
  failed: false,
  currentTime: 0,
  duration: 0,
  speed: 1,
  volume: 1,
  muted: false,

  toggle: (item) => {
    const st = get();
    const el = ensureAudio();
    if (!el) return;
    if (st.activeId === item.id && loadedId === item.id && !st.failed) {
      if (el.paused) {
        void el.play().catch(() => {});
      } else {
        el.pause();
      }
      return;
    }
    st.play(item);
  },

  play: (item, startSec) => {
    const el = ensureAudio();
    if (!el) return;
    const st = get();
    const sameTrack = st.activeId === item.id && loadedId === item.id && !st.failed;
    if (sameTrack) {
      if (typeof startSec === "number" && Number.isFinite(startSec)) {
        const max = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : st.duration;
        const clamped = Math.max(0, max > 0 ? Math.min(max, startSec) : startSec);
        el.currentTime = clamped;
        set({ currentTime: clamped });
      }
      if (el.paused) {
        void el.play().catch(() => {});
      }
      return;
    }

    el.pause();
    loadedId = item.id;
    loadedConverted = false;
    pendingSeek = typeof startSec === "number" && startSec > 0 ? startSec : null;
    const fallbackDuration = item.duration_ms ? item.duration_ms / 1000 : 0;
    set({
      activeId: item.id,
      playing: false,
      loading: true,
      converting: false,
      failed: false,
      currentTime: pendingSeek ?? 0,
      duration: fallbackDuration,
    });
    el.src = mediaUrl(item.id, false);
    el.playbackRate = st.speed;
    el.volume = st.volume;
    el.muted = st.muted;
    el.load();
    void el.play().catch(() => {});
  },

  pause: () => {
    if (audioEl && !audioEl.paused) {
      audioEl.pause();
    }
  },

  stop: () => {
    if (audioEl) {
      audioEl.pause();
      audioEl.removeAttribute("src");
      audioEl.load();
    }
    loadedId = null;
    loadedConverted = false;
    pendingSeek = null;
    set({
      activeId: null,
      playing: false,
      loading: false,
      converting: false,
      failed: false,
      currentTime: 0,
      duration: 0,
    });
  },

  seek: (sec) => {
    const el = ensureAudio();
    if (!el || !loadedId) return;
    const max = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : get().duration;
    const clamped = Math.max(0, max > 0 ? Math.min(max, sec) : sec);
    if (el.readyState >= 1) {
      el.currentTime = clamped;
    } else {
      pendingSeek = clamped;
    }
    set({ currentTime: clamped });
  },

  seekBy: (delta) => {
    const st = get();
    if (!st.activeId) return;
    st.seek(st.currentTime + delta);
  },

  cycleSpeed: () => {
    const st = get();
    const idx = AUDIO_SPEEDS.findIndex((s) => s === st.speed);
    const next = AUDIO_SPEEDS[(idx + 1) % AUDIO_SPEEDS.length] ?? 1;
    if (audioEl) audioEl.playbackRate = next;
    set({ speed: next });
  },

  setVolume: (v) => {
    const clamped = Math.max(0, Math.min(1, v));
    const muted = clamped === 0;
    if (audioEl) {
      audioEl.volume = clamped;
      audioEl.muted = muted;
    }
    set({ volume: clamped, muted });
  },

  toggleMute: () => {
    const next = !get().muted;
    if (audioEl) audioEl.muted = next;
    set({ muted: next });
  },
}));

/** Convenience helper for GridItem -> AudioPlayTarget */
export function playAudioItem(item: GridItem, startSec?: number): void {
  useAudioPlayback.getState().play(item, startSec);
}
