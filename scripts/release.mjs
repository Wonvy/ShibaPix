#!/usr/bin/env node
// Bump version across package.json, package-lock.json, Cargo.toml, Cargo.lock, commit and tag.
// Usage: npm run release -- 0.2.0 && git push --follow-tags

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const version = (process.argv[2] ?? "").replace(/^v/, "");
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error("Usage: npm run release -- <version>  (e.g. 0.2.0 or 0.2.0-beta.1)");
  process.exit(1);
}
const tag = `v${version}`;

const run = (cmd, args, opts = {}) =>
  (execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...opts }) ?? "").trim();

if (run("git", ["status", "--porcelain"]) !== "") {
  console.error("Working tree has uncommitted changes. Commit or stash them first.");
  process.exit(1);
}
if (run("git", ["tag", "--list", tag]) !== "") {
  console.error(`Tag ${tag} already exists.`);
  process.exit(1);
}

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const previous = pkg.version;
pkg.version = version;
writeFileSync("package.json", `${JSON.stringify(pkg, null, 2)}\n`);

const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
lock.version = version;
if (lock.packages?.[""]) lock.packages[""].version = version;
writeFileSync("package-lock.json", `${JSON.stringify(lock, null, 2)}\n`);

const cargo = readFileSync("Cargo.toml", "utf8");
const updated = cargo.replace(/(\[workspace\.package\][^[]*?\nversion = ")[^"]*(")/, `$1${version}$2`);
writeFileSync("Cargo.toml", updated);
run("cargo", ["update", "--workspace", "--offline"], { stdio: ["ignore", "ignore", "inherit"] });

run("git", ["add", "package.json", "package-lock.json", "Cargo.toml", "Cargo.lock"]);
run("git", ["commit", "-m", `release: ${tag}`]);
run("git", ["tag", "-a", tag, "-m", `ShibaPix ${tag}`]);

console.log(`Bumped ${previous} -> ${version} and created tag ${tag}.`);
console.log("Push to trigger GitHub Actions cross-platform installers:\n\n  git push --follow-tags");
