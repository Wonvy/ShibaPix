import assert from "node:assert/strict";
import test from "node:test";
import { ACCENT_PRESETS, accentKind, accentVars, contrast } from "./accent.ts";

test("accent presets resolve cleanly across themes", () => {
  for (const preset of ACCENT_PRESETS) {
    const dark = accentVars(preset.id, "dark");
    const light = accentVars(preset.id, "light");
    const paper = accentVars(preset.id, "paper");
    assert.equal(dark.accent, preset.dark);
    assert.equal(light.accent, preset.light);
    assert.equal(paper.accent, preset.light);
    assert.equal(accentKind(preset.id), preset.id);
  }
});

test("custom accent hex auto-adjusts to at least 4.5:1 contrast", () => {
  const light = accentVars("#fef08a", "light");
  assert.ok(contrast(light.accent, "#ffffff") >= 4.5);
  const dark = accentVars("#111827", "dark");
  assert.ok(contrast(dark.accent, "#0f1012") >= 4.5);
  assert.equal(accentKind("#123456"), "custom");
});
