"""Stage one verified Windows installer and its release notes."""
import argparse
import hashlib
import json
import re
import shutil

from notes import ROOT, VERSION, read

REQUIRED = (
    "lazoo-desktop.exe", "lazood.exe", "lazoo-keeper.exe", "lazooctl.exe",
    "lazoo-session-host.exe", "lazooctlHelp", "serviceStartedByApp",
    "serviceStoppedByUninstall", "removed", "installFolderForgotten",
)
EXITS = ("installExit", "statusExit", "uninstallExit")


def stage(repo, tag, commit):
    if not re.fullmatch("v" + VERSION, tag) or not re.fullmatch(r"[a-f0-9]{40}", commit):
        raise ValueError("Expected vX.Y.Z and a full commit SHA")
    manifest = json.loads(read(repo / "artifacts/installer/installer-manifest.json"))
    if manifest.get("commit") != commit:
        raise ValueError("The installer came from another commit")
    checks = manifest.get("verify") or {}
    for name in REQUIRED:
        if checks.get(name) is not True:
            raise ValueError(f"Missing or failed installer check: {name}")
    for name in EXITS:
        if type(checks.get(name)) is not int or checks[name] != 0:
            raise ValueError(f"Missing or failed installer check: {name}")

    name = f"Lazoo_{tag[1:]}_x64-setup.exe"
    path = repo / "target/installer/release/bundle/nsis" / name
    installer = manifest["installer"]
    if repo / installer["path"] != path or path.is_symlink() or not path.is_file():
        raise ValueError(f"Expected the verified x64 installer for {tag}")
    with path.open("rb") as source:
        digest = hashlib.file_digest(source, "sha256").hexdigest()
    if (not path.stat().st_size or path.stat().st_size != installer["bytes"]
            or digest != installer["sha256"]):
        raise ValueError("Installer size or SHA-256 differs from the verified manifest")

    notes = read(repo / f".changes/{tag}.md").strip()
    body = f"""{notes}

### Windows download

This per-user installer is for Windows 10 and 11 on x64. It is unsigned and Windows may show a SmartScreen warning.
Compare the output of `Get-FileHash .\\{name} -Algorithm SHA256` with the digest below before installing.

- SHA-256: `{digest}`
- Source commit: `{commit}`

The installer check covers installation, startup of the local service, CLI status and uninstallation.
Provider behavior and live agent sessions require separate testing.
"""
    output = repo / "artifacts/release"
    output.mkdir(parents=True, exist_ok=False)
    shutil.copyfile(path, output / name)
    (output / f"{name}.sha256").write_bytes(f"{digest}  {name}\n".encode("ascii"))
    (output / "notes.md").write_text(body, encoding="utf-8", newline="\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag")
    parser.add_argument("commit")
    args = parser.parse_args()
    stage(ROOT, args.tag, args.commit)
