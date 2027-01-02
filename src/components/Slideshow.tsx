import { ChevronLeft, ChevronRight, Maximize, Minimize, Pause, Play, Shuffle, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type GridItem, mediaUrl, thumbUrl } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { useLang, useT } from "../lib/i18n";
import { setFullscreen } from "../lib/platform";
import { useUi } from "../lib/store";
import { AudioPlayer } from "./AudioCard";
import { cx, IconButton } from "./ui";

const SPEEDS = [2, 3, 5, 8, 15];
const HUD_BUTTON = "text-white/80 hover:bg-white/10 hover:text-white";

function shuffled<T>(list: T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** Mounted only while playing. */
export function Slideshow({ items }: { items: GridItem[] }) {
  const t = useT();
  const lang = useLang();
  const request = useUi((s) => s.slideshow)!;
  const stop = useUi((s) => s.stopSlideshow);
  const seconds = useUi((s) => s.slideshowSeconds);
  const setSeconds = useUi((s) => s.setSlideshowSeconds);
  const shuffle = useUi((s) => s.slideshowShuffle);
  const setShuffle = useUi((s) => s.setSlideshowShuffle);
  const fullscreen = useUi((s) => s.fullscreen);

  // The list is fixed when playback starts; library updates must not make it jump.
  const [source] = useState(() => {
    const wanted = request.ids && new Set(request.ids);
    return wanted ? items.filter((m) => wanted.has(m.id)) : items;
  });
  const startId = useRef(request.startId ?? source[0]?.id);
  const order = useMemo(() => {
    if (!shuffle) return source;
    const first = source.filter((m) => m.id === startId.current);
    return [...first, ...shuffled(source.filter((m) => m.id !== startId.current))];
  }, [source, shuffle]);
  const [pos, setPos] = useState(() => Math.max(0, order.findIndex((m) => m.id === startId.current)));
  const [previous, setPrevious] = useState<GridItem | null>(null);
  const [playing, setPlaying] = useState(true);
  const [hud, setHud] = useState(true);
  const [videoConverted, setVideoConverted] = useState(false);
  const audioRef = useRef<HTMLAudioElement>(null);
  const item = order[pos % Math.max(1, order.length)];

  useEffect(() => {
    setVideoConverted(false);
  }, [item?.id]);

  const go = useCallback(
    (step: number) => {
      setPrevious(order[pos] ?? null);
      setPos((pos + step + order.length) % order.length);
    },
    [order, pos],
  );

  const toggleShuffle = () => {
    startId.current = item?.id;
    setPrevious(null);
    setPos(shuffle ? Math.max(0, source.findIndex((m) => m.id === item?.id)) : 0);
    setShuffle(!shuffle);
  };

  const close = useCallback(() => stop(item?.id), [stop, item?.id]);

  useEffect(() => {
    void setFullscreen(true);
    return () => void setFullscreen(false);
  }, []);

  // Move on when the time is up *and* the next picture has arrived from the NAS. Videos and audio play to the end.
  useEffect(() => {
    if (!playing || !item || order.length < 2 || item.media_type !== "image") return;
    const next = order[(pos + 1) % order.length]!;
    let timeUp = false;
    let ready = next.media_type !== "image";
    const advance = () => timeUp && ready && go(1);
    const timer = setTimeout(() => {
      timeUp = true;
      advance();
    }, seconds * 1000);
    const img = new Image();
    if (!ready) {
      const done = () => {
        ready = true;
        advance();
      };
      img.crossOrigin = "anonymous";
      img.onload = done;
      img.onerror = done;
      img.src = mediaUrl(next.id);
    }
    return () => {
      clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
    };
  }, [playing, item, order, pos, seconds, go]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el || item?.media_type !== "audio") return;
    if (playing) void el.play().catch(() => {});
    else el.pause();
  }, [playing, item?.id, item?.media_type]);

  // Controls fade out when the mouse rests.
  const hideTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const wake = useCallback(() => {
    setHud(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setHud(false), 2500);
  }, []);
  useEffect(() => {
    wake();
    return () => clearTimeout(hideTimer.current);
  }, [wake]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      else if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
      else if (e.key === " ") {
        (document.activeElement as HTMLElement | null)?.blur();
        setPlaying((v) => !v);
        wake();
      } else if (e.key === "F11") void setFullscreen(!useUi.getState().fullscreen);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [close, go, wake]);

  if (!item) return null;
  const visible = hud || !playing;

  return (
    <div
      className={cx("fixed inset-0 z-[60] overflow-hidden bg-black text-white", !visible && "cursor-none")}
      onPointerMove={wake}
      onDoubleClick={() => void setFullscreen(!fullscreen)}
    >
      {previous && previous.id !== item.id && previous.media_type === "image" && (
        <img src={mediaUrl(previous.id)} crossOrigin="anonymous" alt="" className="absolute inset-0 size-full object-contain" />
      )}
      <div key={item.id} className="slide-in absolute inset-0 bg-black">
        {item.media_type === "video" ? (
          <video
            key={`${item.id}-${videoConverted ? "c" : "r"}`}
            src={mediaUrl(item.id, videoConverted)}
            autoPlay
            controls={visible}
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              if ((v.videoWidth === 0 || v.videoHeight === 0) && !videoConverted) {
                v.pause();
                setVideoConverted(true);
              }
            }}
            onLoadedData={(e) => {
              const v = e.currentTarget;
              if ((v.videoWidth === 0 || v.videoHeight === 0) && !videoConverted) {
                v.pause();
                setVideoConverted(true);
              }
            }}
            onEnded={() => playing && (order.length > 1 ? go(1) : setPlaying(false))}
            onError={() => {
              if (!videoConverted) {
                setVideoConverted(true);
                return;
              }
              if (playing && order.length > 1) setTimeout(() => go(1), 1500);
            }}
            className="size-full object-contain"
          />
        ) : item.media_type === "audio" ? (
          <div className="flex size-full items-center justify-center p-6">
            <AudioPlayer
              item={item}
              audioRef={audioRef}
              autoPlay={playing}
              onEnded={() => playing && (order.length > 1 ? go(1) : setPlaying(false))}
            />
          </div>
        ) : (
          <>
            <img
              src={thumbUrl(item.id)}
              alt=""
              onError={(e) => {
                e.currentTarget.style.display = "none";
              }}
              className="absolute inset-0 size-full object-contain"
            />
            <img
              src={mediaUrl(item.id)}
              crossOrigin="anonymous"
              alt=""
              className="absolute inset-0 size-full object-contain"
            />
          </>
        )}
      </div>

      <div
        onDoubleClick={(e) => e.stopPropagation()}
        className={cx(
          "absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-gradient-to-t from-black/75 to-transparent px-6 pb-5 pt-16 transition-opacity duration-300",
          visible ? "opacity-100" : "pointer-events-none opacity-0",
        )}
      >
        <div className="mr-auto min-w-0">
          <div className="truncate text-[13px] font-medium">{item.file_name}</div>
          <div className="tabular mt-0.5 text-[12px] text-white/60">
            {formatDateTime(item.taken_at, lang)} · {pos + 1} / {order.length}
          </div>
        </div>
        <IconButton tipSide="top" label={t("slideshow.previous")} className={HUD_BUTTON} onClick={() => go(-1)}>
          <ChevronLeft size={18} />
        </IconButton>
        <IconButton
          tipSide="top"
          label={t(playing ? "slideshow.pause" : "slideshow.play")}
          className={HUD_BUTTON}
          onClick={() => setPlaying((v) => !v)}
        >
          {playing ? <Pause size={17} /> : <Play size={17} />}
        </IconButton>
        <IconButton tipSide="top" label={t("slideshow.next")} className={HUD_BUTTON} onClick={() => go(1)}>
          <ChevronRight size={18} />
        </IconButton>
        <div className="mx-2 flex rounded-lg bg-white/10 p-0.5" role="radiogroup" aria-label={t("slideshow.speed")}>
          {SPEEDS.map((s) => (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={seconds === s}
              onClick={() => setSeconds(s)}
              className={cx(
                "tabular rounded-md px-2 py-0.5 text-[11.5px] transition-colors",
                seconds === s ? "bg-white/20 text-white" : "text-white/60 hover:text-white",
              )}
            >
              {s}s
            </button>
          ))}
        </div>
        <IconButton
          tipSide="top"
          label={t("slideshow.shuffle")}
          active={shuffle}
          className={cx(!shuffle && HUD_BUTTON)}
          onClick={toggleShuffle}
        >
          <Shuffle size={15} />
        </IconButton>
        <IconButton
          tipSide="top"
          label={t(fullscreen ? "slideshow.exitFullscreen" : "slideshow.fullscreen")}
          shortcut="F11"
          className={HUD_BUTTON}
          onClick={() => void setFullscreen(!fullscreen)}
        >
          {fullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
        </IconButton>
        <IconButton tipSide="top" label={t("common.close")} shortcut="Esc" className={HUD_BUTTON} onClick={close}>
          <X size={17} />
        </IconButton>
      </div>
    </div>
  );
}
