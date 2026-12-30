import { Cloud, FolderOpen, HardDrive, Server, ShieldCheck, Wifi } from "lucide-react";
import { useState } from "react";
import { api, type StorageKind } from "../lib/api";
import { useT } from "../lib/i18n";
import { pickDirectory } from "../lib/platform";
import { toast } from "./Toast";
import { Button, Field, Modal, Segmented, TextInput } from "./ui";

interface AddStorageDialogProps {
  open: boolean;
  onClose: () => void;
  onAdded: () => void;
}

export function AddStorageDialog({ open, onClose, onAdded }: AddStorageDialogProps) {
  const t = useT();
  const [kind, setKind] = useState<StorageKind>("local");
  const [name, setName] = useState("");
  const [rootPath, setRootPath] = useState("");
  const [r2Endpoint, setR2Endpoint] = useState("");
  const [r2Bucket, setR2Bucket] = useState("");
  const [r2Prefix, setR2Prefix] = useState("");
  const [r2AccessKey, setR2AccessKey] = useState("");
  const [r2SecretKey, setR2SecretKey] = useState("");
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);

  const buildPayload = () => {
    if (kind === "r2") {
      return {
        name: name.trim() || r2Bucket.trim() || "Cloudflare R2",
        kind,
        root_path: r2Bucket.trim(),
        config: {
          endpoint: r2Endpoint.trim(),
          bucket: r2Bucket.trim(),
          region: "auto",
          prefix: r2Prefix.trim(),
          access_key_id: r2AccessKey.trim(),
          secret_access_key: r2SecretKey.trim(),
        },
      };
    }
    const cleanPath = rootPath.trim();
    const baseName = cleanPath.split(/[\\/]/).filter(Boolean).pop() || (kind === "nas" ? "NAS" : "Photos");
    return {
      name: name.trim() || baseName,
      kind,
      root_path: cleanPath,
      config: {},
    };
  };

  const handleBrowse = async () => {
    const picked = await pickDirectory(rootPath || undefined);
    if (picked) {
      setRootPath(picked);
      if (!name.trim()) {
        const seg = picked.split(/[\\/]/).filter(Boolean).pop();
        if (seg) setName(seg);
      }
      setTestResult(null);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testStorage(buildPayload());
      setTestResult({ ok: res.ok, msg: res.message });
    } catch (err) {
      setTestResult({ ok: false, msg: String(err) });
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async () => {
    const payload = buildPayload();
    if (!payload.root_path) {
      toast("Path or bucket is required", "error");
      return;
    }
    setSaving(true);
    try {
      await api.addStorage(payload);
      toast(`${payload.name} added`);
      onAdded();
      onClose();
      setName("");
      setRootPath("");
      setTestResult(null);
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("storage.addTitle")}
      width="max-w-lg"
      footer={
        <>
          <Button variant="secondary" busy={testing} onClick={() => void handleTest()}>
            <Wifi size={14} /> {t("storage.test")}
          </Button>
          <div className="flex-1" />
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" busy={saving} onClick={() => void handleSubmit()}>
            {t("common.confirm")}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex justify-center">
          <Segmented<StorageKind>
            value={kind}
            onChange={(v) => {
              setKind(v);
              setTestResult(null);
            }}
            options={[
              { value: "local", label: t("storage.local") },
              { value: "nas", label: t("storage.nas") },
              { value: "r2", label: t("storage.r2") },
            ]}
          />
        </div>

        <div className="flex items-start gap-2 rounded-lg border border-accent/25 bg-accent-soft/60 px-3 py-2.5 text-[12px] leading-relaxed text-fg-2">
          <ShieldCheck size={15} className="mt-0.5 shrink-0 text-accent" />
          <span>{t("storage.referenceNotice")}</span>
        </div>

        <Field label={t("storage.name")}>
          <TextInput
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={kind === "r2" ? "My R2 Archive" : kind === "nas" ? "Synology NAS" : "Family Photos"}
          />
        </Field>

        {kind !== "r2" ? (
          <Field
            label={kind === "nas" ? t("storage.nasPath") : t("storage.folderPath")}
            hint={kind === "nas" ? t("storage.nasHint") : undefined}
          >
            <div className="flex gap-2">
              <TextInput
                value={rootPath}
                onChange={(e) => setRootPath(e.target.value)}
                placeholder={kind === "nas" ? "\\\\192.168.1.10\\photos" : "D:\\Photos"}
              />
              <Button onClick={() => void handleBrowse()}>
                <FolderOpen size={14} /> {t("storage.pickFolder")}
              </Button>
            </div>
          </Field>
        ) : (
          <div className="space-y-3">
            <Field label={t("storage.r2Endpoint")}>
              <TextInput
                value={r2Endpoint}
                onChange={(e) => setR2Endpoint(e.target.value)}
                placeholder="https://<account_id>.r2.cloudflarestorage.com"
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={t("storage.r2Bucket")}>
                <TextInput
                  value={r2Bucket}
                  onChange={(e) => setR2Bucket(e.target.value)}
                  placeholder="shibapix-photos"
                />
              </Field>
              <Field label={t("storage.r2Prefix")}>
                <TextInput
                  value={r2Prefix}
                  onChange={(e) => setR2Prefix(e.target.value)}
                  placeholder="archive/"
                />
              </Field>
            </div>
            <Field label={t("storage.r2AccessKey")}>
              <TextInput value={r2AccessKey} onChange={(e) => setR2AccessKey(e.target.value)} />
            </Field>
            <Field label={t("storage.r2SecretKey")}>
              <TextInput
                type="password"
                value={r2SecretKey}
                onChange={(e) => setR2SecretKey(e.target.value)}
              />
            </Field>
          </div>
        )}

        {testResult && (
          <div
            className={
              testResult.ok
                ? "flex items-center gap-2 rounded-md border border-success/30 bg-success/10 px-3 py-2 text-[12px] text-success"
                : "flex items-center gap-2 rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-[12px] text-danger"
            }
          >
            {kind === "r2" ? <Cloud size={14} /> : kind === "nas" ? <Server size={14} /> : <HardDrive size={14} />}
            <span>{testResult.msg}</span>
          </div>
        )}
      </div>
    </Modal>
  );
}
