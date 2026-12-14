import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from solglance import config


class EnvFileTest(unittest.TestCase):
    def test_solglance_env_file_fallback(self):
        with tempfile.TemporaryDirectory() as td:
            fake = Path(td) / "fake.env"
            fake.write_text("KEY_FOR_TEST=abc\n", encoding="utf-8")
            empty_root = Path(td) / "root"
            empty_root.mkdir()
            with mock.patch.object(config, "ROOT", empty_root), \
                 mock.patch.dict(os.environ, {"SOLGLANCE_ENV_FILE": str(fake)}, clear=False):
                os.environ.pop("KEY_FOR_TEST", None)
                config.load_dotenv()
                self.assertEqual(os.environ.get("KEY_FOR_TEST"), "abc")
                os.environ.pop("KEY_FOR_TEST", None)

    def test_root_env_wins(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td) / "root"
            root.mkdir()
            (root / ".env").write_text("KEY_FOR_TEST=root\n", encoding="utf-8")
            other = Path(td) / "other.env"
            other.write_text("KEY_FOR_TEST=other\n", encoding="utf-8")
            with mock.patch.object(config, "ROOT", root), \
                 mock.patch.dict(os.environ, {"SOLGLANCE_ENV_FILE": str(other)}, clear=False):
                os.environ.pop("KEY_FOR_TEST", None)
                config.load_dotenv()
                self.assertEqual(os.environ.get("KEY_FOR_TEST"), "root")
                os.environ.pop("KEY_FOR_TEST", None)


if __name__ == "__main__":
    unittest.main()
