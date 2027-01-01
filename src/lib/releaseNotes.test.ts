import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compareSemver,
  extractLocalizedChangelog,
  extractLocalizedReleaseNotes,
  pickLanguageSection,
} from "./releaseNotes.ts";

const SAMPLE_CHANGELOG = `# Changelog

## 0.6.5 - 2027-01-02

### English
- **Safe migration**: move data directory cleanly.
- **Unified scan**: decode once across AI models.

### 中文
- **安全迁移**：支持更换数据目录并释放旧空间。
- **统一扫描**：多模型单次解码。

## 0.6.4 - 2027-01-01

### English
- **Audio library**: play recordings inline.

### 中文
- **音频库**：支持录音文件播放。

## 0.6.3 - 2027-01-01

### English
- **Map overhaul**: smooth zoom.

### 中文
- **地图升级**：流畅缩放。
`;

test("picks Chinese or English notes for the target release only", () => {
  const zh = extractLocalizedReleaseNotes(SAMPLE_CHANGELOG, "zh", {
    currentVersion: "0.6.4",
    targetVersion: "0.6.5",
  });
  assert.equal(zh.publishedDate, "2027-01-02");
  assert.match(zh.notes, /安全迁移/);
  assert.match(zh.notes, /统一扫描/);
  assert.doesNotMatch(zh.notes, /Safe migration/);
  assert.doesNotMatch(zh.notes, /音频库/);

  const en = extractLocalizedReleaseNotes(SAMPLE_CHANGELOG, "en", {
    currentVersion: "0.6.4",
    targetVersion: "0.6.5",
  });
  assert.match(en.notes, /Safe migration/);
  assert.doesNotMatch(en.notes, /安全迁移/);
});

test("includes intermediate versions when upgrading across multiple releases", () => {
  const zh = extractLocalizedReleaseNotes(SAMPLE_CHANGELOG, "zh", {
    currentVersion: "0.6.3",
    targetVersion: "0.6.5",
  });
  assert.match(zh.notes, /## v0\.6\.5/);
  assert.match(zh.notes, /安全迁移/);
  assert.match(zh.notes, /## v0\.6\.4/);
  assert.match(zh.notes, /音频库/);
  assert.doesNotMatch(zh.notes, /地图升级/);
  assert.doesNotMatch(zh.notes, /Audio library/);
});

test("handles single-version bilingual and plain monolingual notes gracefully", () => {
  const bilingual = "### English\n- Hello\n\n### 中文\n- 你好";
  assert.equal(pickLanguageSection(bilingual, "zh"), "- 你好");
  assert.equal(pickLanguageSection(bilingual, "en"), "- Hello");

  const plain = "- Bug fixes and improvements";
  assert.equal(extractLocalizedReleaseNotes(plain, "zh").notes, plain);
});

test("localizes full changelog for About tab and compares semver cleanly", () => {
  const zhAll = extractLocalizedChangelog(SAMPLE_CHANGELOG, "zh");
  assert.match(zhAll, /## v0\.6\.5/);
  assert.match(zhAll, /## v0\.6\.4/);
  assert.match(zhAll, /## v0\.6\.3/);
  assert.doesNotMatch(zhAll, /Safe migration/);
  assert.equal(compareSemver("0.6.5", "0.6.4"), 1);
  assert.equal(compareSemver("v0.6.5", "0.6.5"), 0);
  assert.equal(compareSemver("0.6.3", "0.6.5"), -1);
});
