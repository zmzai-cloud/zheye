import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = file => readFileSync(file, "utf8");
const html = read("website/en/index.html");
const script = read("website/en/demo.js");
const deploy = read("ops/deploy.sh");
const cn = read("website/index.html");
const notes = read("website/en/field-notes.md").trimEnd().split("\n");

assert.match(cn, /href="en\/" hreflang="en"/);
assert.match(html, /href="\.\.\/" lang="zh-CN"/);
assert.match(html, /<html lang="en">/);
assert.match(deploy, /256 \*\.\* en\/\* downloads/);
const staged = deploy.match(/cp website\/en\/\{([^}]+)\}/)[1].split(",");
for (const file of ["index.html", "style.css", "demo.js", "source-check.png", "field-notes.md"]) {
  assert(staged.includes(file), "Missing deployment asset " + file);
  assert(readFileSync("website/en/" + file).length > 0);
  if (file !== "index.html") assert(html.includes(file));
}
const links = page => [...page.matchAll(/href="(\/downloads\/[^"]+)"/g)].map(m => m[1]).sort();
const { version } = JSON.parse(read("package.json"));
const files = [
  `Zheye-${version}-macOS-arm64.dmg`,
  `Zheye-${version}-Windows-x64-Setup.exe`,
  `Zheye-${version}-Linux-x86_64.AppImage`,
  "SHA256SUMS.txt",
];
const downloads = files.map(name => `/downloads/${version}/${name}`).sort();
assert.deepEqual(links(html), downloads);
assert(html.includes(`Zheye for desktop · v${version}`));
assert(cn.includes(`/releases/tag/v${version}"`));
assert.deepEqual(links(html), links(cn));
for (const page of [cn, html]) {
  const setup = page.match(/<a [^>]*href="[^"]+-Windows-x64-Setup\.exe"[^>]*>(.*?)<\/a>/s);
  assert(setup && /\sdownload[\s=>]/.test(setup[0]) && setup[1].includes(".exe"),
    "Windows download must identify the .exe installer and download it directly");
}
for (const path of ["README.md", "README.zh-CN.md"]) {
  const guide = read(path);
  for (const file of files) {
    const url = `https://github.com/zmzai-cloud/zheye/releases/download/v${version}/${file}`;
    assert(guide.includes(`(${url})`), `Update ${path} download for ${file}`);
  }
}
for (const [, id] of script.matchAll(/el\("([^"]+)"\)/g)) {
  assert.equal(html.split('id="' + id + '"').length, 2, "Expected exactly one " + id);
}
assert.equal(notes.length, 10);
for (const [i, line] of notes.slice(7).entries()) {
  assert(html.includes("<small>" + String(8 + i).padStart(2, "0") + "</small>"));
  assert(html.includes(line));
}
console.log("Verified bilingual navigation, deployment assets, downloads, DOM bindings and quoted lines.");
