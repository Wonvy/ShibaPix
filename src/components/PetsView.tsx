import {
  ArrowLeft,
  Cat,
  Check,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Dog,
  Download,
  FolderOpen,
  Images,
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
import { formatDuration, formatSize, revealInDir } from "../lib/platform";
import { useActivityStore, useUi } from "../lib/store";
import { MarqueeOverlay, useMarqueeSelect } from "./MarqueeOverlay";
import { toast } from "./Toast";
import {
  Button,
  ContextItem,
  ContextMenu,
  ContextSeparator,
  cx,
  EmptyState,
  IconButton,
  isPageShortcut,
  Modal,
  PageHeader,
  Segmented,
  TextInput,
} from "./ui";

export interface PetScan {
  processed: number;
  total: number;
  found: number;
}

type PetTab = "photos" | "suggested" | "confirmed";

const PAGE = 200;
const SPECIES: Species[] = ["dog", "cat"];
const fail = (err: unknown) => toast(String(err), "error");
const revealSighting = (s: Sighting) =>
  void api
    .getMediaDetail(s.media_id)
    .then((d) => revealInDir(d.item.abs_path))
    .catch(fail);

function CountHint({ count }: { count: number }) {
  return count > 1 ? <span className="tabular ml-auto pl-3 text-[11px] text-fg-3">{count}</span> : null;
}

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
  const [openIntent, setOpenIntent] = useState<{ petId: string; tab: PetTab } | null>(null);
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

  const openPet = useCallback(
    (id: string, tab?: PetTab) => {
      setOpenIntent(tab ? { petId: id, tab } : null);
      onNavigate({ petId: id });
    },
    [onNavigate],
  );

  if (!status) return null;
  const pet = status.pets.find((p) => p.id === petId);
  if (pet) {
    return (
      <PetPage
        key={pet.id}
        pet={pet}
        pets={status.pets}
        initialTab={openIntent?.petId === pet.id ? openIntent.tab : "suggested"}
        seen={seen}
        onRefresh={refresh}
        onBack={() => {
          setOpenIntent(null);
          onNavigate({});
        }}
      >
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
    <Overview
      status={status}
      seen={seen}
      scan={scan}
      modelDownload={modelDownload}
      onNavigate={onNavigate}
      onOpenPet={openPet}
      onRefresh={refresh}
    />
  );
}

function Overview({
  status,
  seen,
  scan,
  modelDownload,
  onNavigate,
  onOpenPet,
  onRefresh,
}: {
  status: PetStatus;
  seen: number;
  scan: PetScan | null;
  modelDownload: { active: boolean; model: string; percent: number };
  onOpenPet: (id: string, tab?: PetTab) => void;
  onRefresh: () => Promise<void>;
} & Pick<PetsViewProps, "onNavigate">) {
  const t = useT();
  const [downloading, setDownloading] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [chosen, setChosen] = useState<Species | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const [unnamed, setUnnamed] = useState<Sighting[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [namingIds, setNamingIds] = useState<string[] | null>(null);
  const [renaming, setRenaming] = useState<Pet | null>(null);
  const [deleting, setDeleting] = useState<Pet | null>(null);

  const { marquee, onPointerDown: onMarqueeDown } = useMarqueeSelect({
    scrollRef,
    itemAttr: "data-sighting-id",
    getSelected: () => selectedRef.current,
    onChangeSelection: setSelected,
    shouldStart: (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return false;
      if (target.closest("[data-sighting-id]")) return !target.closest("[data-marquee-ignore]");
      return !target.closest("button, a, [role=radiogroup]");
    },
  });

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

  const done = (ids: string[], refreshAfter = true) => {
    setUnnamed((list) => list?.filter((s) => !ids.includes(s.id)) ?? null);
    setSelected((prev) => prev.filter((id) => !ids.includes(id)));
    setNamingIds(null);
    if (refreshAfter) void onRefresh();
  };

  return (
    <div
      ref={scrollRef}
      onPointerDown={onMarqueeDown}
      className="relative min-h-0 flex-1 overflow-y-auto px-6 pb-10 pt-2"
    >
      <MarqueeOverlay box={marquee} />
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
            <ContextMenu
              key={p.id}
              items={
                <>
                  <ContextItem onSelect={() => onOpenPet(p.id, "photos")}>
                    <Images size={14} /> {t("pets.openPhotos")}
                  </ContextItem>
                  <ContextItem onSelect={() => onOpenPet(p.id, "confirmed")}>
                    <Check size={14} /> {t("pets.openConfirmed")}
                  </ContextItem>
                  <ContextItem onSelect={() => onOpenPet(p.id, "suggested")}>
                    <Search size={14} /> {t("pets.openSuggested")}
                  </ContextItem>
                  <ContextSeparator />
                  <ContextItem onSelect={() => setRenaming(p)}>
                    <Pencil size={14} /> {t("pets.rename")}
                  </ContextItem>
                  <ContextItem danger onSelect={() => setDeleting(p)}>
                    <Trash2 size={14} /> {t("pets.delete")}
                  </ContextItem>
                </>
              }
            >
              <button
                type="button"
                onClick={() => onOpenPet(p.id)}
                className="flex flex-col items-center rounded-xl p-4 text-center transition-colors hover:bg-hover"
              >
                <PetFace pet={p} className="size-24" />
                <span className="mt-3 w-full truncate text-[13px] font-medium text-fg">{p.name}</span>
                <span className="tabular mt-0.5 text-[12px] text-fg-3">{t("pets.photos", { n: p.photos })}</span>
              </button>
            </ContextMenu>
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
            <Button variant="primary" size="sm" onClick={() => setNamingIds(selected)}>
              {t("pets.name")}
            </Button>
            <Button
              size="sm"
              onClick={() => void api.dismissPets(selected).then(() => done(selected)).catch(fail)}
            >
              {t("pets.dismiss")}
            </Button>
          </SelectionBar>
          <CropGrid
            items={unnamed ?? []}
            selected={selected}
            onSelect={setSelected}
            renderMenu={(s, targetIds, openPreview) => {
              const isSelected = selected.includes(s.id);
              return (
                <>
                  <ContextItem onSelect={() => openPreview(s)}>
                    <Maximize2 size={14} /> {t("pets.view")}
                  </ContextItem>
                  <ContextItem onSelect={() => revealSighting(s)}>
                    <FolderOpen size={14} /> {t("batch.reveal")}
                  </ContextItem>
                  <ContextSeparator />
                  <ContextItem onSelect={() => setNamingIds(targetIds)}>
                    <Pencil size={14} /> {t("pets.name")}
                    <CountHint count={targetIds.length} />
                  </ContextItem>
                  <ContextItem
                    danger
                    onSelect={() => void api.dismissPets(targetIds).then(() => done(targetIds)).catch(fail)}
                  >
                    <Trash2 size={14} /> {t("pets.dismiss")}
                    <CountHint count={targetIds.length} />
                  </ContextItem>
                  <ContextSeparator />
                  <ContextItem
                    onSelect={() =>
                      setSelected((ids) => (ids.includes(s.id) ? ids.filter((id) => id !== s.id) : [...ids, s.id]))
                    }
                  >
                    <CheckSquare size={14} /> {t(isSelected ? "pets.deselectOne" : "pets.selectOne")}
                  </ContextItem>
                  {unnamed && selected.length < unnamed.length && (
                    <ContextItem onSelect={() => setSelected(unnamed.map((item) => item.id))}>
                      <Check size={14} /> {t("pets.selectAll")}
                    </ContextItem>
                  )}
                  {selected.length > 0 && (
                    <ContextItem onSelect={() => setSelected([])}>
                      <X size={14} /> {t("pets.selectNone")}
                    </ContextItem>
                  )}
                </>
              );
            }}
          />
          {unnamed && unnamed.length >= limit && (
            <div className="mt-4 flex justify-center">
              <Button onClick={() => setLimit(limit + PAGE)}>{t("pets.more")}</Button>
            </div>
          )}
        </>
      )}

      {namingIds && (
        <NameDialog
          pets={status.pets.filter((p) => p.species === kind)}
          onClose={() => setNamingIds(null)}
          onPick={(pet) => void api.assignPets(namingIds, pet.id).then(() => done(namingIds)).catch(fail)}
          onCreate={(name) =>
            void api
              .createPet(name, kind, namingIds)
              .then(async (pet) => {
                done(namingIds, false);
                await onRefresh();
                onOpenPet(pet.id);
              })
              .catch(fail)
          }
        />
      )}

      <RenamePetModal
        pet={renaming}
        onClose={() => setRenaming(null)}
        onSave={async (pet, name) => {
          await api.renamePet(pet.id, name);
          setRenaming(null);
          await onRefresh();
        }}
      />
      <DeletePetModal
        pet={deleting}
        onClose={() => setDeleting(null)}
        onConfirm={async (pet) => {
          await api.deletePet(pet.id);
          setDeleting(null);
          await onRefresh();
        }}
      />
    </div>
  );
}

function PetPage({
  pet,
  pets,
  initialTab,
  seen,
  onRefresh,
  onBack,
  children,
}: {
  pet: Pet;
  pets: Pet[];
  initialTab: PetTab;
  seen: number;
  onRefresh: () => Promise<void>;
  onBack: () => void;
  children: ReactNode;
}) {
  const t = useT();
  const [tab, setTab] = useState<PetTab>(initialTab);
  const [suggested, setSuggested] = useState<Sighting[] | null>(null);
  const [confirmed, setConfirmed] = useState<Sighting[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [assigningIds, setAssigningIds] = useState<string[] | null>(null);

  const { marquee, onPointerDown: onMarqueeDown } = useMarqueeSelect({
    scrollRef,
    itemAttr: "data-sighting-id",
    getSelected: () => selectedRef.current,
    onChangeSelection: setSelected,
    shouldStart: (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return false;
      if (target.closest("[data-sighting-id]")) return !target.closest("[data-marquee-ignore]");
      return !target.closest("button, a, [role=radiogroup]");
    },
  });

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

  const removeLocal = (ids: string[]) => {
    setSuggested((list) => list?.filter((s) => !ids.includes(s.id)) ?? null);
    setConfirmed((list) => list.filter((s) => !ids.includes(s.id)));
    setSelected((prev) => prev.filter((id) => !ids.includes(id)));
  };

  const answer = async (ids: string[], itIs: boolean) => {
    try {
      if (itIs) await api.assignPets(ids, pet.id);
      else await api.refusePets(ids, pet.id);
      removeLocal(ids);
      void onRefresh();
    } catch (err) {
      fail(err);
    }
  };

  const dismiss = async (ids: string[]) => {
    try {
      await api.dismissPets(ids);
      removeLocal(ids);
      void onRefresh();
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
        <IconButton label={t("pets.rename")} onClick={() => setRenaming(true)}>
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
        <div
          ref={scrollRef}
          onPointerDown={onMarqueeDown}
          className="relative min-h-0 flex-1 overflow-y-auto px-6 pb-10"
        >
          <MarqueeOverlay box={marquee} />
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
              <Button variant="primary" size="sm" onClick={() => void answer(selected, true)}>
                <Check size={13} /> {t("pets.isIt", { name: pet.name })}
              </Button>
            )}
            <Button size="sm" onClick={() => void answer(selected, false)}>
              <X size={13} /> {t("pets.isNot", { name: pet.name })}
            </Button>
          </SelectionBar>
          {tab === "suggested" && suggested?.length === 0 && (
            <EmptyState icon={<PawPrint size={36} strokeWidth={1.25} />} hint={t("pets.noSuggestions")} />
          )}
          <CropGrid
            items={items}
            selected={selected}
            onSelect={setSelected}
            renderMenu={(s, targetIds, openPreview) => {
              const isSelected = selected.includes(s.id);
              return (
                <>
                  <ContextItem onSelect={() => openPreview(s)}>
                    <Maximize2 size={14} /> {t("pets.view")}
                  </ContextItem>
                  <ContextItem onSelect={() => revealSighting(s)}>
                    <FolderOpen size={14} /> {t("batch.reveal")}
                  </ContextItem>
                  <ContextSeparator />
                  {tab === "suggested" && (
                    <ContextItem onSelect={() => void answer(targetIds, true)}>
                      <Check size={14} /> {t("pets.isIt", { name: pet.name })}
                      <CountHint count={targetIds.length} />
                    </ContextItem>
                  )}
                  <ContextItem onSelect={() => void answer(targetIds, false)}>
                    <X size={14} /> {t("pets.isNot", { name: pet.name })}
                    <CountHint count={targetIds.length} />
                  </ContextItem>
                  <ContextItem onSelect={() => setAssigningIds(targetIds)}>
                    <PawPrint size={14} /> {t("pets.assignOther")}
                    <CountHint count={targetIds.length} />
                  </ContextItem>
                  <ContextItem danger onSelect={() => void dismiss(targetIds)}>
                    <Trash2 size={14} /> {t("pets.dismiss")}
                    <CountHint count={targetIds.length} />
                  </ContextItem>
                  <ContextSeparator />
                  <ContextItem
                    onSelect={() =>
                      setSelected((ids) => (ids.includes(s.id) ? ids.filter((id) => id !== s.id) : [...ids, s.id]))
                    }
                  >
                    <CheckSquare size={14} /> {t(isSelected ? "pets.deselectOne" : "pets.selectOne")}
                  </ContextItem>
                  {selected.length < items.length && (
                    <ContextItem onSelect={() => setSelected(items.map((item) => item.id))}>
                      <Check size={14} /> {t("pets.selectAll")}
                    </ContextItem>
                  )}
                  {selected.length > 0 && (
                    <ContextItem onSelect={() => setSelected([])}>
                      <X size={14} /> {t("pets.selectNone")}
                    </ContextItem>
                  )}
                </>
              );
            }}
          />
        </div>
      )}

      {assigningIds && (
        <NameDialog
          pets={pets.filter((p) => p.species === pet.species && p.id !== pet.id)}
          onClose={() => setAssigningIds(null)}
          onPick={(other) =>
            void api
              .assignPets(assigningIds, other.id)
              .then(() => {
                removeLocal(assigningIds);
                setAssigningIds(null);
                void onRefresh();
              })
              .catch(fail)
          }
          onCreate={(name) =>
            void api
              .createPet(name, pet.species, assigningIds)
              .then(() => {
                removeLocal(assigningIds);
                setAssigningIds(null);
                void onRefresh();
              })
              .catch(fail)
          }
        />
      )}

      <RenamePetModal
        pet={renaming ? pet : null}
        onClose={() => setRenaming(false)}
        onSave={async (target, name) => {
          await api.renamePet(target.id, name);
          setRenaming(false);
          await onRefresh();
        }}
      />
      <DeletePetModal
        pet={deleting ? pet : null}
        onClose={() => setDeleting(false)}
        onConfirm={async (target) => {
          await api.deletePet(target.id);
          setDeleting(false);
          onBack();
          void onRefresh();
        }}
      />
    </div>
  );
}

function RenamePetModal({
  pet,
  onClose,
  onSave,
}: {
  pet: Pet | null;
  onClose: () => void;
  onSave: (pet: Pet, name: string) => Promise<void>;
}) {
  const t = useT();
  const [value, setValue] = useState("");
  useEffect(() => {
    if (pet) setValue(pet.name);
  }, [pet]);
  const submit = async () => {
    const trimmed = value.trim();
    if (!pet || !trimmed) return;
    try {
      await onSave(pet, trimmed);
    } catch (err) {
      fail(err);
    }
  };
  return (
    <Modal
      open={Boolean(pet)}
      onClose={onClose}
      title={t("pets.rename")}
      width="max-w-sm"
      footer={
        <Button variant="primary" disabled={!value.trim()} onClick={() => void submit()}>
          {t("common.save")}
        </Button>
      }
    >
      <TextInput
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && void submit()}
      />
    </Modal>
  );
}

function DeletePetModal({
  pet,
  onClose,
  onConfirm,
}: {
  pet: Pet | null;
  onClose: () => void;
  onConfirm: (pet: Pet) => Promise<void>;
}) {
  const t = useT();
  const submit = async () => {
    if (!pet) return;
    try {
      await onConfirm(pet);
    } catch (err) {
      fail(err);
    }
  };
  return (
    <Modal
      open={Boolean(pet)}
      onClose={onClose}
      title={t("pets.delete")}
      width="max-w-sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="danger" onClick={() => void submit()}>
            {t("pets.delete")}
          </Button>
        </>
      }
    >
      <p className="text-[12.5px] text-fg-2">{pet ? t("pets.deleteAsk", { name: pet.name }) : ""}</p>
    </Modal>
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
    <div
      data-marquee-ignore
      className="anim-fade sticky top-0 z-10 mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-surface px-3 py-2 shadow-pop"
    >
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
  renderMenu,
}: {
  items: Sighting[];
  selected: string[];
  onSelect: Dispatch<SetStateAction<string[]>>;
  renderMenu?: (item: Sighting, targetIds: string[], openPreview: (s: Sighting) => void) => ReactNode;
}) {
  const t = useT();
  const gridRef = useRef<HTMLDivElement>(null);
  const lastClickedRef = useRef<string | null>(null);
  const [open, setOpen] = useState<Sighting | null>(null);
  const [menuItem, setMenuItem] = useState<Sighting | null>(null);
  const [played, setPlayed] = useState(false);
  const openIndex = open ? items.findIndex((s) => s.id === open.id) : -1;
  const [x, y, w, h] = open?.bbox ?? [0, 0, 0, 0];

  const handleTileClick = (s: Sighting, shiftKey: boolean) => {
    if (shiftKey && lastClickedRef.current) {
      const a = items.findIndex((item) => item.id === lastClickedRef.current);
      const b = items.findIndex((item) => item.id === s.id);
      if (a >= 0 && b >= 0) {
        const rangeIds = items.slice(Math.min(a, b), Math.max(a, b) + 1).map((item) => item.id);
        onSelect((ids) => [...new Set([...ids, ...rangeIds])]);
        lastClickedRef.current = s.id;
        return;
      }
    }
    lastClickedRef.current = s.id;
    onSelect((ids) => (ids.includes(s.id) ? ids.filter((id) => id !== s.id) : [...ids, s.id]));
  };

  const openPreview = useCallback((s: Sighting) => {
    setPlayed(false);
    setOpen(s);
  }, []);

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

  // Spacebar quick preview, arrow-key stepping while previewing, Ctrl+A select all, and Esc clear.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.("input:not([type=range]), textarea, select, [contenteditable]")) return;

      if (open) {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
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
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        if (items.length > 0) {
          e.preventDefault();
          onSelect(items.map((item) => item.id));
        }
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "Escape" && selected.length > 0) {
        e.preventDefault();
        onSelect([]);
        return;
      }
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
  }, [open, items, selected, stepOpen, onSelect]);

  const targetIds = menuItem ? (selected.includes(menuItem.id) ? selected : [menuItem.id]) : [];
  const menuContent = menuItem && renderMenu ? renderMenu(menuItem, targetIds, openPreview) : null;

  const grid = (
    <div
      ref={gridRef}
      onContextMenu={
        renderMenu
          ? (e) => {
              const id = (e.target as HTMLElement).closest<HTMLElement>("[data-sighting-id]")?.dataset.sightingId;
              const target = id ? items.find((s) => s.id === id) : undefined;
              if (target) setMenuItem(target);
              else e.preventDefault();
            }
          : undefined
      }
      className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-2"
    >
      {items.map((s) => {
        const on = selected.includes(s.id);
        return (
          <div key={s.id} data-sighting-id={s.id} className="group relative aspect-square overflow-hidden rounded-lg bg-hover">
            <button
              type="button"
              aria-pressed={on}
              aria-label={t(`pets.${s.species}`)}
              onClick={(e) => handleTileClick(s, e.shiftKey)}
              className="size-full"
            >
              <img
                src={petUrl(s.id)}
                alt=""
                loading="lazy"
                draggable={false}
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
              data-marquee-ignore
              aria-label={t("pets.view")}
              title={t("pets.view")}
              onClick={() => openPreview(s)}
              className="absolute bottom-1.5 right-1.5 flex size-6 items-center justify-center rounded-md bg-black/50 text-white opacity-0 transition focus-visible:opacity-100 group-hover:opacity-100"
            >
              <Maximize2 size={12} />
            </button>
          </div>
        );
      })}
    </div>
  );

  return (
    <>
      {renderMenu ? <ContextMenu items={menuContent}>{grid}</ContextMenu> : grid}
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
