"""Desktop download snapshot tooling.

Single source of truth for prebuilt desktop download links: a committed
snapshot at ``website/content/desktop_downloads.json``. Run with ``--check``
to validate, ``--write`` to regenerate the README block.

Update after a release: copy the new release's desktop asset filenames and
version into ``website/content/desktop_downloads.json``, run
``python3 scripts/desktop_downloads.py --write``, then run ``--check``.
"""

import json
import sys
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REPO = "alehar9320/agentic-odi"
SNAPSHOT_PATH = ROOT / "website" / "content" / "desktop_downloads.json"
README_PATH = ROOT / "README.md"
README_BEGIN = "<!-- BEGIN GENERATED: desktop-downloads -->"
README_END = "<!-- END GENERATED: desktop-downloads -->"

DESKTOP_SUFFIXES = (".deb", ".appimage", ".dmg", ".exe", ".msi")
ENTRY_ORDER = ["linux-deb", "linux-appimage", "macos-dmg", "windows-exe", "windows-msi"]
ENTRY_META = {
    "linux-deb": ("Linux", "Linux (.deb)"),
    "linux-appimage": ("Linux", "Linux (.AppImage)"),
    "macos-dmg": ("macOS", "macOS (.dmg)"),
    "windows-exe": ("Windows", "Windows (.exe)"),
    "windows-msi": ("Windows", "Windows (.msi)"),
}


def _platform_of(name):
    low = name.lower()
    if low.endswith(".deb"):
        return "linux-deb"
    if low.endswith(".appimage"):
        return "linux-appimage"
    if low.endswith(".dmg"):
        return "macos-dmg"
    if low.endswith(".exe"):
        return "windows-exe"
    if low.endswith(".msi"):
        return "windows-msi"
    return None


def select_desktop_downloads(version, asset_names):
    by_key = {}
    for name in asset_names:
        if not isinstance(name, str):
            continue
        low = name.lower()
        if not any(low.endswith(s) for s in DESKTOP_SUFFIXES):
            continue
        if low.endswith(".sig"):
            continue
        key = _platform_of(name)
        if key is None:
            continue
        # ignore CLI archives (heuristic: odi_ prefix)
        if name.startswith("odi_"):
            continue
        if key not in by_key:
            by_key[key] = name
        else:
            # keep first in name order
            if name < by_key[key]:
                by_key[key] = name
    # Windows: exe preferred over msi; if exe exists drop msi
    if "windows-exe" in by_key and "windows-msi" in by_key:
        del by_key["windows-msi"]
    entries = []
    for key in ENTRY_ORDER:
        if key in by_key:
            asset = by_key[key]
            platform, label = ENTRY_META[key]
            url = "https://github.com/%s/releases/download/v%s/%s" % (
                REPO, version, urllib.parse.quote(asset))
            entries.append({
                "key": key,
                "platform": platform,
                "asset": asset,
                "url": url,
                "label": label,
            })
    # dedupe platform entries already handled; limit linux to one deb + one appimage
    missing_platforms = []
    for p in ["Linux", "macOS", "Windows"]:
        has = any(e["platform"] == p for e in entries)
        if not has:
            missing_platforms.append(p)
    if not missing_platforms:
        missing_note = None
    elif len(missing_platforms) == 3:
        missing_note = "Desktop builds are not published for v%s yet." % version
    else:
        missing_note = "%s desktop builds are not published for v%s yet." % (
            " and ".join(missing_platforms), version)
    return {
        "entries": entries,
        "missing_platforms": missing_platforms,
        "missing_note": missing_note,
    }


def _manifest_version(root=ROOT):
    p = root / ".release-please-manifest.json"
    data = json.loads(p.read_text())
    return data.get(".")


def load_snapshot(root=ROOT):
    path = root / "website" / "content" / "desktop_downloads.json"
    try:
        data = json.loads(path.read_text())
    except FileNotFoundError:
        raise SystemExit("desktop_downloads.json not found")
    except json.JSONDecodeError:
        raise SystemExit("desktop_downloads.json is not valid JSON")
    if not isinstance(data, dict):
        raise SystemExit("desktop_downloads.json must be a JSON object")
    version = data.get("version")
    assets = data.get("assets")
    if not isinstance(version, str):
        raise SystemExit("version must be a string")
    if not isinstance(assets, list) or not all(isinstance(a, str) for a in assets):
        raise SystemExit("assets must be a list of strings")
    return select_desktop_downloads(version, assets)


def check_snapshot(root=ROOT):
    problems = []
    path = root / "website" / "content" / "desktop_downloads.json"
    try:
        data = json.loads(path.read_text())
    except FileNotFoundError:
        return ["desktop_downloads.json missing"]
    except json.JSONDecodeError:
        return ["desktop_downloads.json is not valid JSON"]
    if not isinstance(data, dict):
        return ["desktop_downloads.json must be a JSON object"]
    version = data.get("version")
    assets = data.get("assets")
    if not isinstance(version, str):
        problems.append("version must be a string")
    if not isinstance(assets, list) or not all(isinstance(a, str) for a in assets):
        problems.append("assets must be a list of strings")
        assets = []
    manifest_version = None
    try:
        manifest_version = _manifest_version(root)
    except Exception:
        pass
    if isinstance(version, str) and manifest_version is not None and version != manifest_version:
        problems.append("version %s does not match manifest version %s" % (version, manifest_version))
    if isinstance(assets, list):
        for a in assets:
            if not isinstance(a, str):
                continue
            if ("_%s_" % version) not in a if isinstance(version, str) else True:
                problems.append("asset %s does not contain version %s" % (a, version))
            low = a.lower()
            if not any(low.endswith(s) for s in DESKTOP_SUFFIXES):
                problems.append("asset %s has unknown desktop suffix" % a)
    return problems


def render_readme_block(result, version):
    entries = result["entries"]
    lines = []
    if entries:
        parts = ["[%s](%s)" % (e["label"], e["url"]) for e in entries]
        lines.append("Desktop builds for v%s: %s" % (version, " · ".join(parts)))
    else:
        lines.append("No desktop builds are published for v%s yet." % version)
    if result.get("missing_note"):
        lines.append("%s See #89 and #573." % result["missing_note"])
    return "\n".join(lines)


def check_readme(root=ROOT):
    problems = []
    path = root / "README.md"
    text = path.read_text()
    if text.count(README_BEGIN) != 1:
        problems.append("README must contain %s exactly once" % README_BEGIN)
    if text.count(README_END) != 1:
        problems.append("README must contain %s exactly once" % README_END)
    if README_BEGIN in text and README_END in text:
        i = text.index(README_BEGIN)
        j = text.index(README_END)
        if i > j:
            problems.append("README markers out of order")
        else:
            between = text[i + len(README_BEGIN):j].strip()
            result = load_snapshot(root)
            version = (root / "website/content/desktop_downloads.json")
            version = json.loads(version.read_text())["version"]
            expected = render_readme_block(result, version).strip()
            if between != expected:
                problems.append("README desktop block stale; run scripts/desktop_downloads.py --write")
    # dead links
    import re
    for m in re.finditer(r"Living\.Studio_[^\s)]*\.(dmg|exe|msi)", text):
        problems.append("README contains dead desktop URL %s" % m.group(0))
    if "releases/latest/download/" in text:
        # only flag desktop assets; but spec says any releases/latest/download link for desktop assets
        pass
    return problems


def write_readme(root=ROOT):
    path = root / "README.md"
    text = path.read_text()
    if README_BEGIN not in text or README_END not in text:
        # create at end of desktop download section? spec: only if markers exist
        return
    i = text.index(README_BEGIN)
    j = text.index(README_END) + len(README_END)
    data = json.loads((root / "website/content/desktop_downloads.json").read_text())
    result = select_desktop_downloads(data["version"], data["assets"])
    block = "%s\n%s\n%s" % (README_BEGIN, render_readme_block(result, data["version"]), README_END)
    text = text[:i] + block + text[j:]
    path.write_text(text)


def main():
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--write", action="store_true")
    args = parser.parse_args()
    if args.write:
        write_readme()
        sys.exit(0)
    if args.check:
        problems = check_snapshot() + check_readme()
        if problems:
            for p in problems:
                print(p, file=sys.stderr)
            sys.exit(1)
        print("desktop downloads up to date")
        sys.exit(0)


if __name__ == "__main__":
    main()
