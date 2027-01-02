import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { findAlbumByName, isDuplicateAlbumError } from "../lib/albums";
import { type Album, api, type GridItem, type StorageLocation } from "../lib/api";
import { previewRename } from "../lib/format";
import { useT } from "../lib/i18n";
import { pickDirectory } from "../lib/platform";
import { TagEditor } from "./TagEditor";
import { toast } from "./Toast";
import { Button, Field, Modal, Select, SettingRow, Switch, TextInput } from "./ui";

const AdjustTimeModal = lazy(() =>
  import("./GeoTimeDialogs").then((m) => ({ default: m.AdjustTimeModal })),
);
const LocationPickerModal = lazy(() =>
  import("./GeoTimeDialogs").then((m) => ({ default: m.LocationPickerModal })),
);
const GpxMatchModal = lazy(() =>
  import("./GeoTimeDialogs").then((m) => ({ default: m.GpxMatchModal })),
);

export type BatchModalState =
  | { kind: "album"; ids: string[] }
  | { kind: "rename"; ids: string[] }
  | { kind: "transfer"; ids: string[] }
  | { kind: "delete"; ids: string[] }
  | { kind: "tags"; ids: string[] }
  | { kind: "export"; ids: string[] }
  | { kind: "time"; ids: string[]; initialTs?: number }
  | {
      kind: "gps";
      ids: string[];
      initialLat?: number | null;
      initialLon?: number | null;
      initialPlace?: string | null;
    }
  | { kind: "gpx"; ids?: string[] }
  | null;

interface BatchDialogsProps {
  modal: BatchModalState;
  items: GridItem[];
  albums: Album[];
  storages: StorageLocation[];
  onClose: () => void;
  onDone: () => void;
}

export function BatchDialogs({
  modal,
  items,
  albums: allAlbums,
  storages,
  onClose,
  onDone,
}: BatchDialogsProps) {
  const albums = useMemo(() => allAlbums.filter((a) => !a.rules), [allAlbums]);
  const albumsRef = useRef(albums);
  albumsRef.current = albums;
  const t = useT();
  const [albumId, setAlbumId] = useState(albums[0]?.id ?? "__new__");
  const [newAlbumName, setNewAlbumName] = useState("");
  const [renamePattern, setRenamePattern] = useState("{date}_{index}");
  const [targetStorageId, setTargetStorageId] = useState(storages[0]?.id ?? "");
  const [transferAction, setTransferAction] = useState<"copy" | "archive" | "migrate">("copy");
  const [deleteMode, setDeleteMode] = useState<"trash" | "index_only" | "permanent">("trash");
  const [exportPhotos, setExportPhotos] = useState<"original" | "jpeg">("original");
  const [numbered, setNumbered] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (modal?.kind === "album") {
      setAlbumId(albumsRef.current[0]?.id ?? "__new__");
      setNewAlbumName("");
    }
  }, [modal]);

  if (!modal) return null;

  if (modal.kind === "time") {
    const first = items.find((m) => m.id === modal.ids[0]);
    return (
      <Suspense fallback={null}>
        <AdjustTimeModal
          ids={modal.ids}
          initialTs={modal.initialTs ?? first?.taken_at}
          onClose={onClose}
          onDone={onDone}
        />
      </Suspense>
    );
  }

  if (modal.kind === "gps") {
    return (
      <Suspense fallback={null}>
        <LocationPickerModal
          ids={modal.ids}
          initialLat={modal.initialLat}
          initialLon={modal.initialLon}
          initialPlace={modal.initialPlace}
          onClose={onClose}
          onDone={onDone}
        />
      </Suspense>
    );
  }

  if (modal.kind === "gpx") {
    return (
      <Suspense fallback={null}>
        <GpxMatchModal ids={modal.ids} onClose={onClose} onDone={onDone} />
      </Suspense>
    );
  }

  const wanted = new Set(modal.ids);
  const targetItems = items.filter((m) => wanted.has(m.id));
  const selectedAlbumId =
    albumId === "__new__"
      ? "__new__"
      : albums.some((a) => a.id === albumId)
        ? albumId
        : (albums[0]?.id ?? "__new__");
  const isCreatingNewAlbum = selectedAlbumId === "__new__" || albums.length === 0;
  const duplicateAlbum = isCreatingNewAlbum ? findAlbumByName(allAlbums, newAlbumName) : undefined;
  const canSubmitAlbum = !isCreatingNewAlbum || (Boolean(newAlbumName.trim()) && !duplicateAlbum);

  const submitAlbum = async () => {
    if (isCreatingNewAlbum) {
      const trimmed = newAlbumName.trim();
      if (!trimmed) return;
      if (duplicateAlbum) {
        toast(t("albums.nameDuplicate"), "error");
        return;
      }
    }
    setBusy(true);
    try {
      let target = selectedAlbumId;
      if (isCreatingNewAlbum) {
        const created = await api.createAlbum(newAlbumName.trim());
        target = created.id;
      }
      await api.addToAlbum(target, modal.ids);
      toast(t("common.done"));
      onDone();
      onClose();
    } catch (err) {
      toast(isDuplicateAlbumError(err) ? t("albums.nameDuplicate") : String(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const submitRename = async () => {
    if (!renamePattern.trim()) return;
    setBusy(true);
    try {
      const res = await api.batchRename(modal.ids, renamePattern.trim());
      toast(
        res.failed.length
          ? t("rename.doneWithFailed", { ok: res.succeeded, failed: res.failed.length })
          : t("rename.done", { n: res.succeeded }),
      );
      onDone();
      onClose();
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const submitTransfer = async () => {
    const dest = targetStorageId || storages[0]?.id;
    if (!dest) return;
    setBusy(true);
    try {
      await api.transferStorage(modal.ids, dest, transferAction);
      toast(t("storage.transferQueued", { n: modal.ids.length }));
      onDone();
      onClose();
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const submitDelete = async () => {
    setBusy(true);
    try {
      const res = await api.batchDelete(modal.ids, deleteMode);
      if (res.succeeded > 0) {
        const trashedIds = res.trashed_ids ?? [];
        if (deleteMode === "trash" && res.system_bin === 0 && trashedIds.length > 0) {
          toast(t("delete.doneTrash", { n: res.succeeded }), "normal", {
            label: t("toast.undo"),
            onClick: async () => {
              try {
                await api.restoreTrash(trashedIds);
                toast(t("toast.undone"));
                onDone();
              } catch (e) {
                toast(String(e), "error");
              }
            },
          });
        } else {
          toast(t(deleteMode !== "trash" || res.system_bin > 0 ? "delete.done" : "delete.doneTrash", { n: res.succeeded }));
        }
      }
      if (res.failed.length > 0) {
        void api.writeLog("warn", "delete", `Failed to delete ${res.failed.length} items: ${res.failed.slice(0, 10).join("; ")}`).catch(() => {});
        toast(t("delete.failed", { n: res.failed.length, error: res.failed[0] ?? "" }), "error");
      }
      onDone();
      onClose();
    } catch (err) {
      void api.writeLog("error", "delete", String(err)).catch(() => {});
      toast(String(err), "error");
    } finally {
      setBusy(false);
    }
  };

  if (modal.kind === "album") {
    return (
      <Modal
        open
        onClose={onClose}
        title={t("batch.addToAlbum")}
        width="max-w-sm"
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" busy={busy} disabled={!canSubmitAlbum} onClick={() => void submitAlbum()}>
              {t("common.confirm")}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Select
            value={selectedAlbumId}
            onChange={(e) => {
              setAlbumId(e.target.value);
              if (e.target.value !== "__new__") setNewAlbumName("");
            }}
          >
            {albums.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({a.item_count})
              </option>
            ))}
            <option value="__new__">+ {t("albums.create")}</option>
          </Select>
          {isCreatingNewAlbum && (
            <div className="space-y-1.5">
              <TextInput
                autoFocus
                value={newAlbumName}
                onChange={(e) => setNewAlbumName(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && canSubmitAlbum && void submitAlbum()}
                placeholder={t("albums.name")}
              />
              {duplicateAlbum && (
                <div className="flex items-center justify-between gap-2 text-[12px] text-danger">
                  <span>{t("albums.nameDuplicate")}</span>
                  {!duplicateAlbum.rules && (
                    <button
                      type="button"
                      onClick={() => {
                        setAlbumId(duplicateAlbum.id);
                        setNewAlbumName("");
                      }}
                      className="shrink-0 font-medium text-accent hover:underline"
                    >
                      {t("albums.useExisting")}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </Modal>
    );
  }

  if (modal.kind === "export") {
    const submitExport = async () => {
      const dir = await pickDirectory();
      if (!dir) return;
      setBusy(true);
      try {
        await api.startExport(modal.ids, dir, { photos: exportPhotos, numbered });
        toast(t("export.started", { n: modal.ids.length }));
        onDone();
        onClose();
      } catch (err) {
        toast(String(err), "error");
      } finally {
        setBusy(false);
      }
    };
    return (
      <Modal
        open
        onClose={onClose}
        title={t("export.title", { n: modal.ids.length })}
        width="max-w-md"
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" busy={busy} onClick={() => void submitExport()}>
              {t("export.choose")}
            </Button>
          </>
        }
      >
        <Field label={t("export.photos")}>
          <Select value={exportPhotos} onChange={(e) => setExportPhotos(e.target.value as "original" | "jpeg")}>
            <option value="original">{t("export.original")}</option>
            <option value="jpeg">{t("export.jpeg")}</option>
          </Select>
        </Field>
        <SettingRow label={t("export.numbered")} hint={t("export.numberedHint")}>
          <Switch label={t("export.numbered")} checked={numbered} onChange={setNumbered} />
        </SettingRow>
      </Modal>
    );
  }

  if (modal.kind === "tags") {
    return (
      <Modal
        open
        onClose={onClose}
        title={t("tags.title", { n: modal.ids.length })}
        width="max-w-sm"
        footer={
          <Button variant="primary" onClick={onClose}>
            {t("common.done")}
          </Button>
        }
      >
        <TagEditor ids={modal.ids} autoFocus />
      </Modal>
    );
  }

  if (modal.kind === "rename") {
    return (
      <Modal
        open
        onClose={onClose}
        title={t("rename.title")}
        width="max-w-md"
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" busy={busy} onClick={() => void submitRename()}>
              {t("common.apply")}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label={t("rename.pattern")} hint={t("rename.hint")}>
            <TextInput value={renamePattern} onChange={(e) => setRenamePattern(e.target.value)} />
          </Field>
          <div>
            <div className="mb-1.5 text-[12px] font-medium text-fg-2">{t("rename.preview")}</div>
            <div className="space-y-1 rounded-xl bg-hover p-3 font-mono text-[11.5px]">
              {targetItems.slice(0, 5).map((item, idx) => (
                <div key={item.id} className="flex items-center gap-2 truncate">
                  <span className="truncate text-fg-3">{item.file_name}</span>
                  <span className="text-fg-4">→</span>
                  <span className="truncate text-accent">
                    {previewRename(item, renamePattern, idx)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </Modal>
    );
  }

  if (modal.kind === "transfer") {
    return (
      <Modal
        open
        onClose={onClose}
        title={t("storage.transferTitle")}
        width="max-w-md"
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" busy={busy} onClick={() => void submitTransfer()}>
              {t("common.confirm")}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label={t("storage.transferTarget")}>
            <Select
              value={targetStorageId || storages[0]?.id || ""}
              onChange={(e) => setTargetStorageId(e.target.value)}
            >
              {storages.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.kind.toUpperCase()})
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t("storage.transferMode")}>
            <Select
              value={transferAction}
              onChange={(e) => setTransferAction(e.target.value as "copy" | "archive" | "migrate")}
            >
              <option value="copy">{t("storage.modeCopy")}</option>
              <option value="archive">{t("storage.modeArchive")}</option>
              <option value="migrate">{t("storage.modeMigrate")}</option>
            </Select>
          </Field>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={t("delete.title", { n: modal.ids.length })}
      width="max-w-md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="danger" busy={busy} onClick={() => void submitDelete()}>
            {t("common.delete")}
          </Button>
        </>
      }
    >
      <div className="space-y-2.5">
        {(
          [
            ["trash", t("delete.modeTrash")],
            ["index_only", t("delete.modeIndex")],
            ["permanent", t("delete.modePermanent")],
          ] as const
        ).map(([val, label]) => (
          <label
            key={val}
            className="flex cursor-pointer items-center gap-2.5 rounded-lg bg-hover px-3 py-2.5 text-[13px] transition-colors hover:bg-active"
          >
            <input
              type="radio"
              name="delete-mode"
              checked={deleteMode === val}
              onChange={() => setDeleteMode(val)}
            />
            <span className={val === "permanent" ? "text-danger" : "text-fg"}>{label}</span>
          </label>
        ))}
        {deleteMode === "trash" && (
          <p className="px-1 text-[12px] leading-relaxed text-fg-3">{t("delete.trashHint")}</p>
        )}
      </div>
    </Modal>
  );
}
