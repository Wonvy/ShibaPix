import * as Popover from "@radix-ui/react-popover";
import { Check, Palette, X } from "lucide-react";
import { useState } from "react";
import {
  bucketsFromMask,
  COLOR_SWATCHES,
  type ColorId,
  findColorSwatch,
  isLightHex,
  parseColorFilter,
  parseColorPalette,
  toggleColorFilter,
} from "../lib/colors";
import { type MessageKey, useT } from "../lib/i18n";
import { toast } from "./Toast";
import { Button, cx, IconButton, Tip } from "./ui";

const colorLabelKey = (id: ColorId): MessageKey => `color.${id}` as MessageKey;

/**
 * Reusable 12-color swatch picker supporting compact inline strips (for screenshot/filter bars)
 * and comfortable 2×6 swatch grids (for Popover & FilterPanel).
 */
export function ColorSwatchPicker({
  value,
  onChange,
  compact = false,
}: {
  value: string | undefined;
  onChange: (next: string | undefined) => void;
  compact?: boolean;
}) {
  const t = useT();
  const active = parseColorFilter(value);

  return (
    <div
      role="group"
      aria-label={t("filter.color")}
      className={cx(
        compact ? "flex flex-wrap items-center gap-1" : "grid grid-cols-6 gap-2",
      )}
    >
      {COLOR_SWATCHES.map((sw) => {
        const selected = active.includes(sw.id);
        const label = t(colorLabelKey(sw.id));
        const btn = (
          <button
            key={sw.id}
            type="button"
            aria-label={label}
            aria-pressed={selected}
            onClick={() => onChange(toggleColorFilter(value, sw.id))}
            style={{ backgroundColor: sw.hex }}
            className={cx(
              "relative inline-flex items-center justify-center rounded-full transition-transform hover:scale-110",
              compact ? "size-4.5" : "size-6.5",
              sw.id === "white" && "ring-1 ring-inset ring-black/15",
              sw.id === "black" && "ring-1 ring-inset ring-white/20",
              selected && "scale-110 ring-2 ring-accent ring-offset-2 ring-offset-surface",
            )}
          >
            {selected && (
              <Check
                size={compact ? 10 : 13}
                strokeWidth={2.8}
                className={sw.light ? "text-black/80" : "text-white"}
              />
            )}
          </button>
        );
        return compact ? (
          <Tip key={sw.id} label={label} side="bottom">
            {btn}
          </Tip>
        ) : (
          <div key={sw.id} className="flex flex-col items-center gap-1">
            {btn}
            <span
              className={cx(
                "text-[10.5px] leading-none",
                selected ? "font-semibold text-accent" : "text-fg-3",
              )}
            >
              {label}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** TopBar quick color swatch filter popover (1-click access from any gallery or screenshot view). */
export function ColorFilterPopover({
  value,
  onChange,
}: {
  value: string | undefined;
  onChange: (next: string | undefined) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const activeIds = parseColorFilter(value);
  const activeSwatch = activeIds[0] ? findColorSwatch(activeIds[0]) : undefined;

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <IconButton
          label={
            activeSwatch
              ? `${t("filter.color")}: ${t(colorLabelKey(activeSwatch.id))}`
              : t("filter.color")
          }
          active={Boolean(activeSwatch)}
          className="relative"
        >
          <Palette size={15} />
          {activeSwatch && (
            <span
              style={{ backgroundColor: activeSwatch.hex }}
              className="absolute bottom-1 right-1 size-2 rounded-full ring-1 ring-surface"
            />
          )}
        </IconButton>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          collisionPadding={12}
          aria-label={t("filter.color")}
          className="anim-pop z-[50] w-[268px] rounded-xl bg-surface p-3.5 text-[12.5px] text-fg shadow-pop outline-none"
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <span className="font-medium text-fg">{t("filter.colorTitle")}</span>
            {activeSwatch && (
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-[11.5px]"
                onClick={() => {
                  onChange(undefined);
                  setOpen(false);
                }}
              >
                <X size={12} /> {t("filter.colorClear")}
              </Button>
            )}
          </div>
          <ColorSwatchPicker
            value={value}
            onChange={(next) => {
              onChange(next);
              setOpen(false);
            }}
          />
          <p className="mt-3 text-[11px] leading-relaxed text-fg-3">
            {t("filter.colorHint")}
          </p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * Per-photo extracted Color Card ("照片色卡"): displays up to 5 dominant hex swatches
 * (click any swatch to copy its HEX) and optional clickable color bucket tags to filter similar colors.
 */
export function PhotoColorCard({
  palette,
  buckets,
  darkOverlay = false,
  activeColor,
  onFilterColor,
}: {
  palette: string | null | undefined;
  buckets?: number | null;
  darkOverlay?: boolean;
  activeColor?: string;
  onFilterColor?: (id: ColorId) => void;
}) {
  const t = useT();
  const swatches = parseColorPalette(palette);
  const matchedBuckets = bucketsFromMask(buckets);
  if (swatches.length === 0) return null;

  const activeIds = parseColorFilter(activeColor);

  const copyHex = (hex: string) => {
    const upper = hex.toUpperCase();
    void navigator.clipboard.writeText(upper).then(
      () => toast(t("color.copied", { hex: upper })),
      (err) => toast(String(err), "error"),
    );
  };

  return (
    <div className="space-y-2">
      <div
        className={cx(
          "flex h-8 w-full overflow-hidden rounded-lg border",
          darkOverlay ? "border-white/15" : "border-line",
        )}
      >
        {swatches.map((hex, i) => {
          const light = isLightHex(hex);
          const upper = hex.toUpperCase();
          return (
            <Tip key={`${hex}-${i}`} label={t("color.copyTip", { hex: upper })} side="top">
              <button
                type="button"
                aria-label={t("color.copyTip", { hex: upper })}
                onClick={() => copyHex(hex)}
                style={{ backgroundColor: hex }}
                className="group relative flex flex-1 items-end justify-center pb-1 transition-[flex-grow] duration-150 hover:flex-[1.55]"
              >
                <span
                  className={cx(
                    "font-mono text-[9.5px] font-semibold tracking-tight opacity-0 transition-opacity group-hover:opacity-100",
                    light ? "text-black/80" : "text-white/95",
                  )}
                >
                  {upper}
                </span>
              </button>
            </Tip>
          );
        })}
      </div>

      {onFilterColor && matchedBuckets.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {matchedBuckets.map((id) => {
            const sw = findColorSwatch(id);
            if (!sw) return null;
            const selected = activeIds.includes(id);
            return (
              <button
                key={id}
                type="button"
                onClick={() => onFilterColor(id)}
                title={t("color.filterBy", { name: t(colorLabelKey(id)) })}
                className={cx(
                  "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors",
                  selected
                    ? "bg-accent-soft text-accent ring-1 ring-accent/40"
                    : darkOverlay
                      ? "bg-white/10 text-white/85 hover:bg-white/18"
                      : "bg-hover text-fg-2 hover:bg-active hover:text-fg",
                )}
              >
                <span
                  style={{ backgroundColor: sw.hex }}
                  className={cx(
                    "size-2.5 shrink-0 rounded-full",
                    sw.id === "white" && "ring-1 ring-black/20",
                    sw.id === "black" && "ring-1 ring-white/25",
                  )}
                />
                <span>{t(colorLabelKey(id))}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
