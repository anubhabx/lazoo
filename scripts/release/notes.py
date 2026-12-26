"""Validate notes, or prepare a release in a clean checkout. Requires Python 3.11+ and Changie."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import tomllib

ROOT = Path(__file__).resolve().parents[2]
TAURI = "apps/lazoo-desktop/tauri.conf.json"
VERSION = r"(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)"


def read(path):
    return path.read_text(encoding="utf-8")


def changie(repo, *args):
    return subprocess.check_output(["changie", *args], cwd=repo, encoding="utf-8").strip()


def latest(repo):
    return changie(repo, "latest")


def members(repo):
    return [repo / path for path in tomllib.loads(read(repo / "Cargo.toml"))["workspace"]["members"]]


def fragments(repo):
    return sorted((repo / ".changes/unreleased").glob("*.yaml"))


def validate_fragment(path):
    # Changie parses the YAML during preview. Enforce the single-sentence format
    # emitted by 'changie new' so a blank entry cannot satisfy the PR check.
    if path.is_symlink() or path.stat().st_size > 4096:
        raise ValueError(f"{path}: use a short, regular note file")
    text = read(path)
    if not re.search(r"(?m)^kind: (Added|Fixed|Changed|Security|Deprecated|Removed|Breaking)$", text):
        raise ValueError(f"{path}: choose a category in .changie.yaml")
    body = re.search(r"(?m)^body: (.+)$", text)
    value = body[1].strip().strip("'\"").strip() if body else ""
    if not value or value.startswith("#") or value.lower() in ("null", "~", "|", ">", "|-", ">-"):
        raise ValueError(f"{path}: describe the user-visible change on one line")


def check_versions(repo):
    current = tomllib.loads(read(repo / "Cargo.toml"))["workspace"]["package"]["version"]
    if not re.fullmatch(VERSION, current) or json.loads(read(repo / TAURI))["version"] != current:
        raise ValueError("Use the same X.Y.Z version in Cargo.toml and tauri.conf.json")
    packages = tomllib.loads(read(repo / "Cargo.lock"))["package"]
    locked = {p["name"]: p["version"] for p in packages if "source" not in p}
    for member in members(repo):
        package = tomllib.loads(read(member / "Cargo.toml"))["package"]
        if package["version"] != {"workspace": True} or locked.get(package["name"]) != current:
            raise ValueError(f"Check workspace inheritance and Cargo.lock for {member.name}")
    return current


def validate(repo):
    check_versions(repo)
    if changie(repo, "merge", "--dry-run") != read(repo / "CHANGELOG.md").strip():
        raise ValueError("Run changie merge to refresh CHANGELOG.md")
    for fragment in fragments(repo):
        validate_fragment(fragment)
    if fragments(repo):
        changie(repo, "batch", "auto", "--dry-run")


def parts(version):
    return tuple(map(int, version.removeprefix("v").split(".")))


def prepare(repo, requested):
    validate(repo)
    if not fragments(repo):
        raise ValueError("No pending release notes")
    current = check_versions(repo)
    previous = latest(repo)
    # The first replacement version was already announced in the old release.
    if requested == "auto":
        requested = ("v0.1.1" if (previous, current) == ("v0.1.0", "0.1.1")
                     else changie(repo, "next", "auto"))
    if not re.fullmatch("v" + VERSION, requested):
        raise ValueError("Use auto or vX.Y.Z")
    if parts(requested) <= parts(previous) or parts(requested) < parts(current):
        raise ValueError("A release must advance the changelog and cannot downgrade the workspace")
    target = requested[1:]
    cargo = repo / "Cargo.toml"
    lock = repo / "Cargo.lock"
    tauri = repo / TAURI
    old = f'version = "{current}"'
    new = f'version = "{target}"'
    manifest = read(cargo)
    if manifest.count(old) != 1:
        raise ValueError("Expected one workspace version")
    # Only edit the source-less workspace packages. External crates can share the version.
    names = {tomllib.loads(read(p / "Cargo.toml"))["package"]["name"] for p in members(repo)}
    blocks = read(lock).split("[[package]]")
    for i, block in enumerate(blocks[1:], 1):
        name = re.match(r'\s*name = "([^"]+)"', block)
        if name and name[1] in names and "\nsource = " not in block:
            blocks[i] = block.replace(old, new, 1)
    config = read(tauri)
    version_key = f'"version": "{current}"'
    if config.count(version_key) != 1:
        raise ValueError("Expected one Tauri product version")
    changie(repo, "batch", requested)
    changie(repo, "merge")
    cargo.write_text(manifest.replace(old, new), encoding="utf-8")
    lock.write_text("[[package]]".join(blocks), encoding="utf-8")
    tauri.write_text(config.replace(version_key, f'"version": "{target}"'), encoding="utf-8")
    validate(repo)
    if latest(repo) != requested or check_versions(repo) != target or fragments(repo):
        raise ValueError("Prepared version or consumed notes do not match the release")
    return requested


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prepare", metavar="auto|vX.Y.Z")
    parser.add_argument("--verify", metavar="vX.Y.Z")
    args = parser.parse_args()
    if args.prepare:
        print(prepare(ROOT, args.prepare))
    else:
        validate(ROOT)
        if args.verify:
            if (args.verify != "v" + check_versions(ROOT) or latest(ROOT) != args.verify
                    or fragments(ROOT)):
                raise SystemExit("Release tag, workspace and changelog must match with no pending notes")
        elif fragments(ROOT):
            print(changie(ROOT, "merge", "--include-unreleased", "## Unreleased", "--dry-run"))
