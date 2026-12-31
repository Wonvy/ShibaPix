import { ArrowLeft, ArrowRight, ChevronLeft, Clapperboard, Copy, FolderOpen, Globe, ImagePlus, Music, Play, Plus, Trash2, Volume2, VolumeX, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Job, subscribeEvents, thumbUrl, type Vlog, type VlogEvent, type VlogPlan, type VlogShot, vlogUrl } from "../lib/api";
import { useLang, useT } from "../lib/i18n";
import { formatDuration, pickFile, revealInDir } from "../lib/platform";
import { useUi } from "../lib/store";
import { eventDays, longest, MIN_SHOT_MS, moveShot, planDuration, vlogJob } from "../lib/vlog";
import { MusicDialog } from "./MusicDialog";
import { toast } from "./Toast";
import { Button, cx, EmptyState, Field, IconButton, Modal, PageHeader, Segmented, Select, Slider, Spinner, Switch, TextInput } from "./ui";

const MUSIC = ["mp3", "m4a", "aac", "wav", "flac", "wma", "ogg", "opus"];

export function VlogView({ jobs, version }: { jobs: Job[]; version: number }) {
  const id = useUi((s) => s.activeVlogId);
  return id ? <VlogEditor key={id} id={id} jobs={jobs} /> : <VlogList version={version} />;
}

/** Tells when drafts were changed, also by an assistant. */
function useVlogsChanged(changed: () => void) {
  const latest = useRef(changed);
  latest.current = changed;
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let alive = true;
    void subscribeEvents((ev) => {
      if (ev.type === "vlogs_changed") latest.current();
    }).then((fn) => (alive ? (unlisten = fn) : fn()));
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);
}

function VlogList({ version }: { version: number }) {
  const t = useT();
  const lang = useLang();
  const openVlog = useUi((s) => s.openVlog);
  const navigate = useUi((s) => s.navigate);
  const [events, setEvents] = useState<VlogEvent[] | null>(null);
  const [drafts, setDrafts] = useState<Vlog[]>([]);
  const [making, setMaking] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<Vlog | null>(null);

  const loadDrafts = useCallback(() => {
    void api.listVlogs().then(setDrafts, (err) => toast(String(err), "error"));
  }, []);
  useEffect(loadDrafts, [loadDrafts]);
  useVlogsChanged(loadDrafts);
  useEffect(() => {
    void api.vlogEvents().then(setEvents, (err) => {
      setEvents([]);
      toast(String(err), "error");
    });
  }, [version]);

  const make = async (event: VlogEvent) => {
    setMaking(event.from);
    try {
      openVlog((await api.suggestVlog({ from: event.from, to: event.to, title: eventDays(event, lang) })).id);
    } catch (err) {
      toast(String(err), "error");
    }
    setMaking(null);
  };

  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-6 pb-8 pt-2">
      <PageHeader hint={t("vlog.hint")}>
        <Button onClick={() => navigate("timeline")}>
          <ImagePlus size={14} /> {t("vlog.choose")}
        </Button>
      </PageHeader>

      {drafts.length > 0 && (
        <section className="mb-7">
          <h2 className="mb-2.5 text-[13px] font-semibold text-fg">{t("vlog.drafts")}</h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
            {drafts.map((draft) => (
              <div key={draft.id} className="group relative overflow-hidden rounded-xl bg-surface">
                <button type="button" className="block w-full text-left" onClick={() => openVlog(draft.id)}>
                  <Covers ids={draft.plan.shots.map((s) => s.media_id)} />
                  <span className="block truncate px-3 pt-2 text-[13px] font-medium text-fg">{draft.plan.title || t("vlog.untitled")}</span>
                  <span className="tabular block px-3 pb-2.5 text-[11.5px] text-fg-3">
                    {t("vlog.about", { n: draft.plan.shots.length, time: formatDuration(draft.duration_ms) })}
                    {draft.output_path && ` · ${t("vlog.made")}`}
                  </span>
                </button>
                <IconButton
                  label={t("vlog.delete")}
                  className="absolute right-2 top-2 bg-black/50 text-white opacity-0 hover:bg-black/70 hover:text-white focus-visible:opacity-100 group-hover:opacity-100"
                  onClick={() => setDeleting(draft)}
                >
                  <Trash2 size={14} />
                </IconButton>
              </div>
            ))}
          </div>
        </section>
      )}

      <h2 className="mb-2.5 text-[13px] font-semibold text-fg">{t("vlog.events")}</h2>
      {events === null ? (
        <div className="flex justify-center py-12 text-fg-3">
          <Spinner size={18} />
        </div>
      ) : events.length === 0 ? (
        <EmptyState icon={<Clapperboard size={36} strokeWidth={1.25} />} title={t("vlog.noEvents")} hint={t("vlog.noEventsHint")} />
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
          {events.map((event) => (
            <div key={event.from} className="overflow-hidden rounded-xl bg-surface">
              <Covers ids={event.covers} />
              <div className="flex items-center gap-2 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium text-fg">{eventDays(event, lang)}</div>
                  <div className="tabular truncate text-[11.5px] text-fg-3">
                    {[event.photos > 0 && t("vlog.photos", { n: event.photos }), event.videos > 0 && t("vlog.videos", { n: event.videos })]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                </div>
                <Button size="sm" busy={making === event.from} disabled={making !== null} onClick={() => void make(event)}>
                  {making === event.from ? <Spinner size={12} /> : <Clapperboard size={12} />} {t("vlog.make")}
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title={t("vlog.delete")}
        width="max-w-sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                const id = deleting?.id;
                setDeleting(null);
                if (id) void api.deleteVlog(id).then(loadDrafts, (err) => toast(String(err), "error"));
              }}
            >
              {t("common.delete")}
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-fg-2">{t("vlog.deleteHint", { name: deleting?.plan.title || t("vlog.untitled") })}</p>
      </Modal>
    </div>
  );
}

function Covers({ ids }: { ids: string[] }) {
  const shown = ids.slice(0, ids.length >= 4 ? 4 : 1);
  return (
    <div className={cx("grid aspect-video gap-px overflow-hidden bg-hover", shown.length === 4 && "grid-cols-2 grid-rows-2")}>
      {shown.map((id, i) => (
        <img key={`${id}-${i}`} src={thumbUrl(id, "sm")} alt="" loading="lazy" draggable={false} className="size-full min-h-0 object-cover" />
      ))}
    </div>
  );
}

function VlogEditor({ id, jobs }: { id: string; jobs: Job[] }) {
  const t = useT();
  const openVlog = useUi((s) => s.openVlog);
  const navigate = useUi((s) => s.navigate);
  const setImportPaths = useUi((s) => s.setImportPaths);
  const [vlog, setVlog] = useState<Vlog | null>(null);
  const [plan, setPlan] = useState<VlogPlan | null>(null);
  const [current, setCurrent] = useState(0);
  const [still, setStill] = useState<{ url: string | null; busy: boolean }>({ url: null, busy: true });
  const [starting, setStarting] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [findingMusic, setFindingMusic] = useState(false);
  const saved = useRef<Vlog | null>(null);
  /** What is not saved yet. */
  const unsaved = useRef<VlogPlan | null>(null);
  const saving = useRef<Promise<void>>(Promise.resolve());

  const take = useCallback((next: Vlog) => {
    saved.current = next;
    setVlog(next);
    if (!unsaved.current) setPlan(next.plan);
  }, []);

  const reload = useCallback(async () => {
    try {
      take(await api.getVlog(id));
    } catch (err) {
      toast(String(err), "error");
      openVlog(null);
    }
  }, [id, openVlog, take]);
  useEffect(() => void reload(), [reload]);
  useVlogsChanged(() => {
    // Own changes come back this way too; they are known already.
    void saving.current.then(() => (unsaved.current ? undefined : reload()));
  });

  const save = useCallback(() => {
    saving.current = saving.current.then(async () => {
      const [next, base] = [unsaved.current, saved.current];
      if (!next || !base) return;
      unsaved.current = null;
      try {
        take(await api.saveVlog(id, base.version, next));
      } catch (err) {
        // Changed by an assistant meanwhile, or not possible: what is saved counts.
        unsaved.current = null;
        toast(String(err), "error");
        await reload();
      }
    });
    return saving.current;
  }, [id, reload, take]);

  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const change = (patch: Partial<VlogPlan>) => {
    if (!plan) return;
    const next = { ...plan, ...patch };
    unsaved.current = next;
    setPlan(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), 600);
  };
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      void save();
    },
    [save],
  );

  const shots = plan?.shots ?? [];
  const index = Math.min(current, shots.length - 1);
  const shot = shots[index];
  const changeShot = (patch: Partial<VlogShot>) => change({ shots: shots.map((s, i) => (i === index ? { ...s, ...patch } : s)) });
  const move = (from: number, to: number) => {
    change({ shots: moveShot(shots, from, to) });
    setCurrent(to);
  };

  // Only what this picture depends on.
  const look = plan && shot ? JSON.stringify({ ...plan, music_credit: index === shots.length - 1 ? plan.music_credit : "", shots: [shot], title: index === 0 ? plan.title : "", subtitle: index === 0 ? plan.subtitle : "" }) : null;
  useEffect(() => {
    if (!look) return setStill({ url: null, busy: false });
    let alive = true;
    setStill((s) => ({ ...s, busy: true }));
    const wait = setTimeout(() => {
      void api
        .vlogStill(JSON.parse(look) as VlogPlan, 0)
        .catch(() => null)
        .then((url) => alive && setStill({ url, busy: false }));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(wait);
    };
  }, [look]);

  // Dragging with the pointer: the window itself takes dropped files, so the page gets no drops.
  const drag = useRef<{ from: number; x: number; moved: boolean } | null>(null);
  const [over, setOver] = useState<{ from: number; to: number } | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  const placeAt = (x: number, y: number) => {
    const tile = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-shot]");
    return tile && strip.current?.contains(tile) ? Number(tile.dataset.shot) : null;
  };

  if (!vlog || !plan) {
    return (
      <div className="flex flex-1 items-center justify-center text-fg-3">
        <Spinner size={18} />
      </div>
    );
  }

  const job = vlogJob(jobs, id);
  const running = job && (job.status === "pending" || job.status === "running");
  const media = shot && vlog.media[shot.media_id];
  const render = async () => {
    setStarting(true);
    clearTimeout(timer.current);
    try {
      await save();
      await api.renderVlog(id);
    } catch (err) {
      toast(String(err), "error");
    }
    setStarting(false);
  };
  const output = vlog.output_path;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto px-6 pb-6 pt-2">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Button variant="ghost" onClick={() => openVlog(null)}>
          <ChevronLeft size={14} /> {t("vlog.back")}
        </Button>
        <span className="tabular min-w-0 flex-1 text-[12.5px] text-fg-3">
          {t("vlog.about", { n: shots.length, time: formatDuration(planDuration(plan)) })}
        </span>
        {running ? (
          <>
            <div className="h-1.5 w-40 overflow-hidden rounded-full bg-line-strong" role="progressbar" aria-valuenow={Math.round(job.progress * 100)}>
              <div className="h-full bg-accent transition-[width]" style={{ width: `${Math.round(job.progress * 100)}%` }} />
            </div>
            <span className="tabular text-[12px] text-fg-3">
              {job.status === "pending" ? t("jobs.status.pending") : `${Math.round(job.progress * 100)}%`}
            </span>
            <Button variant="ghost" onClick={() => void api.cancelJob(job.id)}>
              <X size={14} /> {t("jobs.cancel")}
            </Button>
          </>
        ) : (
          <>
            {output && (
              <>
                <Button onClick={() => setPlaying(true)}>
                  <Play size={14} /> {t("vlog.play")}
                </Button>
                <Button variant="ghost" onClick={() => void revealInDir(output).catch((err) => toast(String(err), "error"))}>
                  <FolderOpen size={14} /> {t("jobs.open")}
                </Button>
              </>
            )}
            <Button variant="primary" busy={starting} disabled={shots.length === 0} onClick={() => void render()}>
              {starting ? <Spinner size={13} /> : <Clapperboard size={14} />} {t(output ? "vlog.renderAgain" : "vlog.render")}
            </Button>
          </>
        )}
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="relative flex h-[46vh] min-h-56 items-center justify-center overflow-hidden rounded-xl bg-black">
          {still.url && <img src={still.url} alt="" draggable={false} className="max-h-full max-w-full object-contain" />}
          {!still.url && !still.busy && <span className="text-[13px] text-white/70">{t(shot ? "vlog.unreadable" : "vlog.empty")}</span>}
          {still.busy && (
            <span className="absolute right-3 top-3 text-white/70">
              <Spinner size={16} />
            </span>
          )}
        </div>

        <div className="flex flex-col gap-3">
          <Field label={t("vlog.title")}>
            <TextInput maxLength={100} value={plan.title} onChange={(e) => change({ title: e.target.value })} />
          </Field>
          <Field label={t("vlog.subtitle")}>
            <TextInput maxLength={100} value={plan.subtitle} onChange={(e) => change({ subtitle: e.target.value })} />
          </Field>
          <Field label={t("vlog.aspect")}>
            <Segmented
              value={plan.aspect}
              options={(["16:9", "9:16", "1:1"] as const).map((value) => ({ value, label: value }))}
              onChange={(aspect) => change({ aspect })}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("vlog.quality")}>
              <Select value={plan.quality} onChange={(e) => change({ quality: e.target.value as VlogPlan["quality"] })}>
                <option value="1080p">1080p</option>
                <option value="720p">720p</option>
              </Select>
            </Field>
            <Field label={t("vlog.transition")}>
              <Select value={plan.transition} onChange={(e) => change({ transition: e.target.value as VlogPlan["transition"] })}>
                <option value="fade">{t("vlog.fade")}</option>
                <option value="cut">{t("vlog.cut")}</option>
              </Select>
            </Field>
          </div>
          <div>
            <span className="mb-1.5 block text-[12px] font-medium text-fg-2">{t("vlog.music")}</span>
            <div className="flex items-center gap-1.5">
              <Button
                className="min-w-0 flex-1 !shrink"
                onClick={() =>
                  void pickFile([{ name: t("vlog.music"), extensions: MUSIC }]).then((music) => music && change({ music, music_credit: "" }))
                }
              >
                <Music size={14} className="shrink-0" />
                <span className="truncate">{plan.music?.split(/[\\/]/).pop() ?? t("vlog.chooseMusic")}</span>
              </Button>
              {plan.music && (
                <IconButton label={t("vlog.noMusic")} onClick={() => change({ music: null, music_credit: "" })}>
                  <X size={14} />
                </IconButton>
              )}
            </div>
            <Button className="mt-1.5 w-full" onClick={() => setFindingMusic(true)}>
              <Globe size={14} /> {t("music.find")}
            </Button>
            {plan.music && plan.music_credit ? (
              <div className="mt-1.5 flex items-start gap-1">
                <span className="min-w-0 flex-1 text-[12px] leading-relaxed text-fg-3">{t("music.creditHint", { credit: plan.music_credit.replace("\n", " · ") })}</span>
                <IconButton
                  label={t("music.copyCredit")}
                  onClick={() =>
                    void navigator.clipboard.writeText(plan.music_credit).then(
                      () => toast(t("music.creditCopied")),
                      (err) => toast(String(err), "error"),
                    )
                  }
                >
                  <Copy size={14} />
                </IconButton>
              </div>
            ) : (
              <span className="mt-1.5 block text-[12px] leading-relaxed text-fg-3">{t("vlog.musicHint")}</span>
            )}
          </div>
        </div>
      </div>

      {shot && (
        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2.5 rounded-xl bg-surface px-4 py-3">
          <span className="tabular max-w-48 truncate text-[12.5px] font-medium text-fg" title={media?.file_name}>
            {index + 1} · {media?.file_name ?? t("vlog.gone")}
          </span>
          <TextInput
            className="w-56 flex-1"
            maxLength={200}
            placeholder={t("vlog.caption")}
            aria-label={t("vlog.caption")}
            value={shot.caption}
            onChange={(e) => changeShot({ caption: e.target.value })}
          />
          <label className="tabular flex items-center gap-2 whitespace-nowrap text-[12px] text-fg-2">
            {t("vlog.length", { s: (shot.length_ms / 1000).toFixed(1) })}
            <Slider
              className="w-28"
              label={t("vlog.lengthLabel")}
              min={MIN_SHOT_MS}
              max={Math.min(longest(shot, media), media?.video ? 60_000 : 15_000)}
              step={100}
              value={shot.length_ms}
              onChange={(length_ms) => changeShot({ length_ms })}
            />
          </label>
          {media?.video && (
            <>
              {Boolean(media.duration_ms) && (
                <label className="tabular flex items-center gap-2 whitespace-nowrap text-[12px] text-fg-2">
                  {t("vlog.start", { s: (shot.start_ms / 1000).toFixed(1) })}
                  <Slider
                    className="w-28"
                    label={t("vlog.startLabel")}
                    min={0}
                    max={Math.max(0, (media.duration_ms ?? 0) - shot.length_ms)}
                    step={100}
                    value={shot.start_ms}
                    onChange={(start_ms) => changeShot({ start_ms })}
                  />
                </label>
              )}
              <span className="flex items-center gap-2 text-[12px] text-fg-2">
                {shot.sound ? <Volume2 size={14} /> : <VolumeX size={14} />} {t("vlog.sound")}
                <Switch checked={shot.sound} label={t("vlog.sound")} onChange={(sound) => changeShot({ sound })} />
              </span>
            </>
          )}
          <div className="flex items-center gap-0.5">
            <IconButton label={t("vlog.earlier")} disabled={index === 0} onClick={() => move(index, index - 1)}>
              <ArrowLeft size={15} />
            </IconButton>
            <IconButton label={t("vlog.later")} disabled={index === shots.length - 1} onClick={() => move(index, index + 1)}>
              <ArrowRight size={15} />
            </IconButton>
            <IconButton label={t("vlog.remove")} onClick={() => change({ shots: shots.filter((_, i) => i !== index) })}>
              <Trash2 size={15} />
            </IconButton>
          </div>
        </div>
      )}

      <div ref={strip} className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-2">
        {shots.map((s, i) => (
          <button
            key={`${s.media_id}-${i}`}
            type="button"
            data-shot={i}
            aria-pressed={i === index}
            aria-label={t("vlog.shot", { n: i + 1 })}
            className={cx(
              "relative aspect-[4/3] touch-none select-none overflow-hidden rounded-lg bg-surface",
              i === index && "ring-2 ring-accent",
              over?.from === i && "opacity-40",
              over && over.to === i && over.from !== i && "outline-2 outline-dashed outline-accent",
            )}
            onClick={() => setCurrent(i)}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              drag.current = { from: i, x: e.clientX + e.clientY, moved: false };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (!d || (!d.moved && Math.abs(e.clientX + e.clientY - d.x) < 8)) return;
              d.moved = true;
              setOver({ from: d.from, to: placeAt(e.clientX, e.clientY) ?? d.from });
            }}
            onPointerUp={() => {
              if (drag.current?.moved && over && over.to !== over.from) move(over.from, over.to);
              drag.current = null;
              setOver(null);
            }}
            onPointerCancel={() => {
              drag.current = null;
              setOver(null);
            }}
          >
            <img src={thumbUrl(s.media_id, "sm")} alt="" loading="lazy" draggable={false} className="size-full object-cover" />
            <span className="tabular absolute inset-x-0 bottom-0 flex justify-between bg-gradient-to-t from-black/70 to-transparent px-1.5 pb-1 pt-4 text-[11px] text-white">
              <span>{i + 1}</span>
              <span>{(s.length_ms / 1000).toFixed(1)}s</span>
            </span>
          </button>
        ))}
        <button
          type="button"
          className="flex aspect-[4/3] flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-line-strong text-[11.5px] text-fg-3 hover:text-fg"
          onClick={() => {
            navigate("timeline");
            toast(t("vlog.addHint"));
          }}
        >
          <Plus size={16} /> {t("vlog.add")}
        </button>
      </div>

      {findingMusic && <MusicDialog onClose={() => setFindingMusic(false)} onChoose={(music, music_credit) => change({ music, music_credit })} />}
      <Modal
        open={playing}
        onClose={() => setPlaying(false)}
        title={plan.title || t("vlog.untitled")}
        width="max-w-4xl"
        footer={
          output && (
            <Button
              onClick={() => {
                setPlaying(false);
                setImportPaths([output]);
              }}
            >
              <ImagePlus size={14} /> {t("vlog.import")}
            </Button>
          )
        }
      >
        {playing && output && (
          <video controls autoPlay src={vlogUrl(id, output)} className="max-h-[64vh] w-full rounded-lg bg-black" />
        )}
      </Modal>
    </div>
  );
}

/** Where chosen photos go: into a new vlog or one that was begun. */
export function VlogTargetDialog({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const t = useT();
  const openVlog = useUi((s) => s.openVlog);
  const [drafts, setDrafts] = useState<Vlog[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => void api.listVlogs().then(setDrafts, () => {}), []);

  const go = async (make: () => Promise<Vlog>) => {
    setBusy(true);
    try {
      openVlog((await make()).id);
      onClose();
    } catch (err) {
      toast(String(err), "error");
      setBusy(false);
    }
  };
  const add = async (draft: Vlog) => {
    const shots = await api.vlogShots(ids);
    const now = await api.getVlog(draft.id);
    return api.saveVlog(now.id, now.version, { ...now.plan, shots: [...now.plan.shots, ...shots] });
  };

  return (
    <Modal open onClose={onClose} title={t("vlog.from", { n: ids.length })} width="max-w-md">
      <div className="flex flex-col gap-1.5">
        <Button variant="primary" busy={busy} onClick={() => void go(() => api.suggestVlog({ ids }))}>
          {busy ? <Spinner size={13} /> : <Plus size={14} />} {t("vlog.new")}
        </Button>
        {drafts.length > 0 && <p className="mb-0.5 mt-3 text-[12px] font-medium text-fg-2">{t("vlog.addTo")}</p>}
        {drafts.map((draft) => (
          <button
            key={draft.id}
            type="button"
            disabled={busy}
            className="flex items-center gap-3 rounded-lg px-2 py-1.5 text-left hover:bg-hover disabled:opacity-50"
            onClick={() => void go(() => add(draft))}
          >
            <span className="size-10 shrink-0 overflow-hidden rounded-md bg-hover">
              {draft.plan.shots[0] && <img src={thumbUrl(draft.plan.shots[0].media_id, "sm")} alt="" className="size-full object-cover" />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] text-fg">{draft.plan.title || t("vlog.untitled")}</span>
              <span className="tabular block text-[11.5px] text-fg-3">
                {t("vlog.about", { n: draft.plan.shots.length, time: formatDuration(draft.duration_ms) })}
              </span>
            </span>
          </button>
        ))}
      </div>
    </Modal>
  );
}
