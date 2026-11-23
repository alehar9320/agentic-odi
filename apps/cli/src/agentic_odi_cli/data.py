"""`odi data` command group: inspect the local data files.

The group exists so a person can find the exact files the *current*
configuration uses, without guessing platform-specific defaults or reading
environment configuration by hand. It never opens a database, prints
credentials, or exports data — it only reports resolved paths.
"""

from __future__ import annotations

import json
from pathlib import Path

import typer

data_app = typer.Typer(
    name="data",
    help="Inspect the local ODI data files.",
)


@data_app.command(name="path")
def path_cmd(
    json_output: bool = typer.Option(False, "--json", help="Emit machine-readable JSON."),
) -> None:
    """Print the resolved paths for the ODI and Studio databases.

    Each path is the one the current configuration uses, honoring
    ``AGENTIC_ODI_DB`` and ``AGENTIC_ODI_STUDIO_DB`` overrides. The files are
    not opened and the directories are not created — a missing parent shows up
    as a resolved path, nothing more.
    """
    # Imported lazily so ``agentic-odi --version`` and ``--help`` stay
    # lightweight: the CLI entrypoint must not pull in the core package at
    # module load time (see test_startup_perf.py).
    from agentic_odi_core.paths import default_odi_db_path, default_studio_db_path

    odi = default_odi_db_path()
    studio = default_studio_db_path()

    if json_output:
        typer.echo(
            json.dumps(
                {
                    "odi_db": str(odi),
                    "studio_db": str(studio),
                    "odi_env": "AGENTIC_ODI_DB",
                    "studio_env": "AGENTIC_ODI_STUDIO_DB",
                },
                indent=2,
            )
        )
        return

    typer.echo(f"ODI database:   {odi}")
    typer.echo(f"Studio memory:  {studio}")


@data_app.command(name="export")
def export_cmd(
    store: str = typer.Option(  # noqa: B008
        ...,
        "--store",
        help="Which sidecar store to snapshot: odi or studio.",
    ),
    out: Path = typer.Option(  # noqa: B008
        ...,
        "--out",
        help="Destination file for the snapshot.",
    ),
) -> None:
    """Write a consistent SQLite snapshot of the ODI or Studio store.

    The snapshot is taken through SQLite's online backup API, so the live
    database stays usable while it is written. An existing destination is
    refused and left untouched; no overwrite flag is offered.
    """
    # Imported lazily so ``agentic-odi --version`` and ``--help`` stay
    # lightweight: the CLI entrypoint must not pull in the core package at
    # module load time (see test_startup_perf.py).
    from agentic_odi_core.paths import default_odi_db_path, default_studio_db_path
    from agentic_odi_core.recovery import snapshot_database

    if store not in ("odi", "studio"):
        raise typer.BadParameter(f"unknown store: {store}", param_hint="--store")

    source = default_odi_db_path() if store == "odi" else default_studio_db_path()
    try:
        snapshot_database(source, out)
    except FileNotFoundError as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=1) from exc
    except FileExistsError as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=1) from exc
    except RuntimeError as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=1) from exc
    typer.echo(f"Exported {store} snapshot to {out}")


@data_app.callback(invoke_without_command=True)
def data_cmd(
    ctx: typer.Context,
) -> None:
    """Inspect the local ODI data files."""
    if ctx.invoked_subcommand is not None:
        return
    typer.echo(ctx.get_help())
