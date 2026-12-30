import { ArrowLeft, FolderHeart, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { type Album, api, thumbUrl } from "../lib/api";
import { useT } from "../lib/i18n";
import { toast } from "./Toast";
import { Button, Field, IconButton, Modal, TextInput } from "./ui";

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

  const activeAlbum = albums.find((a) => a.id === activeAlbumId);

  if (activeAlbum) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between border-b border-line bg-bg px-4 py-2.5">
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

  const submitCreate = async () => {
    if (!name.trim()) return;
    try {
      await api.createAlbum(name.trim(), desc.trim());
      setCreateOpen(false);
      setName("");
      setDesc("");
      onRefresh();
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const submitEdit = async () => {
    if (!editing || !name.trim()) return;
    try {
      await api.renameAlbum(editing.id, name.trim(), desc.trim());
      setEditing(null);
      onRefresh();
    } catch (err) {
      toast(String(err), "error");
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
    <div className="min-h-0 flex-1 overflow-y-auto p-6">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h2 className="text-[18px] font-semibold tracking-tight text-fg">{t("albums.title")}</h2>
          <p className="mt-0.5 text-[12.5px] text-fg-3">{t("app.slogan")}</p>
        </div>
        <Button
          variant="primary"
          onClick={() => {
            setName("");
            setDesc("");
            setCreateOpen(true);
          }}
        >
          <Plus size={14} /> {t("albums.create")}
        </Button>
      </div>

      {albums.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-line-strong py-20 text-center">
          <FolderHeart size={32} strokeWidth={1.5} className="mb-3 text-fg-3" />
          <p className="text-[13.5px] text-fg-2">{t("albums.empty")}</p>
          <Button
            variant="primary"
            className="mt-4"
            onClick={() => {
              setName("");
              setDesc("");
              setCreateOpen(true);
            }}
          >
            <Plus size={14} /> {t("albums.create")}
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {albums.map((album) => (
            <div
              key={album.id}
              onClick={() => onSelectAlbum(album.id)}
              className="group cursor-pointer overflow-hidden rounded-xl border border-line bg-surface transition-all hover:border-line-strong hover:shadow-pop"
            >
              <div className="relative aspect-[4/3] overflow-hidden bg-hover">
                {album.cover_media_id ? (
                  <img
                    src={thumbUrl(album.cover_media_id, "md")}
                    alt={album.name}
                    className="size-full object-cover transition-transform duration-300 group-hover:scale-105"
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
                    className="bg-black/55 text-white hover:bg-danger hover:text-white"
                  >
                    <Trash2 size={13} />
                  </IconButton>
                </div>
              </div>
              <div className="p-3">
                <div className="truncate text-[13.5px] font-semibold text-fg">{album.name}</div>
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
            <Button variant="primary" onClick={() => void (editing ? submitEdit() : submitCreate())}>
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
              onKeyDown={(e) => e.key === "Enter" && void (editing ? submitEdit() : submitCreate())}
            />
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
