"""Tool responses should stay small without silently dropping scan content."""
import base64
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import MagicMock, patch

from cdp_bridge import server, simphtml


class OutputBudgetTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.driver = MagicMock()
        self.driver.get_context.return_value.default_session_id = "12"
        self.driver.get_all_sessions.return_value = [
            {"id": str(i), "title": "x" * 500, "url": "https://example.org"}
            for i in range(1, 13)
        ]
        driver = patch.object(server, "driver", self.driver)
        driver.start()
        self.addCleanup(driver.stop)

    async def scan(self, **kwargs):
        blocks = await server.mcp.call_tool("browser_scan", kwargs)
        self.assertEqual(len(blocks), 1)
        return json.loads(blocks[0].text)

    async def test_long_single_node_and_text_round_trip(self):
        for text_only in (False, True):
            body = "测试🐱abc" * 6000
            page = body if text_only else f"<article>{body}</article>"
            self.driver.execute_js.reset_mock()
            self.driver.execute_js.side_effect = lambda script, **kw: {
                "data": [] if "return findMainList(document.body)" in script else page
            }
            chunks = []
            offset = 0
            while True:
                res = await self.scan(text_only=text_only, offset=offset)
                meta = res["metadata"]
                self.assertEqual(meta["total_chars"], len(page))
                self.assertEqual(meta["tabs"][0]["id"], "12")
                self.assertEqual(len(meta["tabs"]), 1 if offset else 10)
                self.assertTrue(meta["tabs_truncated"])
                self.assertLessEqual(len(res["content"]), 8000)
                chunks.append(res["content"])
                if not meta["truncated"]:
                    self.assertNotIn("next_offset", meta)
                    break
                self.assertEqual(meta["next_offset"], offset + 8000)
                offset = meta["next_offset"]
            self.assertEqual("".join(chunks), page)
            if text_only:
                self.assertEqual(self.driver.execute_js.call_count, len(chunks))

    async def test_limits_and_tabs_only(self):
        for args in (dict(offset=-1), dict(max_chars=0), dict(max_chars=35001)):
            self.assertEqual((await self.scan(**args))["status"], "error")
        res = await self.scan(tabs_only=True)
        self.assertEqual(len(res["metadata"]["tabs"]), 12)
        self.assertNotIn("content", res)
        self.driver.execute_js.assert_not_called()
        self.driver.execute_js.return_value = {"data": "abcdef"}
        res = await self.scan(text_only=True, max_chars=3, offset=3)
        self.assertEqual(res["content"], "def")
        self.assertFalse(res["metadata"]["truncated"])

    def test_identical_list_rows_are_collapsed(self):
        rows = "<ul>" + ("<li>" + "x" * 300 + "</li>") * 25 + "</ul>"
        self.driver.execute_js.side_effect = [{"data": [{"selector": "li"}]}, {"data": rows}]
        content = simphtml.get_html(self.driver, cutlist=True)
        self.assertIn("22 more items hidden", content)

    async def test_native_image_and_legacy_save(self):
        png = b"\x89PNG\r\n\x1a\n"
        encoded = base64.b64encode(png).decode()
        self.driver.execute_js.return_value = {"data": {"data": encoded}}
        blocks = await server.mcp.call_tool("browser_screenshot", {})
        self.assertEqual(len(blocks), 1)
        self.assertEqual(blocks[0].type, "image")
        self.assertEqual(blocks[0].mimeType, "image/png")
        self.assertEqual(blocks[0].data, encoded)
        legacy = await server.browser_screenshot(as_base64=True)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "shot.png"
            saved = json.loads(await server.browser_save_image(legacy, str(path)))
            self.assertEqual(saved["status"], "success", saved)
            self.assertEqual(path.read_bytes(), png)
