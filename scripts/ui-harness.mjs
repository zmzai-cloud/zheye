// Shared helpers for the browser-level smoke and visual QA scripts.
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Must be called before importing Playwright. */
export function disablePlaywrightFontWait() {
  process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY ??= "1";
}

export async function findBaseUrl() {
  if (process.env.TOME_UI_URL) return process.env.TOME_UI_URL;
  for (const candidate of ["http://127.0.0.1:1420", "http://localhost:1420"]) {
    try {
      const response = await fetch(candidate, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return candidate;
    } catch {
      // Try the other loopback form (Vite may bind ::1 or 127.0.0.1).
    }
  }
  return "http://127.0.0.1:1420";
}

export function findBrowserExecutable(chromium) {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const pinned = chromium.executablePath();
  if (existsSync(pinned)) return undefined;
  const cache =
    process.env.PLAYWRIGHT_BROWSERS_PATH ||
    (process.platform === "darwin"
      ? join(homedir(), "Library", "Caches", "ms-playwright")
      : join(homedir(), ".cache", "ms-playwright"));
  if (!existsSync(cache)) return undefined;
  const entries = readdirSync(cache);
  const shells = entries
    .filter((name) => /^chromium_headless_shell-\d+$/.test(name))
    .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
  for (const directory of shells) {
    for (const parts of [
      ["chrome-headless-shell-mac-arm64", "chrome-headless-shell"],
      ["chrome-headless-shell-mac-x64", "chrome-headless-shell"],
      ["chrome-headless-shell-linux64", "chrome-headless-shell"],
      ["chrome-headless-shell-win64", "chrome-headless-shell.exe"],
    ]) {
      const candidate = join(cache, directory, ...parts);
      if (existsSync(candidate)) return candidate;
    }
  }
  const chromiumDirs = entries
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
  for (const directory of chromiumDirs) {
    for (const parts of [
      [
        "chrome-mac-arm64",
        "Google Chrome for Testing.app",
        "Contents",
        "MacOS",
        "Google Chrome for Testing",
      ],
      [
        "chrome-mac-x64",
        "Google Chrome for Testing.app",
        "Contents",
        "MacOS",
        "Google Chrome for Testing",
      ],
      ["chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"],
      ["chrome-linux64", "chrome"],
      ["chrome-linux", "chrome"],
      ["chrome-win64", "chrome.exe"],
      ["chrome-win", "chrome.exe"],
    ]) {
      const candidate = join(cache, directory, ...parts);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

export async function settleFonts(target, timeout = 1500) {
  await target
    .evaluate(async (limit) => {
      if (!document.fonts?.ready || window.__smokeFontsTimedOut) return;
      await Promise.race([
        document.fonts.ready,
        new Promise((resolve) => {
          window.setTimeout(() => {
            window.__smokeFontsTimedOut = true;
            resolve("timeout");
          }, limit);
        }),
      ]);
    }, timeout)
    .catch(() => {});
}

export function wrapScreenshots(page) {
  const raw = page.screenshot.bind(page);
  page.screenshot = async (options = {}) => {
    await settleFonts(page);
    return raw({ timeout: 15000, ...options });
  };
}
