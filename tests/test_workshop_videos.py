import http.client
import json
import unittest
import threading
import time
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import server


class QuietHandler(server.Handler):
    def log_message(self, *args):
        pass


class WorkshopVideoTests(unittest.TestCase):
    id = "daily-2026-11-30"
    other_id = "daily-2026-11-29"
    file_data = bytes(range(256)) * 3000
    auth = {"Authorization": "Bearer workshop-unit-test"}

    def setUp(self):
        self.scratch = TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.storage = Path(self.scratch.name).resolve()
        self.catalog_dir = self.storage / "workshop-videos"
        self.media = self.catalog_dir / "media"
        self.media.mkdir(parents=True)
        for name in (self.id, self.other_id):
            (self.media / (name + ".mp4")).write_bytes(self.file_data)
        self.rows = [
            {"id": self.other_id, "reportDate": "2026-11-29", "title": "旧日报", "author": "Cauchy"},
            {"id": self.id, "reportDate": "2026-11-30", "title": "新日报", "author": "Cauchy",
             "durationSeconds": 102, "references": [
                 {"label": "<literal>", "url": "https://doi.org/10.1234/test"},
                 {"label": "HTTP", "url": "http://doi.org/10.1234/test"},
                 {"label": "Suffix host", "url": "https://doi.org.evil.example/10.1234/test"},
                 {"label": "Credential", "url": "https://doi.org@evil.example/10.1234/test"},
             ]},
            {"id": "../secret", "reportDate": "2026-12-01", "title": "Invalid", "author": "Cauchy"},
        ]
        self.write_catalog(self.rows)
        fake_db = self.storage / "state.json"
        fake_db.write_text("{}", encoding="utf-8")
        self.config = patch.multiple(server, WORKSHOP_VIDEO_ENABLED=True, TOKEN="workshop-unit-test",
                                     STORAGE=self.storage, DB_PATH=fake_db, AUTH_FAILURES={},
                                     WORKSHOP_VIDEO_SLOTS=threading.BoundedSemaphore(2))
        self.config.start()
        self.addCleanup(self.config.stop)
        self.httpd = server.LabHTTPServer(("127.0.0.1", 0), QuietHandler)
        self.port = self.httpd.server_address[1]
        self.runner = threading.Thread(target=self.httpd.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True)
        self.runner.start()
        self.addCleanup(self.shutdown)

    def shutdown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.runner.join(timeout=2)
        # Broken browser connections can be noticed on the next paced chunk.
        slots = server.WORKSHOP_VIDEO_SLOTS
        if slots.acquire(timeout=2):
            if slots.acquire(timeout=2):
                slots.release()
            slots.release()

    def write_catalog(self, rows):
        (self.catalog_dir / "catalog.json").write_text(json.dumps({"items": rows}), encoding="utf-8")

    @contextmanager
    def open_request(self, method, path, headers=None, body=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            connection.request(method, path, body, headers or {})
            response = connection.getresponse()
            try:
                yield response
            finally:
                response.close()
        finally:
            connection.close()

    def request(self, method, path, headers=None, body=None):
        with self.open_request(method, path, headers, body) as response:
            return response.status, response.headers, response.read()

    def play(self, id=None, headers=None, **edition):
        return self.request("POST", server.WORKSHOP_VIDEO_API + "/play",
                            {**self.auth, "Content-Type": "application/json", **(headers or {})},
                            json.dumps({"id": self.id if id is None else id, **edition}))

    def make_edition(self):
        folder = self.catalog_dir / "editions" / self.id
        folder.mkdir(parents=True)
        (folder / "manifest.json").write_text(json.dumps({
            "variants": ["1080-zh", "720-en", "720-zh"], "subtitles": ["zh", "en"]}), encoding="utf-8")
        (folder / "1080-zh.mp4").write_bytes(b"chinese1080")
        (folder / "720-en.mp4").write_bytes(b"english720")
        for code, text in (("en", "Read the peak."), ("zh", "读出峰位。")):
            (folder / (code + ".vtt")).write_text(f"WEBVTT\n\n00:00:00.000 --> 00:00:03.000\n{text}\n", encoding="utf-8")
        return folder

    def ticket(self):
        status, headers, data = self.play(headers={"Origin": f"http://127.0.0.1:{self.port}", "Sec-Fetch-Site": "same-origin"})
        self.assertEqual(status, 200)
        url = json.loads(data)["url"]
        cookie = headers["Set-Cookie"]
        for attribute in (f"Path={url};", "Max-Age=900;", "Secure;", "HttpOnly;", "SameSite=Strict"):
            self.assertIn(attribute, cookie)
        return url, {"Cookie": cookie.split(";", 1)[0]}

    def test_catalog_is_private_ordered_and_sanitized(self):
        route = server.WORKSHOP_VIDEO_API
        self.assertEqual(self.request("GET", route)[0], 401)
        status, headers, raw = self.request("GET", route, self.auth)
        self.assertEqual(status, 200)
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertNotIn("Set-Cookie", headers)
        catalog = json.loads(raw)
        self.assertTrue(catalog["enabled"])
        self.assertEqual([row["id"] for row in catalog["items"]], [self.id, self.other_id])
        entry = catalog["items"][0]
        self.assertEqual(entry["durationSeconds"], 102)
        self.assertEqual(entry["references"], [{"label": "<literal>", "url": "https://doi.org/10.1234/test"}])
        self.assertNotIn("url", entry)
        self.assertNotIn(".mp4", raw.decode())

    def test_daily_match_is_private_same_day_and_points_to_a_visible_item(self):
        route = server.WORKSHOP_VIDEO_API
        path = self.catalog_dir / "daily-match.json"
        today = datetime.now(timezone(timedelta(hours=8))).date()
        match = {"reportDate": today.isoformat(), "videoId": self.other_id}
        path.write_text(json.dumps(match), encoding="utf-8")
        self.assertEqual(self.request("GET", route)[0], 401)
        status, headers, raw = self.request("GET", route, self.auth)
        self.assertEqual(status, 200)
        payload = json.loads(raw)
        self.assertEqual(payload["dailyMatch"], match)
        self.assertEqual([row["id"] for row in payload["items"]], [self.id, self.other_id])
        self.assertNotIn("Set-Cookie", headers)
        for bad in ({**match, "reportDate": (today - timedelta(days=1)).isoformat()},
                    {**match, "videoId": "unpublished"}, {**match, "videoId": None},
                    {**match, "extra": "x"}, "x" * 1200):
            path.write_text(json.dumps(bad), encoding="utf-8")
            status, _, raw = self.request("GET", route, self.auth)
            self.assertEqual(status, 200)
            self.assertNotIn("dailyMatch", json.loads(raw))

    def test_static_page_and_state_do_not_read_catalog(self):
        with patch.multiple(server, workshop_video_catalog=lambda: self.fail("catalog on hot path"),
                            workshop_daily_match=lambda _: self.fail("daily match on hot path")):
            status, headers, page = self.request("GET", "/")
            self.assertEqual(status, 200)
            self.assertNotIn(b"daily-videos.html", page)
            status, headers, raw = self.request("GET", "/api/state", self.auth)
            self.assertEqual(status, 200)
            self.assertIn({"id": "daily-videos", "title": "表征科普视频", "author": "Cauchy",
                           "desc": "按日报日期倒序查看视频和原文链接。", "url": server.WORKSHOP_VIDEO_PAGE},
                          json.loads(raw)["workshop"])
            self.assertEqual(self.request("GET", "/api/state", {**self.auth, "If-None-Match": headers["ETag"]})[0], 304)
            status, headers, page = self.request("GET", server.WORKSHOP_VIDEO_PAGE)
            self.assertEqual(status, 200)
            self.assertIn("frame-ancestors 'self'", headers["Content-Security-Policy"])
            self.assertEqual(headers["X-Frame-Options"], "SAMEORIGIN")
            self.assertNotIn(b"<video", page)
            status, headers, _ = self.request("GET", "/workshop/precursor-calculator.html")
            self.assertEqual(headers["X-Frame-Options"], "DENY")

    def test_empty_missing_and_disabled_catalog(self):
        (self.catalog_dir / "catalog.json").unlink()
        status, _, raw = self.request("GET", server.WORKSHOP_VIDEO_API, self.auth)
        self.assertEqual((status, json.loads(raw)), (200, {"enabled": True, "items": []}))
        self.assertEqual(self.play()[0], 404)
        self.write_catalog(self.rows)
        url, headers = self.ticket()
        with patch.object(server, "WORKSHOP_VIDEO_ENABLED", False):
            status, _, raw = self.request("GET", server.WORKSHOP_VIDEO_API, self.auth)
            self.assertEqual((status, json.loads(raw)), (200, {"enabled": False, "items": []}))
            self.assertEqual(self.play()[0], 403)
            self.assertEqual(self.request("GET", url, headers)[0], 403)

    def test_cross_site_and_unpublished_are_denied(self):
        self.assertEqual(self.request("POST", server.WORKSHOP_VIDEO_API + "/play", body="{}")[0], 401)
        self.assertEqual(self.play(headers={"Origin": "https://example.com"})[0], 403)
        self.assertEqual(self.play(headers={"Sec-Fetch-Site": "same-site"})[0], 403)
        self.assertEqual(self.play("/state.json")[0], 400)
        (self.media / "unlisted.mp4").write_bytes(b"unlisted")
        self.assertEqual(self.play("unlisted")[0], 404)
        url, headers = self.ticket()
        self.assertEqual(self.request("GET", url)[0], 403)
        self.assertEqual(self.request("GET", url, self.auth)[0], 403)
        self.assertEqual(self.request("GET", url, {**headers, "Sec-Fetch-Site": "same-site"})[0], 403)
        self.assertEqual(self.request("GET", server.WORKSHOP_VIDEO_STREAM + self.other_id, headers)[0], 403)
        self.assertEqual(self.request("GET", url + ".mp4", headers)[0], 404)
        self.assertEqual(self.request("GET", server.WORKSHOP_VIDEO_STREAM + "%2E%2E/state.json", headers)[0], 404)
        self.write_catalog([self.rows[0]])
        self.assertEqual(self.request("GET", url, headers)[0], 404)

    def test_expired_and_forged_tickets(self):
        url, headers = self.ticket()
        self.assertEqual(self.request("HEAD", url, headers)[0], 200)
        expired = server.workshop_video_ticket(self.id, int(time.time()) - 1)
        self.assertEqual(self.request("GET", url, {"Cookie": f"{server.WORKSHOP_VIDEO_COOKIE}={expired}"})[0], 403)
        original = headers["Cookie"]
        forged = original[:-1] + ("0" if original[-1] != "0" else "1")
        self.assertEqual(self.request("GET", url, {"Cookie": forged})[0], 403)

    def test_range_headers_content_and_head(self):
        url, headers = self.ticket()
        size = len(self.file_data)
        status, head, body = self.request("HEAD", url, headers)
        self.assertEqual((status, head["Content-Length"], body), (200, str(size), b""))
        self.assertEqual(head["Accept-Ranges"], "bytes")
        self.assertIn("no-store", head["Cache-Control"])
        status, head, body = self.request("GET", url, {**headers, "Range": "bytes=0-1", "Accept-Encoding": "gzip"})
        self.assertEqual((status, head["Content-Range"], head["Content-Length"], body),
                         (206, f"bytes 0-1/{size}", "2", self.file_data[:2]))
        self.assertEqual(head["Content-Type"], "video/mp4")
        self.assertNotIn("Content-Encoding", head)
        for rng, expected in (("bytes=-2", self.file_data[-2:]), (f"bytes={size - 3}-", self.file_data[-3:])):
            status, _, body = self.request("GET", url, {**headers, "Range": rng})
            self.assertEqual((status, body), (206, expected))
        for rng in ("bytes=-0", "bytes=10-9", "bytes=0-1,3-4", f"bytes={size}-", "items=1-2"):
            status, head, body = self.request("GET", url, {**headers, "Range": rng})
            self.assertEqual((status, head["Content-Range"], body), (416, f"bytes */{size}", b""))
        status, head, body = self.request("HEAD", url, {**headers, "Range": "bytes=0-1", "If-Range": '"old"'})
        self.assertEqual((status, head["Content-Length"], body), (200, str(size), b""))

    def test_symlink_media_and_catalog_are_never_served(self):
        url, headers = self.ticket()
        file_path = self.media / (self.id + ".mp4")
        file_path.unlink()
        outside = self.storage / "private.txt"
        outside.write_text("private fixture")
        file_path.symlink_to(outside)
        self.assertEqual(self.play()[0], 404)
        self.assertEqual(self.request("GET", url, headers)[0], 404)
        catalog = self.catalog_dir / "catalog.json"
        catalog.unlink()
        catalog.symlink_to(outside)
        self.assertEqual(self.request("GET", server.WORKSHOP_VIDEO_API, self.auth)[0], 503)

    def test_editions_are_private_independent_and_only_advertise_real_files(self):
        self.make_edition()
        status, _, raw = self.request("GET", server.WORKSHOP_VIDEO_API, self.auth)
        entry = json.loads(raw)["items"][0]
        self.assertEqual(status, 200)
        self.assertEqual(entry["variants"], [{"quality": 1080, "audio": "zh"}, {"quality": 720, "audio": "en"}])
        self.assertEqual(entry["subtitles"], ["zh", "en"])
        self.assertNotIn(b"WEBVTT", raw)
        self.assertEqual(self.play(quality="720", audio="en")[0], 400)
        self.assertEqual(self.play(quality=720, audio="es")[0], 400)
        self.assertEqual(self.play(quality=720, audio="zh")[0], 404)
        status, headers, raw = self.play(quality=720, audio="en")
        self.assertEqual(status, 200)
        result = json.loads(raw)
        url = result["url"]
        self.assertEqual(url, server.WORKSHOP_VIDEO_STREAM + self.id + "/720-en")
        self.assertIn("Read the peak.", result["captions"]["en"])
        self.assertIn("读出峰位。", result["captions"]["zh"])
        self.assertIn(f"Path={url};", headers["Set-Cookie"])
        self.assertIn("Secure; HttpOnly; SameSite=Strict", headers["Set-Cookie"])
        edition = headers["Set-Cookie"].split(";", 1)[0]
        base_url, base_headers = self.ticket()
        cookie = {"Cookie": base_headers["Cookie"] + "; " + edition}
        self.assertEqual(self.request("HEAD", url)[0], 403)
        self.assertEqual(self.request("HEAD", url, base_headers)[0], 403)
        self.assertEqual(self.request("HEAD", url.replace("720-en", "1080-zh"), cookie)[0], 403)
        self.assertEqual(self.request("HEAD", base_url, {"Cookie": edition})[0], 403)
        self.assertEqual(self.request("HEAD", base_url, cookie)[0], 200)
        status, response, data = self.request("GET", url, {**cookie, "Range": "bytes=0-6"})
        self.assertEqual((status, response["Content-Type"], data), (206, "video/mp4", b"english"))

    def test_edition_symlinks_and_invalid_manifest_do_not_break_original(self):
        folder = self.make_edition()
        media = folder / "720-en.mp4"
        media.unlink()
        media.symlink_to(self.media / (self.id + ".mp4"))
        self.assertEqual(self.play(quality=720, audio="en")[0], 404)
        (folder / "manifest.json").write_text('{not json', encoding="utf-8")
        self.assertEqual(self.play()[0], 200)
        self.assertEqual(self.play(quality=1080, audio="zh")[0], 404)

    def test_stream_is_paced_and_excess_concurrency_stays_out_of_state(self):
        url, headers = self.ticket()
        started = time.monotonic()
        with self.open_request("GET", url, headers) as left:
            self.assertEqual(left.status, 200)
            with self.open_request("GET", url, headers) as right:
                self.assertEqual(right.status, 200)
                status, head, body = self.request("GET", url, {**headers, "Range": "bytes=0-1"})
                self.assertEqual((status, head["Retry-After"], body), (429, "2", b""))
                self.assertEqual(self.request("GET", "/api/state", self.auth)[0], 200)
                amount = 3 * server.WORKSHOP_VIDEO_CHUNK
                self.assertEqual(left.read(amount), self.file_data[:amount])
                self.assertGreaterEqual(time.monotonic() - started, (amount - server.WORKSHOP_VIDEO_CHUNK) / server.WORKSHOP_VIDEO_RATE * 0.9)


if __name__ == "__main__":
    unittest.main()
