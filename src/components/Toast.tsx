import { create } from "zustand";

interface ToastItem {
  id: number;
  text: string;
  tone?: "normal" | "error";
}

interface ToastState {
  items: ToastItem[];
  push: (text: string, tone?: "normal" | "error") => void;
  dismiss: (id: number) => void;
}

let seq = 1;

export const useToast = create<ToastState>()((set) => ({
  items: [],
  push: (text, tone = "normal") => {
    const id = seq++;
    set((s) => ({ items: [...s.items.slice(-3), { id, text, tone }] }));
    setTimeout(() => {
      set((s) => ({ items: s.items.filter((i) => i.id !== id) }));
    }, 3600);
  },
  dismiss: (id) => set((s) => ({ items: s.items.filter((i) => i.id !== id) })),
}));

export function toast(text: string, tone: "normal" | "error" = "normal") {
  useToast.getState().push(text, tone);
}

export function ToastHost() {
  const items = useToast((s) => s.items);
  const dismiss = useToast((s) => s.dismiss);
  if (items.length === 0) return null;

  return (
    <div className="pointer-events-none fixed bottom-5 left-1/2 z-[90] flex -translate-x-1/2 flex-col items-center gap-2">
      {items.map((item) => (
        <div
          key={item.id}
          onClick={() => dismiss(item.id)}
          className={
            item.tone === "error"
              ? "anim-pop pointer-events-auto cursor-pointer rounded-lg border border-danger/30 bg-surface px-3.5 py-2 text-[13px] text-danger shadow-pop"
              : "anim-pop pointer-events-auto cursor-pointer rounded-lg border border-line-strong bg-surface px-3.5 py-2 text-[13px] text-fg shadow-pop"
          }
        >
          {item.text}
        </div>
      ))}
    </div>
  );
}
