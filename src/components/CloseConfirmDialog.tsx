import { ArrowDownToLine, Check, Power } from "lucide-react";
import { useEffect, useState } from "react";
import { useT } from "../lib/i18n";
import { hideToTray, quitApp, syncClosePolicy } from "../lib/platform";
import { useUi } from "../lib/store";
import { Button, cx, Modal } from "./ui";

export function CloseConfirmDialog() {
  const t = useT();
  const open = useUi((s) => s.closePromptOpen);
  const closeBehavior = useUi((s) => s.closeBehavior);
  const applyCloseChoice = useUi((s) => s.applyCloseChoice);
  const setClosePromptOpen = useUi((s) => s.setClosePromptOpen);

  const [choice, setChoice] = useState<"tray" | "quit">("tray");
  const [remember, setRemember] = useState(true);

  useEffect(() => {
    if (!open) return;
    setChoice(closeBehavior === "quit" ? "quit" : "tray");
    setRemember(closeBehavior !== "ask");
  }, [open, closeBehavior]);

  const confirm = async () => {
    applyCloseChoice(choice, remember);
    await syncClosePolicy(remember ? choice : "ask");
    if (choice === "tray") {
      await hideToTray();
    } else {
      await quitApp();
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => setClosePromptOpen(false)}
      title={t("close.title")}
      width="max-w-md"
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <label className="flex cursor-pointer select-none items-center gap-2 text-[12.5px] text-fg-2 hover:text-fg">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
              className="size-3.5 cursor-pointer accent-[var(--accent)]"
            />
            <span>{t("close.remember")}</span>
          </label>
          <div className="flex shrink-0 items-center gap-2">
            <Button onClick={() => setClosePromptOpen(false)}>{t("common.cancel")}</Button>
            <Button variant="primary" onClick={() => void confirm()}>
              {t("common.confirm")}
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-3">
        <p className="text-[12.5px] leading-relaxed text-fg-2">{t("close.subtitle")}</p>

        <div className="space-y-2">
          {(
            [
              {
                id: "tray",
                title: t("close.toTray"),
                hint: t("close.toTrayHint"),
                icon: ArrowDownToLine,
              },
              {
                id: "quit",
                title: t("close.quit"),
                hint: t("close.quitHint"),
                icon: Power,
              },
            ] as const
          ).map(({ id, title, hint, icon: Icon }) => {
            const active = choice === id;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={active}
                onClick={() => setChoice(id)}
                className={cx(
                  "flex w-full items-start gap-3 rounded-xl border p-3 text-left transition-colors",
                  active
                    ? "border-accent bg-accent-soft/25 text-fg"
                    : "border-line bg-hover/40 text-fg-2 hover:border-line-strong hover:bg-hover hover:text-fg",
                )}
              >
                <div
                  className={cx(
                    "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg",
                    active ? "bg-accent text-white" : "bg-active text-fg-2",
                  )}
                >
                  <Icon size={15} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-medium text-fg">{title}</span>
                    {active && <Check size={14} className="shrink-0 text-accent" />}
                  </div>
                  <p className="mt-0.5 text-[11.5px] leading-relaxed text-fg-3">{hint}</p>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}
