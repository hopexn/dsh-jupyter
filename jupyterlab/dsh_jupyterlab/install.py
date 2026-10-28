"""One-command setup for source and editable installs.

Jupyter Server's ``extension enable`` command checks the config map before
importing a package, which makes a fresh entry-point-only install awkward. This
helper writes the small config file directly and, when JupyterLab is present,
links the prebuilt frontend assets into the active Python prefix.
"""

from __future__ import annotations

import json
from pathlib import Path


def _write_server_config() -> Path:
    from jupyter_core.paths import jupyter_config_dir

    target = (
        Path(jupyter_config_dir())
        / "jupyter_server_config.d"
        / "dsh_jupyterlab.json"
    )
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(
        json.dumps(
            {"ServerApp": {"jpserver_extensions": {"dsh_jupyterlab": True}}},
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    return target


def _link_labextension() -> str | None:
    import sys
    from pathlib import Path

    # A wheel install already placed the prebuilt assets in the Jupyter data
    # directory. Only editable/source installs need a development symlink.
    installed = (
        Path(sys.prefix)
        / "share"
        / "jupyter"
        / "labextensions"
        / "dsh-jupyterlab"
    )
    if installed.exists():
        return str(installed)
    try:
        from jupyterlab.federated_labextensions import develop_labextension_py
    except ImportError:
        return None
    try:
        destinations = develop_labextension_py(
            "dsh_jupyterlab", sys_prefix=True, overwrite=True
        )
    except Exception as exc:  # pragma: no cover - environment-specific
        return f"frontend link skipped: {exc}"
    return ", ".join(str(path) for path in destinations)


def main() -> None:
    config_path = _write_server_config()
    print(f"Enabled dsh_jupyterlab in {config_path}")
    linked = _link_labextension()
    if linked:
        print(f"Linked prebuilt extension: {linked}")
    print("Restart JupyterLab, then open a notebook and find DeepSeek in the right sidebar.")


if __name__ == "__main__":
    main()
