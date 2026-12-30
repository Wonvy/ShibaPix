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
    assert.equal(paper.accent, preset.paper ?? preset.light);
    assert.equal(accentKind(preset.id), preset.id);
  }
});

test("brand magenta stays readable on every theme", () => {
  assert.equal(accentVars("magenta", "light").accent, "#e4304d");
  assert.ok(contrast(accentVars("magenta", "dark").accent, "#0f1012") >= 4.5);
  assert.ok(contrast(accentVars("magenta", "paper").accent, "#eae3d7") >= 4.5);
  for (const theme of ["light", "dark", "paper"] as const) {
    assert.ok(contrast(accentVars("magenta", theme).strong, "#ffffff") >= 4.5);
  }
  assert.deepEqual(accentVars("removed-preset", "dark"), accentVars("magenta", "dark"));
});

test("custom accent hex auto-adjusts to at least 4.5:1 contrast", () => {
  const light = accentVars("#fef08a", "light");
  assert.ok(contrast(light.accent, "#ffffff") >= 4.5);
  const dark = accentVars("#111827", "dark");
  assert.ok(contrast(dark.accent, "#0f1012") >= 4.5);
  assert.equal(accentKind("#123456"), "custom");
});
