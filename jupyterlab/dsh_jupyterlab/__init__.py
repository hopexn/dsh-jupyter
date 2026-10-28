"""DeepSeek Harness notebook copilot for JupyterLab."""

from ._version import __version__

__all__ = [
    "__version__",
    "_jupyter_labextension_paths",
    "_jupyter_server_extension_points",
    "_load_jupyter_server_extension",
]


def _jupyter_labextension_paths():
    """Tell JupyterLab which prebuilt frontend assets to link."""
    return [{"src": "labextension", "dest": "dsh-jupyterlab"}]


def _jupyter_server_extension_points():
    """Register the Jupyter Server extension."""
    return [{"module": "dsh_jupyterlab"}]


def _load_jupyter_server_extension(server_app):
    """Load handlers into a running Jupyter Server."""
    from .handlers import load_handlers

    load_handlers(server_app)
    server_app.log.info("dsh-jupyterlab server extension loaded")


# Jupyter Server < 2.0 compatibility.
load_jupyter_server_extension = _load_jupyter_server_extension
