// Run from the checkout root. This script never uploads, signs or installs anything.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, open, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const read = (path) => readFile(path, "utf8");
const manifest = "SHA256SUMS.txt";

function requireMatch(condition, message) {
  if (!condition) throw new Error(message);
}

async function checkVersions() {
  const { version } = JSON.parse(await read("package.json"));
  requireMatch(/^\d+\.\d+\.\d+$/.test(version), "Expected a stable package.json version");
  const expected = `version = "${version}"`;
  const tauri = JSON.parse(await read("src-tauri/tauri.conf.json"));
  requireMatch(tauri.version === version, "Version mismatch in tauri.conf.json");
  for (const path of ["Cargo.toml", "src-tauri/Cargo.toml"]) {
    requireMatch((await read(path)).match(/^version\s*=.*$/m)?.[0].trim() === expected, `Version mismatch in ${path}`);
  }
  const packages = (await read("Cargo.lock")).split(/^\[\[package\]\]\s*$/m);
  for (const name of ["zheye", "zheye-core", "zheye-cli"]) {
    const entries = packages.filter((p) => p.trimStart().startsWith(`name = "${name}"`));
    requireMatch(entries.length === 1 && entries[0].match(/^version = .*$/m)?.[0].trim() === expected,
      `Version mismatch in Cargo.lock for ${name}`);
  }
  const changelog = await read("CHANGELOG.md");
  requireMatch(changelog.match(/^## (\d+\.\d+\.\d+)\b/m)?.[1] === version, "Update CHANGELOG.md first");
  const installers = [
    `Zheye-${version}-macOS-arm64.dmg`, `Zheye-${version}-Windows-x64-Setup.exe`,
    `Zheye-${version}-Linux-x86_64.AppImage`,
  ];
  const html = await read("website/index.html");
  const links = [...html.matchAll(/href="(\/downloads\/[^"]+|https:\/\/github.com\/zmzai-cloud\/zheye\/releases\/tag\/[^"]+)"/g)].map((m) => m[1]);
  const expectedLinks = [...installers, manifest].map((file) => `/downloads/${version}/${file}`);
  expectedLinks.push(`https://github.com/zmzai-cloud/zheye/releases/tag/v${version}`);
  requireMatch(links.length === expectedLinks.length && expectedLinks.every((url) => links.includes(url)),
    "Update website download and release links");
  console.log(`Zheye v${version} version checks passed`);
  return { version, installers };
}

async function regularFile(path) {
  const stat = await lstat(path);
  requireMatch(stat.isFile(), `Expected a regular file at ${path}`);
  return stat.size;
}

async function checksum(dir, name) {
  const path = join(dir, name);
  const length = await regularFile(path);
  // Catch common packaging mistakes (e.g. an HTML error page named .exe).
  // These container markers don't establish authenticity or architecture.
  const dmg = name.endsWith(".dmg");
  const linux = name.endsWith(".AppImage");
  const zsync = name.endsWith(".AppImage.zsync");
  const magic = dmg ? "koly" : linux ? "\x7fELF" : zsync ? "zsync: " : "MZ";
  const offset = dmg ? length - 512 : 0;
  requireMatch(offset >= 0, `Truncated ${name}`);
  const file = await open(path, "r");
  try {
    const header = Buffer.alloc(magic.length);
    await file.read(header, 0, header.length, offset);
    requireMatch(header.toString() === magic, `Unexpected file format for ${name}`);
    if (zsync) {
      const head = Buffer.alloc(4096);
      await file.read(head, 0, head.length, 0);
      const lines = head.toString("latin1").split("\n\n", 1)[0].split("\n");
      const image = name.slice(0, -".zsync".length);
      const bytes = await regularFile(join(dir, image));
      requireMatch(lines.includes(`Filename: ${image}`) && lines.includes(`Length: ${bytes}`),
        "Linux zsync metadata mismatch");
    }
  } finally {
    await file.close();
  }
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  const line = `${hash.digest("hex")}  ${name}`;
  if (name.endsWith(".exe") || linux) {
    const sidecar = path + ".sha256";
    try {
      await regularFile(sidecar);
      requireMatch((await read(sidecar)).trimEnd() === line, `${linux ? "Linux" : "Windows"} build checksum mismatch`);
    } catch (error) {
      if (linux || error.code !== "ENOENT") throw error;
    }
  }
  return line;
}

async function verifyWindows(dir, commit, version, name) {
  const path = join(dir, "zheye-windows-smoke.json");
  await regularFile(path);
  const report = JSON.parse(await read(path));
  const digest = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
  requireMatch(report.commit === commit, "Windows report is for another commit");
  requireMatch(report.status === "passed" && report.stage === "uninstalled" &&
    report.target === "x86_64-pc-windows-msvc" && report.to === version &&
    Array.isArray(report.launches) && report.launches.length === 2, "Windows acceptance incomplete");
  const [before, after] = report.launches;
  requireMatch(before.version === report.from && before.version !== version && after.version === version &&
    Number.isSafeInteger(before.openedAtMs) && before.openedAtMs > 0 &&
    Number.isSafeInteger(after.openedAtMs) && after.openedAtMs > before.openedAtMs,
    "Windows did not reopen the note across versions");
  requireMatch(digest(report.buildSha256) && after.installedSha256 === report.buildSha256,
    "Installed application mismatch");
  requireMatch(digest(report.noteSha256) && report.afterUninstallSha256 === report.noteSha256,
    "Windows note integrity mismatch");
  requireMatch(await checksum(dir, name) === `${report.installerSha256}  ${name}`,
    "Windows installer mismatch");
  console.log(`Windows installation, upgrade and uninstall verified for ${commit}`);
}

async function run([command, dir, ...extra]) {
  const valid = command === "windows"
    ? dir && extra.length === 1 && /^[0-9a-f]{40}$/.test(extra[0])
    : extra.length === 0 && (command === "check" ? !dir : dir && ["checksums", "verify"].includes(command));
  requireMatch(valid, "Usage: node scripts/release.mjs check | windows <dir> <commit> | checksums <dir> | verify <dir>");
  const { version, installers } = await checkVersions();
  if (command === "check") return;
  if (command === "windows") return verifyWindows(dir, extra[0], version, installers[1]);
  const lines = [];
  for (const name of installers) lines.push(await checksum(dir, name));
  lines.push(await checksum(dir, installers[2] + ".zsync"));
  const path = join(dir, manifest);
  if (command === "checksums") {
    await writeFile(path, lines.join("\n") + "\n", { flag: "wx" });
    console.log(`Created ${path}`);
  } else {
    await regularFile(path);
    const actual = (await read(path)).replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
    requireMatch(actual.length === lines.length && lines.every((line) => actual.includes(line)),
      "SHA256SUMS.txt must match all installers and zsync exactly");
    console.log("All installer and zsync checksums verified");
  }
}

run(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
