import { AlertTriangle, FolderOpen } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type StorageLocation } from "../lib/api";
import { useT } from "../lib/i18n";
import { pickDirectory } from "../lib/platform";
import { toast } from "./Toast";
import { Button, Field, Modal, TextInput } from "./ui";

export function RelocateStorageModal({
  storage,
  onClose,
  onDone,
}: {
  storage: StorageLocation | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useT();
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState<"missing" | "no_match" | null>(null);

  useEffect(() => {
    if (!storage) return;
    setPath(storage.root_path);
    setIssue(null);
    setBusy(false);
  }, [storage]);

  const browse = async () => {
    const picked = await pickDirectory(path.trim() || storage?.root_path || undefined);
    if (!picked) return;
    setPath(picked);
    setIssue(null);
  };

  const submit = async (force: boolean) => {
    if (!storage) return;
    const trimmed = path.trim();
    if (!trimmed) {
      setIssue("missing");
      return;
    }
    setBusy(true);
    try {
      const res = await api.relocateStorage(storage.id, trimmed, force);
      if (res.ok) {
        toast(t("storage.moved"));
        onDone();
        onClose();
        return;
      }
      setIssue(res.reason === "missing" ? "missing" : "no_match");
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const isNas = storage?.kind === "nas";

  return (
    <Modal
      open={Boolean(storage)}
      onClose={() => !busy && onClose()}
      title={t("storage.moveTitle")}
      width="max-w-lg"
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          {issue === "no_match" && (
            <Button variant="danger" busy={busy} onClick={() => void submit(true)}>
              {t("storage.moveForce")}
            </Button>
          )}
          <Button variant="primary" busy={busy} disabled={!path.trim()} onClick={() => void submit(false)}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      {storage && (
        <div className="space-y-4">
          <div className="text-[12.5px] leading-relaxed text-fg-2">
            <span className="font-medium text-fg">{storage.name}</span>
            <span className="mx-1.5 text-fg-4">·</span>
            <span>{t("storage.moveHint")}</span>
          </div>

          <Field
            label={isNas ? t("storage.nasPath") : t("storage.folderPath")}
            hint={isNas ? t("storage.nasHint") : undefined}
          >
            <div className="flex gap-2">
              <TextInput
                autoFocus
                value={path}
                onChange={(e) => {
                  setPath(e.target.value);
                  setIssue(null);
                }}
                onKeyDown={(e) => e.key === "Enter" && !busy && void submit(false)}
                placeholder={isNas ? "\\\\192.168.1.10\\photos" : "D:\\Photos"}
              />
              <Button disabled={busy} onClick={() => void browse()}>
                <FolderOpen size={14} /> {t("storage.pickFolder")}
              </Button>
            </div>
          </Field>

          {issue === "missing" && (
            <div className="flex items-start gap-2 rounded-lg bg-danger/10 px-3 py-2 text-[12px] leading-relaxed text-danger">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <span>{t("storage.moveMissing")}</span>
            </div>
          )}

          {issue === "no_match" && (
            <div className="space-y-1 rounded-lg bg-warning/12 px-3 py-2.5 text-[12px] leading-relaxed text-fg-2">
              <div className="flex items-start gap-2 font-medium text-warning">
                <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                <span>{t("storage.notThere")}</span>
              </div>
              <p className="pl-[22px] text-fg-3">{t("storage.moveForceHint")}</p>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

export function RenameStorageModal({
  storage,
  onClose,
  onDone,
}: {
  storage: StorageLocation | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useT();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!storage) return;
    setName(storage.name);
    setBusy(false);
  }, [storage]);

  const submit = async () => {
    if (!storage) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      await api.renameStorage(storage.id, trimmed);
      toast(t("storage.renamed"));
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
      open={Boolean(storage)}
      onClose={() => !busy && onClose()}
      title={t("storage.rename")}
      width="max-w-sm"
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" busy={busy} disabled={!name.trim()} onClick={() => void submit()}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      <Field label={t("storage.name")}>
        <TextInput
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !busy && void submit()}
        />
      </Field>
    </Modal>
  );
}

export function RemoveStorageModal({
  storage,
  onClose,
  onRemoved,
}: {
  storage: StorageLocation | null;
  onClose: () => void;
  onRemoved: (id: string) => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);

  const confirm = async () => {
    if (!storage) return;
    setBusy(true);
    try {
      await api.removeStorage(storage.id);
      toast(t("storage.removed", { name: storage.name }));
      onRemoved(storage.id);
      onClose();
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={Boolean(storage)}
      onClose={() => !busy && onClose()}
      title={t("storage.remove")}
      width="max-w-sm"
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="danger" busy={busy} onClick={() => void confirm()}>
            {t("common.confirm")}
          </Button>
        </>
      }
    >
      {storage && (
        <div className="space-y-2.5">
          <div className="rounded-lg bg-hover px-3 py-2">
            <div className="truncate text-[13px] font-medium text-fg">{storage.name}</div>
            <div className="mt-0.5 truncate font-mono text-[11.5px] text-fg-3">{storage.root_path}</div>
          </div>
          <p className="text-[13px] leading-relaxed text-fg-2">{t("storage.removeConfirm")}</p>
        </div>
      )}
    </Modal>
  );
}
