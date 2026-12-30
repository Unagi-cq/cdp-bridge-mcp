"""Tool responses should stay small without silently dropping scan content."""
import base64
import json
from io import BytesIO
from PIL import Image
from pathlib import Path
import tempfile
import unittest
from unittest.mock import MagicMock, patch

from cdp_bridge import screenshots, server, simphtml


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

    def prepare_capture(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve() / "captures"
        directory = patch.object(screenshots, "_ROOT", root)
        directory.start()
        self.addCleanup(directory.stop)
        buf = BytesIO()
        Image.new("RGB", (3, 2), "red").save(buf, "PNG")
        encoded = base64.b64encode(buf.getvalue()).decode()
        self.driver.execute_js.return_value = {"data": {"data": encoded}}
        return root, encoded

    async def test_native_and_legacy_no_writes(self):
        root, encoded = self.prepare_capture()
        tools = {tool.name for tool in await server.mcp.list_tools()}
        self.assertNotIn("browser_save_image", tools)
        blocks = await server.mcp.call_tool("browser_screenshot", {})
        self.assertEqual(len(blocks), 1)
        self.assertEqual(blocks[0].mimeType, "image/png")
        self.assertEqual(blocks[0].data, encoded)
        legacy = json.loads(await server.browser_screenshot(as_base64=True))
        self.assertEqual(legacy["base64"], encoded)
        self.assertFalse(root.exists())

    async def test_save_returns_image_and_path(self):
        root, encoded = self.prepare_capture()
        blocks = await server.mcp.call_tool("browser_screenshot", {"save": True, "filename": "首页.png"})
        self.assertEqual(blocks[0].data, encoded)
        path = Path(json.loads(blocks[1].text)["saved_path"])
        self.assertEqual(path, root / "首页.png")
        with Image.open(path) as image:
            self.assertEqual(image.getpixel((0, 0)), (255, 0, 0, 255))
        saved = json.loads(await server.browser_screenshot(save=True, as_base64=True))
        self.assertEqual(saved["base64"], encoded)
        self.assertTrue(Path(saved["saved_path"]).is_file())

    async def test_refuse_paths_and_invalid_content(self):
        root, _ = self.prepare_capture()
        for name in ("../test.png", "/test.png", r"dir\test.png", "test.txt", "CON.png"):
            result = await server.browser_screenshot(save=True, filename=name)
            self.assertEqual(json.loads(result)["status"], "error")
        self.driver.execute_js.assert_not_called()
        for invalid in ("!", "YWJj", "iVBORw0KGgo="):
            self.driver.execute_js.return_value = {"data": {"data": invalid}}
            self.assertEqual(json.loads(await server.browser_screenshot(save=True))["status"], "error")
        self.assertFalse(root.exists())

    async def test_refuse_overwrite_and_links(self):
        root, _ = self.prepare_capture()
        target = root.parent / "existing.png"
        target.write_bytes(b"keep")
        root.symlink_to(root.parent, target_is_directory=True)
        async def refused():
            result = await server.browser_screenshot(save=True, filename="existing.png")
            self.assertEqual(json.loads(result)["status"], "error")
        await refused()
        root.unlink()
        root.mkdir(mode=0o700)
        path = root / target.name
        path.symlink_to(target)
        await refused()
        self.assertEqual(target.read_bytes(), b"keep")
        path.unlink()
        path.write_bytes(b"original")
        await refused()
        self.assertEqual(path.read_bytes(), b"original")

    async def test_token_namespaces(self):
        root, _ = self.prepare_capture()
        paths = []
        for token in ("north", "south"):
            reset = server.current_token.set(token)
            try:
                result = await server.browser_screenshot(save=True, filename="same.png", as_base64=True)
                path = Path(json.loads(result)["saved_path"])
                self.assertNotIn(token, path.parent.name)
                self.assertEqual(path.parent.parent, root)
                paths.append(path)
            finally:
                server.current_token.reset(reset)
        self.assertNotEqual(*paths)
