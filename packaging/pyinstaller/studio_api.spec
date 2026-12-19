# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller onedir spec for the Studio API sidecar.

Built by ``scripts/build_sidecars.sh`` so the Tauri bundle can start the
sidecar without a repo checkout or a ``uv`` installation.
"""

import os

from PyInstaller.utils.hooks import collect_all

_spec_dir = os.path.abspath(SPECPATH)
_repo_root = os.path.dirname(os.path.dirname(_spec_dir))
_api_src = os.path.join(_repo_root, "apps", "studio-api", "src")
_entry = os.path.join(_api_src, "agentic_odi_studio_api", "main.py")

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
):
    _pkg_datas, _pkg_binaries, _pkg_hiddenimports = collect_all(_pkg)
    datas += _pkg_datas
    binaries += _pkg_binaries
    hiddenimports += _pkg_hiddenimports

hiddenimports += [
    "agentic_odi_core",
    "agentic_odi_connectors",
    "agentic_odi_studio_api",
    "agentic_odi_studio_api.main",
    "agentic_odi_studio_api.studio",
    "agentic_odi_studio_api.studio.router",
]

_excludes = [
    "IPython",
    "altair",
    "matplotlib",
    "mypy",
    "narwhals",
    "numpy",
    "openai",
    "pandas",
    "PIL",
    "pyarrow",
    "pytest",
    "streamlit",
    "tkinter",
]

a = Analysis(
    [_entry],
    pathex=[_api_src],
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
    name="agentic-odi-studio-api",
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
    name="agentic-odi-studio-api",
)
