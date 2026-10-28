from __future__ import annotations

from pathlib import Path

import pytest

from dsh_jupyterlab import config


@pytest.fixture(autouse=True)
def clear_dsh_env(monkeypatch: pytest.MonkeyPatch):
    for name in (
        "DEEPSEEK_API_KEY",
        "DEEPSEEK_API_BASE",
        "DSH_JUPYTERLAB_API_BASE",
        "DSH_JUPYTERLAB_USE_DSH_CREDENTIALS",
        "DSH_JUPYTERLAB_MODEL",
        "DSH_HOME",
        "DEEPSEEK_MODEL",
    ):
        monkeypatch.delenv(name, raising=False)


def test_env_key_takes_precedence(monkeypatch, tmp_path):
    monkeypatch.setenv("DEEPSEEK_API_KEY", "sk-env")
    dsh = tmp_path / ".credentials.yaml"
    dsh.write_text("refs:\n  DEEPSEEK_API_KEY: sk-dsh\n")
    monkeypatch.setenv("DSH_HOME", str(tmp_path))

    key, source = config.resolve_api_key()

    assert key == "sk-env"
    assert source == "env"


def test_falls_back_to_only_the_dsh_deepseek_key(monkeypatch, tmp_path):
    dsh = tmp_path / ".credentials.yaml"
    dsh.write_text(
        "version: 1\n"
        "refs:\n"
        "  DEEPSEEK_API_KEY: sk-from-dsh\n"
        "records:\n"
        "  other-token:\n"
        "    payload:\n"
        "      token: should-not-be-read\n"
    )
    monkeypatch.setenv("DSH_HOME", str(tmp_path))

    key, source = config.resolve_api_key()

    assert key == "sk-from-dsh"
    assert source == "dsh"


def test_dsh_fallback_can_be_disabled(monkeypatch, tmp_path):
    dsh = tmp_path / ".credentials.yaml"
    dsh.write_text("refs:\n  DEEPSEEK_API_KEY: sk-from-dsh\n")
    monkeypatch.setenv("DSH_HOME", str(tmp_path))
    monkeypatch.setenv("DSH_JUPYTERLAB_USE_DSH_CREDENTIALS", "0")

    key, source = config.resolve_api_key()

    assert key is None
    assert source == "none"


def test_missing_key_is_reported_without_paths(monkeypatch, tmp_path):
    monkeypatch.setenv("DSH_HOME", str(tmp_path))
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)

    public = config.public_config_dict()

    assert public["has_api_key"] is False
    assert public["key_source"] == "none"
    assert "sk-" not in str(public)


@pytest.mark.parametrize(
    ("base", "expected"),
    [
        ("https://api.deepseek.com", "https://api.deepseek.com/chat/completions"),
        ("https://api.deepseek.com/", "https://api.deepseek.com/chat/completions"),
        ("https://proxy.example/v1", "https://proxy.example/v1/chat/completions"),
        (
            "https://proxy.example/v1/chat/completions",
            "https://proxy.example/v1/chat/completions",
        ),
    ],
)
def test_completion_url(monkeypatch, base, expected):
    monkeypatch.setenv("DEEPSEEK_API_BASE", base)
    assert config.completion_url() == expected


def test_defaults_and_clamps(monkeypatch):
    monkeypatch.setenv("DEEPSEEK_MODEL", "my-model")
    monkeypatch.setenv("DSH_JUPYTERLAB_MAX_TOKENS", "999999")
    monkeypatch.setenv("DSH_JUPYTERLAB_TEMPERATURE", "-2")
    assert config.model_name() == "my-model"
    assert config.max_tokens() == 32768
    assert config.temperature() == 0.0


def test_no_yaml_dependency_and_only_one_scalar(monkeypatch, tmp_path):
    """Ensure an unusual-looking credentials file fails closed."""
    dsh = tmp_path / ".credentials.yaml"
    dsh.write_text("refs:\n  DEEPSEEK_API_KEY: [not, a, scalar]\n")
    monkeypatch.setenv("DSH_HOME", str(tmp_path))
    key, source = config.resolve_api_key()
    assert key is None
    assert source == "none"


def test_models_url(monkeypatch):
    monkeypatch.setenv("DEEPSEEK_API_BASE", "https://proxy.example/v1/")
    assert config.models_url() == "https://proxy.example/v1/models"
    monkeypatch.setenv("DEEPSEEK_API_BASE", "https://proxy.example/v1/models")
    assert config.models_url() == "https://proxy.example/v1/models"
    monkeypatch.setenv(
        "DEEPSEEK_API_BASE", "https://proxy.example/v1/chat/completions"
    )
    assert config.models_url() == "https://proxy.example/v1/models"
