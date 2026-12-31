import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeCodeCommand, mcpConfig } from "./aiConfig.ts";

test("Windows paths survive the JSON file", () => {
  const path = "C:\\Users\\小柴\\AppData\\Local\\ShibaPix\\shibapix-desktop.exe";
  assert.deepEqual(JSON.parse(mcpConfig(path)).mcpServers.shibapix, { command: path, args: ["mcp"] });
  assert.equal(claudeCodeCommand(path, true), `claude mcp add --scope user shibapix -- "${path}" mcp`);
});

test("quotes in a path stay part of it", () => {
  assert.ok(claudeCodeCommand("/Users/o'neil/ShibaPix", false).includes(`'/Users/o'\\''neil/ShibaPix' mcp`));
});
