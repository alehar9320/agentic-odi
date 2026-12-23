"""
Local dev launcher for Agentic ODI.

Starts the FastMCP server (``python -m agentic_odi_mcp_server``) and the Living
Studio sidecar (``uvicorn agentic_odi_studio_api.app:create_app --factory``)
concurrently, then prints the MCP and Studio URLs. Shutting down this script
(Ctrl+C) terminates both processes.

Usage:
    uv run python scripts/dev.py
"""

from __future__ import annotations

import logging
import os
import signal
import socket
import subprocess  # nosec B404 - launches only fixed child commands (see B603 notes)
import sys
import time

log = logging.getLogger(__name__)

MCP_PORT = 8000
STUDIO_PORT = 8100

#: How long a service may take to bind its port on a cold machine.
READY_TIMEOUT_SECONDS = 30.0
#: How often the launcher checks readiness while a service is starting.
READY_POLL_SECONDS = 0.1

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SPA_DIST = os.environ.get(
    "AGENTIC_ODI_STUDIO_DIST", os.path.join(REPO_ROOT, "apps", "studio", "dist")
)
SPA_BUILD_HINT = (
    "Frontend not built — run `npm --prefix apps/studio run build` to serve the Studio UI."
)


def is_port_in_use(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        return s.connect_ex(("localhost", port)) == 0


def wait_for_port(
    port: int,
    *,
    timeout: float = READY_TIMEOUT_SECONDS,
    process: subprocess.Popen | None = None,
    poll_interval: float = READY_POLL_SECONDS,
) -> None:
    """Wait until ``port`` accepts connections, failing fast if the child exits.

    A fixed sleep guesses at startup time: it wastes seconds when the service is
    already up and fails under load when the service needs longer. Poll the
    port with a deadline instead, and report an exited child immediately.
    """
    deadline = time.monotonic() + timeout
    while True:
        if process is not None:
            returncode = process.poll()
            if returncode is not None:
                raise RuntimeError(
                    f"Process exited with code {returncode} before port {port} was ready."
                )
        if is_port_in_use(port):
            return
        if time.monotonic() >= deadline:
            raise TimeoutError(f"Port {port} did not become ready within {timeout:.0f}s.")
        time.sleep(poll_interval)


def build_commands() -> tuple[list[str], list[str]]:
    """Return the (mcp_server, sidecar) argv lists, both shell-free and fixed."""
    mcp_command = [sys.executable, "-m", "agentic_odi_mcp_server"]
    sidecar_command = [
        sys.executable,
        "-m",
        "uvicorn",
        "agentic_odi_studio_api.app:create_app",
        "--factory",
        "--host",
        "127.0.0.1",
        "--port",
        str(STUDIO_PORT),
    ]
    return mcp_command, sidecar_command


def start_server() -> subprocess.Popen:
    if is_port_in_use(MCP_PORT):
        print(f"Error: Port {MCP_PORT} is already in use.")
        print("Please stop any process running on this port and try again.")
        sys.exit(1)

    mcp_command, _ = build_commands()
    print(f"Starting MCP server on http://localhost:{MCP_PORT}/mcp ...")
    # Fixed command, no shell, no untrusted input.
    return subprocess.Popen(mcp_command)  # nosec B603


def start_studio() -> subprocess.Popen:
    if is_port_in_use(STUDIO_PORT):
        print(f"Warning: Port {STUDIO_PORT} is already in use. The sidecar may fail to start.")

    _, sidecar_command = build_commands()
    print(f"Starting Living Studio sidecar on http://localhost:{STUDIO_PORT} ...")
    # Fixed command, no shell, no untrusted input.
    return subprocess.Popen(sidecar_command)  # nosec B603


def main() -> None:
    server = None
    studio = None
    # A signal means the operator asked us to stop, so that path stays status 0.
    # A startup failure must survive cleanup as a nonzero status, or the caller
    # cannot tell a failed launch from a clean shutdown.
    exit_code = 0

    def shutdown(signum=None, frame=None):
        print("\nShutting down...")
        if studio:
            studio.terminate()
        if server:
            server.terminate()

        try:
            if studio:
                studio.wait(timeout=5)
            if server:
                server.wait(timeout=5)
        except subprocess.TimeoutExpired:
            if studio:
                studio.kill()
            if server:
                server.kill()

        print("✅ All processes stopped.")
        sys.exit(0 if signum is not None else exit_code)

    signal.signal(signal.SIGINT, shutdown)
    signal.signal(signal.SIGTERM, shutdown)

    try:
        server = start_server()
        wait_for_port(MCP_PORT, process=server)
        studio = start_studio()
        wait_for_port(STUDIO_PORT, process=studio)

        print("\nBoth processes are running.")
        print(f"MCP Server   -> http://localhost:{MCP_PORT}/mcp")
        print(f"Living Studio -> http://localhost:{STUDIO_PORT}")
        if not os.path.isdir(SPA_DIST):
            print(f"\n⚠️  {SPA_BUILD_HINT}")
        print("\nPress Ctrl+C to stop both.\n")

        # Wait for either process to exit unexpectedly
        while True:
            rc_server = server.poll()
            rc_studio = studio.poll()

            if rc_server is not None:
                print(f"\nServer exited unexpectedly (code {rc_server}).")
                break

            if rc_studio is not None:
                print(f"\nStudio sidecar exited unexpectedly (code {rc_studio}).")
                break

            time.sleep(1)

    except SystemExit as e:
        exit_code = e.code if isinstance(e.code, int) else 1
    except Exception as e:  # noqa: BLE001 - reported to the developer below
        exit_code = 1
        log.warning("dev launcher stopped: %s", type(e).__name__)
        print(f"\nError: {e}")
    finally:
        shutdown()


if __name__ == "__main__":
    main()
