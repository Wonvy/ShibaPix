import {
  ArrowUpCircle,
  Copy,
  Download,
  ExternalLink,
  MessageCircle,
  RefreshCw,
  SkipForward,
  Sparkles,
  TriangleAlert,
} from "lucide-react";
import { type MouseEvent, type ReactNode, useMemo } from "react";
import { useLang, useT } from "../lib/i18n";
import { openExternal } from "../lib/platform";
import { extractLocalizedReleaseNotes } from "../lib/releaseNotes";
import { UPDATE_AD_CONTACT_WECHAT, UPDATE_DIALOG_AD } from "../lib/updateAd";
import { checkForUpdate, installUpdate, RELEASES_URL, useUpdater } from "../lib/updater";
import { toast } from "./Toast";
import { Button, cx, IconButton, Modal, Spinner, Tip } from "./ui";

function renderInlineMarkdown(text: string): ReactNode[] {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, i) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code
          key={i}
          className="rounded bg-active px-1 py-0.5 font-mono text-[11px] text-fg"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={i} className="font-semibold text-fg">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return part;
  });
}

export function ReleaseNotesView({
  text,
  emptyText,
}: {
  text: string;
  emptyText?: string;
}) {
  const trimmed = text.trim();
  if (!trimmed) {
    return emptyText ? <p className="text-[12.5px] text-fg-3">{emptyText}</p> : null;
  }

  const lines = trimmed.replace(/\r\n/g, "\n").split("\n");
  return (
    <div className="space-y-1.5 text-[12.5px] leading-relaxed text-fg-2">
      {lines.map((line, i) => {
        const t = line.trim();
        if (!t) return <div key={i} className="h-1" />;
        if (/^-{3,}$/.test(t)) return <hr key={i} className="my-2 border-line" />;
        if (t.startsWith("## ")) {
          return (
            <h3 key={i} className="pt-2 first:pt-0 text-[13px] font-semibold text-fg">
              {renderInlineMarkdown(t.slice(3))}
            </h3>
          );
        }
        if (t.startsWith("### ")) {
          return (
            <h4 key={i} className="pt-1.5 first:pt-0 text-[12px] font-semibold text-fg-2">
              {renderInlineMarkdown(t.slice(4))}
            </h4>
          );
        }
        if (t.startsWith("- ") || t.startsWith("* ")) {
          return (
            <div key={i} className="flex items-start gap-2 pl-0.5">
              <span className="mt-[7px] size-1.5 shrink-0 rounded-full bg-accent/70" />
              <span className="min-w-0 flex-1">{renderInlineMarkdown(t.slice(2))}</span>
            </div>
          );
        }
        return <p key={i}>{renderInlineMarkdown(t)}</p>;
      })}
    </div>
  );
}

function UpdateAdSlotBanner() {
  const t = useT();
  const imageUrl = UPDATE_DIALOG_AD.imageUrl.trim();
  const linkUrl = UPDATE_DIALOG_AD.linkUrl.trim();
  const hasLink = /^https?:\/\//i.test(linkUrl);
  const title = UPDATE_DIALOG_AD.title?.trim() || "";

  const openAd = () => {
    if (hasLink) void openExternal(linkUrl);
  };

  const copyContactWechat = (e: MouseEvent) => {
    e.stopPropagation();
    void navigator.clipboard.writeText(UPDATE_AD_CONTACT_WECHAT).then(
      () => toast(t("update.adWechatCopied", { id: UPDATE_AD_CONTACT_WECHAT })),
      (err) => toast(String(err), "error"),
    );
  };

  if (imageUrl) {
    return (
      <div
        role={hasLink ? "button" : undefined}
        tabIndex={hasLink ? 0 : undefined}
        title={title || undefined}
        onClick={hasLink ? openAd : undefined}
        onKeyDown={
          hasLink
            ? (e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  openAd();
                }
              }
            : undefined
        }
        className={cx(
          "group relative aspect-video w-full overflow-hidden rounded-xl border border-line bg-hover",
          hasLink && "cursor-pointer",
        )}
      >
        <img
          src={imageUrl}
          alt={title || t("update.adTag")}
          draggable={false}
          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
        />
        <span className="pointer-events-none absolute right-2 top-2 rounded-full bg-black/55 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">
          {t("update.adTag")}
        </span>
        {hasLink && (
          <span className="pointer-events-none absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-full bg-black/65 px-2.5 py-1 text-[11px] font-medium text-white opacity-0 backdrop-blur-sm transition-opacity group-hover:opacity-100">
            {t("update.adVisit")}
            <ExternalLink size={11} />
          </span>
        )}
      </div>
    );
  }

  return (
    <div
      role={hasLink ? "button" : undefined}
      tabIndex={hasLink ? 0 : undefined}
      title={title || undefined}
      onClick={hasLink ? openAd : undefined}
      onKeyDown={
        hasLink
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                openAd();
              }
            }
          : undefined
      }
      className={cx(
        "flex aspect-video w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-line-strong bg-hover/55 px-4 py-3 text-center transition-colors",
        hasLink && "cursor-pointer hover:border-accent/60 hover:bg-hover",
      )}
    >
      <div className="flex items-center gap-2">
        <span className="rounded bg-active px-1.5 py-0.5 font-mono text-[10px] font-medium text-fg-3">
          16:9
        </span>
        <span className="text-[13px] font-medium tracking-wide text-fg-2">
          {t("update.adForRent")}
        </span>
      </div>
      <button
        type="button"
        onClick={copyContactWechat}
        className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface/85 px-2.5 py-1 text-[11.5px] text-fg-3 transition-colors hover:border-line-strong hover:text-fg"
      >
        <MessageCircle size={12} />
        <span className="text-[11.5px] font-medium">
          {t("update.adContactWechat", { id: UPDATE_AD_CONTACT_WECHAT })}
        </span>
        <Copy size={11} className="opacity-60" />
      </button>
    </div>
  );
}

export function UpdateButton() {
  const t = useT();
  const phase = useUpdater((s) => s.phase);
  const version = useUpdater((s) => s.version);
  const skippedVersion = useUpdater((s) => s.skippedVersion);
  const setDialogOpen = useUpdater((s) => s.setDialogOpen);
  const busy = phase === "downloading" || phase === "installing";
  if (!version || version === skippedVersion || !(phase === "available" || busy || phase === "error")) {
    return null;
  }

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

export function VersionUpdatePill({
  currentVersion,
  collapsed = false,
}: {
  currentVersion: string;
  collapsed?: boolean;
}) {
  const t = useT();
  const phase = useUpdater((s) => s.phase);
  const version = useUpdater((s) => s.version);
  const downloaded = useUpdater((s) => s.downloaded);
  const total = useUpdater((s) => s.total);
  const skippedVersion = useUpdater((s) => s.skippedVersion);
  const setDialogOpen = useUpdater((s) => s.setDialogOpen);

  const busy = phase === "downloading" || phase === "installing";
  const checking = phase === "checking";
  const hasActiveUpdate = Boolean(version && (phase === "available" || busy) && version !== skippedVersion);
  const percent = total ? Math.min(100, Math.round((downloaded / total) * 100)) : 0;

  const tooltip = checking
    ? t("update.checking")
    : phase === "downloading"
      ? t("update.downloading", { percent })
      : phase === "installing"
        ? t("update.installing")
        : hasActiveUpdate && version
          ? t("update.availableTooltip", { ver: version })
          : t("update.checkTooltip", { ver: currentVersion });

  const handleClick = async () => {
    if (hasActiveUpdate || busy) {
      setDialogOpen(true);
      return;
    }
    const res = await checkForUpdate(true);
    if (res === "latest") {
      toast(t("update.upToDate", { ver: currentVersion }));
    } else if (res === "error") {
      const err = useUpdater.getState().error;
      if (err) toast(t("update.error", { error: err }), "error");
    }
  };

  if (collapsed) {
    return (
      <Tip label={tooltip} side="right">
        <button
          type="button"
          onClick={() => void handleClick()}
          disabled={checking}
          aria-label={tooltip}
          className={cx(
            "relative flex h-8 w-full items-center justify-center rounded-lg transition-colors disabled:opacity-60",
            hasActiveUpdate || busy
              ? "bg-accent-soft text-accent hover:opacity-90"
              : "text-fg-3 hover:bg-hover hover:text-fg",
          )}
        >
          {checking || busy ? (
            <Spinner size={13} />
          ) : hasActiveUpdate ? (
            <>
              <ArrowUpCircle size={15} strokeWidth={2} />
              <span className="absolute right-1.5 top-1.5 size-1.5 animate-pulse rounded-full bg-accent" />
            </>
          ) : (
            <span className="tabular truncate px-0.5 font-mono text-[10px] font-medium leading-none">
              v{currentVersion}
            </span>
          )}
        </button>
      </Tip>
    );
  }

  return (
    <Tip label={tooltip} side="right">
      <button
        type="button"
        onClick={() => void handleClick()}
        disabled={checking}
        className={cx(
          "group flex h-8 w-full items-center justify-between gap-2 rounded-lg px-2 text-[12px] transition-colors disabled:opacity-60",
          hasActiveUpdate || busy
            ? "bg-accent-soft font-medium text-accent hover:opacity-90"
            : "text-fg-3 hover:bg-hover hover:text-fg",
        )}
      >
        {checking ? (
          <span className="flex min-w-0 items-center gap-2">
            <Spinner size={13} />
            <span className="truncate">{t("update.checking")}</span>
          </span>
        ) : busy ? (
          <span className="flex min-w-0 items-center gap-2">
            <Spinner size={13} />
            <span className="truncate">
              {phase === "downloading"
                ? t("update.downloading", { percent })
                : t("update.installing")}
            </span>
          </span>
        ) : hasActiveUpdate && version ? (
          <>
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-accent" />
              <span className="tabular truncate font-mono text-[11.5px]">
                v{currentVersion} → v{version}
              </span>
            </span>
            <span className="shrink-0 rounded bg-accent-strong px-1.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-wide text-white">
              NEW
            </span>
          </>
        ) : (
          <>
            <span className="tabular truncate font-mono text-[11.5px]">v{currentVersion}</span>
            <span className="flex shrink-0 items-center gap-1 text-[11px] opacity-70 transition-opacity group-hover:opacity-100">
              <RefreshCw size={11.5} />
              <span>{t("update.check")}</span>
            </span>
          </>
        )}
      </button>
    </Tip>
  );
}

export function UpdateNotice({ currentVersion }: { currentVersion?: string }) {
  const t = useT();
  const { phase, version, seen, skippedVersion, dialogOpen, setDialogOpen, markSeen, skipVersion } = useUpdater();
  if (phase !== "available" || !version || version === seen || version === skippedVersion || dialogOpen) {
    return null;
  }

  return (
    <div
      role="status"
      className="anim-pop fixed bottom-5 right-5 z-40 flex w-[316px] gap-3 rounded-xl border border-line bg-surface p-3.5 shadow-pop"
    >
      <ArrowUpCircle size={18} strokeWidth={2} className="mt-px shrink-0 text-accent" />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-fg">{t("update.available", { version })}</p>
        {currentVersion && (
          <p className="mt-0.5 text-[12px] text-fg-3">{t("update.current", { version: currentVersion })}</p>
        )}
        <div className="mt-3 flex items-center gap-1.5">
          <Button size="sm" variant="primary" onClick={() => setDialogOpen(true)}>
            {t("update.view")}
          </Button>
          <Button size="sm" variant="ghost" onClick={markSeen}>
            {t("update.later")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto text-fg-3 hover:text-fg"
            onClick={() => {
              skipVersion();
              toast(t("update.skippedNotice", { ver: version }));
            }}
          >
            {t("update.skipShort")}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function UpdateDialog({ currentVersion }: { currentVersion?: string }) {
  const t = useT();
  const lang = useLang();
  const {
    dialogOpen,
    setDialogOpen,
    phase,
    version,
    notes,
    publishedAt,
    downloaded,
    total,
    error,
    supported,
    skipVersion,
  } = useUpdater();
  const busy = phase === "downloading" || phase === "installing";
  const percent = total ? Math.min(100, Math.round((downloaded / total) * 100)) : 0;
  const releaseUrl = version ? `${RELEASES_URL}/tag/v${version}` : RELEASES_URL;

  const parsed = useMemo(
    () =>
      extractLocalizedReleaseNotes(notes, lang, {
        targetVersion: version,
        currentVersion,
      }),
    [notes, lang, version, currentVersion],
  );
  const displayDate = parsed.publishedDate || (publishedAt ? publishedAt.slice(0, 10) : null);

  return (
    <Modal
      open={dialogOpen && version !== null}
      onClose={() => !busy && setDialogOpen(false)}
      title={t("update.title")}
      width="max-w-lg"
      footer={
        <>
          {version && (
            <Button
              variant="ghost"
              disabled={busy}
              className="mr-auto text-fg-3 hover:text-fg"
              onClick={() => {
                skipVersion();
                toast(t("update.skippedNotice", { ver: version }));
              }}
            >
              <SkipForward size={14} />
              {t("update.skipVersion")}
            </Button>
          )}
          <Button variant="ghost" disabled={busy} onClick={() => setDialogOpen(false)}>
            {t("update.later")}
          </Button>
          {supported ? (
            <Button variant="primary" busy={busy} onClick={() => void installUpdate()}>
              {!busy && <Download size={14} />}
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-2.5 py-1 tabular text-[12px] font-semibold text-accent">
            <Sparkles size={13} />
            {currentVersion && version
              ? t("update.versionChange", { cur: currentVersion, latest: version })
              : version
                ? t("update.available", { version })
                : ""}
          </span>
          {displayDate && (
            <span className="tabular text-[11.5px] text-fg-3">
              {t("update.publishedAt", { date: displayDate })}
            </span>
          )}
        </div>

        <UpdateAdSlotBanner />

        <div className="max-h-[220px] overflow-y-auto rounded-xl border border-line bg-hover/70 p-4">
          <ReleaseNotesView text={parsed.notes} emptyText={t("update.noNotes")} />
        </div>

        {phase === "downloading" && (
          <div className="h-1.5 overflow-hidden rounded-full bg-active">
            <div className="h-full bg-accent transition-all" style={{ width: `${percent}%` }} />
          </div>
        )}

        {error && (
          <div className="flex items-center gap-2 rounded-lg bg-danger/10 px-3 py-2 text-[12px] text-danger">
            <TriangleAlert size={14} className="shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </div>
    </Modal>
  );
}
