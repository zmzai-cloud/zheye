import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "zheye-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dmg = join(dir, `Zheye-${version}-macOS-arm64.dmg`);
  const exe = join(dir, `Zheye-${version}-Windows-x64-Setup.exe`);
  const manifest = join(dir, "SHA256SUMS.txt");
  const linux = `Zheye-${version}-Linux-x86_64.AppImage`;
  const image = join(dir, linux);
  const elf = Buffer.from("\x7fELF-test");
  writeFileSync(image, elf);
  writeFileSync(image + ".sha256", createHash("sha256").update(elf).digest("hex") + "  " + linux + "\n");
  writeFileSync(image + ".zsync", `zsync: 0.6.2\nFilename: ${linux}\nLength: ${elf.length}\n\n`);
  // Minimal container markers for testing the checksum tool, never bundled.
  writeFileSync(dmg, Buffer.concat([Buffer.from("koly"), Buffer.alloc(508)]));
  const run = (command, failure, ...args) => {
    const result = spawnSync(process.execPath, ["scripts/release.mjs", command, dir, ...args], { encoding: "utf8" });
    assert.equal(result.status, failure ? 1 : 0, result.stderr);
    if (failure) assert.match(result.stderr, failure);
  };
  return { run, dmg, exe, image, manifest, dir };
}

test("Windows evidence must match the tested commit, installer, app and preserved note", (t) => {
  const { run, exe, dir } = fixture(t);
  const sha = (value) => createHash("sha256").update(value).digest("hex");
  const commit = "a".repeat(40);
  const app = sha("installed");
  const note = sha("original");
  const evidence = {
    status: "passed", stage: "uninstalled", target: "x86_64-pc-windows-msvc",
    from: "0.3.1", to: version, commit, installerSha256: sha("MZ-test"),
    buildSha256: app, noteSha256: note, afterUninstallSha256: note,
    launches: [
      { version: "0.3.1", openedAtMs: 100, installedSha256: sha("old") },
      { version, openedAtMs: 200, installedSha256: app },
    ],
  };
  writeFileSync(exe, "MZ-test");
  const verify = (overrides, failure) => {
    writeFileSync(join(dir, "zheye-windows-smoke.json"), JSON.stringify({ ...evidence, ...overrides }));
    run("windows", failure, commit);
  };
  verify({});
  verify({ commit: "b".repeat(40) }, /commit/);
  verify({ status: "failed" }, /incomplete/);
  verify({ buildSha256: sha("different") }, /application/);
  verify({ afterUninstallSha256: sha("changed") }, /note/);
  verify({ launches: [evidence.launches[0], { ...evidence.launches[1], openedAtMs: 100 }] }, /reopen/);
  writeFileSync(exe, "MZ-repacked");
  verify({}, /installer/);
});

test("Linux metadata must match the installer before creating the manifest", (t) => {
  const { run, exe, image } = fixture(t);
  writeFileSync(exe, "MZ-test");
  writeFileSync(image + ".zsync", "zsync: 0.6.2\nFilename: old.AppImage\n\n");
  run("checksums", /Linux zsync metadata mismatch/);
  writeFileSync(image + ".sha256", "mismatch");
  run("checksums", /Linux build checksum mismatch/);
  rmSync(image + ".sha256");
  run("checksums", /ENOENT/);
});

test("checksums require all platforms and preserve an existing manifest", (t) => {
  const { run, exe, manifest } = fixture(t);
  run("checksums", /ENOENT/);
  writeFileSync(exe, "error page");
  run("checksums", /Unexpected file format/);
  writeFileSync(exe, "PK\x03\x04-actions-archive");
  run("checksums", /Unexpected file format/);
  writeFileSync(exe, "MZ-test");
  run("checksums");
  run("checksums", /EEXIST/);
  run("verify");
  writeFileSync(exe, "MZ-changed");
  run("verify", /must match all/);
  assert.equal(readFileSync(manifest, "utf8").trimEnd().split("\n").length, 4);
});

test("rejects wrong build hashes, truncated disks and unexpected manifest entries", (t) => {
  const { run, exe, dmg, manifest } = fixture(t);
  writeFileSync(exe, "MZ-test");
  run("checksums");
  const lines = readFileSync(manifest, "utf8").trimEnd().split("\n");
  writeFileSync(exe + ".sha256", lines[1] + "\r\n");
  run("verify");
  writeFileSync(exe + ".sha256", lines[0]);
  run("verify", /Windows build checksum mismatch/);
  rmSync(exe + ".sha256");
  writeFileSync(manifest, [...lines, lines[0]].join("\n"));
  run("verify", /must match all/);
  writeFileSync(dmg, "koly");
  run("verify", /Truncated/);
});
