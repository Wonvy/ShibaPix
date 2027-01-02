// ShibaPost-grade base UI primitives: consistent spacing, hairline borders, Radix accessibility.

import * as Context from "@radix-ui/react-context-menu";
import * as Dialog from "@radix-ui/react-dialog";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import * as Tooltip from "@radix-ui/react-tooltip";
import { LoaderCircle, Star, X } from "lucide-react";
import type {
  ButtonHTMLAttributes,
  CSSProperties,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
} from "react";

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

export const ICON = { size: 16, strokeWidth: 1.75 } as const;

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[4px] bg-active px-1 font-sans text-[11px] font-medium text-fg-2">
      {children}
    </kbd>
  );
}

export function Spinner({ size = 14 }: { size?: number }) {
  return <LoaderCircle size={size} strokeWidth={2} className="animate-spin" aria-hidden />;
}

export function Tip({
  label,
  shortcut,
  side = "bottom",
  children,
}: {
  label: string;
  shortcut?: string | string[];
  side?: "top" | "bottom" | "left" | "right";
  children: ReactNode;
}) {
  const shortcuts = shortcut ? (Array.isArray(shortcut) ? shortcut : [shortcut]) : [];
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          side={side}
          sideOffset={6}
          collisionPadding={8}
          className="anim-fade z-[70] flex max-w-[300px] items-center gap-2 rounded-md bg-surface px-2 py-1 text-[12px] leading-snug text-fg shadow-pop"
        >
          {label}
          {shortcuts.length > 0 && (
            <span className="inline-flex items-center gap-1">
              {shortcuts.map((key) => (
                <Kbd key={key}>{key}</Kbd>
              ))}
            </span>
          )}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  shortcut?: string | string[];
  active?: boolean;
  muted?: boolean;
  tipSide?: "top" | "bottom" | "left" | "right";
}

export function IconButton({
  label,
  shortcut,
  active,
  muted,
  tipSide,
  className,
  children,
  ...rest
}: IconButtonProps) {
  return (
    <Tip label={label} shortcut={shortcut} side={tipSide}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={active}
        className={cx(
          "inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-colors",
          "disabled:pointer-events-none disabled:opacity-40",
          active
            ? "bg-active text-accent"
            : cx(muted ? "text-fg-3" : "text-fg-2", "hover:bg-hover hover:text-fg"),
          className,
        )}
        {...rest}
      >
        {children}
      </button>
    </Tip>
  );
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md";
  busy?: boolean;
}

export function Button({
  variant = "secondary",
  size = "md",
  busy,
  className,
  children,
  disabled,
  ...rest
}: ButtonProps) {
  return (
    <button
      type="button"
      disabled={disabled || busy}
      className={cx(
        "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-medium transition",
        size === "sm" ? "h-7 px-2.5 text-[12px]" : "h-8 px-3 text-[13px]",
        "disabled:pointer-events-none disabled:opacity-50",
        variant === "primary" && "bg-accent-strong text-white hover:opacity-90",
        variant === "secondary" && "bg-hover text-fg hover:bg-active",
        variant === "ghost" && "text-fg-2 hover:bg-hover hover:text-fg",
        variant === "danger" && "bg-danger/12 text-danger hover:bg-danger/20",
        className,
      )}
      {...rest}
    >
      {busy && <Spinner />}
      {children}
    </button>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        "relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full transition-colors disabled:opacity-50",
        checked ? "bg-accent-strong" : "bg-line-strong",
      )}
    >
      <span
        className={cx(
          "inline-block size-3.5 rounded-full bg-white shadow-sm transition-transform",
          checked ? "translate-x-[16px]" : "translate-x-[2px]",
        )}
      />
    </button>
  );
}

const inputClass =
  "h-8 rounded-lg border border-line bg-bg px-2.5 text-[13px] text-fg " +
  "placeholder:text-fg-3 outline-none transition-colors " +
  "hover:border-line-strong focus:border-accent disabled:opacity-50";

/** Full width unless the caller sets its own `w-*`. */
const widthClass = (className?: string) => (/(^|\s)w-/.test(className ?? "") ? null : "w-full");

export function TextInput({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      type="text"
      autoComplete="off"
      spellCheck={false}
      className={cx(inputClass, widthClass(className), className)}
      {...rest}
    />
  );
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={cx(inputClass, "pr-7", widthClass(className), className)} {...rest}>
      {children}
    </select>
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[12px] font-medium text-fg-2">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-[12px] leading-relaxed text-fg-3">{hint}</span>}
    </label>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="radiogroup" className="inline-flex rounded-lg bg-hover p-0.5">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          role="radio"
          aria-checked={value === opt.value}
          onClick={() => onChange(opt.value)}
          className={cx(
            "rounded-md px-3 py-1 text-[12px] font-medium transition-colors",
            value === opt.value ? "bg-active text-fg" : "text-fg-2 hover:text-fg",
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

export function Slider({
  value,
  min,
  max,
  step = 1,
  onChange,
  label,
  className,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  label?: string;
  className?: string;
}) {
  const pct = max === min ? 0 : ((value - min) / (max - min)) * 100;
  return (
    <input
      type="range"
      aria-label={label}
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      style={{ "--fill": `${pct}%` } as CSSProperties}
      className={cx("slider", className)}
    />
  );
}

export function Badge({
  children,
  tone = "neutral",
  className,
}: {
  children: ReactNode;
  tone?: "neutral" | "accent" | "success" | "warning" | "danger";
  className?: string;
}) {
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium",
        tone === "neutral" && "bg-hover text-fg-2",
        tone === "accent" && "bg-accent-soft text-accent",
        tone === "success" && "bg-success/15 text-success",
        tone === "warning" && "bg-warning/15 text-warning",
        tone === "danger" && "bg-danger/15 text-danger",
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Modal({
  open,
  onClose,
  title,
  width = "max-w-lg",
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  width?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="anim-fade fixed inset-0 z-50 bg-overlay backdrop-blur-[2px]" />
        <Dialog.Content
          className={cx(
            "anim-pop fixed left-1/2 top-1/2 z-50 flex max-h-[86vh] w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl bg-surface shadow-pop outline-none",
            width,
          )}
        >
          <div className="flex h-13 shrink-0 items-center justify-between px-5 pt-2">
            <Dialog.Title className="text-[15px] font-semibold text-fg">{title}</Dialog.Title>
            <Dialog.Close asChild>
              <button
                type="button"
                className="inline-flex size-7 items-center justify-center rounded-md text-fg-3 hover:bg-hover hover:text-fg"
              >
                <X size={15} />
              </button>
            </Dialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 pt-3">{children}</div>
          {footer && (
            <div className="flex shrink-0 items-center justify-end gap-2 px-5 pb-5">
              {footer}
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function Menu({
  trigger,
  align = "start",
  children,
}: {
  trigger: ReactNode;
  align?: "start" | "center" | "end";
  children: ReactNode;
}) {
  return (
    <Dropdown.Root>
      <Dropdown.Trigger asChild>{trigger}</Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content
          align={align}
          sideOffset={6}
          className="anim-pop z-[65] min-w-[170px] rounded-lg bg-surface p-1 text-[13px] text-fg shadow-pop"
        >
          {children}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}

export function MenuItem({
  onSelect,
  danger,
  disabled,
  children,
}: {
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Dropdown.Item
      disabled={disabled}
      onSelect={onSelect}
      className={cx(
        "flex items-center gap-2 rounded-md px-2.5 py-1.5 text-[13px] outline-none transition-colors data-[disabled]:opacity-40",
        danger
          ? "text-danger data-[highlighted]:bg-danger/12"
          : "text-fg data-[highlighted]:bg-hover",
      )}
    >
      {children}
    </Dropdown.Item>
  );
}

export function MenuSeparator() {
  return <Dropdown.Separator className="my-1 h-px bg-line" />;
}

export function ContextMenu({
  items,
  children,
}: {
  items: ReactNode;
  children: ReactNode;
}) {
  return (
    <Context.Root>
      <Context.Trigger asChild>{children}</Context.Trigger>
      <Context.Portal>
        <Context.Content className="anim-pop z-[65] min-w-[180px] rounded-lg bg-surface p-1 text-[13px] text-fg shadow-pop">
          {items}
        </Context.Content>
      </Context.Portal>
    </Context.Root>
  );
}

export function ContextItem({
  onSelect,
  danger,
  disabled,
  children,
}: {
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Context.Item
      disabled={disabled}
      onSelect={onSelect}
      className={cx(
        "flex items-center gap-2 rounded-md px-2.5 py-1.5 text-[13px] outline-none transition-colors data-[disabled]:opacity-40",
        danger
          ? "text-danger data-[highlighted]:bg-danger/12"
          : "text-fg data-[highlighted]:bg-hover",
      )}
    >
      {children}
    </Context.Item>
  );
}

export function ContextSeparator() {
  return <Context.Separator className="my-1 h-px bg-line" />;
}

/** One muted line plus the page's actions; the page title itself lives in the top bar. */
export function PageHeader({ hint, children }: { hint?: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-6 flex min-h-8 flex-wrap items-center justify-between gap-x-6 gap-y-3">
      <p className="min-w-0 flex-1 basis-60 text-[12.5px] leading-relaxed text-fg-3">{hint}</p>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  hint,
  children,
}: {
  icon: ReactNode;
  title?: string;
  hint?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-8 py-24 text-center">
      <div className="mb-4 text-fg-4">{icon}</div>
      {title && <h2 className="text-[15px] font-medium text-fg">{title}</h2>}
      {hint && <p className="mt-1.5 max-w-sm text-[13px] leading-relaxed text-fg-3">{hint}</p>}
      {children && <div className="mt-6 flex flex-wrap items-center justify-center gap-2">{children}</div>}
    </div>
  );
}

export function SettingRow({
  label,
  hint,
  stacked = false,
  children,
}: {
  label: string;
  hint?: ReactNode;
  stacked?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={cx(
        "border-b border-line py-3 last:border-b-0",
        stacked
          ? "flex flex-col gap-2.5"
          : "flex flex-wrap items-center justify-between gap-x-4 gap-y-2",
      )}
    >
      <div className={stacked ? "min-w-0" : "min-w-[160px] flex-1"}>
        <div className="text-[13px] font-medium text-fg">{label}</div>
        {hint && <div className="mt-0.5 text-[12px] leading-relaxed text-fg-3">{hint}</div>}
      </div>
      <div className={stacked ? "min-w-0" : "max-w-full shrink-0"}>{children}</div>
    </div>
  );
}

/** Five stars; clicking the current rating again clears it. */
export function StarRating({
  value,
  onChange,
  labels,
  className,
}: {
  value: number;
  onChange: (rating: number) => void;
  /** Accessible name for each star, 1 to 5. */
  labels: (stars: number) => string;
  className?: string;
}) {
  return (
    <div className={cx("flex items-center", className)}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          aria-label={labels(n)}
          aria-pressed={value === n}
          onClick={() => onChange(value === n ? 0 : n)}
          className={cx("rounded p-[3px] transition hover:opacity-100", n <= value ? "opacity-100" : "opacity-50")}
        >
          <Star size={15} fill={n <= value ? "currentColor" : "none"} />
        </button>
      ))}
    </div>
  );
}

/** Whether a key press is meant for the page rather than a text field, menu or dialog. */
export function isPageShortcut(e: KeyboardEvent): boolean {
  const target = e.target as HTMLElement;
  return (
    !e.defaultPrevented &&
    !target.closest?.("input:not([type=range]), textarea, select, [contenteditable]") &&
    !document.querySelector('[role="dialog"], [role="menu"]')
  );
}
