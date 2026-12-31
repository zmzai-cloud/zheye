"""Read-only snapshots. Only Caddy can reach this loopback service."""
import base64
import hashlib
import hmac
import html
from html.parser import HTMLParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import sqlite3
import threading
import time
from urllib.parse import urlparse

TEMPLATE = Path(__file__).with_name("reader.html").read_text()
LOGO = Path(__file__).with_name("zheye.svg")
if not LOGO.exists():
    LOGO = Path(__file__).resolve().parents[2] / "website/zheye.svg"
TEMPLATE = TEMPLATE.replace("__LOGO__", base64.b64encode(LOGO.read_bytes()).decode())
DB = Path(os.environ.get("STATE_DIRECTORY", ".")) / "shares.db"
MAX = 8 * 1024 * 1024
ORIGINS = {"tauri://localhost", "https://tauri.localhost", "http://tauri.localhost",
           "http://localhost:1420", "http://127.0.0.1:1420"}
TAGS = set("h1 h2 h3 h4 h5 h6 p br strong b em i u s del sup sub mark blockquote pre code ul ol li hr table thead tbody tfoot tr th td img figcaption details summary a".split())


class Reader(HTMLParser):
    """Rebuild only the static reading vocabulary, never pass through attributes."""
    def __init__(self):
        super().__init__()
        self.parts = []

    def handle_data(self, data):
        self.parts.append(html.escape(data))

    def handle_starttag(self, tag, attrs):
        if tag not in TAGS:
            raise ValueError()
        a = dict(attrs)
        extra = ""
        if tag == "img":
            src = a.get("src") or ""
            if not re.fullmatch(r"data:image/(?:png|jpeg);base64,[A-Za-z0-9+/]+=*", src):
                raise ValueError()
            extra = f' src="{src}" alt="文档插图"'
        elif tag == "li" and a.get("class") == "task-item":
            extra = ' class="task-item"'
        elif tag == "a":
            href = a.get("href") or ""
            if re.fullmatch(r"#h[0-9]+", href):
                extra = f' href="{href}"'
            else:
                if len(href) > 2048 or not re.fullmatch(
                    r"https?://[^\s\"'<>\\\x00-\x1f\x7f]+", href, re.IGNORECASE
                ):
                    raise ValueError()
                parsed = urlparse(href)
                if (
                    parsed.scheme.lower() not in ("http", "https")
                    or not parsed.netloc
                    or parsed.username
                    or parsed.password
                ):
                    raise ValueError()
                extra = (
                    f' href="{html.escape(href, quote=True)}"'
                    ' rel="noopener noreferrer"'
                )
        elif tag in ("h2", "h3") and re.fullmatch(r"h[0-9]+", a.get("id") or ""):
            extra = f' id="{a["id"]}"'
        self.parts.append(f"<{tag}{extra}>")

    def handle_endtag(self, tag):
        if tag in TAGS:
            self.parts.append(f"</{tag}>")


def render(data):
    if not isinstance(data, dict) or not isinstance(data.get("title"), str) or not isinstance(data.get("body"), str):
        raise ValueError()
    if not data["body"].strip() or len(data["title"]) > 512:
        raise ValueError()
    reader = Reader()
    reader.feed(data["body"])
    reader.close()
    return TEMPLATE.replace("__TITLE__", html.escape(data["title"])).replace("__BODY__", "".join(reader.parts))


def connect():
    return sqlite3.connect(DB, isolation_level=None, timeout=8)


def cleanup():
    with connect() as db:
        db.execute("DELETE FROM docs WHERE expires > 0 AND expires <= ?", (int(time.time()),))
        db.execute("DELETE FROM usage WHERE hour < ?", (int(time.time()) // 3600,))
    timer = threading.Timer(300, cleanup)
    timer.daemon = True
    timer.start()


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(25)

    def log_message(self, *args):
        pass  # Private URLs must not enter access logs.

    def reply(self, status, content=b"", mime="application/json"):
        if isinstance(content, dict):
            content = json.dumps(content).encode()
        self.send_response(status)
        origin = self.headers.get("Origin")
        if origin in ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
            self.send_header("Access-Control-Allow-Methods", "POST, PUT, DELETE, OPTIONS")
        self.send_header("Vary", "Origin")
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("Content-Security-Policy", "default-src 'none'; img-src data:; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; sandbox allow-top-navigation-by-user-activation")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Robots-Tag", "noindex, nofollow, noarchive")
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(content)

    def do_OPTIONS(self):
        self.reply(204)

    def do_GET(self):
        if not re.fullmatch(r"/s/[0-9a-f]{40}", self.path.split("?")[0]):
            return self.reply(404)
        with connect() as db:
            row = db.execute("SELECT page FROM docs WHERE id=? AND (expires=0 OR expires>?)",
                             (self.path.split("?")[0][3:], int(time.time()))).fetchone()
        if row:
            return self.reply(200, row[0], "text/html; charset=utf-8")
        gone = render(dict(title="分享已失效", body="<h1>分享已失效</h1><p>链接可能已过期或被撤销，请向分享者索取新链接。</p>"))
        self.reply(404, gone.encode(), "text/html; charset=utf-8")

    do_HEAD = do_GET

    def do_POST(self):
        try:
            self.write_doc()
        except (ValueError, TypeError, RecursionError):
            self.reply(400)
        except sqlite3.Error:
            self.reply(503)

    do_DELETE = do_PUT = do_POST

    def write_doc(self):
        token = self.headers.get("Authorization", "")
        if not re.fullmatch(r"/s/(?:new|[0-9a-f]{40})", self.path) or not re.fullmatch(r"Bearer [0-9a-f]{64}", token):
            return self.reply(403)
        owner = hashlib.sha256(token.encode()).digest()
        key = hashlib.sha256(b"reader" + owner).hexdigest()[:40]
        if self.path != ("/s/new" if self.command == "POST" else "/s/" + key):
            if not (self.command == "DELETE" and self.path == "/s/new"):
                return self.reply(403)
        now = int(time.time())
        page = b""
        if self.command != "DELETE":
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= MAX:
                return self.reply(413)
            data = json.loads(self.rfile.read(size))
            page = render(data).encode()
            if len(page) > MAX:
                return self.reply(413)
        with connect() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT owner,expires FROM docs WHERE id=?", (key,)).fetchone()
            if row and not hmac.compare_digest(owner, row[0]):
                return self.reply(403)
            if self.command == "DELETE":
                db.execute("DELETE FROM docs WHERE id=?", (key,))
                db.commit()
                return self.reply(204)
            if self.command == "POST":
                if row:
                    return self.reply(409)
                days = data.get("days")
                if type(days) is not int or days not in (0, 1, 7, 30):
                    raise ValueError()
                expires = now + days * 86400 if days else 0
            else:
                if not row or (row[1] and row[1] <= now):
                    return self.reply(410)
                expires = row[1]
            client = hashlib.sha256(self.headers.get("X-Real-IP", "").encode()).digest()
            used = db.execute("SELECT count FROM usage WHERE client=? AND hour=?", (client, now//3600)).fetchone()
            if used and used[0] >= 60:
                return self.reply(429)
            size, count = db.execute("SELECT COALESCE(sum(length(page)),0),count(*) FROM docs").fetchone()
            if (not row and count >= 10000) or size + len(page) > 512*1024*1024:
                return self.reply(507)
            db.execute("INSERT INTO usage VALUES (?,?,1) ON CONFLICT(client,hour) DO UPDATE SET count=count+1", (client,now//3600))
            db.execute("INSERT OR REPLACE INTO docs VALUES (?,?,?,?)", (key, owner, expires, page))
        self.reply(200, {"expires": expires, "id": key})


def setup():
    with connect() as db:
        db.executescript("""
        CREATE TABLE IF NOT EXISTS docs(id TEXT PRIMARY KEY, owner BLOB, expires INTEGER, page BLOB);
        CREATE TABLE IF NOT EXISTS usage(client BLOB,hour INTEGER,count INTEGER,PRIMARY KEY(client,hour));
        """)


if __name__ == "__main__":
    setup()
    cleanup()
    ThreadingHTTPServer(("127.0.0.1", int(os.getenv("PORT", "17847"))), Handler).serve_forever()
