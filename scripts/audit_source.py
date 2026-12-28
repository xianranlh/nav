#!/usr/bin/env python3
"""Scan the explicit public source list; never print matched values."""
import argparse
import json
import re
import sqlite3
import subprocess
from pathlib import Path, PurePosixPath
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
DENIED_PARTS = {
    '.git', '.qwen', '.superpowers', '.codex', '.claude', '.history', '.worktrees',
    'node_modules', 'data', 'dist', 'build', 'backups', 'obsidian-vaults', '__pycache__',
}
DENIED_NAMES = {'config.local.json', 'local-site-hosts.json', 'obs-sync.local.json', '.npmrc', '.pypirc'}
SECRET_FIELD = re.compile(r'^(?:api_?key|password|pass|token|access_?token|refresh_?token|secret|cred_hash|h)$', re.I)
RULES = [
    ('provider-token', re.compile(r'\b(?:sk-(?:proj-|svcacct-)?|ghp_|github_pat_|glpat-|xox[baprs]-|AKIA|ASIA)[A-Za-z0-9_-]{16,}')),
    ('private-key', re.compile(r'-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----')),
    ('jwt', re.compile(r'\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}')),
    ('default-login-hash', re.compile(r'\b(?:LEGACY_)?DEFAULT_\w*HASH\s*=\s*["\x27][0-9a-fA-F]{64}["\x27]')),
    ('literal-login-pair', re.compile(r'(?i)(?:sha-?256|hash)\(\s*["\x27][A-Za-z0-9_.@-]{1,64}::[A-Za-z0-9_!@$%&*+=.?/-]{4,}["\x27]\s*\)')),
    ('documented-password', re.compile(r'(?:密码|password)\s*[:：=]\s*[`"\x27][A-Za-z0-9!@#$%^&*_.+-]{8,}[`"\x27]', re.I)),
]


def manifest_paths(root):
    entries = json.loads((root / 'scripts/source-manifest.json').read_text())
    if not isinstance(entries, list) or len(set(entries)) != len(entries):
        raise ValueError('Invalid source manifest')
    result = []
    for name in entries:
        rel = PurePosixPath(name)
        if (rel.is_absolute() or '..' in rel.parts or '\\' in name or not rel.parts
                or any(part in DENIED_PARTS for part in rel.parts)
                or rel.name in DENIED_NAMES
                or (rel.name.startswith('.env') and rel.name != '.env.example')
                or re.search(r'\.(?:db(?:[-.].*)?|sqlite\d*(?:[-.].*)?|secret|pem|key|p12|pfx|orig|bak|zip|tgz|tar(?:\.gz)?)$', name, re.I)):
            raise ValueError('Forbidden source manifest path: ' + name)
        path = root / name
        if not path.is_file() or path.is_symlink() or any(parent.is_symlink() for parent in path.parents if parent != root.parent):
            raise ValueError('Missing file or symbolic link in source manifest: ' + name)
        if not path.resolve().is_relative_to(root.resolve()):
            raise ValueError('Source path escapes root: ' + name)
        result.append(name)
    return result


def private_values(root, extra=None):
    values = set()

    def add(value):
        if isinstance(value, str) and len(value.strip()) >= 8:
            values.add(value.strip())

    def walk(value):
        if isinstance(value, dict):
            for key, item in value.items():
                if SECRET_FIELD.fullmatch(key):
                    add(item)
                walk(item)
        elif isinstance(value, list):
            for item in value:
                walk(item)

    if extra:
        for item in json.loads(Path(extra).read_text()):
            if item.get('kind') != 'username':
                add(item.get('value'))
    env = root / '.env'
    if env.is_file():
        for line in env.read_text().splitlines():
            match = re.match(r'^\s*([A-Z_]+)\s*=\s*(.*?)\s*$', line)
            if not match:
                continue
            key, value = match.groups()
            value = value.strip('"\x27')
            if re.search(r'KEY|PASSWORD|TOKEN|SECRET|VAULT_HOST_PATH|SSO_COOKIE_DOMAIN|SSO_ALLOWED_HOSTS', key):
                if key == 'SSO_ALLOWED_HOSTS':
                    for host in value.split(','):
                        add(host.lstrip('.'))
                else:
                    add(value.lstrip('.') if key == 'SSO_COOKIE_DOMAIN' else value)
    config = root / 'desktop/config.local.json'
    if config.is_file():
        add(urlsplit(json.loads(config.read_text()).get('appUrl', '')).hostname)
    config = root / 'scripts/local-site-hosts.json'
    if config.is_file():
        for host in json.loads(config.read_text()):
            add(host)
    data_dir = root / 'data'
    if data_dir.exists():
        for path in data_dir.rglob('*'):
            if not path.is_file() or path.is_symlink():
                continue
            if path.name.endswith(('-wal', '-shm', '-journal')):
                continue
            if path.name == 'sso.secret':
                add(path.read_text())
            if not re.search(r'\.(?:db|sqlite\d*)(?:\.bak.*)?$', path.name):
                continue
            with sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True) as db:
                tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                for table, column in [('users', 'cred_hash'), ('sessions', 'token')]:
                    if table in tables:
                        for row in db.execute(f'SELECT {column} FROM {table}'):
                            add(row[0])
                for table in ['user_ai_settings', 'ai_settings', 'user_data', 'app_data']:
                    if table not in tables:
                        continue
                    for row in db.execute(f'SELECT payload FROM {table}'):
                        try:
                            walk(json.loads(row[0]))
                        except (ValueError, TypeError):
                            continue
    return values


def scan_text(data, known):
    # Latin-1 also lets known ASCII credentials be checked in binary metadata.
    text = data.decode('utf-8', errors='replace')
    found = set()
    for rule, pattern in RULES:
        for match in pattern.finditer(text):
            found.add((text.count('\n', 0, match.start()) + 1, rule))
    for value in known:
        encoded = value.encode()
        start = data.find(encoded)
        if start >= 0:
            found.add((data.count(b'\n', 0, start) + 1, 'private-runtime-value'))
    return sorted(found)


def scan_source(root, paths, known):
    return [(name, line, kind) for name in paths for line, kind in scan_text((root / name).read_bytes(), known)]


def scan_history(root, known):
    objects = subprocess.check_output(['git', 'rev-list', '--objects', '--all'], cwd=root).decode().splitlines()
    found = []
    process = subprocess.Popen(['git', 'cat-file', '--batch'], cwd=root, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    try:
        for entry in objects:
            oid, _, name = entry.partition(' ')
            process.stdin.write((oid + '\n').encode())
            process.stdin.flush()
            header = process.stdout.readline().decode().split()
            kind, size = header[1], int(header[2])
            data = process.stdout.read(size)
            process.stdout.read(1)
            if kind not in {'blob', 'commit'}:
                continue
            location = oid[:12] + ':' + (name or kind)
            found.extend((location, line, issue) for line, issue in scan_text(data, known))
            if kind == 'commit':
                for line in data.decode(errors='replace').splitlines():
                    if not line:
                        break
                    match = re.match(r'^(?:author|committer) .* <([^>]+)> ', line)
                    if match and 'noreply' not in match[1] and not match[1].endswith(('@example.com', '@example.invalid', '@localhost')):
                        found.append((location, 1, 'non-anonymous-git-email'))
    finally:
        process.stdin.close()
        process.wait()
    return sorted(set(found))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=ROOT)
    parser.add_argument('--history', action='store_true')
    parser.add_argument('--private-values', type=Path)
    args = parser.parse_args()
    root = args.root.resolve()
    try:
        paths = manifest_paths(root)
        known = private_values(root, args.private_values)
        findings = scan_source(root, paths, known)
        if args.history:
            findings.extend(scan_history(root, known))
    except (ValueError, OSError, sqlite3.Error, subprocess.SubprocessError) as error:
        print('Audit could not complete:', type(error).__name__)
        return 2
    for name, line, kind in findings:
        print(f'{name}:{line}: {kind}')
    print(f'Scanned {len(paths)} source files; {len(findings)} findings. Values are never printed.')
    return 1 if findings else 0


if __name__ == '__main__':
    raise SystemExit(main())
