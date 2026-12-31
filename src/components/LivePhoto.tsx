import { useEffect, useState } from "react";
import { type GridItem, liveUrl } from "../lib/api";
import { useT } from "../lib/i18n";
import { toast } from "./Toast";

/** The clip of a Live Photo, on top of the picture, once. */
export function LiveClip({ item, onEnd }: { item: GridItem; onEnd: () => void }) {
  const t = useT();
  // iPhone clips are HEVC, which not every computer can play; those are converted on demand.
  const [converted, setConverted] = useState(false);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    setConverted(false);
    setPlaying(false);
  }, [item.id]);
  return (
    <>
      <video
        key={`${item.id}${converted}`}
        src={liveUrl(item.id, converted)}
        autoPlay
        playsInline
        onLoadedMetadata={(e) => {
          // Only the sound could be decoded.
          if (e.currentTarget.videoWidth === 0 && !converted) setConverted(true);
        }}
        onPlaying={() => setPlaying(true)}
        onEnded={onEnd}
        onError={() => {
          if (!converted) return setConverted(true);
          toast(t("live.failed"), "error");
          onEnd();
        }}
        className="pointer-events-none absolute inset-0 size-full rounded-sm object-cover transition-opacity duration-200"
        style={{ opacity: playing ? 1 : 0 }}
      />
      {!playing && (
        <span className="pointer-events-none absolute left-3 top-3 rounded-full bg-black/60 px-2.5 py-1 text-[11.5px] text-white">
          {t(converted ? "live.converting" : "live.loading")}
        </span>
      )}
    </>
  );
}
