import { Plus, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, type NameCount } from "../lib/api";
import { useT } from "../lib/i18n";
import { useUi } from "../lib/store";
import { toast } from "./Toast";
import { Button, Modal, TextInput } from "./ui";

/** Tags of one or several photos. Changes are saved at once. */
export function TagEditor({ ids, autoFocus, onChanged }: { ids: string[]; autoFocus?: boolean; onChanged?: () => void }) {
  const t = useT();
  const [tags, setTags] = useState<NameCount[]>([]);
  const [known, setKnown] = useState<NameCount[]>([]);
  const [text, setText] = useState("");
  const key = ids.join();

  const load = useCallback(async () => {
    const wanted = key.split(",");
    const [mine, all] = await Promise.all([api.tagsOf(wanted), api.facets()]);
    setTags(mine);
    setKnown(all.tags);
  }, [key]);
  useEffect(() => {
    setTags([]);
    void load().catch(console.error);
  }, [load]);

  const change = async (add: string[], remove: string[]) => {
    try {
      await api.updateTags(ids, add, remove);
      setText("");
      await load();
      onChanged?.();
    } catch (err) {
      toast(String(err), "error");
    }
  };
  // Several at once, separated by commas of either kind.
  const add = () => {
    const names = text.split(/[,，、;；]/).map((s) => s.trim()).filter(Boolean);
    if (names.length > 0) void change(names, []);
  };

  const query = text.trim().toLowerCase();
  const suggestions = known
    .filter((k) => !tags.some((m) => m.name === k.name && m.count === ids.length))
    .filter((k) => !query || k.name.toLowerCase().includes(query))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  return (
    <div className="space-y-2">
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {tags.map((tag) => (
            <span key={tag.name} className="flex items-center gap-1 rounded-full bg-hover py-1 pl-2.5 pr-1.5 text-[12px] text-fg">
              {tag.name}
              {ids.length > 1 && tag.count < ids.length && (
                <span className="tabular text-fg-3">
                  {tag.count}/{ids.length}
                </span>
              )}
              <button
                type="button"
                aria-label={t("tags.remove", { tag: tag.name })}
                onClick={() => void change([], [tag.name])}
                className="rounded-full p-0.5 text-fg-3 hover:bg-active hover:text-fg"
              >
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      )}
      <TextInput
        className="w-full"
        autoFocus={autoFocus}
        value={text}
        placeholder={t("tags.add")}
        aria-label={t("tags.add")}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          // Not while an input method is still composing.
          if (e.key === "Enter" && !e.nativeEvent.isComposing) add();
        }}
        onBlur={add}
      />
      {suggestions.length > 0 && (autoFocus || query) && (
        <div className="flex flex-wrap gap-1.5">
          {suggestions.map((s) => (
            <button
              key={s.name}
              type="button"
              // Before the field loses focus, which would add the half-typed text.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void change([s.name], [])}
              className="flex items-center gap-1 rounded-full px-2 py-1 text-[12px] text-fg-3 hover:bg-hover hover:text-fg"
            >
              <Plus size={11} /> {s.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Renames or deletes the tag that is being shown. */
export function TagManager({ tag }: { tag: string }) {
  const t = useT();
  const setMoreFilters = useUi((s) => s.setMoreFilters);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(tag);
  const run = async (work: Promise<unknown>, next: string | undefined) => {
    try {
      await work;
      setOpen(false);
      setMoreFilters({ tag: next });
    } catch (err) {
      toast(String(err), "error");
    }
  };
  const wanted = name.trim();
  const rename = () => {
    if (wanted && wanted !== tag) void run(api.renameTag(tag, wanted), wanted);
  };
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          setName(tag);
          setOpen(true);
        }}
      >
        {t("tags.manage")}
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={t("tags.manage")}
        width="max-w-sm"
        footer={
          <>
            <Button variant="danger" className="mr-auto" onClick={() => void run(api.deleteTag(tag), undefined)}>
              {t("tags.delete")}
            </Button>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" disabled={!wanted || wanted === tag} onClick={rename}>
              {t("tags.rename")}
            </Button>
          </>
        }
      >
        <TextInput
          autoFocus
          className="w-full"
          aria-label={t("tags.label")}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && rename()}
        />
        <p className="mt-3 text-[12.5px] leading-relaxed text-fg-3">{t("tags.manageHint")}</p>
      </Modal>
    </>
  );
}
