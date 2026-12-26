"""``odi doctor`` — one read-only diagnosis of why the Studio will not start.

Checks run in order and independently. A check whose precondition failed becomes
``skip`` with a reason, never ``fail``. Doctor never creates the database, never
runs a migration, and never starts a server: a diagnosis that changes the
machine is not a diagnosis.

Exit codes: 0 when every check passes or warns, 1 when at least one fails, and
2 when the command itself cannot run (Typer owns usage errors).
"""

from __future__ import annotations

import importlib.metadata
import json
import os
import platform
import re
import shutil
import socket
import sqlite3
import sys
import urllib.parse
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx
import typer
from agentic_odi_connectors.paths import config_path as connectors_config_path
from agentic_odi_core.paths import default_odi_db_path
from agentic_odi_core.settings import api_key, present_variable_names
from agentic_odi_core.sidecar_token import sidecar_auth_headers

from agentic_odi_cli import paths, version

SCHEMA_VERSION = 1
STUDIO_HOST = "127.0.0.1"
STUDIO_PORT = 8100
DEFAULT_MCP_URL = "http://localhost:8000/mcp"
STUDIO_START_COMMAND = "uv run python -m agentic_odi_studio_api.main"
MCP_START_COMMAND = "uv run python -m agentic_odi_mcp_server"

STATUSES = ("pass", "warn", "fail", "skip")


@dataclass(frozen=True)
class Remedy:
    text: str
    command: str | None = None


@dataclass(frozen=True)
class Check:
    id: str
    status: str
    summary: str
    detail: str = ""
    remedy: Remedy | None = None

    def as_dict(self) -> dict[str, Any]:
        body: dict[str, Any] = {
            "id": self.id,
            "status": self.status,
            "summary": _redact(self.summary),
            "detail": _redact(self.detail),
        }
        if self.remedy is not None:
            body["remedy"] = {
                "text": _redact(self.remedy.text),
                "command": _redact(self.remedy.command or ""),
            }
        return body


@dataclass
class Report:
    checks: list[Check] = field(default_factory=list)
    environment: dict[str, Any] = field(default_factory=dict)

    @property
    def failed(self) -> bool:
        return any(check.status == "fail" for check in self.checks)

    @property
    def exit_code(self) -> int:
        return 1 if self.failed else 0

    def as_dict(self) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "ok": not self.failed,
            "exit_code": self.exit_code,
            "environment": self.environment,
            "checks": [check.as_dict() for check in self.checks],
        }


def _redact(text: str) -> str:
    """Remove credentials: URL userinfo, secret URL params, and the API key value."""
    if not text:
        return text
    cleaned = _redact_userinfo(text)
    cleaned = _redact_url_secrets(cleaned)
    secret = api_key()
    if secret:
        cleaned = cleaned.replace(secret, "***")
    return cleaned


def _redact_userinfo(text: str) -> str:
    try:
        parts = urllib.parse.urlsplit(text)
    except ValueError:
        parts = None
    if parts is not None and parts.scheme and parts.netloc and "@" in parts.netloc:
        netloc = parts.netloc.rsplit("@", 1)[1]
        return urllib.parse.urlunsplit(
            (parts.scheme, f"***@{netloc}", parts.path, parts.query, parts.fragment)
        )
    # Not a bare URL: redact userinfo anywhere inside a sentence.
    import re

    return re.sub(r"(https?://)[^/@\s]+@", r"\1***@", text)


_SECRET_PARAM_TOKENS = frozenset(
    {"key", "token", "secret", "password", "passwd", "auth", "credential", "credentials"}
)
_SECRET_PARAM_NAMES = frozenset(
    {"password", "passwd", "secret", "accesstoken", "authtoken", "csrftoken", "clientsecret"}
)
_URL_RE = re.compile(r"https?://[^\s<>\"']+")


def _is_secret_param(name: str) -> bool:
    lowered = name.lower()
    squashed = re.sub(r"[^a-z0-9]", "", lowered)
    if squashed.endswith(("apikey", "accesskey", "privatekey")):
        return True
    if squashed in _SECRET_PARAM_NAMES:
        return True
    parts = set(re.split(r"[^a-z0-9]+", lowered))
    parts |= {
        part.lower() for part in re.findall(r"[A-Z]+(?=[A-Z][a-z])|[A-Z][a-z0-9]*|[a-z0-9]+", name)
    }
    return bool(parts & _SECRET_PARAM_TOKENS)


def _scrub_param_pairs(text: str) -> str:
    """Replace values of secret-named ``key=value`` pairs; preserve the rest byte-identical."""
    if "=" not in text:
        return text
    segments: list[str] = []
    for segment in text.split("&"):
        key, separator, _value = segment.partition("=")
        if separator and _is_secret_param(urllib.parse.unquote_plus(key)):
            segments.append(f"{key}=***")
        else:
            segments.append(segment)
    return "&".join(segments)


def _scrub_malformed_url_secrets(raw: str) -> str:
    """Scrub secret query/fragment params when ``urlsplit`` rejects the authority."""
    q_idx = raw.find("?")
    f_idx = raw.find("#")
    if f_idx != -1 and (q_idx == -1 or f_idx < q_idx):
        return f"{raw[:f_idx]}#{_scrub_param_pairs(raw[f_idx + 1 :])}"
    if q_idx != -1:
        prefix = raw[:q_idx]
        if f_idx != -1:
            query = raw[q_idx + 1 : f_idx]
            fragment = raw[f_idx + 1 :]
            return f"{prefix}?{_scrub_param_pairs(query)}#{_scrub_param_pairs(fragment)}"
        return f"{prefix}?{_scrub_param_pairs(raw[q_idx + 1 :])}"
    return raw


def _redact_url_secrets(text: str) -> str:
    """Scrub secret query/fragment params from every http(s) URL in the text."""

    def _clean(match: re.Match[str]) -> str:
        raw = match.group(0)
        trailing = ""
        while raw and raw[-1] in ".,;:!?)":
            trailing = raw[-1] + trailing
            raw = raw[:-1]
        try:
            parts = urllib.parse.urlsplit(raw)
        except ValueError:
            return _scrub_malformed_url_secrets(raw) + trailing
        if not parts.query and "=" not in parts.fragment:
            return match.group(0)
        cleaned = urllib.parse.urlunsplit(
            (
                parts.scheme,
                parts.netloc,
                parts.path,
                _scrub_param_pairs(parts.query),
                _scrub_param_pairs(parts.fragment),
            )
        )
        return cleaned + trailing

    return _URL_RE.sub(_clean, text)


def _environment() -> dict[str, Any]:
    return {
        "platform": sys.platform,
        "python": sys.version.split()[0],
        "cli_version": version.VERSION,
        "commit": version.COMMIT,
        "target": version.TARGET,
        "env_vars": present_variable_names(),
    }


def _db_path() -> Path:
    """The store the rest of the product would open, resolved in one place."""
    return default_odi_db_path()


def _connectors_path() -> Path:
    """The registry file the CLI and the sidecar share."""
    return connectors_config_path()


def find_repo_root(start: Path | None = None) -> Path | None:
    """Walk up for the two app packages, mirroring the desktop shell."""
    override = paths.repo_root_override()
    if override is not None:
        return override if override.is_dir() else None

    current = (start or Path.cwd()).resolve()
    for candidate in (current, *current.parents):
        if (candidate / "apps" / "mcp-server").is_dir() and (
            candidate / "apps" / "studio-api"
        ).is_dir():
            return candidate
    return None


def _tcp(host: str, port: int, timeout: float) -> tuple[bool, str]:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True, f"connected to {host}:{port}"
    except OSError as exc:
        return False, f"{type(exc).__name__}: {exc}"


def _studio_token(url: str) -> str | None:
    """The bearer token doctor sends to ``url``, or ``None`` when unavailable.

    Reuses the shared sidecar-token helper: load-only, loopback-only, and an
    unreadable or non-UTF-8 token file is treated as absent so doctor can still
    report its checks. Only ``/api`` routes require auth; ``/health`` stays
    unauthenticated so probing an unknown listener on port 8100 never sends
    the token before Studio's identity is checked.
    """
    try:
        path = urllib.parse.urlsplit(url).path
    except ValueError:
        return None
    if not (path == "/api" or path.startswith("/api/")):
        return None
    auth = (sidecar_auth_headers(url, repair_permissions=False) or {}).get("Authorization", "")
    return auth.removeprefix("Bearer ") if auth.startswith("Bearer ") else None


def _studio_headers(token: str | None) -> dict[str, str]:
    """The bearer header for ``token``, or ``{}`` when there is none."""
    return {"Authorization": f"Bearer {token}"} if token else {}


def _scrub(text: str, token: str | None) -> str:
    """Replace the token wherever it reached text, so doctor never echoes it.

    A gated sidecar quotes the request in some error bodies; the bearer value
    must not travel from there into a check summary or a remedy.
    """
    return text.replace(token, "***") if token else text


def _unwrap(response: httpx.Response, token: str | None = None) -> tuple[bool, Any]:
    """Success payload, or a failure naming the HTTP status.

    A gated sidecar answers 401 with a JSON error body; returning that payload
    as the check result hid the HTTP status and made failures look like data,
    so the status is surfaced before any parsing.
    """
    if response.status_code >= 300:
        detail = ""
        try:
            payload = response.json()
        except ValueError:
            payload = None
        if isinstance(payload, dict):
            error = payload.get("error")
            if isinstance(error, dict) and error.get("message"):
                detail = str(error["message"])
            elif payload.get("message"):
                detail = str(payload["message"])
        if detail:
            detail = _scrub(detail, token)
        else:
            # Scrub the whole body before the 200-character cap: truncating
            # first can leave a token prefix that exact matching no longer sees.
            detail = _scrub((response.text or "").strip(), token)[:200]
        suffix = f": {detail}" if detail else ""
        return False, f"HTTP {response.status_code}{suffix}"
    try:
        payload = response.json()
    except ValueError:
        payload = response.text
    return 200 <= response.status_code < 300, payload


def _get(url: str, timeout: float) -> tuple[bool, Any]:
    token = _studio_token(url)
    try:
        response = httpx.get(
            url,
            headers=_studio_headers(token),
            timeout=timeout,
            follow_redirects=False,
        )
    except httpx.HTTPError as exc:
        return False, _scrub(f"{type(exc).__name__}: {exc}", token)
    return _unwrap(response, token)


def _post(url: str, body: dict[str, Any], timeout: float) -> tuple[bool, Any]:
    token = _studio_token(url)
    try:
        response = httpx.post(
            url,
            json=body,
            headers=_studio_headers(token),
            timeout=timeout,
            follow_redirects=False,
        )
    except httpx.HTTPError as exc:
        return False, _scrub(f"{type(exc).__name__}: {exc}", token)
    return _unwrap(response, token)


def _url_port(url: str) -> int | None:
    try:
        parts = urllib.parse.urlsplit(url)
        return parts.port or (443 if parts.scheme == "https" else 80)
    except ValueError:
        return None


def _url_host(url: str) -> str | None:
    try:
        return urllib.parse.urlsplit(url).hostname
    except ValueError:
        return None


@dataclass
class StudioState:
    reachable: bool
    config: dict[str, Any] = field(default_factory=dict)


def check_cli_version() -> Check:
    if version.COMMIT == "dev":
        return Check(
            "cli.version",
            "warn",
            f"Development build {version.VERSION}",
            "commit is 'dev'; a release build reports its commit.",
            Remedy(
                "Install a release build",
                "curl -fsSL https://github.com/alehar9320/agentic-odi/releases/latest/download/install.sh | sh",
            ),
        )
    return Check(
        "cli.version",
        "pass",
        f"{version.VERSION} ({version.COMMIT}, {version.TARGET})",
    )


def check_versions_parity() -> Check:
    wanted = ("agentic-odi-cli", "agentic-odi-mcp-server", "agentic-odi-studio-api")
    found: dict[str, str] = {}
    for name in wanted:
        try:
            found[name] = importlib.metadata.version(name)
        except importlib.metadata.PackageNotFoundError:
            continue
    if len(found) != len(wanted):
        return Check(
            "versions.parity",
            "skip",
            "Package metadata is unavailable",
            f"found {', '.join(sorted(found)) or 'none'}",
            Remedy("Run from a uv install", "uv sync --all-packages"),
        )
    unique = set(found.values())
    if len(unique) == 1:
        return Check("versions.parity", "pass", f"CLI, MCP server and sidecar all {unique.pop()}")
    detail = "; ".join(f"{name} {value}" for name, value in sorted(found.items()))
    return Check(
        "versions.parity",
        "fail",
        "CLI, MCP server and sidecar versions disagree",
        detail,
        Remedy("Reinstall the workspace so every package matches", "uv sync --all-packages"),
    )


def check_python_version() -> Check:
    major, minor = (int(part) for part in platform.python_version_tuple()[:2])
    if (major, minor) >= (3, 10):
        return Check("python.version", "pass", sys.version.split()[0])
    return Check(
        "python.version",
        "fail",
        "Python 3.10 or newer is required",
        sys.version.split()[0],
        Remedy("Install Python 3.10+ and reinstall the CLI"),
    )


def check_uv() -> Check:
    if paths.is_frozen():
        return Check("uv.present", "skip", "Frozen build; uv is not required")
    found = shutil.which("uv")
    if found:
        return Check("uv.present", "pass", found)
    return Check(
        "uv.present",
        "fail",
        "uv is not on PATH",
        "the Studio is started with `uv run`",
        Remedy("Install uv", "curl -LsSf https://astral.sh/uv/install.sh | sh"),
    )


def check_workspace_root() -> Check:
    root = find_repo_root()
    if root is not None:
        return Check("workspace.root", "pass", str(root))
    return Check(
        "workspace.root",
        "warn",
        "No workspace root found",
        "checked AGENTIC_ODI_REPO_ROOT and the current directory's parents",
        Remedy(
            "Run from the repository, or set AGENTIC_ODI_REPO_ROOT",
            "AGENTIC_ODI_REPO_ROOT=$(pwd) odi doctor",
        ),
    )


def check_spa_build() -> Check:
    root = find_repo_root()
    if root is None:
        return Check("spa.build", "skip", "No workspace root to look in")
    index = root / "apps" / "studio" / "dist" / "index.html"
    if index.is_file():
        return Check("spa.build", "pass", str(index))
    return Check(
        "spa.build",
        "warn",
        "The Studio has not been built",
        f"missing {index}",
        Remedy("Build the Studio once", "npm --prefix apps/studio run build"),
    )


def check_db_path() -> Check:
    path = _db_path()
    if str(path) == ":memory:":
        return Check("db.path", "skip", "In-memory database")
    parent = path.parent
    if path.is_file():
        if os.access(parent, os.W_OK):
            return Check("db.path", "pass", str(path))
        return Check(
            "db.path",
            "fail",
            f"The database directory is not writable: {parent}",
            str(path),
            Remedy(
                "Fix the directory permissions or set AGENTIC_ODI_DB",
                "AGENTIC_ODI_DB=$HOME/.agentic-odi/odi.db odi doctor",
            ),
        )
    if parent.is_dir() and not os.access(parent, os.W_OK):
        return Check(
            "db.path",
            "fail",
            f"The database directory is not writable: {parent}",
            str(path),
            Remedy(
                "Fix the directory permissions or set AGENTIC_ODI_DB",
                "AGENTIC_ODI_DB=$HOME/.agentic-odi/odi.db odi doctor",
            ),
        )
    return Check(
        "db.path",
        "warn",
        "No database yet",
        f"{path} is created on the first write",
    )


def check_db_integrity() -> Check:
    path = _db_path()
    if str(path) == ":memory:" or not path.is_file():
        return Check("db.integrity", "skip", "No database file to check")
    uri = f"file:{path}?mode=ro"
    try:
        connection = sqlite3.connect(uri, uri=True)
        try:
            result = connection.execute("PRAGMA quick_check").fetchone()
        finally:
            connection.close()
    except sqlite3.Error as exc:
        return Check(
            "db.integrity",
            "fail",
            "The database could not be read",
            str(exc),
            Remedy("Back up the database and restore it from a known-good copy"),
        )
    status = str(result[0]) if result else "no result"
    if status == "ok":
        return Check("db.integrity", "pass", "PRAGMA quick_check: ok")
    return Check(
        "db.integrity",
        "fail",
        f"PRAGMA quick_check reported {status}",
        str(path),
        Remedy("Back up the database and restore it from a known-good copy"),
    )


def check_studio_port(timeout: float) -> tuple[Check, StudioState]:
    listening, detail = _tcp(STUDIO_HOST, STUDIO_PORT, timeout)
    if not listening:
        return (
            Check(
                "port.studio",
                "fail",
                f"Nothing is listening on {STUDIO_HOST}:{STUDIO_PORT}",
                detail,
                Remedy("Start the Studio sidecar", STUDIO_START_COMMAND),
            ),
            StudioState(reachable=False),
        )
    ok, payload = _get(f"http://{STUDIO_HOST}:{STUDIO_PORT}/health", timeout)
    if ok and isinstance(payload, dict) and payload.get("status") == "ok":
        return (
            Check("port.studio", "pass", f"Studio sidecar healthy on port {STUDIO_PORT}"),
            StudioState(reachable=True),
        )
    return (
        Check(
            "port.studio",
            "warn",
            f"A listener on {STUDIO_HOST}:{STUDIO_PORT} is not the Studio sidecar",
            str(payload),
            Remedy("Stop the other process or start the sidecar on 8100", STUDIO_START_COMMAND),
        ),
        StudioState(reachable=False),
    )


def check_studio_api(studio: StudioState, timeout: float, offline: bool) -> Check:
    if offline:
        return Check("studio.api", "skip", "--offline")
    if not studio.reachable:
        return Check("studio.api", "skip", "The Studio sidecar is not running")
    ok, payload = _get(f"http://{STUDIO_HOST}:{STUDIO_PORT}/api/config", timeout)
    if not ok or not isinstance(payload, dict):
        return Check(
            "studio.api",
            "warn",
            "The Studio API did not return configuration",
            str(payload),
            Remedy("Restart the Studio sidecar", STUDIO_START_COMMAND),
        )
    raw_defaults = payload.get("defaults")
    defaults: dict[str, Any] = raw_defaults if isinstance(raw_defaults, dict) else {}
    studio.config = {**payload, **defaults}
    mcp_url = str(studio.config.get("mcp_url") or DEFAULT_MCP_URL)
    port = _url_port(mcp_url)
    host = _url_host(mcp_url)
    if host and port:
        reachable, detail = _tcp(host, port, timeout)
        if not reachable:
            return Check(
                "studio.api",
                "warn",
                "The Studio is running, but its MCP endpoint is closed",
                f"{host}:{port} — {detail}",
                Remedy("Start the MCP server", MCP_START_COMMAND),
            )
    return Check("studio.api", "pass", f"Studio API answered on port {STUDIO_PORT}")


def check_mcp_endpoint(studio: StudioState, timeout: float, offline: bool) -> Check:
    if offline:
        return Check("mcp.endpoint", "skip", "--offline")
    if studio.reachable:
        mcp_url = str(studio.config.get("mcp_url") or DEFAULT_MCP_URL)
        ok, payload = _post(
            f"http://{STUDIO_HOST}:{STUDIO_PORT}/api/health/mcp",
            {"mcp_url": mcp_url},
            timeout,
        )
        if ok and isinstance(payload, dict) and payload.get("reachable"):
            return Check("mcp.endpoint", "pass", f"MCP server reachable at {mcp_url}")
        return Check(
            "mcp.endpoint",
            "fail",
            f"The MCP server is not reachable at {mcp_url}",
            str(payload),
            Remedy("Start the MCP server", MCP_START_COMMAND),
        )

    mcp_url = DEFAULT_MCP_URL
    host = _url_host(mcp_url)
    port = _url_port(mcp_url)
    if not host or not port:
        return Check("mcp.endpoint", "skip", f"Could not parse {mcp_url}")
    reachable, detail = _tcp(host, port, timeout)
    if reachable:
        return Check("mcp.endpoint", "pass", f"{host}:{port} is accepting connections")
    return Check(
        "mcp.endpoint",
        "fail",
        f"The MCP server is not reachable at {mcp_url}",
        detail,
        Remedy("Start the MCP server", MCP_START_COMMAND),
    )


def check_llm_endpoint(studio: StudioState, timeout: float, offline: bool) -> Check:
    if offline:
        return Check("llm.endpoint", "skip", "--offline")
    if not studio.reachable:
        return Check("llm.endpoint", "skip", "The Studio sidecar is not running")
    body = {
        "base_url": studio.config.get("base_url", ""),
        "api_key": studio.config.get("api_key", ""),
        "model": studio.config.get("model_name", ""),
    }
    ok, payload = _post(f"http://{STUDIO_HOST}:{STUDIO_PORT}/api/health/llm", body, timeout)
    if not ok or not isinstance(payload, dict):
        return Check("llm.endpoint", "warn", "The model health probe failed", str(payload))
    if payload.get("healthy"):
        return Check("llm.endpoint", "pass", str(payload.get("message") or "model reachable"))
    return Check(
        "llm.endpoint",
        "warn",
        "No model is reachable; by-hand editing still works",
        str(payload.get("message") or ""),
        Remedy("Start a local model or configure one in Settings"),
    )


def check_connectors_config() -> Check:
    path = _connectors_path()
    if not path.is_file():
        return Check("connectors.config", "pass", "No connectors configured yet")
    try:
        json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return Check(
            "connectors.config",
            "warn",
            "connectors.json could not be read",
            str(exc),
            Remedy("Fix or remove the file", f"{path}"),
        )
    return Check("connectors.config", "pass", str(path))


def check_paths_writable() -> Check:
    targets = {
        "install": paths.install_root(),
        "config": paths.config_dir(),
        "cache": paths.cache_dir(),
    }
    broken: list[str] = []
    for name, path in targets.items():
        probe = path if path.exists() else path.parent
        if probe.exists() and not os.access(probe, os.W_OK):
            broken.append(f"{name} ({path})")
    if broken:
        return Check(
            "paths.writable",
            "fail",
            "Some directories are not writable",
            ", ".join(broken),
            Remedy("Fix the directory permissions", "chmod u+w ~/.config/agentic-odi"),
        )
    return Check(
        "paths.writable",
        "pass",
        ", ".join(f"{name}={path}" for name, path in targets.items()),
    )


def run_doctor(offline: bool = False, timeout: float = 2.0) -> Report:
    """Run every check, read-only, in a stable order."""
    report = Report(environment=_environment())
    report.checks.append(check_cli_version())
    report.checks.append(check_versions_parity())
    report.checks.append(check_python_version())
    report.checks.append(check_uv())
    report.checks.append(check_workspace_root())
    report.checks.append(check_spa_build())
    report.checks.append(check_db_path())
    report.checks.append(check_db_integrity())

    port_check, studio = check_studio_port(timeout)
    report.checks.append(port_check)
    report.checks.append(check_studio_api(studio, timeout, offline))
    report.checks.append(check_mcp_endpoint(studio, timeout, offline))
    report.checks.append(check_llm_endpoint(studio, timeout, offline))
    report.checks.append(check_connectors_config())
    report.checks.append(check_paths_writable())
    return report


def render_human(report: Report) -> str:
    lines = [
        "Agentic ODI doctor",
        f"db: {_redact(str(_db_path()))}",
        f"install: {_redact(str(paths.install_root()))}",
        f"config: {_redact(str(paths.config_dir()))}",
        "",
    ]
    for check in report.checks:
        line = f"{check.status.upper():4} {check.id} — {_redact(check.summary)}"
        if check.detail:
            line = f"{line} ({_redact(check.detail)})"
        lines.append(line)

    remedies = [check.remedy for check in report.checks if check.status == "fail" and check.remedy]
    if remedies:
        lines.append("")
        lines.append("What to try:")
        for remedy in remedies:
            line = f"  - {_redact(remedy.text)}"
            if remedy.command:
                line = f"{line}: {_redact(remedy.command)}"
            lines.append(line)
    return "\n".join(lines)


def run_cli(json_output: bool, offline: bool, timeout: float) -> None:
    if timeout <= 0:
        typer.echo("--timeout must be greater than zero", err=True)
        raise typer.Exit(code=2)

    report = run_doctor(offline=offline, timeout=timeout)
    if json_output:
        typer.echo(json.dumps(report.as_dict(), indent=2))
    else:
        typer.echo(render_human(report))
    raise typer.Exit(code=report.exit_code)


__all__ = [
    "Check",
    "Remedy",
    "Report",
    "find_repo_root",
    "render_human",
    "run_cli",
    "run_doctor",
]


# Keep the callable table easy to find for anyone extending doctor.
CHECKS: tuple[Callable[..., Check], ...] = (
    check_cli_version,
    check_versions_parity,
    check_python_version,
    check_uv,
    check_workspace_root,
    check_spa_build,
    check_db_path,
    check_db_integrity,
)
