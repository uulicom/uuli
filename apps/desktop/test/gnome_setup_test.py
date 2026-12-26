import importlib.util
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location(
    "setup", Path(__file__).parents[1] / "src-tauri/src/gnome_setup.py"
)
setup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(setup)


class ExtensionTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.base = Path(directory.name).resolve()
        self.folder = setup.location(self.base, "window-ink@uuli.com")
        self.files = {"metadata.json": b"{}", "extension.js": b"example"}

    def test_check_install_repair(self):
        self.assertFalse(setup.matches(self.folder, self.files))
        self.assertFalse(self.folder.exists())
        setup.install_files(self.folder, self.files)
        self.assertTrue(setup.matches(self.folder, self.files))
        (self.folder / "extension.js").write_bytes(b"old")
        unrelated = self.folder / "unrelated"
        unrelated.write_text("untouched")
        self.assertFalse(setup.matches(self.folder, self.files))
        setup.install_files(self.folder, self.files)
        self.assertTrue(setup.matches(self.folder, self.files))
        self.assertEqual(unrelated.read_text(), "untouched")

    def test_live_version_and_methods(self):
        self.assertEqual(setup.running_state({}, 2, False), "restart")
        self.assertEqual(setup.running_state({"version": 2}, 2, False), "restart")
        self.assertEqual(setup.running_state({"version": 1}, 2, True), "updating")
        self.assertEqual(setup.running_state({"version": 2.0}, 2, True), "ready")

    def test_refuse_symlinks(self):
        self.folder.mkdir(parents=True)
        (self.folder / "metadata.json").symlink_to(self.base / "outside")
        with self.assertRaises(ValueError):
            setup.install_files(self.folder, self.files)
        self.assertFalse((self.base / "outside").exists())
        (self.base / "linked").symlink_to(self.base)
        with self.assertRaises(ValueError):
            setup.location(self.base / "linked", "window-ink@uuli.com")


if __name__ == "__main__":
    unittest.main()
