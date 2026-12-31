import json
import secrets
import tempfile
import threading
import unittest
from http.client import HTTPConnection
from pathlib import Path

import server


class ShareTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        server.DB = Path(self.tmp.name) / "shares.db"
        server.setup()
        self.http = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        threading.Thread(target=self.http.serve_forever, daemon=True).start()
        self.token = secrets.token_hex(32)
        self.doc = dict(title='<script>', body='<p onclick="x">中文 &amp; text</p>', days=7)

    def tearDown(self):
        self.http.shutdown()
        self.http.server_close()
        self.tmp.cleanup()

    def request(self, method, path, status, data=None, token=None):
        conn = HTTPConnection(*self.http.server_address)
        headers = {"Authorization": "Bearer " + (token or self.token), "Origin": "tauri://localhost"}
        conn.request(method, "/s/" + path, json.dumps(data) if data else None, headers)
        res = conn.getresponse()
        self.assertEqual(res.status, status)
        self.assertEqual(res.getheader("Access-Control-Allow-Origin"), headers["Origin"])
        self.assertIn("no-store", res.getheader("Cache-Control"))
        text = res.read().decode()
        conn.close()
        return text

    def test_task_marker_only_on_task_items(self):
        doc = dict(title="清单", body=(
            '<ul><li class="task-item" onclick="x">☑ 已完成</li>'
            '<li class="task-item other">普通项</li></ul><p class="task-item">正文</p>'
        ))
        self.assertIn(
            '<ul><li class="task-item">☑ 已完成</li><li>普通项</li></ul><p>正文</p>',
            server.render(doc),
        )

    def test_lifecycle(self):
        self.request("OPTIONS", "new", 204)
        first = json.loads(self.request("POST", "new", 200, self.doc))
        key = first["id"]
        html = self.request("GET", key, 200)
        self.assertIn("中文 &amp; text", html)
        for text in ["onclick", "<script>", self.token]:
            self.assertNotIn(text, html)
        other = secrets.token_hex(32)
        self.request("PUT", key, 403, self.doc, other)
        self.request("DELETE", key, 403, token=other)
        self.doc.update(body="<h1>更新内容</h1>", days=0)
        self.assertEqual(json.loads(self.request("PUT", key, 200, self.doc)), first)
        self.assertIn("更新内容", self.request("GET", key, 200))
        self.request("DELETE", key, 204)
        self.request("GET", key, 404)
        self.request("POST", key, 403, self.doc, other)

    def test_expiry_and_validation(self):
        for body in [
            '<script>bad</script>',
            '<img src="https://example.org">',
            '<a href="javascript:x">',
            '<a href="https://user:pass@example.org">',
        ]:
            self.request("POST", "new", 400, dict(self.doc, body=body))
        allowed = secrets.token_hex(32)
        created = json.loads(
            self.request(
                "POST",
                "new",
                200,
                dict(self.doc, body='<p><a href="https://example.org/docs?a=1&amp;b=2">参考</a></p>'),
                allowed,
            )
        )
        html = self.request("GET", created["id"], 200, token=allowed)
        self.assertIn('href="https://example.org/docs?a=1&amp;b=2"', html)
        self.assertIn('rel="noopener noreferrer"', html)
        self.request("POST", "new", 400, dict(self.doc, days=8))
        key = json.loads(self.request("POST", "new", 200, self.doc))["id"]
        with server.connect() as db:
            db.execute("UPDATE docs SET expires=1")
        self.request("GET", key, 404)
        self.request("PUT", key, 410, self.doc)
        self.request("DELETE", "new", 204)
