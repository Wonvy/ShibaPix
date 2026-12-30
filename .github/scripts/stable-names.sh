#!/usr/bin/env bash
# Publish stable, versionless copies of each platform installer onto the GitHub Release
# so README download links (`releases/latest/download/ShibaPix-...`) never break across releases.
set -euo pipefail

release_id="$1"
repo="$GITHUB_REPOSITORY"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

gh api "repos/$repo/releases/$release_id/assets" --paginate \
  --jq '.[] | [.id, .name] | @tsv' > "$work/assets.tsv"

copy_asset() {
  local pattern="$1"
  local target="$2"
  local id source old

  id=$(PATTERN="$pattern" awk -F'\t' '$2 ~ ENVIRON["PATTERN"] && $2 !~ /\.sig$/ {print $1; exit}' "$work/assets.tsv")
  source=$(PATTERN="$pattern" awk -F'\t' '$2 ~ ENVIRON["PATTERN"] && $2 !~ /\.sig$/ {print $2; exit}' "$work/assets.tsv")
  if [ -z "$id" ]; then
    echo "::notice::No installer matching $pattern found; skipping $target"
    return
  fi

  old=$(NAME="$target" awk -F'\t' '$2 == ENVIRON["NAME"] {print $1}' "$work/assets.tsv")
  if [ -n "$old" ]; then
    gh api -X DELETE "repos/$repo/releases/assets/$old"
  fi

  gh api -H "Accept: application/octet-stream" "repos/$repo/releases/assets/$id" > "$work/$target"
  curl -sSf -X POST \
    -H "Authorization: Bearer $GH_TOKEN" \
    -H "Content-Type: application/octet-stream" \
    --data-binary @"$work/$target" \
    "https://uploads.github.com/repos/$repo/releases/$release_id/assets?name=$target" \
    > /dev/null
  rm "$work/$target"
  echo "$target <- $source"
}

copy_asset '_universal\.dmg$' ShibaPix-macOS.dmg
copy_asset '_x64-setup\.exe$' ShibaPix-Windows-setup.exe
copy_asset '_x64_en-US\.msi$' ShibaPix-Windows.msi
copy_asset '_amd64\.AppImage$' ShibaPix-Linux.AppImage
copy_asset '_amd64\.deb$' ShibaPix-Linux.deb
copy_asset '\.x86_64\.rpm$' ShibaPix-Linux.rpm
