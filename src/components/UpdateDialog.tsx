import { ArrowUpCircle, ExternalLink, TriangleAlert } from "lucide-react";
import { useT } from "../lib/i18n";
import { openExternal } from "../lib/platform";
import { installUpdate, RELEASES_URL, useUpdater } from "../lib/updater";
import { Button, IconButton, Modal, Spinner } from "./ui";

export function UpdateButton() {
  const t = useT();
  const phase = useUpdater((s) => s.phase);
  const version = useUpdater((s) => s.version);
  const setDialogOpen = useUpdater((s) => s.setDialogOpen);
  const busy = phase === "downloading" || phase === "installing";
  if (!version || !(phase === "available" || busy || phase === "error")) return null;

  return (
    <IconButton
      label={t("update.available", { version })}
      onClick={() => setDialogOpen(true)}
      className="relative text-accent hover:text-accent"
    >
      {busy ? <Spinner size={14} /> : <ArrowUpCircle size={16} strokeWidth={2} />}
      {!busy && <span className="absolute right-1 top-1 size-1.5 rounded-full bg-accent ring-2 ring-sidebar" />}
    </IconButton>
  );
}

export function UpdateNotice({ currentVersion }: { currentVersion?: string }) {
  const t = useT();
  const { phase, version, seen, dialogOpen, setDialogOpen, markSeen } = useUpdater();
  if (phase !== "available" || !version || version === seen || dialogOpen) return null;

  return (
    <div
      role="status"
      className="anim-pop fixed bottom-5 right-5 z-40 flex w-[300px] gap-3 rounded-lg bg-surface p-3.5 shadow-pop"
    >
      <ArrowUpCircle size={18} strokeWidth={2} className="mt-px shrink-0 text-accent" />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-fg">{t("update.available", { version })}</p>
        {currentVersion && (
          <p className="mt-0.5 text-[12px] text-fg-3">{t("update.current", { version: currentVersion })}</p>
        )}
        <div className="mt-3 flex gap-2">
          <Button variant="primary" onClick={() => setDialogOpen(true)}>
            {t("update.view")}
          </Button>
          <Button variant="ghost" onClick={markSeen}>
            {t("update.later")}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function UpdateDialog({ currentVersion }: { currentVersion?: string }) {
  const t = useT();
  const { dialogOpen, setDialogOpen, phase, version, notes, downloaded, total, error, supported } = useUpdater();
  const busy = phase === "downloading" || phase === "installing";
  const percent = total ? Math.min(100, Math.round((downloaded / total) * 100)) : 0;
  const releaseUrl = version ? `${RELEASES_URL}/tag/v${version}` : RELEASES_URL;

  return (
    <Modal
      open={dialogOpen && version !== null}
      onClose={() => !busy && setDialogOpen(false)}
      title={t("update.title")}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={() => setDialogOpen(false)}>
            {t("common.close")}
          </Button>
          {supported ? (
            <Button variant="primary" busy={busy} onClick={() => void installUpdate()}>
              {phase === "downloading"
                ? t("update.downloading", { percent })
                : phase === "installing"
                  ? t("update.installing")
                  : t("update.install")}
            </Button>
          ) : (
            <Button variant="primary" onClick={() => void openExternal(releaseUrl)}>
              <ExternalLink size={14} />
              {t("update.openReleases")}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between">
          <div className="text-[14px] font-semibold text-fg">
            {version && t("update.available", { version })}
          </div>
          {currentVersion && (
            <span className="tabular text-[12px] text-fg-3">
              {t("update.current", { version: currentVersion })}
            </span>
          )}
        </div>

        <div className="max-h-[260px] overflow-y-auto whitespace-pre-wrap rounded-lg border border-line bg-hover/40 p-3 text-[12.5px] leading-relaxed text-fg-2">
          {notes || t("update.noNotes")}
        </div>

        {phase === "downloading" && (
          <div className="h-1.5 overflow-hidden rounded-full bg-active">
            <div className="h-full bg-accent transition-all" style={{ width: `${percent}%` }} />
          </div>
        )}

        {error && (
          <div className="flex items-center gap-2 rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-[12px] text-danger">
            <TriangleAlert size={14} className="shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </div>
    </Modal>
  );
}
