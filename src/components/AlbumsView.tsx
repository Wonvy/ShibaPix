import { ArrowLeft, FolderHeart, Pencil, Plus, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { findAlbumByName, isDuplicateAlbumError } from "../lib/albums";
import { type Album, api, thumbUrl } from "../lib/api";
import { useT } from "../lib/i18n";
import { useActivityStore } from "../lib/store";
import { toast } from "./Toast";
import { Button, EmptyState, Field, IconButton, Modal, PageHeader, TextInput } from "./ui";

interface AlbumsViewProps {
  albums: Album[];
  activeAlbumId: string | null;
  onSelectAlbum: (id: string | null) => void;
  onRefresh: () => void;
  children?: React.ReactNode;
}

export function AlbumsView({
  albums,
  activeAlbumId,
  onSelectAlbum,
  onRefresh,
  children,
}: AlbumsViewProps) {
  const t = useT();
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<Album | null>(null);
  const [deleting, setDeleting] = useState<Album | null>(null);
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [brokenCovers, setBrokenCovers] = useState<Record<string, true>>({});
  const thumbEpoch = useActivityStore((s) => s.thumbEpoch);

  useEffect(() => {
    setBrokenCovers({});
  }, [thumbEpoch]);

  const activeAlbum = albums.find((a) => a.id === activeAlbumId);

  if (activeAlbum) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between px-6 pb-2">
          <div className="flex items-center gap-2.5">
            <Button variant="ghost" size="sm" onClick={() => onSelectAlbum(null)}>
              <ArrowLeft size={14} /> {t("albums.back")}
            </Button>
            <div className="h-4 w-px bg-line-strong" />
            <span className="text-[13.5px] font-semibold text-fg">{activeAlbum.name}</span>
            {activeAlbum.description && (
              <span className="text-[12px] text-fg-3">· {activeAlbum.description}</span>
            )}
          </div>
          <span className="tabular text-[12px] text-fg-3">
            {t("albums.items", { n: activeAlbum.item_count })}
          </span>
        </div>
        {children}
      </div>
    );
  }

  const duplicateAlbum = findAlbumByName(albums, name, editing?.id);
  const canSubmit = Boolean(name.trim()) && !duplicateAlbum;

  const openCreate = () => {
    setName("");
    setDesc("");
    setCreateOpen(true);
  };

  const submitCreate = async () => {
    if (!name.trim()) return;
    if (duplicateAlbum) {
      toast(t("albums.nameDuplicate"), "error");
      return;
    }
    try {
      await api.createAlbum(name.trim(), desc.trim());
      setCreateOpen(false);
      setName("");
      setDesc("");
      onRefresh();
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
          {albums.map((album) => (
            <div
              key={album.id}
              onClick={() => onSelectAlbum(album.id)}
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
          ))}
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
        width="max-w-sm"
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
        <div className="space-y-3">
          <Field label={t("albums.name")}>
            <TextInput
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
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
