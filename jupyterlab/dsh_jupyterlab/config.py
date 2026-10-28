"""Configuration and credential discovery.

The extension deliberately keeps the DeepSeek API key on the Jupyter Server.
The browser only talks to the authenticated ``/dsh-jupyterlab/api/chat`` proxy.

Credential order:

1. ``DEEPSEEK_API_KEY`` in the Jupyter Server environment (recommended).
2. The ``DEEPSEEK_API_KEY`` reference stored by a local DeepSeek Harness
   installation in ``$DSH_HOME/.credentials.yaml`` (or ``~/.dsh``), when
   ``DSH_JUPYTERLAB_USE_DSH_CREDENTIALS`` is not disabled.

The key itself is never included in any HTTP response.
"""

from __future__ import annotations

import os
import re
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Optional

DEFAULT_API_BASE = "https://api.deepseek.com"
DEFAULT_MODEL = "deepseek-flash"
_DSH_KEY_RE = re.compile(
    r"^\s*DEEPSEEK_API_KEY\s*:\s*[\"']?(sk-[A-Za-z0-9_\-]+)[\"']?\s*$", re.MULTILINE
)


def _env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() not in {"0", "false", "no", "off", ""}


def _dsh_home() -> Path:
    configured = os.environ.get("DSH_HOME")
    if configured:
        return Path(configured).expanduser()
    return Path.home() / ".dsh"


def dsh_credentials_path() -> Path:
    """Return the credentials file used by a local DeepSeek Harness install."""
    return _dsh_home() / ".credentials.yaml"


def read_dsh_api_key() -> Optional[str]:
    """Read only the DeepSeek API key from DSH's credential store.

    DSH's file is YAML, but pulling in a YAML dependency for a single scalar is
    unnecessary. The key lives under ``refs`` as a plain scalar; a conservative
    regex is enough and avoids parsing or exposing any other stored secret.
    """
    path = dsh_credentials_path()
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return None
    match = _DSH_KEY_RE.search(text)
    return match.group(1) if match else None


def resolve_api_key() -> tuple[Optional[str], str]:
    """Return ``(key, source)`` where source is env, dsh, or none."""
    env_key = os.environ.get("DEEPSEEK_API_KEY", "").strip()
    if env_key:
        return env_key, "env"

    if _env_bool("DSH_JUPYTERLAB_USE_DSH_CREDENTIALS", True):
        dsh_key = read_dsh_api_key()
        if dsh_key:
            return dsh_key, "dsh"

    return None, "none"


def api_base_url() -> str:
    return (
        os.environ.get("DEEPSEEK_API_BASE")
        or os.environ.get("DSH_JUPYTERLAB_API_BASE")
        or DEFAULT_API_BASE
    ).rstrip("/")


def completion_url() -> str:
    """Build a chat-completions URL from a configurable API base."""
    base = api_base_url()
    if base.endswith("/chat/completions"):
        return base
    if base.endswith("/models"):
        base = base[: -len("/models")]
    return f"{base}/chat/completions"


def models_url() -> str:
    """Build a model-catalog URL from a configurable API base."""
    base = api_base_url()
    if base.endswith("/models"):
        return base
    if base.endswith("/chat/completions"):
        base = base[: -len("/chat/completions")]
    return f"{base}/models"


def model_name() -> str:
    return os.environ.get("DEEPSEEK_MODEL") or os.environ.get("DSH_JUPYTERLAB_MODEL") or DEFAULT_MODEL


def max_tokens() -> int:
    raw = os.environ.get("DSH_JUPYTERLAB_MAX_TOKENS", "8192")
    try:
        return max(256, min(32768, int(raw)))
    except ValueError:
        return 8192


def temperature() -> float:
    raw = os.environ.get("DSH_JUPYTERLAB_TEMPERATURE", "0.2")
    try:
        return max(0.0, min(2.0, float(raw)))
    except ValueError:
        return 0.2


def dsh_detected() -> bool:
    return dsh_credentials_path().exists()


@dataclass(frozen=True)
class PublicConfig:
    """Configuration safe to send to the browser."""

    has_api_key: bool
    key_source: str
    model: str
    api_base: str
    max_tokens: int
    temperature: float
    dsh_detected: bool


def public_config() -> PublicConfig:
    key, source = resolve_api_key()
    return PublicConfig(
        has_api_key=key is not None,
        key_source=source,
        model=model_name(),
        api_base=api_base_url(),
        max_tokens=max_tokens(),
        temperature=temperature(),
        dsh_detected=dsh_detected(),
    )


def public_config_dict() -> dict:
    return asdict(public_config())
