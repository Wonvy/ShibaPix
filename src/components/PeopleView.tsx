import {
  ArrowLeft,
  Check,
  Download,
  GitMerge,
  Pencil,
  RefreshCw,
  ScanFace,
  ShieldCheck,
  Upload,
  Users,
} from "lucide-react";
import { useState } from "react";
import { api, type FaceModelStatus, faceUrl, type Person } from "../lib/api";
import { useT } from "../lib/i18n";
import { formatSize, pickFile } from "../lib/platform";
import { toast } from "./Toast";
import { Badge, Button, cx, IconButton, Modal, Select, TextInput } from "./ui";

interface PeopleViewProps {
  persons: Person[];
  activePersonId: string | null;
  modelStatus: FaceModelStatus | null;
  faceScan: { active: boolean; processed: number; total: number; facesFound: number };
  modelDownload: { active: boolean; model: string; percent: number };
  onSelectPerson: (id: string | null) => void;
  onRefresh: () => void;
  children?: React.ReactNode;
}

export function PeopleView({
  persons,
  activePersonId,
  modelStatus,
  faceScan,
  modelDownload,
  onSelectPerson,
  onRefresh,
  children,
}: PeopleViewProps) {
  const t = useT();
  const [downloading, setDownloading] = useState(false);
  const [renaming, setRenaming] = useState<Person | null>(null);
  const [nameInput, setNameInput] = useState("");
  const [selectedPersonIds, setSelectedPersonIds] = useState<string[]>([]);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeTargetId, setMergeTargetId] = useState("");

  const activePerson = persons.find((p) => p.id === activePersonId);

  if (activePerson) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between border-b border-line bg-bg px-4 py-2.5">
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="sm" onClick={() => onSelectPerson(null)}>
              <ArrowLeft size={14} /> {t("people.back")}
            </Button>
            <div className="h-4 w-px bg-line-strong" />
            {activePerson.cover_face_id && (
              <img
                src={faceUrl(activePerson.cover_face_id)}
                alt={activePerson.name}
                className="size-7 rounded-full object-cover ring-1 ring-line-strong"
              />
            )}
            <span className="text-[13.5px] font-semibold text-fg">{activePerson.name}</span>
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
          <span className="tabular text-[12px] text-fg-3">
            {t("people.photosCount", { n: activePerson.media_count })}
          </span>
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
      </div>
    );
  }

  const handleDownloadModels = async () => {
    setDownloading(true);
    try {
      await api.downloadFaceModels();
      toast(t("people.modelsReady"));
      onRefresh();
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setDownloading(false);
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
    try {
      await api.scanFaces(rescanAll);
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const handleRecluster = async () => {
    try {
      await api.reclusterFaces(0.58);
      onRefresh();
      toast(t("common.done"));
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const toggleSelectPerson = (id: string) => {
    setSelectedPersonIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const confirmMerge = async () => {
    if (!mergeTargetId || selectedPersonIds.length < 2) return;
    try {
      await api.mergePersons(
        mergeTargetId,
        selectedPersonIds.filter((id) => id !== mergeTargetId),
      );
      setSelectedPersonIds([]);
      setMergeOpen(false);
      onRefresh();
      toast(t("common.done"));
    } catch (err) {
      toast(String(err), "error");
    }
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-6">
      {/* Header */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[18px] font-semibold tracking-tight text-fg">{t("people.title")}</h2>
          <p className="mt-0.5 flex items-center gap-1.5 text-[12.5px] text-fg-3">
            <ShieldCheck size={14} className="text-accent" />
            {t("people.subtitle")}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {selectedPersonIds.length >= 2 && (
            <Button
              variant="secondary"
              onClick={() => {
                setMergeTargetId(selectedPersonIds[0] ?? "");
                setMergeOpen(true);
              }}
            >
              <GitMerge size={14} /> {t("people.merge")} ({selectedPersonIds.length})
            </Button>
          )}
          <Button variant="secondary" onClick={() => void handleRecluster()} disabled={persons.length === 0}>
            <RefreshCw size={14} /> {t("people.recluster")}
          </Button>
          <Button
            variant="primary"
            disabled={!modelStatus?.ready || faceScan.active}
            busy={faceScan.active}
            onClick={() => void handleScan(false)}
          >
            <ScanFace size={14} /> {t("people.scanNow")}
          </Button>
        </div>
      </div>

      {/* Offline ONNX Model Banner */}
      <div className="mb-6 rounded-xl border border-line bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="text-[13.5px] font-semibold text-fg">
                {modelStatus?.ready ? t("people.modelsReady") : t("people.modelsMissing")}
              </span>
              <Badge tone={modelStatus?.detector_ready ? "success" : "warning"}>
                UltraFace {modelStatus?.detector_ready ? formatSize(modelStatus.detector_bytes) : "—"}
              </Badge>
              <Badge tone={modelStatus?.embedder_ready ? "success" : "neutral"}>
                MobileFaceNet {modelStatus?.embedder_ready ? formatSize(modelStatus.embedder_bytes) : "Optional"}
              </Badge>
            </div>
            <p className="text-[12px] text-fg-3">{t("people.modelsHint")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(!modelStatus?.detector_ready || !modelStatus?.embedder_ready) && (
              <Button
                variant="primary"
                busy={downloading || modelDownload.active}
                onClick={() => void handleDownloadModels()}
              >
                <Download size={14} />
                {modelDownload.active
                  ? t("people.downloading", { model: modelDownload.model, percent: modelDownload.percent })
                  : t("people.downloadModels")}
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={() => void handleImportModel("detector")}>
              <Upload size={13} /> {t("people.importDetector")}
            </Button>
            <Button variant="secondary" size="sm" onClick={() => void handleImportModel("embedder")}>
              <Upload size={13} /> {t("people.importEmbedder")}
            </Button>
          </div>
        </div>

        {faceScan.active && (
          <div className="mt-3 space-y-1.5 border-t border-line pt-3">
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
            <div className="h-1.5 overflow-hidden rounded-full bg-active">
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

      {/* People Avatar Grid */}
      {persons.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-line-strong py-20 text-center">
          <Users size={34} strokeWidth={1.5} className="mb-3 text-fg-3" />
          <p className="max-w-md text-[13px] text-fg-2">{t("people.empty")}</p>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {persons.map((person) => {
            const selected = selectedPersonIds.includes(person.id);
            return (
              <div
                key={person.id}
                onClick={() => onSelectPerson(person.id)}
                className={cx(
                  "group relative flex cursor-pointer flex-col items-center rounded-xl border bg-surface p-4 text-center transition-all hover:shadow-pop",
                  selected ? "border-accent ring-1 ring-accent" : "border-line hover:border-line-strong",
                )}
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleSelectPerson(person.id);
                  }}
                  className={cx(
                    "absolute left-2.5 top-2.5 flex size-5 items-center justify-center rounded-full border transition",
                    selected
                      ? "border-accent bg-accent text-white"
                      : "border-line-strong bg-bg text-transparent opacity-0 group-hover:opacity-100",
                  )}
                >
                  <Check size={11} strokeWidth={3} />
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setRenaming(person);
                    setNameInput(person.name);
                  }}
                  className="absolute right-2.5 top-2.5 flex size-6 items-center justify-center rounded-md text-fg-3 opacity-0 hover:bg-hover hover:text-fg group-hover:opacity-100"
                >
                  <Pencil size={13} />
                </button>

                <div className="size-24 overflow-hidden rounded-full bg-hover ring-2 ring-line transition-transform group-hover:scale-105">
                  {person.cover_face_id ? (
                    <img
                      src={faceUrl(person.cover_face_id)}
                      alt={person.name}
                      className="size-full object-cover"
                    />
                  ) : (
                    <div className="flex size-full items-center justify-center text-fg-4">
                      <Users size={28} />
                    </div>
                  )}
                </div>
                <div className="mt-3 w-full truncate text-[13.5px] font-semibold text-fg">
                  {person.name}
                </div>
                <div className="tabular mt-0.5 text-[12px] text-fg-3">
                  {t("people.photosCount", { n: person.media_count })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Rename Modal */}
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
          {selectedPersonIds.map((id) => {
            const p = persons.find((x) => x.id === id);
            return (
              <option key={id} value={id}>
                {p?.name ?? id} ({p?.media_count ?? 0})
              </option>
            );
          })}
        </Select>
      </Modal>
    </div>
  );
}
