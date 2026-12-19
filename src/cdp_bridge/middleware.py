import logging

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse

from .server import current_token, get_driver


class TokenAuthMiddleware(BaseHTTPMiddleware):
    """Extract Bearer token from Authorization header and set it in ContextVar."""

    def __init__(self, app):
        super().__init__(app)
        self.session_owners: dict[str, str] = {}

    async def dispatch(self, request, call_next):
        if request.headers.get("upgrade", "").lower() == "websocket":
            logging.getLogger(__name__).warning(
                "Extension handshake on MCP HTTP port. Connect to --ws-port %s instead.",
                get_driver().port,
            )
            return JSONResponse({"error": "Use the extension WebSocket port (--ws-port)"}, status_code=400)

        # Skip health check / non-MCP paths
        path = request.url.path
        if path in ("/health", "/favicon.ico"):
            return await call_next(request)

        auth = request.headers.get("authorization", "")
        if auth.startswith("Bearer "):
            token = auth[7:].strip()
        else:
            token = request.query_params.get("token", "")

        # A configured whitelist is authentication, so missing credentials must
        # not silently fall back to the shared default context.
        d = get_driver()
        if d.multi_user and d.token_manager.allowed_tokens:
            if not token:
                return JSONResponse({"error": "Missing bearer token"}, status_code=401)
            if not d.token_manager.validate(token):
                return JSONResponse({"error": "Invalid token"}, status_code=403)

        # Stateful FastMCP transports retain the context of their creator.
        # Check ownership before forwarding any request, including GET/DELETE.
        session_ids = request.headers.getlist("mcp-session-id")
        if len(session_ids) > 1:
            return JSONResponse({"error": "Multiple session IDs"}, status_code=400)
        session_id = session_ids[0] if session_ids else None
        if session_id is not None and self.session_owners.get(session_id) != token:
            return JSONResponse({"error": "Session not found"}, status_code=404)

        # Set token in ContextVar for downstream tool functions
        # Empty token maps to "__default__" context (backward compat)
        tok = current_token.set(token)
        try:
            response = await call_next(request)
        finally:
            current_token.reset(tok)
        if session_id is None:
            created = response.headers.get("mcp-session-id")
            if created:
                self.session_owners[created] = token
        elif request.method == "DELETE" and 200 <= response.status_code < 300:
            self.session_owners.pop(session_id, None)
        return response
