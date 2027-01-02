import type { GridItem } from "./api";

export type StackKind = "raw_pair" | "burst";

export interface PhotoStackMeta {
  key: string;
  kind: StackKind;
  count: number;
  memberIds: string[];
  expanded: boolean;
  isLead: boolean;
}

export interface StackedGallery {
  visibleItems: GridItem[];
  byId: Map<string, PhotoStackMeta>;
  stackCount: number;
  hiddenCount: number;
}

const MAX_BURST_GAP_SECS = 2;
const MAX_RAW_PAIR_GAP_SECS = 5;
const MAX_BURST_SIZE = 16;

function normalizedStem(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  const stem = (dot > 0 ? fileName.slice(0, dot) : fileName).trim().toLowerCase();
  return stem;
}

function isEligibleForBurst(item: GridItem): boolean {
  if (item.media_type !== "image") return false;
  if (item.category === "screenshot" || item.category === "chat_screenshot") return false;
  return true;
}

function sameOrientation(a: GridItem, b: GridItem): boolean {
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return true;
  const aPortrait = a.height > a.width;
  const bPortrait = b.height > b.width;
  return aPortrait === bPortrait;
}

function pickRepresentative(members: GridItem[], kind: StackKind): GridItem {
  let best = members[0]!;
  const score = (m: GridItem): number => {
    let s = 0;
    if (m.is_favorite) s += 1_000_000;
    s += m.rating * 100_000;
    if (kind === "raw_pair") {
      // Prefer developed JPEG/HEIC as visual cover for RAW+JPG pairs unless RAW is rated higher
      if (m.format !== "raw") s += 10_000;
    } else {
      const mp = Math.min(9_000, Math.round((m.width * m.height) / 10_000));
      const kb = Math.min(999, Math.round(m.size_bytes / 20_480));
      s += mp + kb / 1000;
    }
    return s;
  };
  let bestScore = score(best);
  for (let i = 1; i < members.length; i++) {
    const cand = members[i]!;
    const cs = score(cand);
    if (cs > bestScore) {
      best = cand;
      bestScore = cs;
    }
  }
  return best;
}

/**
 * Group chronologically sorted `GridItem[]` into collapsible RAW+JPEG pairs and rapid burst stacks
 * in a single O(N) pass. Non-image media and screenshots remain standalone items.
 */
export function buildPhotoStacks(
  items: GridItem[],
  enabled: boolean,
  expandedKeys: ReadonlySet<string>,
): StackedGallery {
  if (!enabled || items.length < 2) {
    return {
      visibleItems: items,
      byId: new Map(),
      stackCount: 0,
      hiddenCount: 0,
    };
  }

  const visibleItems: GridItem[] = [];
  const byId = new Map<string, PhotoStackMeta>();
  let stackCount = 0;
  let hiddenCount = 0;

  let i = 0;
  while (i < items.length) {
    const cur = items[i]!;
    if (cur.media_type !== "image") {
      visibleItems.push(cur);
      i++;
      continue;
    }

    // 1. Check immediate RAW + JPEG/HEIC twin pair (or triplet) sharing the exact camera file stem
    const curStem = normalizedStem(cur.file_name);
    if (curStem.length > 0 && i + 1 < items.length) {
      const twinGroup: GridItem[] = [cur];
      let j = i + 1;
      while (j < items.length && twinGroup.length < 4) {
        const next = items[j]!;
        if (
          next.media_type === "image" &&
          normalizedStem(next.file_name) === curStem &&
          Math.abs(next.taken_at - cur.taken_at) <= MAX_RAW_PAIR_GAP_SECS
        ) {
          twinGroup.push(next);
          j++;
        } else {
          break;
        }
      }
      const hasRaw = twinGroup.some((m) => m.format === "raw");
      const hasNonRaw = twinGroup.some((m) => m.format !== "raw");
      if (twinGroup.length >= 2 && hasRaw && hasNonRaw) {
        const cover = pickRepresentative(twinGroup, "raw_pair");
        const key = `raw:${curStem}:${Math.min(...twinGroup.map((m) => m.taken_at))}`;
        const expanded = expandedKeys.has(key);
        const memberIds = twinGroup.map((m) => m.id);
        stackCount++;
        if (expanded) {
          twinGroup.forEach((m, idx) => {
            visibleItems.push(m);
            byId.set(m.id, {
              key,
              kind: "raw_pair",
              count: twinGroup.length,
              memberIds,
              expanded: true,
              isLead: idx === 0,
            });
          });
        } else {
          visibleItems.push(cover);
          hiddenCount += twinGroup.length - 1;
          byId.set(cover.id, {
            key,
            kind: "raw_pair",
            count: twinGroup.length,
            memberIds,
            expanded: false,
            isLead: true,
          });
        }
        i = j;
        continue;
      }
    }

    // 2. Check rapid camera burst sequence (consecutive non-screenshot images within <= 2s)
    if (isEligibleForBurst(cur) && i + 1 < items.length) {
      const burst: GridItem[] = [cur];
      let j = i + 1;
      while (j < items.length && burst.length < MAX_BURST_SIZE) {
        const prev = burst[burst.length - 1]!;
        const next = items[j]!;
        if (
          isEligibleForBurst(next) &&
          sameOrientation(cur, next) &&
          Math.abs(next.taken_at - prev.taken_at) <= MAX_BURST_GAP_SECS
        ) {
          burst.push(next);
          j++;
        } else {
          break;
        }
      }
      if (burst.length >= 2) {
        const hasRaw = burst.some((m) => m.format === "raw");
        const hasNonRaw = burst.some((m) => m.format !== "raw");
        const allSameStem =
          hasRaw &&
          hasNonRaw &&
          burst.every((m) => normalizedStem(m.file_name) === curStem);
        const kind: StackKind = allSameStem ? "raw_pair" : "burst";
        const cover = pickRepresentative(burst, kind);
        const sortedIds = [...burst.map((m) => m.id)].sort();
        const key = `${kind}:${sortedIds[0]}`;
        const expanded = expandedKeys.has(key);
        const memberIds = burst.map((m) => m.id);
        stackCount++;
        if (expanded) {
          burst.forEach((m, idx) => {
            visibleItems.push(m);
            byId.set(m.id, {
              key,
              kind,
              count: burst.length,
              memberIds,
              expanded: true,
              isLead: idx === 0,
            });
          });
        } else {
          visibleItems.push(cover);
          hiddenCount += burst.length - 1;
          byId.set(cover.id, {
            key,
            kind,
            count: burst.length,
            memberIds,
            expanded: false,
            isLead: true,
          });
        }
        i = j;
        continue;
      }
    }

    visibleItems.push(cur);
    i++;
  }

  return { visibleItems, byId, stackCount, hiddenCount };
}
