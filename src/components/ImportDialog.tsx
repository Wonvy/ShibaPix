import { Import } from "lucide-react";
import { useEffect, useState } from "react";
import { type Album, api, type ImportLook, type StorageLocation } from "../lib/api";
import { useT } from "../lib/i18n";
import { formatSize, listenForFiles, pickDirectory } from "../lib/platform";
import { useUi } from "../lib/store";
import { toast } from "./Toast";
import { Button, Field, Modal, Select, SettingRow, Switch } from "./ui";

/** Takes files dropped on the window, and asks where they should go. */
export function ImportDialog({ albums, storages }: { albums: Album[]; storages: StorageLocation[] }) {
  const t = useT();
  const paths = useUi((s) => s.importPaths);
  const setPaths = useUi((s) => s.setImportPaths);
  const [over, setOver] = useState(false);
  const [look, setLook] = useState<ImportLook | null>(null);
  const [dir, setDir] = useState("");
  const [byMonth, setByMonth] = useState(false);
  const [albumId, setAlbumId] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => listenForFiles({ over: setOver, drop: setPaths }), [setPaths]);

  useEffect(() => {
    if (!paths) return;
    let current = true;
    setLook(null);
    setAlbumId(useUi.getState().activeAlbumId ?? "");
    void Promise.all([api.lookAtImport(paths), api.importDefaults()])
      .then(([found, defaults]) => {
        if (!current) return;
        setLook(found);
        setDir(defaults.dir ?? "");
        setByMonth(defaults.by_month);
      })
      .catch((err) => {
        if (!current) return;
        toast(String(err), "error");
        setPaths(null);
      });
    return () => {
      current = false;
    };
  }, [paths, setPaths]);

  const pickDir = async () => {
    const picked = await pickDirectory(dir || undefined);
    if (picked) setDir(picked);
  };

  const start = async () => {
    if (!paths) return;
    setBusy(true);
    try {
      await api.startImport(paths, dir, byMonth, plain.some((a) => a.id === albumId) ? albumId : null);
      setPaths(null);
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const plain = albums.filter((a) => !a.rules);
  const folders = storages.filter((s) => s.enabled && s.kind !== "r2").map((s) => s.root_path);
  if (dir && !folders.includes(dir)) folders.unshift(dir);
  const count = look ? look.photos + look.videos + look.audios : 0;

  return (
    <>
      {over && (
        <div className="anim-fade pointer-events-none fixed inset-0 z-[80] flex items-center justify-center bg-overlay p-6">
          <div className="flex size-full flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-accent text-white">
            <Import size={36} strokeWidth={1.5} />
            <span className="text-[15px] font-medium">{t("import.drop")}</span>
          </div>
        </div>
      )}
      <Modal
        open={paths !== null}
        onClose={() => setPaths(null)}
        title={t("import.title")}
        width="max-w-md"
        footer={
          <>
            <Button variant="ghost" onClick={() => setPaths(null)}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" busy={busy} disabled={count === 0 || !dir} onClick={() => void start()}>
              {t("import.start")}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="text-[13px] text-fg" role="status">
            {!look
              ? t("import.looking")
              : count === 0
                ? t("import.none")
                : look.audios > 0
                  ? t("import.foundWithAudio", {
                      photos: look.photos,
                      videos: look.videos,
                      audios: look.audios,
                      size: formatSize(look.bytes),
                    })
                  : t("import.found", { photos: look.photos, videos: look.videos, size: formatSize(look.bytes) })}
            {look && look.in_library > 0 && (
              <div className="mt-1 text-[12px] text-fg-3">{t("import.known", { n: look.in_library })}</div>
            )}
          </div>
          <Field label={t("import.to")} hint={t("import.toHint")}>
            <Select value={dir} onChange={(e) => (e.target.value === "__other__" ? void pickDir() : setDir(e.target.value))}>
              {!dir && <option value="" />}
              {folders.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
              <option value="__other__">{t("import.other")}</option>
            </Select>
          </Field>
          <Field label={t("import.album")}>
            <Select value={plain.some((a) => a.id === albumId) ? albumId : ""} onChange={(e) => setAlbumId(e.target.value)}>
              <option value="">{t("import.noAlbum")}</option>
              {plain.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </Field>
          <SettingRow label={t("import.byMonth")} hint={t("import.byMonthHint")}>
            <Switch label={t("import.byMonth")} checked={byMonth} onChange={setByMonth} />
          </SettingRow>
        </div>
      </Modal>
    </>
  );
}
