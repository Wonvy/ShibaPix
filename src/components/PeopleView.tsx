import {
  ArrowLeft,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Download,
  EyeOff,
  FolderInput,
  FolderPlus,
  GitMerge,
  Pencil,
  RefreshCw,
  RotateCcw,
  ScanFace,
  Square,
  Trash2,
  Upload,
  Users,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  type FaceClusterMode,
  type FaceModelPresetId,
  type FaceModelStatus,
  faceUrl,
  type Person,
  type PersonGroup,
} from "../lib/api";
import { useT } from "../lib/i18n";
import { formatSize, pickFile } from "../lib/platform";
import { useActivityStore } from "../lib/store";
import { MarqueeOverlay, useMarqueeSelect } from "./MarqueeOverlay";
import { toast } from "./Toast";
import {
  Badge,
  Button,
  cx,
  EmptyState,
  IconButton,
  Modal,
  PageHeader,
  Segmented,
  Select,
  TextInput,
} from "./ui";

const AUTO_NAME_RE = /^Person \d+$/;
const isAutoName = (name: string) => AUTO_NAME_RE.test(name.trim());
const UNGROUPED_DROP = "__ungrouped__";

interface PeopleViewProps {
  persons: Person[];
  groups: PersonGroup[];
  activePersonId: string | null;
  modelStatus: FaceModelStatus | null;
  onSelectPerson: (id: string | null) => void;
  onRefresh: () => void;
  children?: React.ReactNode;
}

interface DragState {
  sourceId: string;
  startX: number;
  startY: number;
  x: number;
  y: number;
  active: boolean;
  hoverPersonId: string | null;
  hoverGroupId: string | null;
}

export function PeopleView({
  persons,
  groups,
  activePersonId,
  modelStatus,
  onSelectPerson,
  onRefresh,
  children,
}: PeopleViewProps) {
  const t = useT();
  const faceScan = useActivityStore((s) => s.faceScan);
  const modelDownload = useActivityStore((s) => s.modelDownload);
  const [tab, setTab] = useState<"active" | "excluded">("active");
  const [selectMode, setSelectMode] = useState(false);
  const [downloadingPreset, setDownloadingPreset] = useState<FaceModelPresetId | null>(null);
  const [stopping, setStopping] = useState(false);
  const [modelsExpanded, setModelsExpanded] = useState(false);
  const [rescanConfirmOpen, setRescanConfirmOpen] = useState(false);
  const [switchedPresetName, setSwitchedPresetName] = useState<string | null>(null);
  const [reclustering, setReclustering] = useState(false);
  const [clusterMode, setClusterMode] = useState<FaceClusterMode>("balanced");
  const [renaming, setRenaming] = useState<Person | null>(null);
  const [nameInput, setNameInput] = useState("");
  const [selectedPersonIds, setSelectedPersonIds] = useState<string[]>([]);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeCandidateIds, setMergeCandidateIds] = useState<string[]>([]);
  const [mergeTargetId, setMergeTargetId] = useState("");

  // Collapsible groups state (optimistic local copy synced with SQLite)
  const [collapsedMap, setCollapsedMap] = useState<Record<string, boolean>>({});
  const [ungroupedCollapsed, setUngroupedCollapsed] = useState(false);
  const [groupModal, setGroupModal] = useState<{ mode: "create" } | { mode: "rename"; group: PersonGroup } | null>(null);
  const [groupNameInput, setGroupNameInput] = useState("");
  const [deletingGroup, setDeletingGroup] = useState<PersonGroup | null>(null);
  const [moveGroupIds, setMoveGroupIds] = useState<string[] | null>(null);
  const [moveGroupTarget, setMoveGroupTarget] = useState<string>("");
  const [moveNewGroupName, setMoveNewGroupName] = useState("");

  // Pointer drag state (works reliably in Tauri WebView2 alongside dragDropEnabled: true)
  const dragRef = useRef<DragState | null>(null);
  const [dragUi, setDragUi] = useState<DragState | null>(null);
  const suppressClickRef = useRef(false);

  const peopleScrollRef = useRef<HTMLDivElement>(null);
  const selectedPersonRef = useRef(selectedPersonIds);
  selectedPersonRef.current = selectedPersonIds;

  const { marquee: peopleMarquee, onPointerDown: onPeopleMarqueeDown } = useMarqueeSelect({
    scrollRef: peopleScrollRef,
    itemAttr: "data-person-id",
    getSelected: () => selectedPersonRef.current,
    onChangeSelection: setSelectedPersonIds,
    shouldStart: (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return false;
      if (target.closest("[data-marquee-ignore], button, a, [role=radiogroup]")) return false;
      const onPerson = Boolean(target.closest("[data-person-id]"));
      if (!onPerson) return true;
      return selectMode || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey;
    },
  });

  useEffect(() => {
    if (!faceScan.active) setStopping(false);
  }, [faceScan.active]);

  useEffect(() => {
    void api
      .getSettings()
      .then((s) => {
        const m = s.face_cluster_mode;
        if (m === "loose" || m === "balanced" || m === "strict") setClusterMode(m);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    setCollapsedMap((prev) => {
      const next: Record<string, boolean> = {};
      for (const g of groups) {
        next[g.id] = prev[g.id] ?? g.collapsed;
      }
      return next;
    });
  }, [groups]);

  const activePersons = useMemo(() => persons.filter((p) => !p.is_hidden), [persons]);
  const excludedPersons = useMemo(() => persons.filter((p) => p.is_hidden), [persons]);
  const shownPersons = tab === "active" ? activePersons : excludedPersons;

  // Prune stale selections if persons list updates
  useEffect(() => {
    const valid = new Set(shownPersons.map((p) => p.id));
    setSelectedPersonIds((prev) => {
      const next = prev.filter((id) => valid.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [shownPersons]);

  const groupMembersMap = useMemo(() => {
    const map = new Map<string, Person[]>();
    for (const g of groups) map.set(g.id, []);
    const ungrouped: Person[] = [];
    for (const p of activePersons) {
      if (p.group_id && map.has(p.group_id)) {
        map.get(p.group_id)!.push(p);
      } else {
        ungrouped.push(p);
      }
    }
    return { map, ungrouped };
  }, [activePersons, groups]);

  const activePerson = persons.find((p) => p.id === activePersonId);

  const pickBestMergeTarget = (ids: string[]) => {
    const list = ids
      .map((id) => persons.find((p) => p.id === id))
      .filter((p): p is Person => Boolean(p));
    list.sort((a, b) => {
      const aNamed = Number(!isAutoName(a.name));
      const bNamed = Number(!isAutoName(b.name));
      if (aNamed !== bNamed) return bNamed - aNamed;
      return b.media_count - a.media_count;
    });
    return list[0]?.id ?? ids[0] ?? "";
  };

  const openMergeDialog = (ids: string[], preferredTarget?: string) => {
    if (ids.length < 2) return;
    setMergeCandidateIds(ids);
    setMergeTargetId(preferredTarget ?? pickBestMergeTarget(ids));
    setMergeOpen(true);
  };

  const handleToggleCollapse = (group: PersonGroup) => {
    const next = !(collapsedMap[group.id] ?? group.collapsed);
    setCollapsedMap((prev) => ({ ...prev, [group.id]: next }));
    void api.setPersonGroupCollapsed(group.id, next).catch((err) => toast(String(err), "error"));
  };

  const handleSetHidden = async (ids: string[], hidden: boolean) => {
    if (ids.length === 0) return;
    try {
      await api.setPersonsHidden(ids, hidden);
      setSelectedPersonIds((prev) => prev.filter((id) => !ids.includes(id)));
      onRefresh();
      toast(t("common.done"));
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const handleDirectDropMerge = async (sourceId: string, targetId: string) => {
    const src = persons.find((p) => p.id === sourceId);
    const tgt = persons.find((p) => p.id === targetId);
    if (!src || !tgt || src.id === tgt.id) return;

    // If dragging multiple selected people onto a target outside selection, open merge modal
    if (selectedPersonIds.length >= 2 && selectedPersonIds.includes(sourceId) && !selectedPersonIds.includes(targetId)) {
      openMergeDialog([...selectedPersonIds, targetId], targetId);
      return;
    }

    // If both have custom names, confirm which name to keep so accidental drags never lose a name
    if (!isAutoName(src.name) && !isAutoName(tgt.name)) {
      openMergeDialog([src.id, tgt.id], tgt.id);
      return;
    }

    // Keep the custom-named person if only one is named; otherwise merge into drop target
    const keep = !isAutoName(src.name) && isAutoName(tgt.name) ? src : tgt;
    const drop = keep.id === src.id ? tgt : src;
    try {
      await api.mergePersons(keep.id, [drop.id]);
      setSelectedPersonIds((prev) => prev.filter((id) => id !== drop.id));
      onRefresh();
      toast(t("people.mergedInto", { from: drop.name, to: keep.name }));
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const handleDropIntoGroup = async (sourceId: string, groupDropId: string) => {
    const ids =
      selectedPersonIds.length > 1 && selectedPersonIds.includes(sourceId)
        ? selectedPersonIds
        : [sourceId];
    const targetGroupId = groupDropId === UNGROUPED_DROP ? null : groupDropId;
    try {
      await api.setPersonsGroup(ids, targetGroupId);
      onRefresh();
      toast(t("common.done"));
    } catch (err) {
      toast(String(err), "error");
    }
  };

  // Detail View (works for both active & excluded persons)
  if (activePerson) {
    const currentGroup = groups.find((g) => g.id === activePerson.group_id);
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center justify-between gap-2 px-6 pb-2">
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="sm" onClick={() => onSelectPerson(null)}>
              <ArrowLeft size={14} /> {t("people.back")}
            </Button>
            <div className="h-4 w-px bg-line-strong" />
            {activePerson.cover_face_id && (
              <img
                src={faceUrl(activePerson.cover_face_id)}
                alt={activePerson.name}
                className="size-7 rounded-full object-cover"
              />
            )}
            <span className="text-[13.5px] font-semibold text-fg">{activePerson.name}</span>
            {currentGroup && <Badge tone="neutral">{currentGroup.name}</Badge>}
            {activePerson.is_hidden && <Badge tone="warning">{t("people.tabExcluded")}</Badge>}
            <IconButton
              label={t("people.rename")}
              onClick={() => {
                setRenaming(activePerson);
                setNameInput(activePerson.name);
              }}
            >
              <Pencil size={13} />
            </IconButton>
          </div>
          <div className="flex items-center gap-2">
            {!activePerson.is_hidden && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setMoveGroupIds([activePerson.id]);
                  setMoveGroupTarget(activePerson.group_id ?? "");
                  setMoveNewGroupName("");
                }}
              >
                <FolderInput size={13} /> {t("people.moveToGroup")}
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={async () => {
                await handleSetHidden([activePerson.id], !activePerson.is_hidden);
                onSelectPerson(null);
              }}
            >
              {activePerson.is_hidden ? <RotateCcw size={13} /> : <EyeOff size={13} />}
              {t(activePerson.is_hidden ? "people.restore" : "people.exclude")}
            </Button>
            <span className="tabular text-[12px] text-fg-3">
              {t("people.photosCount", { n: activePerson.media_count })}
            </span>
          </div>
        </div>
        {children}

        <Modal
          open={Boolean(renaming)}
          onClose={() => setRenaming(null)}
          title={t("people.rename")}
          width="max-w-sm"
          footer={
            <>
              <Button variant="ghost" onClick={() => setRenaming(null)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="primary"
                onClick={async () => {
                  if (!renaming || !nameInput.trim()) return;
                  await api.renamePerson(renaming.id, nameInput.trim());
                  setRenaming(null);
                  onRefresh();
                }}
              >
                {t("common.save")}
              </Button>
            </>
          }
        >
          <TextInput
            autoFocus
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            onKeyDown={async (e) => {
              if (e.key === "Enter" && renaming && nameInput.trim()) {
                await api.renamePerson(renaming.id, nameInput.trim());
                setRenaming(null);
                onRefresh();
              }
            }}
          />
        </Modal>

        <Modal
          open={Boolean(moveGroupIds)}
          onClose={() => setMoveGroupIds(null)}
          title={t("people.moveToGroup")}
          width="max-w-sm"
          footer={
            <>
              <Button variant="ghost" onClick={() => setMoveGroupIds(null)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="primary"
                onClick={async () => {
                  if (!moveGroupIds) return;
                  try {
                    let targetId: string | null = moveGroupTarget || null;
                    if (moveNewGroupName.trim()) {
                      const created = await api.createPersonGroup(moveNewGroupName.trim());
                      targetId = created.id;
                    }
                    await api.setPersonsGroup(moveGroupIds, targetId);
                    setMoveGroupIds(null);
                    onRefresh();
                    toast(t("common.done"));
                  } catch (err) {
                    toast(String(err), "error");
                  }
                }}
              >
                {t("common.save")}
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            <Select value={moveGroupTarget} onChange={(e) => setMoveGroupTarget(e.target.value)}>
              <option value="">{t("people.noGroup")}</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </Select>
            <TextInput
              value={moveNewGroupName}
              onChange={(e) => setMoveNewGroupName(e.target.value)}
              placeholder={t("people.newGroup") + "…"}
            />
          </div>
        </Modal>
      </div>
    );
  }

  const presetName = (id: FaceModelPresetId) => {
    if (id === "buffalo_l") return t("people.preset.buffalo_l.name");
    if (id === "antelopev2") return t("people.preset.antelopev2.name");
    return t("people.preset.buffalo_s.name");
  };

  const presetDesc = (id: FaceModelPresetId) => {
    if (id === "buffalo_l") return t("people.preset.buffalo_l.desc");
    if (id === "antelopev2") return t("people.preset.antelopev2.desc");
    return t("people.preset.buffalo_s.desc");
  };

  const handleSelectOrDownloadPreset = async (presetId: FaceModelPresetId, alreadyReady: boolean) => {
    const prevPreset = modelStatus?.active_preset ?? "buffalo_s";
    setDownloadingPreset(presetId);
    try {
      if (alreadyReady) {
        await api.selectFacePreset(presetId);
      } else {
        await api.downloadFaceModels(presetId);
      }
      onRefresh();
      if (presetId !== prevPreset && persons.length > 0) {
        setSwitchedPresetName(presetName(presetId));
        setRescanConfirmOpen(true);
      } else {
        toast(t("people.modelsReady"));
      }
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setDownloadingPreset(null);
      useActivityStore.setState({ modelDownload: { active: false, model: "", percent: 0 } });
    }
  };

  const handleDownloadModels = async () => {
    const active = modelStatus?.active_preset ?? "buffalo_s";
    await handleSelectOrDownloadPreset(active, false);
  };

  const handleClusterModeChange = async (mode: FaceClusterMode) => {
    setClusterMode(mode);
    setReclustering(true);
    try {
      const res = await api.reclusterFaces({ mode });
      onRefresh();
      toast(t("people.reclusterResult", { assigned: res.assigned, merged: res.merged }));
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setReclustering(false);
    }
  };

  const handleImportModel = async (kind: "detector" | "embedder") => {
    const file = await pickFile([{ name: "ONNX Model", extensions: ["onnx"] }]);
    if (!file) return;
    try {
      await api.importFaceModel(kind, file);
      toast(t("people.modelsReady"));
      onRefresh();
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const handleScan = async (rescanAll = false) => {
    setStopping(false);
    try {
      await api.scanFaces(rescanAll);
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const handleStopScan = async () => {
    setStopping(true);
    try {
      await api.stopFaceScan();
    } catch (err) {
      setStopping(false);
      toast(String(err), "error");
    }
  };

  const handleRecluster = async () => {
    setReclustering(true);
    try {
      const res = await api.reclusterFaces({ mode: clusterMode });
      onRefresh();
      toast(t("people.reclusterResult", { assigned: res.assigned, merged: res.merged }));
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setReclustering(false);
    }
  };

  const toggleSelectPerson = (id: string) => {
    setSelectedPersonIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const confirmMerge = async () => {
    if (!mergeTargetId || mergeCandidateIds.length < 2) return;
    try {
      await api.mergePersons(
        mergeTargetId,
        mergeCandidateIds.filter((id) => id !== mergeTargetId),
      );
      setSelectedPersonIds((prev) => prev.filter((id) => !mergeCandidateIds.includes(id)));
      setMergeOpen(false);
      setMergeCandidateIds([]);
      onRefresh();
      toast(t("common.done"));
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const inBatchBar = selectMode || selectedPersonIds.length > 0;
  const draggingPerson = dragUi?.active ? persons.find((p) => p.id === dragUi.sourceId) : null;

  const renderPersonCard = (person: Person) => {
    const selected = selectedPersonIds.includes(person.id);
    const isDragging = dragUi?.active && dragUi.sourceId === person.id;
    const isDropTarget = dragUi?.active && dragUi.hoverPersonId === person.id && dragUi.sourceId !== person.id;
    return (
      <div
        key={person.id}
        data-person-id={person.id}
        onClick={() => {
          if (suppressClickRef.current) {
            suppressClickRef.current = false;
            return;
          }
          if (inBatchBar) {
            toggleSelectPerson(person.id);
          } else {
            onSelectPerson(person.id);
          }
        }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          if ((e.target as HTMLElement).closest("button")) return;
          if (selectMode || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
          dragRef.current = {
            sourceId: person.id,
            startX: e.clientX,
            startY: e.clientY,
            x: e.clientX,
            y: e.clientY,
            active: false,
            hoverPersonId: null,
            hoverGroupId: null,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = dragRef.current;
          if (!d || d.sourceId !== person.id) return;
          const moved = Math.hypot(e.clientX - d.startX, e.clientY - d.startY);
          if (!d.active && moved < 8) return;
          d.active = true;
          d.x = e.clientX;
          d.y = e.clientY;
          const under = document.elementFromPoint(e.clientX, e.clientY);
          const targetCard = under?.closest<HTMLElement>("[data-person-id]");
          const targetPersonId = targetCard?.dataset.personId ?? null;
          const targetGroupEl = under?.closest<HTMLElement>("[data-group-drop]");
          const targetGroupId = targetGroupEl?.dataset.groupDrop ?? null;
          d.hoverPersonId = targetPersonId && targetPersonId !== person.id ? targetPersonId : null;
          d.hoverGroupId = !d.hoverPersonId && tab === "active" ? targetGroupId : null;
          setDragUi({ ...d });
        }}
        onPointerUp={() => {
          const d = dragRef.current;
          dragRef.current = null;
          setDragUi(null);
          if (!d?.active) return;
          suppressClickRef.current = true;
          setTimeout(() => {
            suppressClickRef.current = false;
          }, 0);
          if (d.hoverPersonId) {
            void handleDirectDropMerge(d.sourceId, d.hoverPersonId);
          } else if (d.hoverGroupId) {
            void handleDropIntoGroup(d.sourceId, d.hoverGroupId);
          }
        }}
        onPointerCancel={() => {
          dragRef.current = null;
          setDragUi(null);
        }}
        className={cx(
          "group relative flex cursor-pointer touch-none select-none flex-col items-center rounded-xl p-4 text-center transition",
          selected ? "bg-accent-soft ring-1 ring-accent/50" : "hover:bg-hover",
          isDragging && "scale-95 opacity-40",
          isDropTarget && "scale-[1.03] bg-accent-soft ring-2 ring-accent shadow-md",
        )}
      >
        {/* Multi-select checkbox */}
        <button
          type="button"
          aria-label={t("people.selectMode")}
          onClick={(e) => {
            e.stopPropagation();
            toggleSelectPerson(person.id);
          }}
          className={cx(
            "absolute left-2.5 top-2.5 flex size-5 items-center justify-center rounded-full border transition",
            selected
              ? "border-accent bg-accent text-white"
              : inBatchBar
                ? "border-line-strong bg-bg text-transparent opacity-100"
                : "border-line-strong bg-bg text-transparent opacity-0 group-hover:opacity-100",
          )}
        >
          <Check size={11} strokeWidth={3} />
        </button>

        {/* Top-right hover actions: Rename & Exclude/Restore */}
        <div className="absolute right-2 top-2 flex items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
          <button
            type="button"
            title={t("people.rename")}
            onClick={(e) => {
              e.stopPropagation();
              setRenaming(person);
              setNameInput(person.name);
            }}
            className="flex size-6 items-center justify-center rounded-md text-fg-3 hover:bg-active hover:text-fg"
          >
            <Pencil size={12.5} />
          </button>
          <button
            type="button"
            title={t(person.is_hidden ? "people.restore" : "people.exclude")}
            onClick={(e) => {
              e.stopPropagation();
              void handleSetHidden([person.id], !person.is_hidden);
            }}
            className="flex size-6 items-center justify-center rounded-md text-fg-3 hover:bg-active hover:text-fg"
          >
            {person.is_hidden ? <RotateCcw size={12.5} /> : <EyeOff size={12.5} />}
          </button>
        </div>

        {/* Circular Avatar */}
        <div className="relative size-24 overflow-hidden rounded-full bg-hover">
          {person.cover_face_id ? (
            <img
              src={faceUrl(person.cover_face_id)}
              alt={person.name}
              draggable={false}
              className="size-full object-cover"
            />
          ) : (
            <div className="flex size-full items-center justify-center text-fg-4">
              <Users size={28} />
            </div>
          )}
        </div>

        <div className="mt-3 w-full truncate text-[13px] font-medium text-fg">
          {person.name}
        </div>
        <div className="tabular mt-0.5 text-[12px] text-fg-3">
          {t("people.photosCount", { n: person.media_count })}
        </div>

        {/* Drop-to-merge hint badge */}
        {isDropTarget && (
          <div className="pointer-events-none absolute inset-x-1.5 bottom-2 rounded-md bg-accent-strong px-2 py-0.5 text-[11px] font-medium text-white shadow">
            {t("people.dropMerge", { name: person.name })}
          </div>
        )}
      </div>
    );
  };

  const renderGrid = (list: Person[]) => (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
      {list.map(renderPersonCard)}
    </div>
  );

  return (
    <div
      ref={peopleScrollRef}
      onPointerDown={onPeopleMarqueeDown}
      className="relative min-h-0 flex-1 overflow-y-auto px-6 pb-10 pt-2"
    >
      <MarqueeOverlay box={peopleMarquee} />
      {/* Header */}
      <PageHeader hint={t("people.subtitle")}>
        {tab === "active" && (
          <Button
            variant="secondary"
            onClick={() => {
              setGroupNameInput("");
              setGroupModal({ mode: "create" });
            }}
          >
            <FolderPlus size={14} /> {t("people.newGroup")}
          </Button>
        )}
        <Button
          variant={inBatchBar ? "primary" : "secondary"}
          onClick={() => {
            if (inBatchBar) {
              setSelectMode(false);
              setSelectedPersonIds([]);
            } else {
              setSelectMode(true);
            }
          }}
        >
          <CheckSquare size={14} /> {t(inBatchBar ? "people.exitSelect" : "people.selectMode")}
        </Button>
        <Button
          variant="secondary"
          onClick={() => void handleRecluster()}
          disabled={reclustering}
          busy={reclustering}
        >
          <RefreshCw size={14} /> {t("people.recluster")}
        </Button>
        <Button
          variant="secondary"
          disabled={!modelStatus?.ready}
          onClick={() => {
            setSwitchedPresetName(null);
            setRescanConfirmOpen(true);
          }}
        >
          <RotateCcw size={14} /> {t("people.rescanAll")}
        </Button>
        {faceScan.active ? (
          <Button
            variant="danger"
            disabled={stopping}
            busy={stopping}
            onClick={() => void handleStopScan()}
          >
            <Square size={13} /> {t(stopping ? "people.stopping" : "people.stopScan")}
          </Button>
        ) : (
          <Button
            variant="primary"
            disabled={!modelStatus?.ready}
            onClick={() => void handleScan(false)}
          >
            <ScanFace size={14} /> {t("people.scanNow")}
          </Button>
        )}
      </PageHeader>

      {/* Offline ONNX Model Banner: collapses into a slim status bar once models are installed */}
      {(() => {
        const modelsFullyReady = Boolean(modelStatus?.landmarks_ready && modelStatus?.embedder_ready);
        const showFullModels = !modelsFullyReady || modelsExpanded || modelDownload.active;
        return (
          <div className={cx("mb-5 rounded-xl bg-panel", showFullModels ? "p-4" : "px-3.5 py-2.5")}>
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13px] font-medium text-fg">
                    {modelsFullyReady
                      ? presetName(modelStatus?.active_preset ?? "buffalo_s")
                      : modelStatus?.ready
                        ? t("people.modelsReady")
                        : t("people.modelsMissing")}
                  </span>
                  <Badge tone={modelStatus?.landmarks_ready ? "success" : "warning"}>
                    {modelStatus?.detector_ready
                      ? `${modelStatus.detector_label ?? "SCRFD 5-pt"} ${formatSize(modelStatus.detector_bytes)}`
                      : `${modelStatus?.detector_label ?? "SCRFD"} —`}
                  </Badge>
                  <Badge tone={modelStatus?.embedder_ready ? "success" : "warning"}>
                    {modelStatus?.embedder_label ?? "MobileFaceNet"}{" "}
                    {modelStatus?.embedder_ready ? formatSize(modelStatus.embedder_bytes) : "—"}
                  </Badge>
                </div>
                {showFullModels && (
                  <p className="text-[12px] text-fg-3">
                    {modelStatus?.detector_ready && !modelStatus?.landmarks_ready
                      ? t("people.modelsLegacyHint")
                      : t("people.presetHint")}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {!modelsFullyReady && (
                  <Button
                    variant="primary"
                    busy={downloadingPreset !== null || modelDownload.active}
                    onClick={() => void handleDownloadModels()}
                  >
                    <Download size={14} />
                    {modelDownload.active
                      ? t("people.downloading", { model: modelDownload.model, percent: modelDownload.percent })
                      : modelStatus?.detector_ready && !modelStatus?.landmarks_ready
                        ? t("people.upgradeModels")
                        : t("people.downloadModels")}
                  </Button>
                )}
                {showFullModels && (
                  <>
                    <Button variant="secondary" size="sm" onClick={() => void handleImportModel("detector")}>
                      <Upload size={13} /> {t("people.importDetector")}
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => void handleImportModel("embedder")}>
                      <Upload size={13} /> {t("people.importEmbedder")}
                    </Button>
                  </>
                )}
                {modelsFullyReady && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setModelsExpanded((v) => !v)}
                  >
                    {showFullModels ? t("people.hideModels") : t("people.manageModels")}
                  </Button>
                )}
              </div>
            </div>

            {/* 3-Tier Offline Model Preset Selector */}
            {showFullModels && modelStatus?.presets && modelStatus.presets.length > 0 && (
              <div className="mt-3.5 grid grid-cols-1 gap-2 sm:grid-cols-3">
                {modelStatus.presets.map((preset) => {
                  const isActive = (modelStatus.active_preset ?? "buffalo_s") === preset.id;
                  const isBusy = downloadingPreset === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      disabled={downloadingPreset !== null || (isActive && preset.ready)}
                      onClick={() => void handleSelectOrDownloadPreset(preset.id, preset.ready)}
                      className={cx(
                        "flex flex-col items-start gap-1 rounded-lg border px-3 py-2 text-left transition",
                        isActive
                          ? "border-accent/60 bg-accent-soft/50"
                          : "border-line bg-surface/60 hover:border-line-strong hover:bg-hover",
                        downloadingPreset !== null && !isBusy && "opacity-60",
                      )}
                    >
                      <div className="flex w-full items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[12.5px] font-semibold text-fg">
                            {presetName(preset.id)}
                          </span>
                          {preset.id === "buffalo_l" && (
                            <Badge tone="accent">{t("people.presetRecommended")}</Badge>
                          )}
                        </div>
                        <span
                          className={cx(
                            "tabular text-[11px] font-medium",
                            isActive && preset.ready
                              ? "text-accent"
                              : preset.ready
                                ? "text-success"
                                : "text-fg-3",
                          )}
                        >
                          {isBusy && modelDownload.active
                            ? `${modelDownload.percent}%`
                            : isBusy
                              ? "…"
                              : isActive && preset.ready
                                ? t("people.presetActive")
                                : preset.ready
                                  ? t("people.presetInstalled")
                                  : t("people.presetDownload", { mb: preset.approx_mb })}
                        </span>
                      </div>
                      <span className="line-clamp-1 text-[11px] text-fg-3">
                        {presetDesc(preset.id)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {modelDownload.active && (
              <div className="mt-3 space-y-1">
                <div className="flex justify-between text-[11.5px] text-fg-2">
                  <span>
                    {t("people.downloading", { model: modelDownload.model, percent: modelDownload.percent })}
                  </span>
                  <span className="tabular">{modelDownload.percent}%</span>
                </div>
                <div className="h-1 overflow-hidden rounded-full bg-active">
                  <div
                    className="h-full bg-accent transition-all"
                    style={{ width: `${Math.min(100, modelDownload.percent)}%` }}
                  />
                </div>
              </div>
            )}

            {faceScan.active && (
              <div className="mt-3.5 space-y-1.5">
                <div className="flex justify-between text-[12px] text-fg-2">
                  <span>
                    {t("people.scanning", {
                      processed: faceScan.processed,
                      total: faceScan.total,
                      found: faceScan.facesFound,
                    })}
                  </span>
                  <span className="tabular">
                    {faceScan.total > 0 ? Math.round((faceScan.processed / faceScan.total) * 100) : 0}%
                  </span>
                </div>
                <div className="h-1 overflow-hidden rounded-full bg-active">
                  <div
                    className="h-full bg-accent transition-all"
                    style={{
                      width: `${faceScan.total > 0 ? Math.round((faceScan.processed / faceScan.total) * 100) : 0}%`,
                    }}
                  />
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {/* Category Switcher (Active People vs Excluded Category) + Cluster Strictness */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Segmented
            value={tab}
            onChange={(next) => {
              setTab(next);
              setSelectedPersonIds([]);
            }}
            options={[
              { value: "active", label: `${t("people.tabActive")} (${activePersons.length})` },
              { value: "excluded", label: `${t("people.tabExcluded")} (${excludedPersons.length})` },
            ]}
          />
          {tab === "active" && (
            <div className="flex items-center gap-1.5" title={t("people.clusterModeHint")}>
              <span className="text-[11.5px] text-fg-3">{t("people.clusterModeLabel")}</span>
              <Segmented<FaceClusterMode>
                value={clusterMode}
                onChange={(m) => void handleClusterModeChange(m)}
                options={[
                  { value: "loose", label: t("people.clusterLoose") },
                  { value: "balanced", label: t("people.clusterBalanced") },
                  { value: "strict", label: t("people.clusterStrict") },
                ]}
              />
            </div>
          )}
        </div>
        <span className="text-[12px] text-fg-3">
          {tab === "active" ? t("people.dragHint") : t("people.excludedHint")}
        </span>
      </div>

      {/* Sticky Multi-Select Batch Action Toolbar */}
      {inBatchBar && (
        <div
          data-marquee-ignore
          className="sticky top-0 z-20 mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface/95 px-3.5 py-2.5 shadow-sm backdrop-blur"
        >
          <div className="flex items-center gap-2">
            <span className="tabular text-[12.5px] font-semibold text-fg">
              {t("people.selectedCount", { n: selectedPersonIds.length })}
            </span>
            <Button
              size="sm"
              variant="ghost"
              disabled={shownPersons.length === 0}
              onClick={() => setSelectedPersonIds(shownPersons.map((p) => p.id))}
            >
              {t("people.selectAll")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={selectedPersonIds.length === 0}
              onClick={() => setSelectedPersonIds([])}
            >
              {t("people.clearSelect")}
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={selectedPersonIds.length < 2}
              onClick={() => openMergeDialog(selectedPersonIds)}
            >
              <GitMerge size={13} /> {t("people.merge")} ({selectedPersonIds.length})
            </Button>
            {tab === "active" && (
              <Button
                size="sm"
                variant="secondary"
                disabled={selectedPersonIds.length === 0}
                onClick={() => {
                  setMoveGroupIds(selectedPersonIds);
                  setMoveGroupTarget("");
                  setMoveNewGroupName("");
                }}
              >
                <FolderInput size={13} /> {t("people.moveToGroup")}
              </Button>
            )}
            <Button
              size="sm"
              variant={tab === "active" ? "danger" : "primary"}
              disabled={selectedPersonIds.length === 0}
              onClick={() => void handleSetHidden(selectedPersonIds, tab === "active")}
            >
              {tab === "active" ? <EyeOff size={13} /> : <RotateCcw size={13} />}
              {t(tab === "active" ? "people.exclude" : "people.restore")}
            </Button>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      {tab === "excluded" ? (
        excludedPersons.length === 0 ? (
          <EmptyState icon={<EyeOff size={34} strokeWidth={1.25} />} hint={t("people.excludedEmpty")} />
        ) : (
          renderGrid(excludedPersons)
        )
      ) : activePersons.length === 0 && groups.length === 0 ? (
        <EmptyState icon={<Users size={36} strokeWidth={1.25} />} hint={t("people.empty")} />
      ) : groups.length === 0 ? (
        renderGrid(activePersons)
      ) : (
        <div className="space-y-4">
          {/* Custom Collapsible Groups */}
          {groups.map((group) => {
            const members = groupMembersMap.map.get(group.id) ?? [];
            const collapsed = collapsedMap[group.id] ?? group.collapsed;
            const isGroupDrop = dragUi?.active && dragUi.hoverGroupId === group.id;
            return (
              <section
                key={group.id}
                data-group-drop={group.id}
                className={cx(
                  "rounded-xl border bg-panel/60 transition",
                  isGroupDrop ? "border-accent bg-accent-soft/40 ring-2 ring-accent/50" : "border-line",
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                  <button
                    type="button"
                    onClick={() => handleToggleCollapse(group)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    {collapsed ? (
                      <ChevronRight size={16} className="shrink-0 text-fg-3" />
                    ) : (
                      <ChevronDown size={16} className="shrink-0 text-fg-3" />
                    )}
                    <span className="truncate text-[13.5px] font-semibold text-fg">{group.name}</span>
                    <span className="tabular rounded-full bg-hover px-2 py-0.5 text-[11px] text-fg-3">
                      {t("people.groupCount", { n: members.length })}
                    </span>
                    {collapsed && members.length > 0 && (
                      <span className="ml-1 flex items-center -space-x-2">
                        {members.slice(0, 6).map((m) => (
                          <span
                            key={m.id}
                            className="size-6 overflow-hidden rounded-full border border-panel bg-hover"
                          >
                            {m.cover_face_id ? (
                              <img src={faceUrl(m.cover_face_id)} alt={m.name} className="size-full object-cover" />
                            ) : (
                              <span className="flex size-full items-center justify-center text-fg-4">
                                <Users size={11} />
                              </span>
                            )}
                          </span>
                        ))}
                      </span>
                    )}
                    {isGroupDrop && (
                      <Badge tone="accent">{t("people.dropGroup", { name: group.name })}</Badge>
                    )}
                  </button>

                  <div className="flex items-center gap-1">
                    {members.length > 0 && (
                      <IconButton
                        label={t("people.selectGroup")}
                        onClick={() => {
                          setSelectMode(true);
                          setSelectedPersonIds((prev) =>
                            Array.from(new Set([...prev, ...members.map((m) => m.id)])),
                          );
                        }}
                      >
                        <CheckSquare size={13.5} />
                      </IconButton>
                    )}
                    <IconButton
                      label={t("people.renameGroup")}
                      onClick={() => {
                        setGroupNameInput(group.name);
                        setGroupModal({ mode: "rename", group });
                      }}
                    >
                      <Pencil size={13.5} />
                    </IconButton>
                    <IconButton label={t("people.deleteGroup")} onClick={() => setDeletingGroup(group)}>
                      <Trash2 size={13.5} />
                    </IconButton>
                  </div>
                </div>

                {!collapsed && (
                  <div className="border-t border-line/70 px-3.5 py-3">
                    {members.length === 0 ? (
                      <p className="py-4 text-center text-[12px] text-fg-3">{t("people.groupEmpty")}</p>
                    ) : (
                      renderGrid(members)
                    )}
                  </div>
                )}
              </section>
            );
          })}

          {/* Collapsible Ungrouped Section */}
          {(groupMembersMap.ungrouped.length > 0 || dragUi?.active) && (
            <section
              data-group-drop={UNGROUPED_DROP}
              className={cx(
                "rounded-xl border bg-panel/35 transition",
                dragUi?.active && dragUi.hoverGroupId === UNGROUPED_DROP
                  ? "border-accent bg-accent-soft/40 ring-2 ring-accent/50"
                  : "border-line",
              )}
            >
              <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                <button
                  type="button"
                  onClick={() => setUngroupedCollapsed((c) => !c)}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                >
                  {ungroupedCollapsed ? (
                    <ChevronRight size={16} className="shrink-0 text-fg-3" />
                  ) : (
                    <ChevronDown size={16} className="shrink-0 text-fg-3" />
                  )}
                  <span className="text-[13.5px] font-semibold text-fg">{t("people.ungrouped")}</span>
                  <span className="tabular rounded-full bg-hover px-2 py-0.5 text-[11px] text-fg-3">
                    {t("people.groupCount", { n: groupMembersMap.ungrouped.length })}
                  </span>
                  {dragUi?.active && dragUi.hoverGroupId === UNGROUPED_DROP && (
                    <Badge tone="accent">{t("people.dropUngroup")}</Badge>
                  )}
                </button>
                {groupMembersMap.ungrouped.length > 0 && (
                  <IconButton
                    label={t("people.selectGroup")}
                    onClick={() => {
                      setSelectMode(true);
                      setSelectedPersonIds((prev) =>
                        Array.from(new Set([...prev, ...groupMembersMap.ungrouped.map((m) => m.id)])),
                      );
                    }}
                  >
                    <CheckSquare size={13.5} />
                  </IconButton>
                )}
              </div>
              {!ungroupedCollapsed && groupMembersMap.ungrouped.length > 0 && (
                <div className="border-t border-line/70 px-3.5 py-3">
                  {renderGrid(groupMembersMap.ungrouped)}
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {/* Floating Drag Ghost Pill */}
      {draggingPerson && dragUi && (
        <div
          className="pointer-events-none fixed z-50 flex items-center gap-2 rounded-full border border-accent bg-surface/95 py-1 pl-1.5 pr-3 shadow-pop backdrop-blur"
          style={{ left: dragUi.x + 14, top: dragUi.y + 14 }}
        >
          <span className="size-7 overflow-hidden rounded-full bg-hover">
            {draggingPerson.cover_face_id ? (
              <img src={faceUrl(draggingPerson.cover_face_id)} alt="" className="size-full object-cover" />
            ) : (
              <span className="flex size-full items-center justify-center text-fg-4">
                <Users size={14} />
              </span>
            )}
          </span>
          <span className="max-w-36 truncate text-[12.5px] font-medium text-fg">
            {draggingPerson.name}
            {selectedPersonIds.length > 1 && selectedPersonIds.includes(draggingPerson.id)
              ? ` (+${selectedPersonIds.length - 1})`
              : ""}
          </span>
        </div>
      )}

      {/* Rename Person Modal */}
      <Modal
        open={Boolean(renaming)}
        onClose={() => setRenaming(null)}
        title={t("people.rename")}
        width="max-w-sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setRenaming(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              onClick={async () => {
                if (!renaming || !nameInput.trim()) return;
                await api.renamePerson(renaming.id, nameInput.trim());
                setRenaming(null);
                onRefresh();
              }}
            >
              {t("common.save")}
            </Button>
          </>
        }
      >
        <TextInput
          autoFocus
          value={nameInput}
          onChange={(e) => setNameInput(e.target.value)}
          onKeyDown={async (e) => {
            if (e.key === "Enter" && renaming && nameInput.trim()) {
              await api.renamePerson(renaming.id, nameInput.trim());
              setRenaming(null);
              onRefresh();
            }
          }}
        />
      </Modal>

      {/* Merge People Modal */}
      <Modal
        open={mergeOpen}
        onClose={() => setMergeOpen(false)}
        title={t("people.mergeTitle")}
        width="max-w-sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setMergeOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" onClick={() => void confirmMerge()}>
              {t("people.merge")}
            </Button>
          </>
        }
      >
        <p className="mb-3 text-[12.5px] text-fg-2">{t("people.mergeHint")}</p>
        <Select value={mergeTargetId} onChange={(e) => setMergeTargetId(e.target.value)}>
          {mergeCandidateIds.map((id) => {
            const p = persons.find((x) => x.id === id);
            return (
              <option key={id} value={id}>
                {p?.name ?? id} ({p?.media_count ?? 0})
              </option>
            );
          })}
        </Select>
      </Modal>

      {/* Create / Rename Group Modal */}
      <Modal
        open={Boolean(groupModal)}
        onClose={() => setGroupModal(null)}
        title={t(groupModal?.mode === "rename" ? "people.renameGroup" : "people.newGroup")}
        width="max-w-sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setGroupModal(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              disabled={!groupNameInput.trim()}
              onClick={async () => {
                if (!groupModal || !groupNameInput.trim()) return;
                try {
                  if (groupModal.mode === "create") {
                    await api.createPersonGroup(groupNameInput.trim());
                  } else {
                    await api.renamePersonGroup(groupModal.group.id, groupNameInput.trim());
                  }
                  setGroupModal(null);
                  onRefresh();
                } catch (err) {
                  toast(String(err), "error");
                }
              }}
            >
              {t("common.save")}
            </Button>
          </>
        }
      >
        <TextInput
          autoFocus
          value={groupNameInput}
          placeholder={t("people.groupNamePlaceholder")}
          onChange={(e) => setGroupNameInput(e.target.value)}
          onKeyDown={async (e) => {
            if (e.key === "Enter" && groupModal && groupNameInput.trim()) {
              try {
                if (groupModal.mode === "create") {
                  await api.createPersonGroup(groupNameInput.trim());
                } else {
                  await api.renamePersonGroup(groupModal.group.id, groupNameInput.trim());
                }
                setGroupModal(null);
                onRefresh();
              } catch (err) {
                toast(String(err), "error");
              }
            }
          }}
        />
      </Modal>

      {/* Delete Group Confirmation Modal */}
      <Modal
        open={Boolean(deletingGroup)}
        onClose={() => setDeletingGroup(null)}
        title={t("people.deleteGroup")}
        width="max-w-sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeletingGroup(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              onClick={async () => {
                if (!deletingGroup) return;
                try {
                  await api.deletePersonGroup(deletingGroup.id);
                  setDeletingGroup(null);
                  onRefresh();
                  toast(t("common.done"));
                } catch (err) {
                  toast(String(err), "error");
                }
              }}
            >
              {t("common.delete")}
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-fg-2">
          {t("people.deleteGroupHint", { name: deletingGroup?.name ?? "" })}
        </p>
      </Modal>

      {/* Move Selected People to Group Modal */}
      <Modal
        open={Boolean(moveGroupIds)}
        onClose={() => setMoveGroupIds(null)}
        title={t("people.moveToGroup")}
        width="max-w-sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setMoveGroupIds(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              onClick={async () => {
                if (!moveGroupIds) return;
                try {
                  let targetId: string | null = moveGroupTarget || null;
                  if (moveNewGroupName.trim()) {
                    const created = await api.createPersonGroup(moveNewGroupName.trim());
                    targetId = created.id;
                  }
                  await api.setPersonsGroup(moveGroupIds, targetId);
                  setMoveGroupIds(null);
                  setSelectedPersonIds([]);
                  onRefresh();
                  toast(t("common.done"));
                } catch (err) {
                  toast(String(err), "error");
                }
              }}
            >
              {t("common.save")}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Select value={moveGroupTarget} onChange={(e) => setMoveGroupTarget(e.target.value)}>
            <option value="">{t("people.noGroup")}</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </Select>
          <TextInput
            value={moveNewGroupName}
            onChange={(e) => setMoveNewGroupName(e.target.value)}
            placeholder={t("people.newGroup") + "…"}
          />
        </div>
      </Modal>

      {/* Full Library Rescan Confirmation Modal */}
      <Modal
        open={rescanConfirmOpen}
        onClose={() => {
          setRescanConfirmOpen(false);
          setSwitchedPresetName(null);
        }}
        title={t("people.rescanConfirmTitle")}
        width="max-w-sm"
        footer={
          <>
            <Button
              variant="ghost"
              onClick={() => {
                setRescanConfirmOpen(false);
                setSwitchedPresetName(null);
              }}
            >
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setRescanConfirmOpen(false);
                setSwitchedPresetName(null);
                void handleScan(true);
              }}
            >
              {t("people.rescanAll")}
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-fg-2">
          {switchedPresetName
            ? t("people.presetSwitchedRescanBody", { preset: switchedPresetName })
            : t("people.rescanConfirmBody")}
        </p>
      </Modal>
    </div>
  );
}
