import assert from "node:assert/strict";
import { test } from "node:test";
import type { Job } from "./api.ts";
import { jobMessage, justOver } from "./jobs.ts";

const say = (job: object) => jobMessage(job as Job, (key, vars) => `${key} ${JSON.stringify(vars ?? {})}`);

test("quick jobs are noticed, old ones are not repeated", () => {
  const job = (id: string, status: string) => ({ id, status }) as Job;
  assert.deepEqual(justOver(null, [job("old", "completed")]), []);
  const now = [job("old", "completed"), job("quick", "completed"), job("was running", "failed"), job("runs", "running")];
  const news = justOver([job("old", "completed"), job("was running", "running")], now);
  assert.deepEqual(news.map((j) => j.id), ["quick", "was running"]);
});

test("only finished exports and imports are announced", () => {
  assert.equal(say({ kind: "compress_image", status: "completed", params: {} }), null);
  assert.equal(say({ kind: "export", status: "running", params: {} }), null);
  assert.equal(say({ kind: "export", status: "cancelled", params: {} }), null);
  assert.equal(say({ kind: "export", status: "completed", params: { result: { files: 3, failed: 0 } } }), 'export.done {"n":3}');
  assert.equal(
    say({ kind: "import", status: "completed", params: { result: { added: 2, already_there: 1, failed: 0 } } }),
    'import.doneKnown {"n":2,"known":1}',
  );
  assert.match(say({ kind: "import", status: "completed", params: { result: { added: 2, failed: 4 } } }) ?? "", /^import.partly/);
  assert.match(say({ kind: "export", status: "failed", params: {}, error: "disk full" }) ?? "", /disk full/);
});
