import { useEffect, useState } from "react";
import { useT } from "../lib/i18n";
import { hasWindowControls, isTauri, WINDOW_CONTROLS_WIDTH } from "../lib/platform";
import { useUi } from "../lib/store";
import { cx } from "./ui";

async function currentWindow() {
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  return getCurrentWindow();
}

export function WindowControls() {
  const t = useT();
  const [maximized, setMaximized] = useState(false);
  const overLightbox = useUi((s) => s.lightboxMediaId !== null);
  const hidden = useUi((s) => s.fullscreen);

  useEffect(() => {
    if (!hasWindowControls || !isTauri) return;
    let unlisten: (() => void) | undefined;
    let alive = true;
    void currentWindow().then(async (win) => {
      const update = () => void win.isMaximized().then((m) => alive && setMaximized(m));
      update();
      const stop = await win.onResized(update);
      if (alive) unlisten = stop;
      else stop();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  if (!hasWindowControls || hidden) return null;

  const run = (action: "minimize" | "toggleMaximize" | "close") => {
    if (!isTauri) return;
    void currentWindow().then((win) => win[action]());
  };

  return (
    <div
      className={cx("fixed right-0 top-0 z-[55] flex h-12", overLightbox ? "text-white/80" : "text-fg-2")}
      style={{ width: WINDOW_CONTROLS_WIDTH }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <Caption label={t("window.minimize")} onClick={() => run("minimize")}>
        <path d="M0 5.5h10" />
      </Caption>
      <Caption
        label={maximized ? t("window.restore") : t("window.maximize")}
        onClick={() => run("toggleMaximize")}
      >
        {maximized ? (
          <>
            <rect x="0.5" y="2.5" width="7" height="7" rx="1" />
            <path d="M2.5 2.5V1.5a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-1" />
          </>
        ) : (
          <rect x="0.5" y="0.5" width="9" height="9" rx="1" />
        )}
      </Caption>
      <Caption label={t("window.close")} danger onClick={() => run("close")}>
        <path d="M0.5 0.5l9 9M9.5 0.5l-9 9" />
      </Caption>
    </div>
  );
}

function Caption({
  label,
  danger = false,
  onClick,
  children,
}: {
  label: string;
  danger?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cx(
        "flex h-full w-[46px] items-center justify-center transition-colors",
        danger ? "hover:bg-[#c42b1c] hover:text-white active:bg-[#c42b1c]/85" : "hover:bg-hover active:bg-active",
      )}
    >
      <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1" aria-hidden>
        {children}
      </svg>
    </button>
  );
}
