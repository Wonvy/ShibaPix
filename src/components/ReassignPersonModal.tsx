import { UserPlus, Users } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api, faceUrl, type Person } from "../lib/api";
import { useT } from "../lib/i18n";
import { toast } from "./Toast";
import { Button, cx, Modal, TextInput } from "./ui";

interface ReassignPersonModalProps {
  open: boolean;
  fromPerson: Person | null;
  mediaIds: string[];
  persons: Person[];
  onClose: () => void;
  onDone: () => void;
}

export function ReassignPersonModal({
  open,
  fromPerson,
  mediaIds,
  persons,
  onClose,
  onDone,
}: ReassignPersonModalProps) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [targetId, setTargetId] = useState<string>("");
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setTargetId("");
    setNewName("");
  }, [open]);

  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return persons.filter(
      (p) =>
        p.id !== fromPerson?.id &&
        !p.is_hidden &&
        (!q || p.name.toLowerCase().includes(q)),
    );
  }, [persons, fromPerson?.id, query]);

  const submit = async () => {
    if (!fromPerson || mediaIds.length === 0) return;
    const trimmedNew = newName.trim();
    if (!trimmedNew && !targetId) return;
    setBusy(true);
    try {
      await api.reassignPersonMedia(
        fromPerson.id,
        mediaIds,
        trimmedNew ? { new_person_name: trimmedNew } : { to_person_id: targetId },
      );
      toast(t("people.reassignDone", { n: mediaIds.length }));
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
      open={open}
      onClose={onClose}
      title={t("people.reassignTitle", { n: mediaIds.length })}
      width="max-w-md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            busy={busy}
            disabled={!targetId && !newName.trim()}
            onClick={() => void submit()}
          >
            {t("common.confirm")}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-[12.5px] text-fg-2">
          {t("people.reassignHint", { name: fromPerson?.name ?? "" })}
        </p>

        <TextInput
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("people.searchPerson")}
        />

        {candidates.length > 0 && (
          <div className="max-h-56 space-y-1 overflow-y-auto rounded-lg border border-line bg-bg/60 p-1.5">
            {candidates.map((p) => {
              const active = targetId === p.id && !newName.trim();
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setTargetId(p.id);
                    setNewName("");
                  }}
                  className={cx(
                    "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors",
                    active ? "bg-active font-medium text-fg" : "text-fg-2 hover:bg-hover hover:text-fg",
                  )}
                >
                  <span className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-full bg-hover text-fg-4">
                    {p.cover_face_id ? (
                      <img src={faceUrl(p.cover_face_id)} alt={p.name} className="size-full object-cover" />
                    ) : (
                      <Users size={13} />
                    )}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{p.name}</span>
                  <span className="tabular text-[11.5px] text-fg-3">{p.media_count}</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="border-t border-line pt-3">
          <div className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-fg-2">
            <UserPlus size={13} /> {t("people.orCreateNew")}
          </div>
          <TextInput
            value={newName}
            onChange={(e) => {
              setNewName(e.target.value);
              if (e.target.value.trim()) setTargetId("");
            }}
            onKeyDown={(e) => e.key === "Enter" && void submit()}
            placeholder={t("people.newPersonPlaceholder")}
          />
        </div>
      </div>
    </Modal>
  );
}
