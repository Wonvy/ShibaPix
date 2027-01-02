import assert from "node:assert/strict";
import { test } from "node:test";
import { applyLight, centredCrop, type Crop, dragCrop, type Edit, isEdited, mirror, NO_EDIT, straightenZoom, tables, turn } from "./edit.ts";

const near = (a: Crop | null, b: Crop) => a!.forEach((v, i) => assert.ok(Math.abs(v - b[i]!) < 1e-9, `${a} is not ${b}`));

test("nothing changes without an edit", () => {
  assert.ok(!isEdited(NO_EDIT));
  for (const t of tables(NO_EDIT)) t.forEach((v, i) => assert.equal(v, i));
  const from = Uint8ClampedArray.from([10, 120, 250, 255]);
  const to = new Uint8ClampedArray(4);
  applyLight(from, to, NO_EDIT);
  assert.deepEqual([...to], [...from]);
});

test("four turns and two mirrors lead back to the start", () => {
  const e: Edit = { ...NO_EDIT, crop: [0.1, 0.2, 0.3, 0.4] };
  near(turn(e).crop, [0.4, 0.1, 0.4, 0.3]);
  near(turn(turn(turn(turn(e)))).crop, e.crop!);
  assert.equal(turn(turn(turn(turn(e)))).rotate, 0);
  const m = mirror(turn(e));
  assert.deepEqual([m.flip, m.rotate], [true, 270]);
  assert.deepEqual([mirror(m).flip, mirror(m).rotate], [false, 90]);
});

test("a crop stays inside the picture and keeps its shape", () => {
  near(dragCrop([0.2, 0.2, 0.5, 0.5], "move", 9, -9, null), [0.5, 0, 0.5, 0.5]);
  near(dragCrop([0.2, 0.2, 0.5, 0.5], "se", 9, 0.1, null), [0.2, 0.2, 0.8, 0.6]);
  near(dragCrop([0.2, 0.2, 0.5, 0.5], "nw", 9, 9, null), [0.65, 0.65, 0.05, 0.05]);
  for (const handle of ["nw", "ne", "sw", "se"] as const) {
    for (const d of [-2, -0.1, 0.1, 2]) {
      const [x, y, w, h] = dragCrop([0.3, 0.3, 0.4, 0.2], handle, d, -d, 2);
      assert.ok(x >= -1e-9 && y >= -1e-9 && x + w <= 1 + 1e-9 && y + h <= 1 + 1e-9);
      assert.ok(Math.abs(w / h - 2) < 1e-9);
    }
  }
  near(centredCrop(0.5), [0.25, 0, 0.5, 1]);
  near(centredCrop(2), [0, 0.25, 1, 0.5]);
});

test("straightenZoom guarantees inscribed bounds and mirror inverts tilt", () => {
  assert.equal(straightenZoom(1600, 1200, 0), 1);
  assert.ok(straightenZoom(1600, 1200, 5) > 1.09);
  const tilted: Edit = { ...NO_EDIT, straighten: 7.5 };
  assert.ok(isEdited(tilted));
  assert.equal(mirror(tilted).straighten, -7.5);
});
