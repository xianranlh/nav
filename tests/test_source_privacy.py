import importlib.util
import hashlib
import json
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('audit_source', ROOT / 'scripts/audit_source.py')
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)


class SourcePrivacyTests(unittest.TestCase):
    def test_private_paths_and_symlinks_are_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'scripts').mkdir()
            manifest = root / 'scripts/source-manifest.json'
            for name in ['.env', 'data/example.json', 'server/config.local.json', 'backup.db', '.git/config']:
                manifest.write_text(json.dumps([name]))
                with self.assertRaises(ValueError):
                    audit.manifest_paths(root)
            outside = root / 'private.txt'
            outside.write_text(secrets.token_hex(24))
            (root / 'js').mkdir()
            (root / 'js/link.js').symlink_to(outside)
            manifest.write_text(json.dumps(['js/link.js']))
            with self.assertRaises(ValueError):
                audit.manifest_paths(root)

    def test_real_runtime_values_are_detected_in_text_and_binary_metadata(self):
        value = secrets.token_hex(32)
        for data in [(value + '\n').encode(), b'PNG\0metadata\0' + value.encode()]:
            self.assertEqual(audit.scan_text(data, {value})[0][1], 'private-runtime-value')

    def test_token_patterns_are_detected_without_echoing_the_token(self):
        value = 'sk-' + secrets.token_hex(32)
        result = audit.scan_text(value.encode(), set())
        self.assertEqual(result, [(1, 'provider-token')])
        self.assertNotIn(value, repr(result))

    def test_export_omits_private_files_and_refuses_an_embedded_live_value(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'scripts').mkdir()
            for name in ['audit_source.py', 'export_source.py']:
                shutil.copyfile(ROOT / 'scripts' / name, root / 'scripts' / name)
            entries = ['README.md', 'scripts/audit_source.py', 'scripts/export_source.py', 'scripts/source-manifest.json']
            (root / 'scripts/source-manifest.json').write_text(json.dumps(entries))
            (root / 'README.md').write_text('Public source\n')
            value = secrets.token_hex(24)
            (root / '.env').write_text('SAKURA_API_KEY=' + value + '\n')
            (root / '.git').mkdir()
            (root / '.git/config').write_text('private metadata')
            (root / '.qwen').mkdir()
            (root / '.qwen/settings.json').write_text('private local config')
            command = [sys.executable, str(root / 'scripts/export_source.py')]
            result = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            checksum = hashlib.sha256((root / 'dist/open-source/nav-source.tar.gz').read_bytes()).hexdigest()
            result = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(hashlib.sha256((root / 'dist/open-source/nav-source.tar.gz').read_bytes()).hexdigest(), checksum)
            with tarfile.open(root / 'dist/open-source/nav-source.tar.gz') as archive:
                self.assertEqual(sorted(archive.getnames()), sorted('nav/' + n for n in entries))
                for item in archive.getmembers():
                    self.assertEqual((item.uid, item.gid, item.uname, item.gname, item.mtime), (0, 0, '', '', 0))
                    self.assertNotIn(value.encode(), archive.extractfile(item).read())
            (root / 'README.md').write_text('accidental value: ' + value)
            rejected = root / 'refused.tar.gz'
            result = subprocess.run(command + ['--output', str(rejected)], capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('private-runtime-value', result.stdout)
            self.assertNotIn(value, result.stdout + result.stderr)
            self.assertFalse(rejected.exists())


if __name__ == '__main__':
    unittest.main()
