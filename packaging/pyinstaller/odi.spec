# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller onedir spec for the odi CLI.

Run from the repository root, e.g.::

    uv run pyinstaller --clean --noconfirm \
        --distpath dist --workpath build/odi \
        packaging/pyinstaller/odi.spec
"""

import os

from PyInstaller.utils.hooks import collect_all

_spec_dir = os.path.abspath(SPECPATH)
_repo_root = os.path.dirname(os.path.dirname(_spec_dir))
_cli_src = os.path.join(_repo_root, "apps", "cli", "src")
_entry = os.path.join(_cli_src, "agentic_odi_cli", "__main__.py")

datas = []
binaries = []
hiddenimports = []

for _pkg in (
    "fastmcp",
    "mcp",
    "pydantic",
    "pydantic_core",
    "starlette",
    "uvicorn",
    "anyio",
    "prompt_toolkit",
):
    _pkg_datas, _pkg_binaries, _pkg_hiddenimports = collect_all(_pkg)
    datas += _pkg_datas
    binaries += _pkg_binaries
    hiddenimports += _pkg_hiddenimports

hiddenimports += [
    "agentic_odi_connectors",
    "agentic_odi_core",
    "agentic_odi_cli",
    "agentic_odi_cli.cli",
    "agentic_odi_cli.backend",
    "agentic_odi_cli.chat",
    "agentic_odi_cli.chat_autocomplete",
    "agentic_odi_cli.connectors",
    "agentic_odi_cli.context",
    "agentic_odi_cli.customer_outcomes",
    "agentic_odi_cli.desired_outcomes",
    "agentic_odi_cli.evidence",
    "agentic_odi_cli.jobs",
    "agentic_odi_cli.onboard",
    "agentic_odi_cli.paths",
    "agentic_odi_cli.profile",
    "agentic_odi_cli.render",
    "agentic_odi_cli.steps",
    "agentic_odi_cli.update",
    "agentic_odi_cli.version",
    "agentic_odi_cli.wizard",
    "agentic_odi_cli._build_info",
]

# Heavy optional dependencies pulled in transitively by fastmcp's optional
# extras (e.g. the ``apps`` extra and pydantic's mypy plugin).
# The CLI never exercises these code paths and bundling them inflates the
# onedir payload by ~250 MB, so drop them.
# NOTE: ``openai`` must NOT be excluded here: ``agentic_odi_cli.chat``
# (hidden-imported above) imports it at module load, so excluding it made
# the bundled binary crash on its primary ``chat`` entry point. Bundled
# modules' top-level imports must stay disjoint from this list
# (tests/scripts/test_packaging_spec.py pins that invariant).
_excludes = [
    "IPython",
    "altair",
    "matplotlib",
    "mypy",
    "narwhals",
    "numpy",
    "pandas",
    "PIL",
    "pyarrow",
    "pytest",
    "streamlit",
    "tkinter",
]

a = Analysis(
    [_entry],
    pathex=[_cli_src],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=_excludes,
    noarchive=False,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="odi",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="odi",
)
