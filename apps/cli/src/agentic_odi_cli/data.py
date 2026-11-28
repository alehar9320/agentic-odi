"""`odi data` command group: inspect and export the local data files.

``data path`` reports the exact files the *current* configuration uses, without
guessing platform-specific defaults or reading environment configuration by
hand. ``data export`` writes a consistent SQLite snapshot of one store. Neither
prints credentials.
"""

from __future__ import annotations

import json
from pathlib import Path

import typer

from agentic_odi_cli import context

data_app = typer.Typer(
    name="data",
    help="Inspect and export the local ODI data files.",
)


@data_app.command(name="path")
def path_cmd(
    json_output: bool = typer.Option(False, "--json", help="Emit machine-readable JSON."),
) -> None:
    """Print the resolved paths for the ODI and Studio databases.

    Each path is the one the current configuration uses, honoring the global
    ``--db`` option plus the ``AGENTIC_ODI_DB`` and ``AGENTIC_ODI_STUDIO_DB``
    overrides. The files are not opened and the directories are not created — a
    missing parent shows up as a resolved path, nothing more.
    """
    # Imported lazily so ``agentic-odi --version`` and ``--help`` stay
    # lightweight: the CLI entrypoint must not pull in the core package at
    # module load time (see test_startup_perf.py).
    from agentic_odi_core.paths import default_odi_db_path, default_studio_db_path

    # Same precedence the local backend uses (see ``store``): the flag wins
    # over the environment, which wins over the platform default.
    configured = context.config().db_path
    odi = Path(configured) if configured else default_odi_db_path()
    studio = default_studio_db_path()
    odi_source = context.odi_db_source()
    studio_source = context.studio_db_source()

    if json_output:
        typer.echo(
            json.dumps(
                {
                    "odi_db": str(odi),
                    "studio_db": str(studio),
                    "odi_source": odi_source,
                    "studio_source": studio_source,
                    "odi_env": "AGENTIC_ODI_DB",
                    "studio_env": "AGENTIC_ODI_STUDIO_DB",
                },
                indent=2,
            )
        )
        return

    typer.echo(f"ODI database:   {odi}  ({odi_source})")
    typer.echo(f"Studio memory:  {studio}  ({studio_source})")


STORES = ("odi", "studio")

STORE_OPTION = typer.Option(
    "odi", "--store", help="Which store to snapshot: odi or studio.", show_default=True
)
OUT_OPTION = typer.Option(..., "--out", help="Destination file for the snapshot.")


@data_app.command(name="export")
def export_cmd(
    store: str = STORE_OPTION,
    out: Path = OUT_OPTION,
) -> None:
    """Write a consistent SQLite snapshot of one store to ``--out``.

    The snapshot is taken through SQLite's online backup, so a running sidecar
    may keep writing while it is copied. An existing destination is refused and
    left untouched; remove it yourself if you mean to replace it.
    """
    if store not in STORES:
        typer.echo(f"error: unknown store {store!r}; choose one of: {', '.join(STORES)}", err=True)
        raise typer.Exit(code=1)

    from agentic_odi_core.paths import default_odi_db_path, default_studio_db_path
    from agentic_odi_core.recovery import export_snapshot

    source = default_odi_db_path() if store == "odi" else default_studio_db_path()
    try:
        destination = export_snapshot(str(source), out)
    except (FileNotFoundError, FileExistsError, RuntimeError) as exc:
        typer.echo(f"error: {exc}", err=True)
        raise typer.Exit(code=1) from None
    typer.echo(f"Exported the {store} store to {destination}")


@data_app.callback(invoke_without_command=True)
def data_cmd(
    ctx: typer.Context,
) -> None:
    """Inspect the local ODI data files."""
    if ctx.invoked_subcommand is not None:
        return
    typer.echo(ctx.get_help())
