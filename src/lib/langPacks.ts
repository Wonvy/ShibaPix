import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { LangPack } from "./langPack";

interface LangPacksState {
  packs: LangPack[];
  add: (pack: LangPack) => void;
  remove: (code: string) => void;
}

export const useLangPacks = create<LangPacksState>()(
  persist(
    (set) => ({
      packs: [],
      add: (pack) =>
        set((s) => ({
          packs: [...s.packs.filter((p) => p.code.toLowerCase() !== pack.code.toLowerCase()), pack],
        })),
      remove: (code) =>
        set((s) => ({
          packs: s.packs.filter((p) => p.code.toLowerCase() !== code.toLowerCase()),
        })),
    }),
    { name: "shibapix.langPacks" },
  ),
);
