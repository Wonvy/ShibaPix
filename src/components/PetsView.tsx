import {
  ArrowLeft,
  Cat,
  Check,
  ChevronLeft,
  ChevronRight,
  Dog,
  Download,
  Maximize2,
  PawPrint,
  Pencil,
  Play,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { type Dispatch, type ReactNode, type SetStateAction, useCallback, useEffect, useRef, useState } from "react";
import { api, mediaUrl, type Pet, type PetStatus, petUrl, type Sighting, type Species, thumbUrl } from "../lib/api";
import { useT } from "../lib/i18n";
import { formatDuration, formatSize } from "../lib/platform";
import { useActivityStore, useUi } from "../lib/store";
import { toast } from "./Toast";
import { Button, cx, EmptyState, IconButton, isPageShortcut, Modal, PageHeader, Segmented, TextInput } from "./ui";

export interface PetScan {
  processed: number;
  total: number;
  found: number;
}

const PAGE = 200;
const SPECIES: Species[] = ["dog", "cat"];
const fail = (err: unknown) => toast(String(err), "error");

interface PetsViewProps {
  petId: string | null;
  species: Species | null;
  /** Goes up whenever the library changed. */
  version: number;
  onNavigate: (to: { petId?: string; species?: Species }) => void;
  /** The gallery with the photos of the pet or species. */
  children: ReactNode;
}

export function PetsView({ petId, species, version, onNavigate, children }: PetsViewProps) {
  const t = useT();
  const scan = useActivityStore((s) => s.petScan);
  const modelDownload = useActivityStore((s) => s.modelDownload);
  const petsVersion = useActivityStore((s) => s.petsVersion);
  const [status, setStatus] = useState<PetStatus | null>(null);
  const [seen, setSeen] = useState(0);
  const progress = scan ? Math.floor(scan.processed / 100) : -1;
  const refresh = useCallback(
    () =>
      api
        .petStatus()
        .then((s) => {
          setStatus(s);
          setSeen((n) => n + 1);
        })
        .catch(fail),
    [],
  );
  useEffect(() => void refresh(), [refresh, version, petsVersion, progress]);

  if (!status) return null;
  const pet = status.pets.find((p) => p.id === petId);
  if (pet) {
    return (
      <PetPage key={pet.id} pet={pet} seen={seen} onBack={() => onNavigate({})}>
        {children}
      </PetPage>
    );
  }
  if (species) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-3 px-6 pb-2">
          <Button variant="ghost" size="sm" onClick={() => onNavigate({})}>
            <ArrowLeft size={14} /> {t("pets.back")}
          </Button>
          <span className="text-[13.5px] font-semibold text-fg">{t(`pets.${species}`)}</span>
        </div>
        {children}
      </div>
    );
  }
  return (
    <Overview status={status} seen={seen} scan={scan} modelDownload={modelDownload} onNavigate={onNavigate} onRefresh={refresh} />
  );
}

function Overview({
  status,
  seen,
  scan,
  modelDownload,
  onNavigate,
  onRefresh,
}: {
  status: PetStatus;
  seen: number;
  scan: PetScan | null;
  modelDownload: { active: boolean; model: string; percent: number };
  onRefresh: () => Promise<void>;
} & Pick<PetsViewProps, "onNavigate">) {
  const t = useT();
  const [downloading, setDownloading] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [chosen, setChosen] = useState<Species | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const [unnamed, setUnnamed] = useState<Sighting[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [naming, setNaming] = useState(false);

  const found = SPECIES.filter((s) => status.species[s]);
  const kind = chosen ?? found.find((s) => status.species[s]?.unnamed) ?? found[0] ?? "dog";
  const scanning = Boolean(scan) || status.scanning;
  const left = status.species[kind]?.unnamed ?? 0;

  useEffect(() => {
    let current = true;
    void api
      .unnamedPets(kind, limit)
      .then((list) => current && setUnnamed(list))
      .catch(fail);
    return () => {
      current = false;
    };
  }, [kind, limit, seen]);
  useEffect(() => {
    if (!scanning) setStopping(false);
  }, [scanning]);

  const download = async () => {
    setDownloading(true);
    try {
      await api.downloadPetModels();
      await onRefresh();
    } catch (err) {
      fail(err);
    } finally {
      setDownloading(false);
    }
  };

  const done = (ids: string[]) => {
    setUnnamed((list) => list?.filter((s) => !ids.includes(s.id)) ?? null);
    setSelected([]);
    setNaming(false);
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-10 pt-2">
      <PageHeader hint={t("pets.hint")}>
        {scanning ? (
          <Button
            busy={stopping}
            onClick={() => {
              setStopping(true);
              void api.stopPetScan().catch(fail);
            }}
          >
            {stopping ? t("pets.stopping") : t("pets.stop")}
          </Button>
        ) : (
          status.models.ready && (
            <Button
              variant={status.waiting ? "primary" : "secondary"}
              disabled={!status.waiting}
              onClick={() => void api.scanPets().then(onRefresh).catch(fail)}
            >
              <Search size={14} />
              {status.waiting ? t("pets.scanWaiting", { n: status.waiting }) : t("pets.allSeen")}
            </Button>
          )
        )}
      </PageHeader>

      {!status.models.ready && (
        <div className="mb-8 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-panel p-4">
          <div className="space-y-1">
            <div className="text-[13px] font-medium text-fg">{t("pets.need")}</div>
            <p className="text-[12px] text-fg-3">{t("pets.needHint", { size: formatSize(status.models.missing_bytes) })}</p>
          </div>
          <Button variant="primary" busy={downloading} onClick={() => void download()}>
            <Download size={14} />
            {downloading && modelDownload.active
              ? t("pets.downloading", { model: modelDownload.model, percent: modelDownload.percent })
              : t("pets.download")}
          </Button>
        </div>
      )}

      {scan && scan.total > 0 && (
        <div className="mb-8 space-y-1.5">
          <div className="tabular text-[12px] text-fg-2">
            {t("pets.scanning", { n: scan.processed, total: scan.total, found: scan.found })}
          </div>
          <div className="h-1 overflow-hidden rounded-full bg-active">
            <div className="h-full bg-accent transition-all" style={{ width: `${(scan.processed / scan.total) * 100}%` }} />
          </div>
        </div>
      )}

      {status.pets.length > 0 && (
        <div className="mb-8 grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-3">
          {status.pets.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => onNavigate({ petId: p.id })}
              className="flex flex-col items-center rounded-xl p-4 text-center transition-colors hover:bg-hover"
            >
              <PetFace pet={p} className="size-24" />
              <span className="mt-3 w-full truncate text-[13px] font-medium text-fg">{p.name}</span>
              <span className="tabular mt-0.5 text-[12px] text-fg-3">{t("pets.photos", { n: p.photos })}</span>
            </button>
          ))}
        </div>
      )}

      {found.length === 0 ? (
        status.models.ready && !scanning && (
          <EmptyState icon={<PawPrint size={36} strokeWidth={1.25} />} hint={t("pets.noneFound")} />
        )
      ) : (
        <>
          <div className="mb-8 flex flex-wrap gap-2">
            {found.map((s) => (
              <Button key={s} onClick={() => onNavigate({ species: s })}>
                {s === "dog" ? <Dog size={14} /> : <Cat size={14} />}
                {t("pets.allPhotos", { species: t(`pets.${s}`), n: status.species[s]?.photos ?? 0 })}
              </Button>
            ))}
          </div>

          <div className="mb-1 flex min-h-8 flex-wrap items-center gap-3">
            <h2 className="text-[14px] font-semibold text-fg">{t("pets.unnamed")}</h2>
            {found.length > 1 && (
              <Segmented
                value={kind}
                options={found.map((s) => ({ value: s, label: `${t(`pets.${s}`)} ${status.species[s]?.unnamed ?? 0}` }))}
                onChange={(s) => {
                  setChosen(s);
                  setLimit(PAGE);
                  setUnnamed(null);
                  setSelected([]);
                }}
              />
            )}
          </div>
          <p className="mb-3 text-[12px] text-fg-3">{left ? t("pets.unnamedHint") : t("pets.noneLeft")}</p>
          <SelectionBar selected={selected} onClear={() => setSelected([])}>
            <Button variant="primary" size="sm" onClick={() => setNaming(true)}>
              {t("pets.name")}
            </Button>
            <Button
              size="sm"
              onClick={() => void api.dismissPets(selected).then(() => done(selected)).catch(fail)}
            >
              {t("pets.dismiss")}
            </Button>
          </SelectionBar>
          <CropGrid items={unnamed ?? []} selected={selected} onSelect={setSelected} />
          {unnamed && unnamed.length >= limit && (
            <div className="mt-4 flex justify-center">
              <Button onClick={() => setLimit(limit + PAGE)}>{t("pets.more")}</Button>
            </div>
          )}
        </>
      )}

      {naming && (
        <NameDialog
          pets={status.pets.filter((p) => p.species === kind)}
          onClose={() => setNaming(false)}
          onPick={(pet) => void api.assignPets(selected, pet.id).then(() => done(selected)).catch(fail)}
          onCreate={(name) =>
            void api
              .createPet(name, kind, selected)
              .then(async (pet) => {
                done(selected);
                await onRefresh();
                onNavigate({ petId: pet.id });
              })
              .catch(fail)
          }
        />
      )}
    </div>
  );
}

function PetPage({ pet, seen, onBack, children }: { pet: Pet; seen: number; onBack: () => void; children: ReactNode }) {
  const t = useT();
  const [tab, setTab] = useState<"photos" | "suggested" | "confirmed">("suggested");
  const [suggested, setSuggested] = useState<Sighting[] | null>(null);
  const [confirmed, setConfirmed] = useState<Sighting[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let current = true;
    void Promise.all([api.petSuggestions(pet.id), api.petSightings(pet.id)])
      .then(([s, c]) => {
        if (!current) return;
        setSuggested(s);
        setConfirmed(c);
      })
      .catch(fail);
    return () => {
      current = false;
    };
  }, [pet.id, seen]);

  const answer = async (itIs: boolean) => {
    const ids = selected;
    try {
      if (itIs) await api.assignPets(ids, pet.id);
      else await api.refusePets(ids, pet.id);
      setSuggested((list) => list?.filter((s) => !ids.includes(s.id)) ?? null);
      setConfirmed((list) => list.filter((s) => !ids.includes(s.id)));
      setSelected([]);
    } catch (err) {
      fail(err);
    }
  };
  const rename = async () => {
    const name = renaming?.trim();
    if (!name) return;
    try {
      await api.renamePet(pet.id, name);
      setRenaming(null);
    } catch (err) {
      fail(err);
    }
  };

  const items = tab === "suggested" ? (suggested ?? []) : confirmed;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-3 px-6 pb-3">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft size={14} /> {t("pets.back")}
        </Button>
        <PetFace pet={pet} className="size-7" />
        <span className="text-[13.5px] font-semibold text-fg">{pet.name}</span>
        <IconButton label={t("pets.rename")} onClick={() => setRenaming(pet.name)}>
          <Pencil size={13} />
        </IconButton>
        <IconButton label={t("pets.delete")} onClick={() => setDeleting(true)}>
          <Trash2 size={13} />
        </IconButton>
        <div className="ml-auto">
          <Segmented
            value={tab}
            options={[
              { value: "suggested", label: `${t("pets.tabSuggested")} ${suggested?.length ?? ""}` },
              { value: "confirmed", label: `${t("pets.tabConfirmed")} ${confirmed.length}` },
              { value: "photos", label: `${t("pets.tabPhotos")} ${pet.photos}` },
            ]}
            onChange={(next) => {
              setTab(next);
              setSelected([]);
            }}
          />
        </div>
      </div>

      {tab === "photos" ? (
        children
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-10">
          <div className="mb-3 flex items-center justify-between gap-3">
            <p className="text-[12px] text-fg-3">
              {t(tab === "suggested" ? "pets.suggestedHint" : "pets.confirmedHint", { name: pet.name })}
            </p>
            {items.length > 0 && selected.length < items.length && (
              <Button variant="ghost" size="sm" onClick={() => setSelected(items.map((s) => s.id))}>
                {t("pets.selectAll")}
              </Button>
            )}
          </div>
          <SelectionBar selected={selected} onClear={() => setSelected([])}>
            {tab === "suggested" && (
              <Button variant="primary" size="sm" onClick={() => void answer(true)}>
                <Check size={13} /> {t("pets.isIt", { name: pet.name })}
              </Button>
            )}
            <Button size="sm" onClick={() => void answer(false)}>
              <X size={13} /> {t("pets.isNot", { name: pet.name })}
            </Button>
          </SelectionBar>
          {tab === "suggested" && suggested?.length === 0 && (
            <EmptyState icon={<PawPrint size={36} strokeWidth={1.25} />} hint={t("pets.noSuggestions")} />
          )}
          <CropGrid items={items} selected={selected} onSelect={setSelected} />
        </div>
      )}

      <Modal
        open={renaming !== null}
        onClose={() => setRenaming(null)}
        title={t("pets.rename")}
        width="max-w-sm"
        footer={
          <Button variant="primary" onClick={() => void rename()}>
            {t("common.save")}
          </Button>
        }
      >
        <TextInput
          autoFocus
          value={renaming ?? ""}
          onChange={(e) => setRenaming(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void rename()}
        />
      </Modal>
      <Modal
        open={deleting}
        onClose={() => setDeleting(false)}
        title={t("pets.delete")}
        width="max-w-sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(false)}>
              {t("common.cancel")}
            </Button>
            <Button variant="danger" onClick={() => void api.deletePet(pet.id).then(onBack).catch(fail)}>
              {t("pets.delete")}
            </Button>
          </>
        }
      >
        <p className="text-[12.5px] text-fg-2">{t("pets.deleteAsk", { name: pet.name })}</p>
      </Modal>
    </div>
  );
}

function PetFace({ pet, className }: { pet: Pet; className: string }) {
  return (
    <span className={cx("flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-hover text-fg-4", className)}>
      {pet.cover_id ? <img src={petUrl(pet.cover_id)} alt="" className="size-full object-cover" /> : <PawPrint size={16} />}
    </span>
  );
}

/** Stays in view while scrolling, so that a long selection can be finished anywhere. */
function SelectionBar({ selected, onClear, children }: { selected: string[]; onClear: () => void; children: ReactNode }) {
  const t = useT();
  if (selected.length === 0) return null;
  return (
    <div className="anim-fade sticky top-0 z-10 mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-surface px-3 py-2 shadow-pop">
      <span className="tabular mr-1 text-[12.5px] text-fg-2">{t("pets.selected", { n: selected.length })}</span>
      {children}
      <Button variant="ghost" size="sm" className="ml-auto" onClick={onClear}>
        {t("pets.selectNone")}
      </Button>
    </div>
  );
}

function CropGrid({
  items,
  selected,
  onSelect,
}: {
  items: Sighting[];
  selected: string[];
  onSelect: Dispatch<SetStateAction<string[]>>;
}) {
  const t = useT();
  const gridRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<Sighting | null>(null);
  const [played, setPlayed] = useState(false);
  const openIndex = open ? items.findIndex((s) => s.id === open.id) : -1;
  const [x, y, w, h] = open?.bbox ?? [0, 0, 0, 0];

  const stepOpen = useCallback(
    (delta: number) => {
      if (!open || items.length < 2) return;
      const cur = items.findIndex((s) => s.id === open.id);
      if (cur < 0) return;
      const next = items[(cur + delta + items.length) % items.length];
      if (next) {
        setPlayed(false);
        setOpen(next);
      }
    },
    [open, items],
  );

  // Spacebar quick preview on hovered/selected sighting, plus arrow-key stepping while previewing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest?.("input:not([type=range]), textarea, select, [contenteditable]")) return;

      if (open) {
        if (e.key === "ArrowRight" && items.length > 1) {
          e.preventDefault();
          stepOpen(1);
        } else if (e.key === "ArrowLeft" && items.length > 1) {
          e.preventDefault();
          stepOpen(-1);
        } else if (e.key === " " && open.at_ms === null) {
          e.preventDefault();
          setOpen(null);
        }
        return;
      }

      const ui = useUi.getState();
      if (ui.lightboxMediaId || ui.slideshow || ui.studio || ui.editing || !isPageShortcut(e)) return;
      if (e.key !== " ") return;
      const hovered = gridRef.current?.querySelector<HTMLElement>("[data-sighting-id]:hover")?.dataset.sightingId;
      const keyboardControl = Boolean(
        target?.matches("button:focus-visible, a:focus-visible, [role=slider], input[type=range]"),
      );
      if (keyboardControl && !hovered) return;
      const targetId = hovered ?? selected[selected.length - 1] ?? items[0]?.id;
      const hit = targetId ? items.find((s) => s.id === targetId) : undefined;
      if (!hit) return;
      e.preventDefault();
      (document.activeElement as HTMLElement | null)?.blur();
      setPlayed(false);
      setOpen(hit);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, items, selected, stepOpen]);

  return (
    <>
      <div ref={gridRef} className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-2">
        {items.map((s) => {
          const on = selected.includes(s.id);
          return (
            <div key={s.id} data-sighting-id={s.id} className="group relative aspect-square overflow-hidden rounded-lg bg-hover">
              <button
                type="button"
                aria-pressed={on}
                aria-label={t(`pets.${s.species}`)}
                onClick={() => onSelect((ids) => (ids.includes(s.id) ? ids.filter((id) => id !== s.id) : [...ids, s.id]))}
                className="size-full"
              >
                <img
                  src={petUrl(s.id)}
                  alt=""
                  loading="lazy"
                  className={cx("size-full object-cover transition", on && "scale-90 rounded-lg")}
                />
              </button>
              {s.at_ms !== null && (
                <span className="tabular pointer-events-none absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded-md bg-black/50 px-1.5 py-0.5 text-[11px] text-white">
                  <Play size={9} fill="currentColor" /> {formatDuration(s.at_ms)}
                </span>
              )}
              {on && (
                <span className="pointer-events-none absolute left-2 top-2 flex size-5 items-center justify-center rounded-full bg-accent text-white">
                  <Check size={11} strokeWidth={3} />
                </span>
              )}
              <button
                type="button"
                aria-label={t("pets.view")}
                title={t("pets.view")}
                onClick={() => {
                  setPlayed(false);
                  setOpen(s);
                }}
                className="absolute bottom-1.5 right-1.5 flex size-6 items-center justify-center rounded-md bg-black/50 text-white opacity-0 transition focus-visible:opacity-100 group-hover:opacity-100"
              >
                <Maximize2 size={12} />
              </button>
            </div>
          );
        })}
      </div>
      <Modal
        open={Boolean(open)}
        onClose={() => setOpen(null)}
        title={openIndex >= 0 && items.length > 1 ? `${t("pets.view")} (${openIndex + 1} / ${items.length})` : t("pets.view")}
        width="max-w-3xl"
      >
        {open && (
          <div className="relative flex items-center justify-center">
            {items.length > 1 && (
              <IconButton
                label={t("slideshow.previous")}
                onClick={() => stepOpen(-1)}
                className="absolute left-0 z-10 bg-surface/85 shadow-sm"
              >
                <ChevronLeft size={18} />
              </IconButton>
            )}
            <div className="relative mx-9">
              {open.at_ms === null ? (
                <img src={thumbUrl(open.media_id, "lg")} alt="" className="max-h-[65vh] max-w-full rounded-lg" />
              ) : (
                <video
                  src={`${mediaUrl(open.media_id)}#t=${open.at_ms / 1000}`}
                  controls
                  onPlay={() => setPlayed(true)}
                  className="max-h-[65vh] max-w-full rounded-lg"
                />
              )}
              {!played && (
                <span
                  className="pointer-events-none absolute rounded-md ring-2 ring-accent"
                  style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` }}
                />
              )}
            </div>
            {items.length > 1 && (
              <IconButton
                label={t("slideshow.next")}
                onClick={() => stepOpen(1)}
                className="absolute right-0 z-10 bg-surface/85 shadow-sm"
              >
                <ChevronRight size={18} />
              </IconButton>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}

function NameDialog({
  pets,
  onClose,
  onPick,
  onCreate,
}: {
  pets: Pet[];
  onClose: () => void;
  onPick: (pet: Pet) => void;
  onCreate: (name: string) => void;
}) {
  const t = useT();
  const [name, setName] = useState("");
  const create = () => {
    if (name.trim()) onCreate(name.trim());
  };
  return (
    <Modal open onClose={onClose} title={t("pets.whichOne")} width="max-w-sm">
      {pets.length > 0 && (
        <div className="mb-4 max-h-64 space-y-0.5 overflow-y-auto">
          {pets.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => onPick(p)}
              className="flex w-full items-center gap-3 rounded-lg p-2 text-left text-[13px] text-fg transition-colors hover:bg-hover"
            >
              <PetFace pet={p} className="size-8" />
              <span className="min-w-0 flex-1 truncate">{p.name}</span>
            </button>
          ))}
        </div>
      )}
      <div className="flex gap-2">
        <TextInput
          autoFocus
          value={name}
          placeholder={t("pets.newName")}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && create()}
        />
        <Button variant="primary" disabled={!name.trim()} onClick={create}>
          {t("pets.create")}
        </Button>
      </div>
    </Modal>
  );
}
