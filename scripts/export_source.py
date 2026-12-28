#!/usr/bin/env python3
"""Create a checked source archive without Git history or private runtime data."""
import argparse
import gzip
import hashlib
import io
import os
from pathlib import Path
import tarfile
import tempfile

from audit_source import ROOT, manifest_paths, private_values, scan_text


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--private-values', type=Path)
    args = parser.parse_args()
    paths = manifest_paths(ROOT)
    known = private_values(ROOT, args.private_values)
    # Snapshot first: the bytes checked below are exactly the bytes archived.
    snapshot = {name: (ROOT / name).read_bytes() for name in paths}
    findings = [(name, line, kind) for name, data in snapshot.items() for line, kind in scan_text(data, known)]
    if findings:
        for name, line, kind in findings:
            print(f'{name}:{line}: {kind}')
        raise SystemExit('Export refused: sensitive content found. Values were not printed.')
    output = args.output or ROOT / 'dist/open-source/nav-source.tar.gz'
    output.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(prefix='.nav-source-', dir=output.parent)
    temporary = Path(temporary_name)
    try:
        with os.fdopen(descriptor, 'wb') as raw, gzip.GzipFile(filename='', mode='wb', fileobj=raw, mtime=0) as compressed:
            with tarfile.open(fileobj=compressed, mode='w|', format=tarfile.USTAR_FORMAT) as archive:
                for name, content in sorted(snapshot.items()):
                    info = tarfile.TarInfo('nav/' + name)
                    info.size = len(content)
                    info.mode = 0o755 if (ROOT / name).stat().st_mode & 0o111 else 0o644
                    info.mtime = 0
                    info.uid = info.gid = 0
                    info.uname = info.gname = ''
                    archive.addfile(info, io.BytesIO(content))
        os.replace(temporary, output)
    finally:
        temporary.unlink(missing_ok=True)
    digest = hashlib.sha256(output.read_bytes()).hexdigest()
    output.with_name(output.name + '.sha256').write_text(digest + '  ' + output.name + '\n')
    print(f'Exported {len(paths)} checked files: {output}')
    print('No Git history or private runtime data included.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
