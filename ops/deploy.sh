#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
host=${ZHEYE_HOST:?Set ZHEYE_HOST to the SSH destination}
artifacts=${1:?Pass the directory containing the two packages and SHA256SUMS.txt}
version=0.1.0
base=/var/www/zheye
release="$base/releases/$(date -u +%Y%m%d%H%M%S)-$$"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/downloads/$version"
cp website/{index.html,style.css,demo.js,flight.svg,lake.svg,zheye.mp4,zheye.svg} "$stage/"
cp "$artifacts"/{SHA256SUMS.txt,Zheye-0.1.0-Windows-x64-Setup.exe,Zheye-0.1.0-macOS-arm64.dmg} "$stage/downloads/$version/"
(cd "$stage/downloads/$version"; shasum -a 256 -c SHA256SUMS.txt)
(cd "$stage"; shasum -a 256 *.* downloads/*/* > .checksums)
ssh "$host" "mkdir -p '$base/releases' && mkdir '$release'"
rsync -rtc --link-dest="$base/current" --chmod=Du=rwx,Dgo=rx,Fu=rw,Fgo=r "$stage/" "$host:$release/"
ssh "$host" "cd '$release' && sha256sum -c .checksums && rm .checksums && ln -s '$release' '$release.link' && mv -Tf '$release.link' '$base/current'"
