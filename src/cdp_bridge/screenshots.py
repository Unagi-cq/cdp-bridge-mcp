"""Persist only live browser captures in a private, server-owned directory."""
import base64
import hmac
import io
import os
from pathlib import Path
import re
import secrets
import stat
from uuid import uuid4

from PIL import Image

_ROOT = Path.home() / ".cdp-bridge-screenshots"
# Do not expose tokens or a stable guessable hash of them in returned paths.
_NAMESPACE_KEY = secrets.token_bytes(32)


def screenshot_name(filename: str) -> str:
    if not filename:
        return f"screenshot_{uuid4().hex}.png"
    if not re.fullmatch(r"[a-zA-Z0-9_\-\u4e00-\u9fff]{1,100}\.png", filename):
        raise ValueError("Use a simple .png name with letters, digits, Chinese characters, _ or -.")
    if filename[:-4].upper() in {"CON", "PRN", "AUX", "NUL", *(
        f"{prefix}{i}" for prefix in ("COM", "LPT") for i in range(1, 10)
    )}:
        raise ValueError("Reserved filename.")
    return filename


def _private_dir(path: Path) -> None:
    path.mkdir(mode=0o700, exist_ok=True)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or path.resolve() != path.absolute():
        raise ValueError("Screenshot directory must not be a link.")
    if os.name == "posix" and (info.st_uid != os.getuid() or info.st_mode & 0o077):
        raise ValueError("Screenshot directory must be private to the server user.")


def save_capture(encoded: str, filename: str, token: str | None) -> Path:
    name = screenshot_name(filename)
    if len(encoded) > 32 * 1024 * 1024:
        raise ValueError("Screenshot exceeds the encoded size limit.")
    with Image.open(io.BytesIO(base64.b64decode(encoded, validate=True)), formats=["PNG"]) as image:
        if image.width * image.height > 24_000_000 or image.is_animated:
            raise ValueError("Expected a single PNG of at most 24 megapixels.")
        clean = image.convert("RGBA")
        clean.info.clear()

    directory = _ROOT
    _private_dir(directory)
    if token:
        directory /= hmac.digest(_NAMESPACE_KEY, token.encode(), "sha256").hex()
        _private_dir(directory)
    path = directory / name
    # Exclusive creation also refuses existing symlinks, including dangling ones.
    with path.open("xb") as stream:
        try:
            clean.save(stream, format="PNG")
            stream.flush()
        except Exception:
            stream.close()
            path.unlink(missing_ok=True)
            raise
    return path
