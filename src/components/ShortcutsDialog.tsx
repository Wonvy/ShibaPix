import { type MessageKey, useT } from "../lib/i18n";
import { useUi } from "../lib/store";
import { Kbd, Modal } from "./ui";

const GROUPS: { title: MessageKey; rows: [string[], MessageKey][] }[] = [
  {
    title: "keys.grid",
    rows: [
      [["1", "–", "5"], "keys.rate"],
      [["0"], "keys.unrate"],
      [["F"], "keys.favorite"],
      [["Space"], "keys.preview"],
      [["Enter"], "keys.open"],
      [["P"], "slideshow.start"],
      [["K"], "compare.shortcut"],
      [["S"], "studio.open"],
      [["T"], "tags.edit"],
      [["Ctrl", "A"], "topbar.selectAll"],
      [["Shift", "Click"], "keys.range"],
      [["Esc"], "topbar.clearSelection"],
      [["Delete"], "batch.delete"],
      [["Ctrl", "Wheel"], "keys.tileSize"],
      [["+", "/", "-"], "keys.tileSize"],
      [["I"], "topbar.inspector"],
      [["Ctrl", "F"], "keys.search"],
      [["?"], "keys.title"],
    ],
  },
  {
    title: "keys.viewer",
    rows: [
      [["←", "→", "/", "Wheel"], "keys.step"],
      [["1", "–", "5"], "keys.rate"],
      [["0"], "keys.unrate"],
      [["F"], "keys.favorite"],
      [["Space"], "keys.viewerSpace"],
      [["I"], "keys.info"],
      [["W"], "weather.visualToggle"],
      [["R"], "timeRuler.toggle"],
      [["Ctrl", "Wheel", "/", "+/-"], "keys.zoom"],
      [["Z"], "keys.zoomToggle"],
      [["P"], "slideshow.start"],
      [["S"], "studio.open"],
      [["E"], "edit.title"],
      [["C"], "videoFrame.capture"],
      [["L"], "live.play"],
      [["O"], "batch.reveal"],
      [["Delete"], "batch.delete"],
      [["Esc"], "lightbox.close"],
    ],
  },
  {
    title: "slideshow.start",
    rows: [
      [["Space"], "keys.playPause"],
      [["←", "→"], "keys.step"],
      [["F11"], "slideshow.fullscreen"],
      [["Esc"], "common.close"],
    ],
  },
];

export function ShortcutsDialog() {
  const t = useT();
  const open = useUi((s) => s.shortcutsOpen);
  const setOpen = useUi((s) => s.setShortcutsOpen);
  return (
    <Modal open={open} onClose={() => setOpen(false)} title={t("keys.title")} width="max-w-2xl">
      <p className="mb-4 text-[12.5px] text-fg-3">{t("keys.hint")}</p>
      <div className="gap-x-10 sm:columns-2">
        {GROUPS.map((group) => (
          <section key={group.title} className="mb-5 break-inside-avoid">
            <h3 className="mb-1.5 text-[12px] font-medium text-fg-3">{t(group.title)}</h3>
            {group.rows.map(([keys, label]) => (
              <div key={label} className="flex h-7 items-center justify-between gap-4 text-[13px] text-fg">
                <span className="truncate">{t(label)}</span>
                <span className="flex shrink-0 items-center gap-1">
                  {keys.map((k) => (k === "–" || k === "/" ? <span key={k} className="text-fg-3">{k}</span> : <Kbd key={k}>{k}</Kbd>))}
                </span>
              </div>
            ))}
          </section>
        ))}
      </div>
    </Modal>
  );
}
