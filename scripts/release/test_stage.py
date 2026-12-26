"""Exercise release staging with synthetic files. No installer is executed."""
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import stage


class StageTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.repo = Path(temp.name)
        self.commit = "a" * 40
        self.tag = "v0.2.3"
        self.exe = self.repo / "target/installer/release/bundle/nsis/Lazoo_0.2.3_x64-setup.exe"
        self.exe.parent.mkdir(parents=True)
        self.exe.write_bytes(b"fixture")
        self.digest = hashlib.sha256(b"fixture").hexdigest()
        self.output = self.repo / "artifacts/release"
        self.manifest = self.repo / "artifacts/installer/installer-manifest.json"
        self.manifest.parent.mkdir(parents=True)
        source = self.repo / ".changes/v0.2.3.md"
        source.parent.mkdir()
        source.write_text("## v0.2.3 - 2026-12-26\n\n- Restored loading.\n", encoding="utf-8")
        self.data = {
            "commit": self.commit,
            "installer": {
                "path": str(self.exe.relative_to(self.repo)), "bytes": 7, "sha256": self.digest,
            },
            "verify": {
                "lazoo-desktop.exe": True, "lazood.exe": True, "lazoo-keeper.exe": True,
                "lazooctl.exe": True, "lazoo-session-host.exe": True, "lazooctlHelp": True,
                "serviceStartedByApp": True, "serviceStoppedByUninstall": True,
                "removed": True, "installFolderForgotten": True,
                "installExit": 0, "statusExit": 0, "uninstallExit": 0,
            },
        }

    def stage(self):
        self.manifest.write_text(json.dumps(self.data), encoding="utf-8")
        stage.stage(self.repo, self.tag, self.commit)

    def test_stages_exact_installer_checksum_and_notes(self):
        self.stage()
        self.assertEqual((self.output / self.exe.name).read_bytes(), self.exe.read_bytes())
        checksum = self.output / (self.exe.name + ".sha256")
        self.assertEqual(checksum.read_bytes(), f"{self.digest}  {self.exe.name}\n".encode())
        body = (self.output / "notes.md").read_text(encoding="utf-8")
        for detail in ("Restored loading.", self.digest, self.commit, "unsigned"):
            self.assertIn(detail, body)

    def test_refuses_failed_or_incomplete_verification(self):
        checks = self.data["verify"]
        for change in (None, {}, {"serviceStartedByApp": False}, {"installExit": 1},
                       {"statusExit": False}, {"lazooctl.exe": 1}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.data["verify"] = change if not change else {**checks, **change}
                self.stage()
        self.assertFalse(self.output.exists())

    def test_refuses_wrong_commit(self):
        self.data["commit"] = "b" * 40
        with self.assertRaises(ValueError):
            self.stage()

    def test_refuses_stale_or_modified_installer(self):
        self.exe.write_bytes(b"changed")
        with self.assertRaises(ValueError):
            self.stage()

    def test_refuses_wrong_size_or_wrong_file(self):
        installer = self.data["installer"]
        for change in ({"bytes": 42}, {"path": "../unrelated.exe"}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.data["installer"] = {**installer, **change}
                self.stage()

    def test_refuses_wrong_version_or_invalid_tag(self):
        for tag in ("v0.2.4", "v0.2", "../0.2.3"):
            self.tag = tag
            with self.subTest(tag=tag), self.assertRaises(ValueError):
                self.stage()


if __name__ == "__main__":
    unittest.main()
