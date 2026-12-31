import { ExternalLink, Music, Pause, Play } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type MusicFilter, type MusicTrack } from "../lib/api";
import { useT } from "../lib/i18n";
import { GENRES, type MusicLength, MOODS, musicLength } from "../lib/music";
import { formatDuration, openExternal } from "../lib/platform";
import { toast } from "./Toast";
import { Button, cx, EmptyState, IconButton, Modal, Select, Spinner, TextInput } from "./ui";

const PAGE = 30;

/** Finds free music on the internet; the chosen piece is downloaded. */
export function MusicDialog({ onClose, onChoose }: { onClose: () => void; onChoose: (path: string, credit: string) => void }) {
  const t = useT();
  const [text, setText] = useState("");
  const [moods, setMoods] = useState<string[]>([]);
  const [genre, setGenre] = useState("");
  const [tempo, setTempo] = useState<"" | "slow" | "medium" | "fast">("");
  const [length, setLength] = useState<MusicLength>("");
  const [found, setFound] = useState<{ total: number; tracks: MusicTrack[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetching, setFetching] = useState<string | null>(null);
  const [heard, setHeard] = useState<{ id: string; playing: boolean } | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const open = useRef(true);
  const asked = useRef(0);

  const filter: MusicFilter = {
    text,
    moods,
    ...(genre && { genre }),
    ...(tempo && { tempo }),
    ...musicLength(length),
  };
  const key = JSON.stringify(filter);
  const load = useCallback(async (key: string, offset: number) => {
    const turn = ++asked.current;
    setLoading(true);
    setError(null);
    try {
      const next = await api.findMusic({ ...(JSON.parse(key) as MusicFilter), offset, limit: PAGE });
      if (turn === asked.current) setFound((now) => ({ total: next.total, tracks: offset && now ? [...now.tracks, ...next.tracks] : next.tracks }));
    } catch (err) {
      if (turn === asked.current) setError(String(err));
    }
    if (turn === asked.current) setLoading(false);
  }, []);
  useEffect(() => {
    const wait = setTimeout(() => void load(key, 0), 200);
    return () => clearTimeout(wait);
  }, [key, load]);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const listen = (track: MusicTrack) => {
    const player = audio.current;
    if (!player) return;
    if (heard?.id === track.id) {
      if (heard.playing) player.pause();
      else void player.play().catch(() => {});
      return;
    }
    player.src = track.url;
    setHeard({ id: track.id, playing: true });
    player.play().catch((err: unknown) => {
      // Another piece was started, or the dialog closed.
      if ((err as DOMException).name === "AbortError" || !open.current) return;
      setHeard(null);
      toast(t("music.unplayable"), "error");
    });
  };

  const choose = async (track: MusicTrack) => {
    setFetching(track.id);
    try {
      const { path, credit } = await api.fetchMusic(track.id);
      if (!open.current) return;
      onChoose(path, credit);
      onClose();
    } catch (err) {
      if (open.current) toast(String(err), "error");
    }
    setFetching(null);
  };

  return (
    <Modal open onClose={onClose} title={t("music.title")} width="max-w-2xl">
      {/* biome-ignore lint/a11y/useMediaCaption: music */}
      <audio
        ref={audio}
        preload="none"
        onPlay={() => setHeard((h) => h && { ...h, playing: true })}
        onPause={() => setHeard((h) => h && { ...h, playing: false })}
      />
      <div className="flex flex-wrap gap-2">
        <TextInput className="min-w-48 flex-1" placeholder={t("music.search")} aria-label={t("music.search")} value={text} onChange={(e) => setText(e.target.value)} />
        <Select className="w-32" aria-label={t("music.genre")} value={genre} onChange={(e) => setGenre(e.target.value)}>
          <option value="">{t("music.anyGenre")}</option>
          {GENRES.map((g) => (
            <option key={g} value={g}>
              {t(`music.genre.${g}`)}
            </option>
          ))}
        </Select>
        <Select className="w-28" aria-label={t("music.tempo")} value={tempo} onChange={(e) => setTempo(e.target.value as typeof tempo)}>
          <option value="">{t("music.anyTempo")}</option>
          <option value="slow">{t("music.slow")}</option>
          <option value="medium">{t("music.medium")}</option>
          <option value="fast">{t("music.fast")}</option>
        </Select>
        <Select className="w-32" aria-label={t("music.length")} value={length} onChange={(e) => setLength(e.target.value as MusicLength)}>
          <option value="">{t("music.anyLength")}</option>
          <option value="short">{t("music.short")}</option>
          <option value="middle">{t("music.middle")}</option>
          <option value="long">{t("music.long")}</option>
        </Select>
      </div>
      <div className="mt-2.5 flex flex-wrap gap-1.5" role="group" aria-label={t("music.mood")}>
        {MOODS.map((m) => {
          const on = moods.includes(m);
          return (
            <button
              key={m}
              type="button"
              aria-pressed={on}
              className={cx("rounded-full px-2.5 py-1 text-[12px]", on ? "bg-accent-soft text-accent" : "bg-hover text-fg-2 hover:text-fg")}
              onClick={() => setMoods(on ? moods.filter((x) => x !== m) : [...moods, m])}
            >
              {t(`music.mood.${m}`)}
            </button>
          );
        })}
      </div>

      <div className="mt-3 h-[42vh] min-h-48 overflow-y-auto">
        {error ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-[13px] text-fg-2">
            {t("music.offline")}
            <span className="max-w-md break-words text-[12px] text-fg-3">{error}</span>
            <Button onClick={() => void load(key, 0)}>{t("music.retry")}</Button>
          </div>
        ) : !found ? (
          <div className="flex h-full items-center justify-center text-fg-3">
            <Spinner size={18} />
          </div>
        ) : found.total === 0 ? (
          <EmptyState icon={<Music size={32} strokeWidth={1.25} />} title={t("music.none")} hint={t("music.noneHint")} />
        ) : (
          <>
            <p className="tabular mb-1 text-[12px] text-fg-3" role="status">
              {t("music.found", { n: found.total })}
            </p>
            {found.tracks.map((track) => {
              const playing = heard?.id === track.id && heard.playing;
              return (
                <div key={track.id} className={cx("flex items-center gap-3 rounded-lg px-1.5 py-1.5 hover:bg-hover", heard?.id === track.id && "bg-hover")} data-track={track.id}>
                  <IconButton label={t(playing ? "music.pause" : "music.play")} onClick={() => listen(track)}>
                    {playing ? <Pause size={15} /> : <Play size={15} />}
                  </IconButton>
                  <div className="min-w-0 flex-1" title={track.description || undefined}>
                    <div className="truncate text-[13px] text-fg">{track.title}</div>
                    <div className="tabular truncate text-[11.5px] text-fg-3">
                      {[
                        formatDuration(track.length_s * 1000),
                        track.genre && t(`music.genre.${track.genre}`),
                        track.bpm && `${track.bpm} BPM`,
                        ...track.moods.map((m) => t(`music.mood.${m}`)),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  </div>
                  <Button size="sm" busy={fetching === track.id} disabled={fetching !== null} onClick={() => void choose(track)}>
                    {fetching === track.id && <Spinner size={12} />} {t("music.use")}
                  </Button>
                </div>
              );
            })}
            {found.tracks.length < found.total && (
              <div className="flex justify-center py-3">
                <Button busy={loading} onClick={() => void load(key, found.tracks.length)}>
                  {t("music.more")}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
      <div className="mt-3 flex items-start gap-3 text-[12px] leading-relaxed text-fg-3">
        <span className="flex-1">{t("music.license")}</span>
        <Button size="sm" variant="ghost" onClick={() => void openExternal("https://incompetech.com/music/royalty-free/licenses/")}>
          <ExternalLink size={12} /> {t("music.site")}
        </Button>
      </div>
    </Modal>
  );
}
