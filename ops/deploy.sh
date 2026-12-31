#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
host=${ZHEYE_HOST:?Set ZHEYE_HOST to the SSH destination}
artifacts=${1:?Pass the directory containing the desktop packages and checksums}
version=$(node -p "require('./package.json').version")
node scripts/check-website.mjs
node scripts/release.mjs verify "$artifacts"
base=/var/www/zheye
release="$base/releases/$(date -u +%Y%m%d%H%M%S)-$$"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/downloads/$version"
cp website/{index.html,style.css,demo.js,flight.svg,lake.svg,west-lake.svg,ask.jpg,check.jpg,journal.jpg,zheye.mp4,zheye.svg} "$stage/"
mkdir -p "$stage/en"
cp website/en/{index.html,style.css,demo.js,field-notes.md,source-check.png} "$stage/en/"
cp "$artifacts"/{SHA256SUMS.txt,Zheye-$version-Windows-x64-Setup.exe,Zheye-$version-macOS-arm64.dmg} "$stage/downloads/$version/"
cp "$artifacts"/Zheye-"$version"-Linux-x86_64.AppImage{,.sha256,.zsync} "$stage/downloads/$version/"
(cd "$stage/downloads/$version"; shasum -a 256 -c SHA256SUMS.txt)
(cd "$stage"; shasum -a 256 *.* en/* downloads/*/* > .checksums)
previous=$(ssh "$host" "readlink -f '$base/current'")
ssh "$host" "mkdir -p '$base/releases' && mkdir '$release'"
rsync -rtc --link-dest="$base/current" --chmod=Du=rwx,Dgo=rx,Fu=rw,Fgo=r "$stage/" "$host:$release/"
ssh "$host" "cd '$release' && sha256sum -c .checksums && rm .checksums && test \"\$(readlink -f '$base/current')\" = '$previous' && cp -aln '$previous/downloads/.' downloads/ && ln -s '$release' '$release.link' && mv -Tf '$release.link' '$base/current'"
