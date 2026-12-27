"""Verify a trusted Apple Silicon release candidate using an isolated 0.3.1 space."""
import argparse
from contextlib import closing
import hashlib
import json
import os
import plistlib
import sqlite3
import subprocess
import tempfile
import time
from pathlib import Path

VERSION = json.loads((Path(__file__).resolve().parents[1] / "package.json").read_text())["version"]
NOTE = "中文 笔记.md"
CONTENT = "# 中文 笔记\n\n升级后保留这段文字。\n".encode()


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def run(*args):
    subprocess.run(args, check=True, stdout=subprocess.DEVNULL)


def copy_bundle(dmg, directory):
    digest = hashlib.sha256(dmg.read_bytes()).hexdigest()
    mount = directory / "mount"
    mount.mkdir(exist_ok=True)
    app = directory / "折页.app"
    run("hdiutil", "verify", dmg)
    run("hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", mount, dmg)
    try:
        require((mount / "Applications").readlink() == Path("/Applications"), "Bad Applications link")
        source = mount / "折页.app"
        require(source.is_dir() and not source.is_symlink(), "Missing application")
        info = plistlib.loads((source / "Contents/Info.plist").read_bytes())
        require(info["CFBundleIdentifier"] == "cloud.zmzai.tome", "Unexpected bundle identifier")
        require(info["CFBundleShortVersionString"] == VERSION, "Wrong bundle version")
        run("ditto", source, app)
    finally:
        run("hdiutil", "detach", mount)
    binary = app / "Contents/MacOS/zheye"
    run("lipo", binary, "-verify_arch", "arm64")
    run("codesign", "--verify", "--deep", "--strict", app)
    print(f"{VERSION} SHA-256 {digest}", flush=True)
    return binary


def launch(binary, home, previous):
    env = dict(os.environ, ZHEYE_HOME=str(home), TOME_PAT="", TOME_LOCAL_AI="off",
               TOME_MEMORY_URL="http://127.0.0.1:1")
    deadline = time.monotonic() + 50
    process = subprocess.Popen([binary], env=env)
    try:
        while time.monotonic() < deadline:
            require(process.poll() is None, "Desktop exited before opening the note")
            prefs = home / "prefs.json"
            if prefs.exists():
                recent = json.loads(prefs.read_text())["recentPages"]
                for page in recent:
                    if (page["spaceId"] == "sp_rc" and page["path"] == NOTE
                            and page["openedAtMs"] > previous):
                        return page["openedAtMs"]
            time.sleep(0.25)
        raise TimeoutError("Desktop did not open the fixture")
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("candidate", type=Path)
    args = parser.parse_args()
    # Keep socket paths short and provide no references to the user's registry.
    with tempfile.TemporaryDirectory(prefix="zheye-", dir="/tmp") as root:
        directory = Path(root).resolve()
        home = directory / "config"
        vault = directory / "验收空间"
        home.mkdir()
        vault.mkdir()
        (vault / NOTE).write_bytes(CONTENT)
        space = dict(id="sp_rc", name=vault.name, path=str(vault), createdAtMs=int(time.time() * 1000),
                     layout=dict(activePaneId="main", panes=[dict(id="main", path=NOTE, size=1)]))
        registry = dict(version=1, activeSpaceId=space["id"], spaces=[space])
        (home / "spaces.json").write_text(json.dumps(registry))
        (home / "prefs.json").write_text(json.dumps(dict(version=1, language="zh-CN", recentPages=[])))
        # Keep the old on-disk schema explicit. Never launch the old binary, which
        # looked up the user's Keychain even with TOME_PAT set.
        db = home / "tome.db"
        with closing(sqlite3.connect(db)) as connection:
            connection.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE page_sync (
                    space_id TEXT NOT NULL, path TEXT NOT NULL, doc_id TEXT NOT NULL,
                    action TEXT NOT NULL DEFAULT 'upsert', local_hash TEXT, synced_hash TEXT,
                    state TEXT NOT NULL DEFAULT 'pending', error TEXT,
                    attempts INTEGER NOT NULL DEFAULT 0, next_attempt_ms INTEGER NOT NULL DEFAULT 0,
                    updated_at_ms INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (space_id, path)
                );
            """)
            connection.execute("INSERT INTO page_sync(space_id, path, doc_id) VALUES (?, ?, ?)",
                               (space["id"], NOTE, "doc_fixture"))
            connection.commit()
        binary = copy_bundle(args.candidate.resolve(strict=True), directory)
        previous = 0
        for stage in ["upgrade", "restart"]:
            previous = launch(binary, home, previous)
            require((vault / NOTE).read_bytes() == CONTENT, "Unexpected note changes")
            with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as connection:
                require(connection.execute("PRAGMA integrity_check").fetchall() == [("ok",)],
                        "Database integrity check failed")
                row = connection.execute("SELECT doc_id FROM page_sync WHERE space_id=? AND path=?",
                                         (space["id"], NOTE)).fetchone()
                require(row == ("doc_fixture",), "Lost the original document ID")
            print(f"{stage}: {NOTE} opened at {previous}. Contents and database verified.", flush=True)


if __name__ == "__main__":
    main()
