"""Exercise release preparation in a disposable copy, without building Lazoo."""
from pathlib import Path
from shutil import copy2, copytree
from tempfile import TemporaryDirectory
import unittest

import notes


class ReleaseNotesTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.repo = Path(temp.name)
        for path in ("Cargo.toml", "Cargo.lock", notes.TAURI, ".changie.yaml", "CHANGELOG.md"):
            target = self.repo / path
            target.parent.mkdir(parents=True, exist_ok=True)
            copy2(notes.ROOT / path, target)
        copytree(notes.ROOT / ".changes", self.repo / ".changes")
        for member in notes.members(self.repo):
            manifest = member / "Cargo.toml"
            manifest.parent.mkdir(parents=True, exist_ok=True)
            copy2(notes.ROOT / manifest.relative_to(self.repo), manifest)
        for fragment in notes.fragments(self.repo):
            fragment.unlink()
        self.fragment = self.repo / ".changes/unreleased/test.yaml"
        self.fragment.write_text(
            "kind: Fixed\nbody: Restored loading.\ntime: 2026-12-01T00:00:00Z\n",
            encoding="utf-8",
        )

    def test_preparation_consumes_fragments_and_keeps_manifests_in_sync(self):
        current = notes.check_versions(self.repo)
        target = "v" + str(int(current.split(".")[0]) + 1) + ".0.0"
        notes.prepare(self.repo, target)
        self.assertEqual(notes.check_versions(self.repo), target[1:])
        self.assertEqual(notes.latest(self.repo), target)
        self.assertFalse(self.fragment.exists())
        self.assertIn("Restored loading.", (self.repo / "CHANGELOG.md").read_text(encoding="utf-8"))
        with self.assertRaises(ValueError):
            notes.prepare(self.repo, target)

    def test_mismatch_fails_before_consuming_notes(self):
        (self.repo / notes.TAURI).write_text('{"version":"9.9.9"}', encoding="utf-8")
        with self.assertRaises(ValueError):
            notes.prepare(self.repo, "auto")
        self.assertTrue(self.fragment.exists())

    def test_rejects_an_empty_body_and_an_unknown_category(self):
        for bad in ("kind: Fixed\nbody: ''", "kind: Internal\nbody: Skip me"):
            self.fragment.write_text(bad + "\ntime: 2026-12-01T00:00:00Z\n", encoding="utf-8")
            with self.assertRaises(ValueError):
                notes.validate_fragment(self.fragment)


if __name__ == "__main__":
    unittest.main()
