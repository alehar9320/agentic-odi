# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller onedir spec for the Studio API sidecar.

The desktop shell runs this bundle instead of ``uv run python -m
agentic_odi_studio_api.main`` so an installed app serves live data without a
repo checkout or a Python toolchain. Run from the repository root, e.g.::

    uv run pyinstaller --clean --noconfirm \
        --distpath dist/sidecars --workpath build/studio-api \
        packaging/pyinstaller/studio_api.spec
"""

import os

from PyInstaller.utils.hooks import collect_all

_spec_dir = os.path.abspath(SPECPATH)
_repo_root = os.path.dirname(os.path.dirname(_spec_dir))
_app_src = os.path.join(_repo_root, "apps", "studio-api", "src")
_entry = os.path.join(_app_src, "agentic_odi_studio_api", "main.py")

datas = []
binaries = []
hiddenimports = []

for _pkg in (
    "fastapi",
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
    "agentic_odi_connectors",
    "agentic_odi_core",
    "agentic_odi_studio_api",
    "agentic_odi_studio_api.app",
    "agentic_odi_studio_api.main",
    "agentic_odi_studio_api.openapi",
    "agentic_odi_studio_api.studio",
    "agentic_odi_studio_api.studio.router",
]

# Heavy optional dependencies pulled in transitively by the packages above.
# The sidecar never exercises them and they inflate the payload by hundreds of
# megabytes, which a desktop download cannot afford.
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
    pathex=[_app_src],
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
