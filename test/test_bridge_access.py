"""Listener policy and first-message authentication for the extension bridge."""
from contextlib import redirect_stderr
from io import StringIO
import json
import os
import sys
import unittest
from unittest.mock import patch

import cdp_bridge
from cdp_bridge import server
from cdp_bridge.TMWebDriver import TMWebDriver


class ListenerTests(unittest.TestCase):
    def setUp(self):
        self.logs = StringIO()
        for cm in (redirect_stderr(self.logs), patch.dict(os.environ, CDP_BRIDGE_TOKENS=""),
                   patch.object(server, "driver", None), patch.object(cdp_bridge, "mcp"),
                   patch.object(cdp_bridge, "_run_with_token_middleware"),
                   patch("cdp_bridge.TMWebDriver.threading.Thread")):
            cm.__enter__()
            self.addCleanup(cm.__exit__, None, None, None)
        self.ws = patch("cdp_bridge.TMWebDriver.WebSocketServer")
        self.ws_bind = self.ws.start()
        self.addCleanup(self.ws.stop)
        self.http = patch("wsgiref.simple_server.make_server")
        self.http_bind = self.http.start()
        self.addCleanup(self.http.stop)

    def run_cli(self, *args):
        with patch.object(sys, "argv", ["cdp-bridge", *args]):
            cdp_bridge.main()

    def test_lan_bind_and_private_fallback(self):
        self.run_cli("--transport", "streamable-http", "--host", "0.0.0.0",
                     "--tokens", "secret-one,secret-two", "--ws-port", "19245")
        self.assertEqual(self.ws_bind.call_args.args[:2], ("0.0.0.0", 19245))
        self.assertEqual(self.http_bind.call_args.args[:2], ("127.0.0.1", 19246))
        self.assertIn("ws://0.0.0.0:19245", self.logs.getvalue())
        self.assertIn("http://0.0.0.0:8000/mcp", self.logs.getvalue())
        self.assertNotIn("secret-one", self.logs.getvalue())

    def test_separate_ws_host(self):
        os.environ["CDP_BRIDGE_TOKENS"] = "secret-one"
        self.run_cli("--transport", "streamable-http", "--host", "192.0.2.1",
                     "--ws-host", "127.0.0.1")
        self.assertEqual(self.ws_bind.call_args.args[:2], ("127.0.0.1", 18765))

    def test_reject_unsafe_or_conflicting_settings(self):
        for options in (["--host", "0.0.0.0"], ["--ws-host", "192.0.2.1"],
                        ["--host", "0.0.0.0", "--tokens", "__default__,secret"],
                        ["--ws-port", "8000"], ["--ws-port", "7999"], ["--ws-port", "65535"]):
            with self.subTest(options=options), self.assertRaises(SystemExit):
                self.run_cli("--transport", "streamable-http", *options)
        with self.assertRaises(SystemExit):
            self.run_cli("--ws-host", "0.0.0.0")
        self.ws_bind.assert_not_called()
        self.http_bind.assert_not_called()

    def client(self, origin="chrome-extension://example"):
        from types import SimpleNamespace
        handler = self.ws_bind.call_args.args[2]
        client = handler(None, None, ("127.0.0.1", 1234))
        client.request = SimpleNamespace(headers={"Origin": origin})
        client.connected()
        return client

    def send(self, client, **payload):
        client.data = json.dumps(payload)
        client.handle()

    def test_reject_unauthenticated_messages(self):
        self.run_cli("--transport", "streamable-http", "--tokens", "secret-one")
        for payload in [{"type": "ext_ready", "token": token}
                        for token in (None, "", "wrong-key", [], "__default__")] + [
                            {"type": "ext_ready"}, {"type": "ack"},
                            {"type": "tabs_update", "token": "secret-one"}]:
            client = self.client()
            self.send(client, **payload)
            self.assertTrue(client.closed)
        self.assertTrue(self.client("https://example.org").closed)
        self.assertEqual(server.driver.token_manager.contexts, {})
        self.assertNotIn("wrong-key", self.logs.getvalue())

    def test_narrowing_share_drops_previous_active_tab(self):
        self.run_cli("--transport", "streamable-http", "--tokens", "secret-one")
        first = self.client()
        self.send(first, type="ext_ready", token="secret-one", tabs=[{"id": 8}, {"id": 7}])
        ctx = server.driver.get_context("secret-one")
        self.assertEqual(ctx.default_session_id, "8")
        second = self.client()
        self.send(second, type="ext_ready", token="secret-one", tabs=[{"id": 7}])
        first.handle_close()
        self.assertEqual(ctx.default_session_id, "7")
        self.assertEqual([tab["id"] for tab in ctx.get_all_active_sessions()], ["7"])
        second.handle_close()
        self.assertIsNone(ctx.default_session_id)

    def test_session_bound_to_initial_token(self):
        self.run_cli("--transport", "streamable-http", "--tokens", "secret-one,secret-two")
        client = self.client()
        self.send(client, type="ext_ready", token="secret-one", tabs=[{"id": 7, "url": "about:blank"}])
        self.send(client, type="ack", id="job")
        self.assertIn("job", server.driver.get_context("secret-one").acks)
        self.assertIn("7", server.driver.get_context("secret-one").sessions)
        self.send(client, type="tabs_update", token="secret-two", tabs=[{"id": 8}])
        self.assertTrue(client.closed)
        self.assertNotIn("secret-two", server.driver.token_manager.contexts)
        self.assertNotIn("secret-one", self.logs.getvalue())


class SessionTests(unittest.TestCase):
    def test_http_session_owner(self):
        from starlette.applications import Starlette
        from starlette.responses import Response
        from starlette.routing import Route
        from starlette.testclient import TestClient
        from cdp_bridge.middleware import TokenAuthMiddleware

        async def endpoint(request):
            return Response(headers={"Mcp-Session-Id": "session-one"})

        app = Starlette(routes=[Route("/mcp", endpoint, methods=["POST", "GET", "DELETE"])])
        app.add_middleware(TokenAuthMiddleware)
        with patch("cdp_bridge.middleware.get_driver") as driver, TestClient(app) as client:
            driver.return_value.token_manager.validate.side_effect = {"alice", "bob"}.__contains__
            misdirected = client.get("/", headers={"Upgrade": "websocket"})
            self.assertEqual(misdirected.status_code, 400)
            self.assertIn("--ws-port", misdirected.text)
            self.assertEqual(client.post("/mcp").status_code, 401)
            self.assertEqual(client.post("/mcp", headers={"Authorization": "Bearer invalid"}).status_code, 403)
            owner = {"Authorization": "Bearer alice"}
            response = client.post("/mcp", headers=owner)
            owner["Mcp-Session-Id"] = response.headers["Mcp-Session-Id"]
            other = {**owner, "Authorization": "Bearer bob"}
            for method in ("GET", "POST", "DELETE"):
                self.assertEqual(client.request(method, "/mcp", headers=other).status_code, 404)
            self.assertEqual(client.post("/mcp", headers=owner).status_code, 200)
            self.assertEqual(client.delete("/mcp", headers=owner).status_code, 200)
            self.assertEqual(client.get("/mcp", headers=owner).status_code, 404)
