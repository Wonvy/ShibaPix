import { create } from "zustand";
import { useUi } from "../lib/store";

export interface ToastAction {
  label: string;
  onClick: () => void | Promise<void>;
}

interface ToastItem {
  id: number;
  text: string;
  tone?: "normal" | "error";
  action?: ToastAction;
}

interface ToastState {
  items: ToastItem[];
  push: (text: string, tone?: "normal" | "error", action?: ToastAction) => void;
  dismiss: (id: number) => void;
}

let seq = 1;

export const useToast = create<ToastState>()((set) => ({
  items: [],
  push: (text, tone = "normal", action) => {
    const id = seq++;
    set((s) => ({ items: [...s.items.slice(-3), { id, text, tone, action }] }));
    setTimeout(
      () => {
        set((s) => ({ items: s.items.filter((i) => i.id !== id) }));
      },
      action ? 6000 : 3600,
    );
  },
  dismiss: (id) => set((s) => ({ items: s.items.filter((i) => i.id !== id) })),
}));

export function toast(text: string, tone: "normal" | "error" = "normal", action?: ToastAction) {
  useToast.getState().push(text, tone, action);
}

export function ToastHost() {
  const items = useToast((s) => s.items);
  const dismiss = useToast((s) => s.dismiss);
  // Not over the bar with the actions for selected photos.
  const raised = useUi((s) => s.selectedIds.length > 0);
  if (items.length === 0) return null;

  return (
    <div
      className={`pointer-events-none fixed left-1/2 z-[90] flex -translate-x-1/2 flex-col items-center gap-2 ${raised ? "bottom-20" : "bottom-5"}`}
    >
      {items.map((item) => (
        <div
          key={item.id}
          onClick={() => dismiss(item.id)}
          className={
            item.tone === "error"
              ? "anim-pop pointer-events-auto flex cursor-pointer items-center gap-2.5 rounded-lg border border-line bg-surface px-3.5 py-2 text-[13px] text-danger shadow-pop"
              : "anim-pop pointer-events-auto flex cursor-pointer items-center gap-2.5 rounded-lg border border-line bg-surface px-3.5 py-2 text-[13px] text-fg shadow-pop"
          }
        >
          <span>{item.text}</span>
          {item.action && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                dismiss(item.id);
                void item.action?.onClick();
              }}
              className="rounded-md bg-accent-soft px-2 py-0.5 text-[12px] font-semibold text-accent transition-colors hover:bg-accent hover:text-white"
            >
              {item.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
