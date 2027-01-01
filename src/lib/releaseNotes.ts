import type { BaseLang } from "./langPack";

export interface ParsedReleaseNotes {
  notes: string;
  publishedDate: string | null;
}

interface VersionBlock {
  version: string;
  date: string | null;
  body: string;
}

const VERSION_HEADING_RE = /^##\s+v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:\s*[-–—]\s*(\d{4}-\d{2}-\d{2}))?\s*$/;

export function compareSemver(a: string, b: string): number {
  const clean = (v: string) =>
    v
      .trim()
      .replace(/^v/i, "")
      .split("-")[0]!
      .split(".")
      .map((n) => parseInt(n, 10) || 0);
  const pa = clean(a);
  const pb = clean(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const na = pa[i] ?? 0;
    const nb = pb[i] ?? 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

function splitVersionBlocks(raw: string): VersionBlock[] {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const blocks: VersionBlock[] = [];
  let current: { version: string; date: string | null; lines: string[] } | null = null;

  for (const line of lines) {
    const m = line.trim().match(VERSION_HEADING_RE);
    if (m) {
      if (current) {
        blocks.push({ version: current.version, date: current.date, body: current.lines.join("\n").trim() });
      }
      current = { version: m[1]!, date: m[2] ?? null, lines: [] };
      continue;
    }
    if (current) current.lines.push(line);
  }
  if (current) {
    blocks.push({ version: current.version, date: current.date, body: current.lines.join("\n").trim() });
  }
  return blocks;
}

function classifyLangHeading(heading: string): BaseLang | null {
  const norm = heading.trim().toLowerCase();
  if (
    norm === "中文" ||
    norm === "简体中文" ||
    norm === "chinese" ||
    norm === "zh" ||
    norm === "zh-cn" ||
    norm.startsWith("中文")
  ) {
    return "zh";
  }
  if (norm === "english" || norm === "en" || norm === "en-us" || norm.startsWith("english")) {
    return "en";
  }
  return null;
}

/** Pick only the `### 中文` or `### English` section when a block is bilingual. */
export function pickLanguageSection(body: string, lang: BaseLang): string {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const sections: Partial<Record<BaseLang, string[]>> = {};
  let active: BaseLang | null = null;
  let sawLangHeading = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("### ")) {
      const detected = classifyLangHeading(trimmed.slice(4));
      if (detected) {
        sawLangHeading = true;
        active = detected;
        sections[active] ??= [];
        continue;
      }
    }
    if (active) {
      sections[active]!.push(line);
    }
  }

  if (!sawLangHeading) return body.trim();
  const preferred = sections[lang]?.join("\n").trim();
  if (preferred) return preferred;
  const fallback = sections[lang === "zh" ? "en" : "zh"]?.join("\n").trim();
  return fallback || body.trim();
}

/**
 * Extract release notes matching the user's UI language and relevant version range.
 * - If `rawNotes` is the full bilingual `CHANGELOG.md`, selects versions in `(currentVersion, targetVersion]`
 *   (or only `targetVersion` when `currentVersion` is unavailable) and keeps only the `zh` or `en` section.
 * - If `rawNotes` is a single-version bilingual note, keeps only the matching language section.
 */
export function extractLocalizedReleaseNotes(
  rawNotes: string | null | undefined,
  lang: BaseLang,
  opts?: { targetVersion?: string | null; currentVersion?: string | null },
): ParsedReleaseNotes {
  const trimmed = rawNotes?.trim() ?? "";
  if (!trimmed) return { notes: "", publishedDate: null };

  const blocks = splitVersionBlocks(trimmed);
  if (blocks.length === 0) {
    return { notes: pickLanguageSection(trimmed, lang), publishedDate: null };
  }

  const target = opts?.targetVersion?.replace(/^v/i, "").trim() || null;
  const current = opts?.currentVersion?.replace(/^v/i, "").trim() || null;

  let selected: VersionBlock[] = [];
  if (target && current && compareSemver(target, current) > 0) {
    selected = blocks.filter(
      (b) => compareSemver(b.version, current) > 0 && compareSemver(b.version, target) <= 0,
    );
  }
  if (selected.length === 0 && target) {
    const exact = blocks.find((b) => compareSemver(b.version, target) === 0);
    if (exact) selected = [exact];
  }
  if (selected.length === 0) {
    selected = [blocks[0]!];
  }

  const publishedDate = selected[0]?.date ?? null;
  if (selected.length === 1) {
    return {
      notes: pickLanguageSection(selected[0]!.body, lang),
      publishedDate,
    };
  }

  const merged = selected
    .map((b) => {
      const heading = b.date ? `## v${b.version} (${b.date})` : `## v${b.version}`;
      const localized = pickLanguageSection(b.body, lang);
      return `${heading}\n${localized}`;
    })
    .join("\n\n");

  return { notes: merged.trim(), publishedDate };
}

/** Extract the entire CHANGELOG localized into a single language for Settings → About. */
export function extractLocalizedChangelog(rawChangelog: string, lang: BaseLang): string {
  const blocks = splitVersionBlocks(rawChangelog);
  if (blocks.length === 0) return pickLanguageSection(rawChangelog, lang);
  return blocks
    .map((b) => {
      const heading = b.date ? `## v${b.version} - ${b.date}` : `## v${b.version}`;
      return `${heading}\n${pickLanguageSection(b.body, lang)}`;
    })
    .join("\n\n")
    .trim();
}
