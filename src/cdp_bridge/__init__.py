import argparse
import os
import sys
from pathlib import Path

from .TMWebDriver import is_loopback
from .server import configure_driver, current_token as current_token, mcp


def main():
    """Run the CDP Bridge MCP server."""
    parser = argparse.ArgumentParser(
        description="Run the CDP Bridge MCP server for browser automation through the companion extension."
    )
    parser.add_argument(
        "--transport",
        choices=["stdio", "streamable-http"],
        default="stdio",
        help="MCP transport to use. Defaults to stdio.",
    )
    parser.add_argument(
        "--host",
        type=str,
        default="127.0.0.1",
        help="HTTP host for streamable-http transport. Defaults to 127.0.0.1.",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=8000,
        help="HTTP port for streamable-http transport. Defaults to 8000.",
    )
    parser.add_argument(
        "--ws-host",
        help="Extension WebSocket bind address. Defaults to --host in HTTP mode, loopback in stdio.",
    )
    parser.add_argument(
        "--ws-port",
        type=int,
        default=18765,
        help="WebSocket port for the companion extension. Defaults to 18765.",
    )
    parser.add_argument(
        "--tokens",
        type=str,
        default="",
        help="Comma-separated list of allowed tokens. Required for non-loopback listeners.",
    )

    args = parser.parse_args()

    # Parse allowed tokens from arg or env
    tokens_str = args.tokens or os.environ.get("CDP_BRIDGE_TOKENS", "")
    allowed_tokens = [t.strip() for t in tokens_str.split(",") if t.strip()] or None

    http = args.transport == "streamable-http"
    ws_host = args.ws_host if args.ws_host is not None else (args.host if http else "127.0.0.1")
    if not ws_host or (http and not args.host):
        parser.error("Listener addresses cannot be empty")
    if not 1 <= args.ws_port <= 65534:
        parser.error("--ws-port must be 1..65534 (the next port is reserved for local HTTP)")
    if http and (not 1 <= args.port <= 65535 or args.port in (args.ws_port, args.ws_port + 1)):
        parser.error("--port must be 1..65535 and distinct from --ws-port and --ws-port + 1")
    if not is_loopback(ws_host) and not http:
        parser.error("Remote WebSocket access requires --transport streamable-http and --tokens")
    if http and (not is_loopback(args.host) or not is_loopback(ws_host)):
        if not allowed_tokens or "__default__" in allowed_tokens:
            parser.error("Remote listeners require --tokens or CDP_BRIDGE_TOKENS without __default__")
        print("Remote access uses plaintext HTTP/WS. Use a trusted network or encrypted tunnel.", file=sys.stderr)

    mcp.settings.host = args.host
    mcp.settings.port = args.port

    if args.transport == "streamable-http" and args.host != "127.0.0.1" and args.host != "localhost":
        from mcp.server.fastmcp.server import TransportSecuritySettings

        if args.host == "0.0.0.0":
            # 配置为所有网卡ip，则直接关闭FastMCP DNS rebinding防护
            mcp.settings.transport_security = TransportSecuritySettings(
                enable_dns_rebinding_protection=False,
            )
        else:
            # 根据配置的--host推断FastMCP DNS rebinding防护规则，如--host配置为192.168.0.1，则规则为"192.168.0.1:*"
            mcp.settings.transport_security = TransportSecuritySettings(
                enable_dns_rebinding_protection=True,
                allowed_hosts=[f"{args.host}:*"],
            )

    if args.transport == "streamable-http":
        configure_driver(websocket_host=ws_host, websocket_port=args.ws_port,
                         multi_user=True, allowed_tokens=allowed_tokens)
        print(f"MCP client (--port): http://{args.host}:{args.port}/mcp", file=sys.stderr)
        if "0.0.0.0" in (args.host, ws_host):
            print("Use the server's LAN IP instead of 0.0.0.0 when connecting.", file=sys.stderr)
        _run_with_token_middleware(args)
    else:
        configure_driver(websocket_host=ws_host, websocket_port=args.ws_port)
        print("MCP client: stdio", file=sys.stderr)
        mcp.run(transport=args.transport)


def _run_with_token_middleware(args):
    """Run streamable-http with token extraction middleware."""
    import anyio

    async def _serve():
        import uvicorn
        from .middleware import TokenAuthMiddleware

        # Get the base Starlette app from FastMCP
        starlette_app = mcp.streamable_http_app()

        # Add token middleware
        starlette_app.add_middleware(TokenAuthMiddleware)

        config = uvicorn.Config(
            starlette_app,
            host=mcp.settings.host,
            port=mcp.settings.port,
            log_level=mcp.settings.log_level.lower(),
            access_log=False,  # URLs may include a token query parameter.
        )
        server = uvicorn.Server(config)
        await server.serve()

    anyio.run(_serve)


def extension_path():
    """Print the packaged Chrome extension directory."""
    extension_dir = Path(__file__).resolve().parent / "tmwd_cdp_bridge"
    print(extension_dir)


if __name__ == "__main__":
    main()
