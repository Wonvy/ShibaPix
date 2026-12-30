import assert from "node:assert/strict";
import test from "node:test";
import { exportFile, importFile, LangFileError } from "./langPack.ts";

const ref = {
  "app.name": "ShibaPix",
  "topbar.selectedCount": "{n} selected",
};

test("export and import valid custom language pack", () => {
  const text = exportFile(
    { code: "ja", name: "日本語", base: "en" },
    { "app.name": "ShibaPix", "topbar.selectedCount": "{n} 件選択" },
    "0.1.0",
  );
  const report = importFile(text, ref);
  assert.equal(report.pack.code, "ja");
  assert.equal(report.used, 2);
  assert.equal(report.badPlaceholders.length, 0);
});

test("rejects mismatched placeholders and builtin code override", () => {
  const bad = JSON.stringify({
    shibapix_language: 1,
    code: "fr",
    name: "Français",
    base: "en",
    messages: { "app.name": "ShibaPix", "topbar.selectedCount": "selected" },
  });
  const report = importFile(bad, ref);
  assert.deepEqual(report.badPlaceholders, ["topbar.selectedCount"]);

  const builtin = JSON.stringify({
    shibapix_language: 1,
    code: "zh",
    name: "中文",
    base: "zh",
    messages: { "app.name": "ShibaPix" },
  });
  assert.throws(() => importFile(builtin, ref), (err: unknown) => err instanceof LangFileError && err.reason === "builtin");
});
