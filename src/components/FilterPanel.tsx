import * as Popover from "@radix-ui/react-popover";
import { ListFilter, Sparkles, Star } from "lucide-react";
import { useEffect, useState } from "react";
import { findAlbumByName, isDuplicateAlbumError } from "../lib/albums";
import { type Album, api, type CategoryCounts, type Facets, type Person } from "../lib/api";
import {
  currentFilter,
  dayStart,
  dayValue,
  type MoreFilters,
  type TextDensityPreset,
  textPresetOf,
  textPresetPatch,
} from "../lib/filters";
import { useT } from "../lib/i18n";
import { type CategoryFilter, useUi } from "../lib/store";
import { ColorSwatchPicker } from "./ColorSwatches";
import { toast } from "./Toast";
import { Button, cx, IconButton, Select, TextInput } from "./ui";

const MB = 1024 * 1024;

export function FilterPanel({ categoryCounts }: { categoryCounts: CategoryCounts }) {
  const t = useT();
  const category = useUi((s) => s.categoryFilter);
  const setCategory = useUi((s) => s.setCategoryFilter);
  const rating = useUi((s) => s.ratingFilter);
  const setRating = useUi((s) => s.setRatingFilter);
  const more = useUi((s) => s.moreFilters);
  const setMore = useUi((s) => s.setMoreFilters);
  const clearFilters = useUi((s) => s.clearFilters);
  const navigate = useUi((s) => s.navigate);
  const [open, setOpen] = useState(false);
  const [facets, setFacets] = useState<Facets>({ tags: [], cameras: [], lenses: [] });
  const [persons, setPersons] = useState<Person[]>([]);
  const [existingAlbums, setExistingAlbums] = useState<Album[]>([]);
  const [name, setName] = useState<string | null>(null);
  const foldedPersonIds = useUi((s) => s.foldedPersonIds);
  const shownPersonIds = useUi((s) => s.shownPersonIds);

  useEffect(() => {
    if (!open) return;
    setName(null);
    void api.facets().then(setFacets).catch(console.error);
    void api.listPersons(false).then(setPersons).catch(console.error);
    void api.listAlbums().then(setExistingAlbums).catch(console.error);
  }, [open]);

  const sortedPersons = (() => {
    const folded = new Set(foldedPersonIds);
    const shown = new Set(shownPersonIds);
    const autoRe = /^Person \d+$/;
    const isFolded = (p: Person) =>
      folded.has(p.id) || (!shown.has(p.id) && !p.group_id && autoRe.test(p.name.trim()));
    return [...persons].sort((a, b) => {
      const af = Number(isFolded(a));
      const bf = Number(isFolded(b));
      if (af !== bf) return af - bf;
      return b.media_count - a.media_count;
    });
  })();

  const duplicateAlbum = name !== null ? findAlbumByName(existingAlbums, name) : undefined;

  const active = category !== "all" || rating > 0 || Object.values(more).some((v) => v !== undefined);
  const chatShots = categoryCounts.chat_screenshot ?? 0;
  const categories: [CategoryFilter, number | null][] = [
    ["all", null],
    ["screenshot", (categoryCounts.screenshot ?? 0) + chatShots],
    ["chat_screenshot", chatShots],
    ["chat_media", categoryCounts.chat_media ?? 0],
  ];

  const saveAlbum = async () => {
    if (!name?.trim()) return;
    if (duplicateAlbum) {
      toast(t("albums.nameDuplicate"), "error");
      return;
    }
    try {
      const album = await api.createAlbum(name.trim(), "", currentFilter(useUi.getState()));
      toast(t("smart.saved"));
      setOpen(false);
      clearFilters();
      navigate("albums", { albumId: album.id });
    } catch (err) {
      toast(isDuplicateAlbumError(err) ? t("albums.nameDuplicate") : String(err), "error");
    }
  };

  const pick = (key: "tag" | "camera" | "lens", label: string, list: { name: string; count: number }[]) => {
    const value = more[key];
    // Keep showing what is set, even if nothing has it any more.
    const options = value && !list.some((o) => o.name === value) ? [{ name: value, count: 0 }, ...list] : list;
    return (
      <Row label={label}>
        <Select
          className="w-full"
          aria-label={label}
          disabled={options.length === 0}
          value={value ?? ""}
          onChange={(e) => setMore({ [key]: e.target.value || undefined } as MoreFilters)}
        >
          <option value="">{t(options.length === 0 ? "filter.nothing" : "filter.any")}</option>
          {options.map((o) => (
            <option key={o.name} value={o.name}>
              {o.name} ({o.count})
            </option>
          ))}
        </Select>
      </Row>
    );
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <IconButton label={t("filter.label")} active={active}>
          <ListFilter size={15} />
        </IconButton>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          collisionPadding={12}
          aria-label={t("filter.label")}
          className="anim-pop z-[45] max-h-[80vh] w-[340px] overflow-y-auto rounded-xl bg-surface p-4 text-[13px] text-fg shadow-pop outline-none"
        >
          <div className="mb-3 grid grid-cols-2 gap-1">
            {categories.map(([value, n]) => (
              <button
                key={value}
                type="button"
                aria-pressed={category === value}
                onClick={() => setCategory(value)}
                className={cx(
                  "flex h-8 items-center justify-between rounded-lg px-2.5 text-[12.5px] transition-colors",
                  category === value ? "bg-active font-medium text-fg" : "text-fg-2 hover:bg-hover",
                )}
              >
                {t(`category.${value}`)}
                {n !== null && <span className="tabular text-[11.5px] text-fg-3">{n}</span>}
              </button>
            ))}
          </div>

          <Row label={t("filter.stars")}>
            <div className="flex items-center">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  aria-label={t(n === 5 ? "rating.exact" : "rating.atLeast", { n })}
                  aria-pressed={rating === n}
                  onClick={() => setRating(rating === n ? 0 : n)}
                  className={cx("p-1 transition-colors", n <= rating ? "text-accent" : "text-fg-4 hover:text-fg-2")}
                >
                  <Star size={15} fill={n <= rating ? "currentColor" : "none"} />
                </button>
              ))}
              {rating > 0 && (
                <span className="ml-2 text-[12px] text-fg-3">
                  {t(rating === 5 ? "rating.exact" : "rating.atLeast", { n: rating })}
                </span>
              )}
            </div>
          </Row>
          <Row label={t("filter.person")}>
            <Select
              className="w-full"
              aria-label={t("filter.person")}
              disabled={sortedPersons.length === 0 && !more.person_id}
              value={more.person_id ?? ""}
              onChange={(e) =>
                setMore({
                  person_id: e.target.value || undefined,
                  person_ids: undefined,
                  person_match: undefined,
                })
              }
            >
              <option value="">
                {t(sortedPersons.length === 0 ? "filter.nothing" : "filter.any")}
              </option>
              {sortedPersons.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.media_count})
                </option>
              ))}
            </Select>
          </Row>
          {pick("tag", t("filter.tag"), facets.tags)}
          {pick("camera", t("filter.camera"), facets.cameras)}
          {pick("lens", t("filter.lens"), facets.lenses)}
          <Row label={t("filter.from")}>
            <TextInput
              type="date"
              className="w-full"
              aria-label={t("filter.from")}
              value={dayValue(more.taken_from)}
              onChange={(e) => setMore({ taken_from: dayStart(e.target.value) })}
            />
          </Row>
          <Row label={t("filter.to")}>
            <TextInput
              type="date"
              className="w-full"
              aria-label={t("filter.to")}
              value={dayValue(more.taken_to, -1)}
              onChange={(e) => setMore({ taken_to: dayStart(e.target.value, 1) })}
            />
          </Row>
          <Row label={t("filter.size")}>
            <Select
              className="w-full"
              aria-label={t("filter.size")}
              value={String(more.min_size ?? "")}
              onChange={(e) => setMore({ min_size: Number(e.target.value) || undefined })}
            >
              <option value="">{t("filter.any")}</option>
              {[5, 20, 100, 500, 1024].map((mb) => (
                <option key={mb} value={mb * MB}>
                  {t("filter.larger", { size: mb >= 1024 ? "1 GB" : `${mb} MB` })}
                </option>
              ))}
            </Select>
          </Row>
          <Row label={t("filter.focalBand")}>
            <Select
              className="w-full"
              aria-label={t("filter.focalBand")}
              value={more.focal_band ?? ""}
              onChange={(e) =>
                setMore({
                  focal_band: (e.target.value || undefined) as "wide" | "standard" | "tele" | undefined,
                })
              }
            >
              <option value="">{t("filter.any")}</option>
              <option value="wide">{t("filter.focalWide")}</option>
              <option value="standard">{t("filter.focalStandard")}</option>
              <option value="tele">{t("filter.focalTele")}</option>
            </Select>
          </Row>
          <Row label={t("filter.photoProps")}>
            <div className="flex flex-wrap gap-1.5 py-1">
              {(
                [
                  ["large_aperture", t("filter.largeAperture")],
                  ["has_gps", t("filter.hasGps")],
                  ["edited_only", t("filter.editedOnly")],
                ] as const
              ).map(([key, label]) => {
                const on = Boolean(more[key]);
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setMore({ [key]: on ? undefined : true })}
                    className={cx(
                      "rounded-md border px-2 py-1 text-[11.5px] font-medium transition-colors",
                      on
                        ? "border-accent/50 bg-accent-soft text-accent"
                        : "border-line bg-hover/60 text-fg-2 hover:text-fg",
                    )}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </Row>
          <Row label={t("filter.text")}>
            <Select
              className="w-full"
              aria-label={t("filter.text")}
              value={textPresetOf(more)}
              onChange={(e) => setMore(textPresetPatch(e.target.value as TextDensityPreset))}
            >
              <option value="all">{t("filter.any")}</option>
              <option value="has_text">{t("textFilter.has")}</option>
              <option value="text_heavy">{t("textFilter.heavyHint")}</option>
              <option value="no_text">{t("textFilter.none")}</option>
            </Select>
          </Row>
          <div className="mt-2 border-t border-line pt-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[12.5px] text-fg-3">{t("filter.color")}</span>
              {more.color && (
                <button
                  type="button"
                  onClick={() => setMore({ color: undefined })}
                  className="text-[11.5px] text-fg-3 transition-colors hover:text-fg"
                >
                  {t("filter.colorClear")}
                </button>
              )}
            </div>
            <ColorSwatchPicker
              value={more.color}
              onChange={(color) => setMore({ color })}
            />
          </div>

          {name === null ? (
            <div className="mt-4 flex justify-between">
              <Button size="sm" variant="ghost" disabled={!active} onClick={clearFilters}>
                {t("empty.clearFilters")}
              </Button>
              <Button size="sm" disabled={!active} title={t("smart.hint")} onClick={() => setName("")}>
                <Sparkles size={13} /> {t("smart.save")}
              </Button>
            </div>
          ) : (
            <div className="mt-4">
              <div className="flex gap-2">
                <TextInput
                  autoFocus
                  className="min-w-0 flex-1"
                  placeholder={t("albums.name")}
                  aria-label={t("albums.name")}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && !duplicateAlbum && void saveAlbum()}
                />
                <Button size="sm" variant="primary" disabled={!name.trim() || Boolean(duplicateAlbum)} onClick={() => void saveAlbum()}>
                  {t("common.save")}
                </Button>
              </div>
              {duplicateAlbum && (
                <p className="mt-1.5 text-[12px] text-danger">{t("albums.nameDuplicate")}</p>
              )}
              <p className="mt-2 text-[12px] leading-relaxed text-fg-3">{t("smart.hint")}</p>
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-10 items-center gap-3">
      <span className="w-16 shrink-0 text-[12.5px] text-fg-3">{label}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
