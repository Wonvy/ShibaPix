import {
  ArrowLeft,
  Check,
  FolderHeart,
  FolderOpen,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  UserRound,
  Users,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { findAlbumByName, isDuplicateAlbumError } from "../lib/albums";
import { type Album, api, faceUrl, type MediaFilter, type Person, thumbUrl } from "../lib/api";
import { useT } from "../lib/i18n";
import { useActivityStore, useUi } from "../lib/store";
import { toast } from "./Toast";
import {
  Badge,
  Button,
  ContextItem,
  ContextMenu,
  ContextSeparator,
  cx,
  EmptyState,
  Field,
  IconButton,
  Modal,
  PageHeader,
  Segmented,
  TextInput,
} from "./ui";

const AUTO_NAME_RE = /^Person \d+$/;
const isAutoName = (name: string) => AUTO_NAME_RE.test(name.trim());

interface AlbumsViewProps {
  albums: Album[];
  persons: Person[];
  activeAlbumId: string | null;
  onSelectAlbum: (id: string | null) => void;
  onOpenPerson: (personId: string) => void;
  onRefresh: () => void;
  children?: React.ReactNode;
}

export function AlbumsView({
  albums,
  persons,
  activeAlbumId,
  onSelectAlbum,
  onOpenPerson,
  onRefresh,
  children,
}: AlbumsViewProps) {
  const t = useT();
  const moreFilters = useUi((s) => s.moreFilters);
  const setMoreFilters = useUi((s) => s.setMoreFilters);
  const foldedPersonIds = useUi((s) => s.foldedPersonIds);
  const shownPersonIds = useUi((s) => s.shownPersonIds);
  const [createOpen, setCreateOpen] = useState(false);
  const [createMode, setCreateMode] = useState<"manual" | "person">("manual");
  const [selectedPersonIds, setSelectedPersonIds] = useState<string[]>([]);
  const [personMatch, setPersonMatch] = useState<"all" | "any">("all");
  const [nameTouched, setNameTouched] = useState(false);
  const [showFoldedPicker, setShowFoldedPicker] = useState(false);
  const [editing, setEditing] = useState<Album | null>(null);
  const [deleting, setDeleting] = useState<Album | null>(null);
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [brokenCovers, setBrokenCovers] = useState<Record<string, true>>({});
  const [albumPersons, setAlbumPersons] = useState<Person[]>([]);
  const [showOtherAlbumPersons, setShowOtherAlbumPersons] = useState(false);
  const thumbEpoch = useActivityStore((s) => s.thumbEpoch);

  useEffect(() => {
    setBrokenCovers({});
  }, [thumbEpoch]);

  const activeAlbum = albums.find((a) => a.id === activeAlbumId);

  const foldedSet = useMemo(() => new Set(foldedPersonIds), [foldedPersonIds]);
  const shownSet = useMemo(() => new Set(shownPersonIds), [shownPersonIds]);
  const isFoldedPerson = (p: Person) => {
    if (foldedSet.has(p.id)) return true;
    if (shownSet.has(p.id)) return false;
    return isAutoName(p.name) && !p.group_id;
  };

  const personsById = useMemo(() => new Map(persons.map((p) => [p.id, p])), [persons]);

  const activeVisiblePersons = useMemo(
    () =>
      persons
        .filter((p) => !p.is_hidden)
        .sort((a, b) => {
          const af = Number(isFoldedPerson(a));
          const bf = Number(isFoldedPerson(b));
          if (af !== bf) return af - bf;
          return b.media_count - a.media_count;
        }),
    [persons, foldedSet, shownSet],
  );

  // Fetch people appearing inside the currently opened album so the user can filter the album by person.
  useEffect(() => {
    if (!activeAlbum) {
      setAlbumPersons([]);
      setShowOtherAlbumPersons(false);
      return;
    }
    let cancelled = false;
    void api
      .listAlbumPersons(activeAlbum.id)
      .then((list) => {
        if (!cancelled) setAlbumPersons(list);
      })
      .catch(() => {
        if (!cancelled) setAlbumPersons([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeAlbum?.id, activeAlbum?.item_count]);

  const linkedPersonsOf = (album: Album): Person[] => {
    const r = album.rules;
    if (!r) return [];
    const ids: string[] = [];
    if (r.person_id) ids.push(r.person_id);
    if (r.person_ids) {
      for (const pid of r.person_ids) {
        if (!ids.includes(pid)) ids.push(pid);
      }
    }
    return ids.map((id) => personsById.get(id)).filter((p): p is Person => Boolean(p));
  };

  const clearAlbumPersonFilter = () => {
    if (moreFilters.person_id || moreFilters.person_ids?.length) {
      setMoreFilters({ person_id: undefined, person_ids: undefined, person_match: undefined });
    }
  };

  const handleSelectAlbum = (id: string | null) => {
    clearAlbumPersonFilter();
    onSelectAlbum(id);
  };

  if (activeAlbum) {
    const activeSelectedPersonIds: string[] = moreFilters.person_ids?.length
      ? moreFilters.person_ids
      : moreFilters.person_id
        ? [moreFilters.person_id]
        : [];
    const lockedPersonId = activeAlbum.rules?.person_id ?? null;
    const filterableAlbumPersons = albumPersons.filter((p) => p.id !== lockedPersonId);
    const primaryAlbumPersons = filterableAlbumPersons.filter((p) => !isFoldedPerson(p));
    const otherAlbumPersons = filterableAlbumPersons.filter((p) => isFoldedPerson(p));
    const displayedAlbumPersons =
      primaryAlbumPersons.length === 0 || showOtherAlbumPersons
        ? [...primaryAlbumPersons, ...otherAlbumPersons]
        : primaryAlbumPersons;
    const linkedPersons = linkedPersonsOf(activeAlbum);

    const toggleAlbumPersonFilter = (pid: string, multi: boolean) => {
      const exists = activeSelectedPersonIds.includes(pid);
      let next: string[];
      if (multi) {
        next = exists ? activeSelectedPersonIds.filter((id) => id !== pid) : [...activeSelectedPersonIds, pid];
      } else {
        next = exists && activeSelectedPersonIds.length === 1 ? [] : [pid];
      }
      if (next.length === 0) {
        setMoreFilters({ person_id: undefined, person_ids: undefined, person_match: undefined });
      } else if (next.length === 1) {
        setMoreFilters({ person_id: next[0], person_ids: undefined, person_match: undefined });
      } else {
        setMoreFilters({ person_id: undefined, person_ids: next, person_match: "all" });
      }
    };

    const savePersonFilterAsSmartAlbum = async () => {
      const combinedIds = Array.from(
        new Set([...(lockedPersonId ? [lockedPersonId] : []), ...activeSelectedPersonIds]),
      );
      if (combinedIds.length === 0) return;
      const names = combinedIds
        .map((id) => personsById.get(id)?.name ?? albumPersons.find((p) => p.id === id)?.name)
        .filter((n): n is string => Boolean(n));
      const base = names.slice(0, 3).join(" & ");
      let candidate = base || t("smart.badge");
      if (findAlbumByName(albums, candidate)) {
        for (let i = 2; i < 100; i++) {
          if (!findAlbumByName(albums, `${candidate} (${i})`)) {
            candidate = `${candidate} (${i})`;
            break;
          }
        }
      }
      try {
        const baseRules = activeAlbum.rules ? { ...activeAlbum.rules } : {};
        delete baseRules.album_id;
        delete baseRules.person_id;
        delete baseRules.person_ids;
        delete baseRules.person_match;
        const rules: MediaFilter =
          combinedIds.length === 1
            ? { ...baseRules, person_id: combinedIds[0] }
            : { ...baseRules, person_ids: combinedIds, person_match: "all" };
        const created = await api.createAlbum(candidate, "", rules);
        onRefresh();
        toast(t("people.smartAlbumCreated", { name: created.name }), "normal", {
          label: t("people.openAlbumAction"),
          onClick: () => handleSelectAlbum(created.id),
        });
      } catch (err) {
        toast(isDuplicateAlbumError(err) ? t("albums.nameDuplicate") : String(err), "error");
      }
    };

    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center justify-between gap-2 px-6 pb-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <Button variant="ghost" size="sm" onClick={() => handleSelectAlbum(null)}>
              <ArrowLeft size={14} /> {t("albums.back")}
            </Button>
            <div className="h-4 w-px bg-line-strong" />
            <span className="text-[13.5px] font-semibold text-fg">{activeAlbum.name}</span>
            {activeAlbum.rules && (
              <Badge tone="accent">
                <Sparkles size={10.5} /> {t("smart.badge")}
              </Badge>
            )}
            {activeAlbum.description && (
              <span className="text-[12px] text-fg-3">· {activeAlbum.description}</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {linkedPersons.length === 1 && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onOpenPerson(linkedPersons[0]!.id)}
              >
                {linkedPersons[0]!.cover_face_id ? (
                  <img
                    src={faceUrl(linkedPersons[0]!.cover_face_id)}
                    alt=""
                    className="size-4 rounded-full object-cover"
                  />
                ) : (
                  <UserRound size={12.5} />
                )}
                {t("albums.viewPersonHome")}
              </Button>
            )}
            <span className="tabular text-[12px] text-fg-3">
              {t("albums.items", { n: activeAlbum.item_count })}
            </span>
          </div>
        </div>

        {/* Inline Person Quick-Filter Bar for this Album */}
        {filterableAlbumPersons.length > 0 && (
          <div className="flex items-center gap-2 overflow-x-auto px-6 pb-2.5">
            <span className="shrink-0 text-[11.5px] text-fg-3">{t("albums.filterByPerson")}</span>
            <button
              type="button"
              onClick={clearAlbumPersonFilter}
              className={cx(
                "shrink-0 rounded-full px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                activeSelectedPersonIds.length === 0
                  ? "bg-accent text-white"
                  : "bg-hover text-fg-2 hover:bg-active hover:text-fg",
              )}
            >
              {t("albums.allPeople")}
            </button>
            {displayedAlbumPersons.map((p) => {
              const active = activeSelectedPersonIds.includes(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  title={t("albums.personChipHint")}
                  onClick={(e) => toggleAlbumPersonFilter(p.id, e.ctrlKey || e.metaKey || e.shiftKey)}
                  className={cx(
                    "inline-flex shrink-0 items-center gap-1.5 rounded-full py-0.5 pl-1 pr-2.5 text-[11.5px] transition-colors",
                    active
                      ? "bg-accent-soft font-medium text-accent ring-1 ring-accent/55"
                      : "bg-hover text-fg-2 hover:bg-active hover:text-fg",
                  )}
                >
                  <span className="size-5 overflow-hidden rounded-full bg-panel">
                    {p.cover_face_id ? (
                      <img src={faceUrl(p.cover_face_id)} alt={p.name} className="size-full object-cover" />
                    ) : (
                      <span className="flex size-full items-center justify-center text-fg-4">
                        <Users size={10} />
                      </span>
                    )}
                  </span>
                  <span className="max-w-24 truncate">{p.name}</span>
                  <span className="tabular text-[10.5px] opacity-70">{p.media_count}</span>
                </button>
              );
            })}
            {primaryAlbumPersons.length > 0 && otherAlbumPersons.length > 0 && (
              <button
                type="button"
                onClick={() => setShowOtherAlbumPersons((v) => !v)}
                className="shrink-0 rounded-full border border-dashed border-line-strong px-2.5 py-1 text-[11px] text-fg-3 transition-colors hover:bg-hover hover:text-fg"
              >
                {showOtherAlbumPersons
                  ? t("albums.hideOtherPeople")
                  : t("albums.moreOtherPeople", { n: otherAlbumPersons.length })}
              </button>
            )}
            {activeSelectedPersonIds.length > 0 && (
              <div className="ml-auto flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void savePersonFilterAsSmartAlbum()}
                  className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2.5 py-1 text-[11.5px] font-medium text-accent transition-colors hover:bg-accent hover:text-white"
                >
                  <Sparkles size={11.5} /> {t("smart.save")}
                </button>
                <button
                  type="button"
                  title={t("empty.clearFilters")}
                  onClick={clearAlbumPersonFilter}
                  className="inline-flex size-6 items-center justify-center rounded-full text-fg-3 hover:bg-hover hover:text-fg"
                >
                  <X size={12} />
                </button>
              </div>
            )}
          </div>
        )}
        {children}
      </div>
    );
  }

  const duplicateAlbum = findAlbumByName(albums, name, editing?.id);
  const canSubmit =
    Boolean(name.trim()) &&
    !duplicateAlbum &&
    (Boolean(editing) || createMode === "manual" || selectedPersonIds.length > 0);

  const openCreate = () => {
    setName("");
    setDesc("");
    setCreateMode("manual");
    setSelectedPersonIds([]);
    setPersonMatch("all");
    setNameTouched(false);
    setShowFoldedPicker(false);
    setCreateOpen(true);
  };

  const toggleCreatePerson = (pid: string) => {
    setSelectedPersonIds((prev) => {
      const next = prev.includes(pid) ? prev.filter((id) => id !== pid) : [...prev, pid];
      if (!nameTouched) {
        const names = next
          .map((id) => personsById.get(id)?.name)
          .filter((n): n is string => Boolean(n));
        setName(names.slice(0, 3).join(" & ") + (names.length > 3 ? ` +${names.length - 3}` : ""));
      }
      return next;
    });
  };

  const submitCreate = async () => {
    if (!name.trim()) return;
    if (duplicateAlbum) {
      toast(t("albums.nameDuplicate"), "error");
      return;
    }
    try {
      let rules: MediaFilter | undefined;
      if (createMode === "person") {
        if (selectedPersonIds.length === 0) return;
        rules =
          selectedPersonIds.length === 1
            ? { person_id: selectedPersonIds[0] }
            : { person_ids: selectedPersonIds, person_match: personMatch };
      }
      const created = await api.createAlbum(name.trim(), desc.trim(), rules);
      setCreateOpen(false);
      setName("");
      setDesc("");
      setSelectedPersonIds([]);
      onRefresh();
      if (rules) {
        toast(t("people.smartAlbumCreated", { name: created.name }), "normal", {
          label: t("people.openAlbumAction"),
          onClick: () => handleSelectAlbum(created.id),
        });
      }
    } catch (err) {
      toast(isDuplicateAlbumError(err) ? t("albums.nameDuplicate") : String(err), "error");
    }
  };

  const submitEdit = async () => {
    if (!editing || !name.trim()) return;
    if (duplicateAlbum) {
      toast(t("albums.nameDuplicate"), "error");
      return;
    }
    try {
      await api.renameAlbum(editing.id, name.trim(), desc.trim());
      setEditing(null);
      onRefresh();
    } catch (err) {
      toast(isDuplicateAlbumError(err) ? t("albums.nameDuplicate") : String(err), "error");
    }
  };

  const submitDelete = async () => {
    if (!deleting) return;
    try {
      await api.deleteAlbum(deleting.id);
      setDeleting(null);
      onRefresh();
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const primaryPickerPersons = activeVisiblePersons.filter((p) => !isFoldedPerson(p));
  const foldedPickerPersons = activeVisiblePersons.filter((p) => isFoldedPerson(p));
  const pickerPersons =
    primaryPickerPersons.length === 0 || showFoldedPicker
      ? activeVisiblePersons
      : primaryPickerPersons;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-10 pt-2">
      {albums.length > 0 && (
        <PageHeader hint={t("app.slogan")}>
          <Button variant="primary" onClick={openCreate}>
            <Plus size={14} /> {t("albums.create")}
          </Button>
        </PageHeader>
      )}

      {albums.length === 0 ? (
        <EmptyState icon={<FolderHeart size={36} strokeWidth={1.25} />} hint={t("albums.empty")}>
          <Button variant="primary" onClick={openCreate}>
            <Plus size={14} /> {t("albums.create")}
          </Button>
        </EmptyState>
      ) : (
        <div className="grid grid-cols-2 gap-x-5 gap-y-7 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {albums.map((album) => {
            const linkedPersons = linkedPersonsOf(album);
            const isCoAlbum = Boolean(album.rules?.person_ids && album.rules.person_ids.length >= 2 && album.rules.person_match === "all");
            return (
              <ContextMenu
                key={album.id}
                items={
                  <>
                    <ContextItem onSelect={() => handleSelectAlbum(album.id)}>
                      <FolderOpen size={13.5} className="text-fg-3" />
                      {t("albums.ctx.open")}
                    </ContextItem>
                    {linkedPersons.length === 1 && (
                      <ContextItem onSelect={() => onOpenPerson(linkedPersons[0]!.id)}>
                        <UserRound size={13.5} className="text-accent" />
                        {t("albums.ctx.openPerson", { name: linkedPersons[0]!.name })}
                      </ContextItem>
                    )}
                    <ContextSeparator />
                    <ContextItem
                      onSelect={() => {
                        setEditing(album);
                        setName(album.name);
                        setDesc(album.description);
                      }}
                    >
                      <Pencil size={13.5} className="text-fg-3" />
                      {t("albums.rename")}
                    </ContextItem>
                    <ContextItem danger onSelect={() => setDeleting(album)}>
                      <Trash2 size={13.5} />
                      {t("albums.delete")}
                    </ContextItem>
                  </>
                }
              >
                <div
                  onClick={() => handleSelectAlbum(album.id)}
                  className="group cursor-pointer"
                >
                  <div className="relative aspect-[4/3] overflow-hidden rounded-xl bg-hover">
                    {album.cover_media_id && !brokenCovers[album.cover_media_id] ? (
                      <img
                        src={thumbUrl(album.cover_media_id, "md", thumbEpoch)}
                        alt=""
                        onError={() =>
                          album.cover_media_id &&
                          setBrokenCovers((prev) => ({ ...prev, [album.cover_media_id!]: true }))
                        }
                        className="size-full object-cover transition-opacity group-hover:opacity-90"
                      />
                    ) : (
                      <div className="flex size-full items-center justify-center text-fg-4">
                        <FolderHeart size={32} strokeWidth={1.4} />
                      </div>
                    )}
                    {/* Linked person mini-avatars badge on bottom-left */}
                    {linkedPersons.length > 0 && (
                      <button
                        type="button"
                        title={linkedPersons.map((p) => p.name).join(" · ")}
                        onClick={(e) => {
                          if (linkedPersons.length === 1) {
                            e.stopPropagation();
                            onOpenPerson(linkedPersons[0]!.id);
                          }
                        }}
                        className="absolute bottom-2 left-2 flex items-center gap-1 rounded-full bg-black/60 py-0.5 pl-1 pr-2 text-[10.5px] font-medium text-white backdrop-blur-sm transition hover:bg-black/80"
                      >
                        <span className="flex items-center -space-x-1.5">
                          {linkedPersons.slice(0, 3).map((p) => (
                            <span
                              key={p.id}
                              className="size-4.5 overflow-hidden rounded-full border border-white/60 bg-hover"
                            >
                              {p.cover_face_id ? (
                                <img src={faceUrl(p.cover_face_id)} alt={p.name} className="size-full object-cover" />
                              ) : (
                                <span className="flex size-full items-center justify-center">
                                  <Users size={9} />
                                </span>
                              )}
                            </span>
                          ))}
                        </span>
                        <span className="max-w-20 truncate">
                          {isCoAlbum
                            ? t("albums.coBadge")
                            : linkedPersons.length === 1
                              ? linkedPersons[0]!.name
                              : t("albums.peopleCountBadge", { n: linkedPersons.length })}
                        </span>
                      </button>
                    )}
                    <div className="absolute right-2 top-2 flex gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                      <IconButton
                        label={t("albums.rename")}
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditing(album);
                          setName(album.name);
                          setDesc(album.description);
                        }}
                        className="bg-black/55 text-white hover:bg-black/80 hover:text-white"
                      >
                        <Pencil size={13} />
                      </IconButton>
                      <IconButton
                        label={t("albums.delete")}
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleting(album);
                        }}
                        className="bg-black/55 text-white hover:bg-black/80 hover:text-white"
                      >
                        <Trash2 size={13} />
                      </IconButton>
                    </div>
                  </div>
                  <div className="px-0.5 pt-2.5">
                    <div className="flex items-center gap-1.5 text-[13px] font-medium text-fg">
                      <span className="truncate">{album.name}</span>
                      {album.rules && (
                        <span title={t("smart.hint")} className="shrink-0 text-fg-3">
                          <Sparkles size={12} aria-label={t("smart.badge")} />
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex items-center justify-between text-[12px] text-fg-3">
                      <span className="truncate">{album.description || " "}</span>
                      <span className="tabular shrink-0">{t("albums.items", { n: album.item_count })}</span>
                    </div>
                  </div>
                </div>
              </ContextMenu>
            );
          })}
        </div>
      )}

      {/* Create / Edit Modal */}
      <Modal
        open={createOpen || Boolean(editing)}
        onClose={() => {
          setCreateOpen(false);
          setEditing(null);
        }}
        title={editing ? t("albums.rename") : t("albums.create")}
        width="max-w-md"
        footer={
          <>
            <Button
              variant="ghost"
              onClick={() => {
                setCreateOpen(false);
                setEditing(null);
              }}
            >
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              disabled={!canSubmit}
              onClick={() => void (editing ? submitEdit() : submitCreate())}
            >
              {editing ? t("common.save") : t("common.create")}
            </Button>
          </>
        }
      >
        <div className="space-y-3.5">
          {!editing && activeVisiblePersons.length > 0 && (
            <Segmented<"manual" | "person">
              value={createMode}
              onChange={setCreateMode}
              options={[
                { value: "manual", label: t("albums.modeManual") },
                { value: "person", label: t("albums.modePerson") },
              ]}
            />
          )}

          {!editing && createMode === "person" && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-medium text-fg-2">{t("albums.pickPeople")}</span>
                {primaryPickerPersons.length > 0 && foldedPickerPersons.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowFoldedPicker((v) => !v)}
                    className="text-[11.5px] text-fg-3 hover:text-fg"
                  >
                    {showFoldedPicker
                      ? t("albums.hideOtherPeople")
                      : t("albums.moreOtherPeople", { n: foldedPickerPersons.length })}
                  </button>
                )}
              </div>
              <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto rounded-lg border border-line bg-panel/40 p-2">
                {pickerPersons.map((p) => {
                  const picked = selectedPersonIds.includes(p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => toggleCreatePerson(p.id)}
                      className={cx(
                        "inline-flex items-center gap-1.5 rounded-full py-0.5 pl-1 pr-2.5 text-[12px] transition-colors",
                        picked
                          ? "bg-accent text-white"
                          : "bg-hover text-fg-2 hover:bg-active hover:text-fg",
                      )}
                    >
                      <span className="relative size-5 overflow-hidden rounded-full bg-panel">
                        {p.cover_face_id ? (
                          <img src={faceUrl(p.cover_face_id)} alt={p.name} className="size-full object-cover" />
                        ) : (
                          <span className="flex size-full items-center justify-center text-fg-4">
                            <Users size={10} />
                          </span>
                        )}
                      </span>
                      <span className="max-w-24 truncate">{p.name}</span>
                      {picked && <Check size={11} />}
                    </button>
                  );
                })}
              </div>
              {selectedPersonIds.length >= 2 && (
                <Field label={t("people.smartAlbumMatchLabel")}>
                  <Segmented<"all" | "any">
                    value={personMatch}
                    onChange={setPersonMatch}
                    options={[
                      { value: "all", label: t("people.matchAll") },
                      { value: "any", label: t("people.matchAny") },
                    ]}
                  />
                </Field>
              )}
              <p className="text-[11.5px] text-fg-3">{t("smart.hint")}</p>
            </div>
          )}

          <Field label={t("albums.name")}>
            <TextInput
              autoFocus
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setNameTouched(true);
              }}
              onKeyDown={(e) => e.key === "Enter" && canSubmit && void (editing ? submitEdit() : submitCreate())}
            />
            {duplicateAlbum && (
              <p className="mt-1 text-[12px] text-danger">{t("albums.nameDuplicate")}</p>
            )}
          </Field>
          <Field label={t("albums.description")}>
            <TextInput value={desc} onChange={(e) => setDesc(e.target.value)} />
          </Field>
        </div>
      </Modal>

      {/* Delete Confirm Modal */}
      <Modal
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title={t("albums.delete")}
        width="max-w-sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              {t("common.cancel")}
            </Button>
            <Button variant="danger" onClick={() => void submitDelete()}>
              {t("common.delete")}
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-fg-2">{t("albums.deleteConfirm")}</p>
      </Modal>
    </div>
  );
}
