"""Maintainer tool: build/export the tested USB installer package; never uploads."""
import argparse
import configparser
import hashlib
import json
from pathlib import Path
import re
import struct
import subprocess
import sys

PROFILE = 'gold-ble-800-16mb'
ENVIRONMENT = 'gold_ble_diagnostic'


def export_package(repo, output, framework):
    config = configparser.ConfigParser(interpolation=None)
    config.read(repo / 'platformio.ini')
    section = 'env:' + ENVIRONMENT
    flags = config[section]['build_flags']
    for _ in range(10):
        expanded = re.sub(r'\$\{([^}]+)\}', lambda match: config[match[1].rsplit('.', 1)[0]][match[1].rsplit('.', 1)[1]], flags)
        if expanded == flags:
            break
        flags = expanded
    definitions = dict(flag[2:].split('=', 1) for flag in flags.split() if flag.startswith('-D') and '=' in flag)
    if (config['env']['board'] != 'esp32dev' or config['env']['board_build.partitions'] != 'huge_app.csv'
            or config[section]['board_upload.flash_size'] != '16MB'
            or any(definitions.get(key) != value for key, value in
                   [('STEP_PER_REV', '800'), ('COMPILE_BLUETOOTH', '1'), ('COMPILE_WEBSOCKET', '0')])):
        raise ValueError('Build configuration no longer matches the tested installer profile.')
    build = repo / '.pio' / 'build' / ENVIRONMENT
    application = build / 'firmware.bin'
    sources = [repo / 'platformio.ini', repo / 'merge_firmware.py', repo / 'build_paths.py']
    for folder in ('src', 'include', 'lib/StrokeEngine'):
        sources.extend(path for path in (repo / folder).rglob('*') if path.suffix in ('.h', '.hpp', '.c', '.cpp'))
    if not application.is_file() or any(path.stat().st_mtime > application.stat().st_mtime for path in sources):
        raise ValueError('Firmware build is missing or stale. Rebuild gold_ble_diagnostic first.')
    version = re.search(r'^#define FIRMWARE_VERSION\s+"([^"\n]+)"', (repo / 'src/config.h').read_text(), re.M).group(1)
    partition_data = (build / 'partitions.bin').read_bytes()
    entries = [struct.unpack('<HBBII16sI', partition_data[offset:offset + 32])
               for offset in range(0, len(partition_data), 32) if partition_data[offset:offset + 2] == b'\xaa\x50']
    if not any(entry[1:5] == (0, 0x10, 0x10000, 0x300000) for entry in entries):
        raise ValueError('Unexpected partition layout; do not publish this package.')
    inputs = [('bootloader', 0x1000, build / 'bootloader.bin', 0x7000),
              ('partitions', 0x8000, build / 'partitions.bin', 0x1000),
              ('boot_app0', 0xe000, framework / 'tools/partitions/boot_app0.bin', 0x2000),
              ('application', 0x10000, application, 0x300000)]
    payloads, parts = [], []
    for name, offset, source, maximum in inputs:
        data = source.read_bytes()
        if not 0 < len(data) <= maximum:
            raise ValueError(f'Invalid image size: {source}')
        if name in ('bootloader', 'application') and (data[0] != 0xe9 or data[12:14] != b'\0\0'):
            raise ValueError(f'Expected a classic ESP32 image: {source}')
        # Refuse to publish images containing this machine's home or checkout path.
        for private_path in (repo, Path.home()):
            for prefix in {str(private_path), private_path.as_posix()}:
                if prefix.encode().lower() in data.lower():
                    raise ValueError(f'Local build path found in {name}; rebuild with the prefix-map flags.')
        filename = f'{PROFILE}-{name}.bin'
        payloads.append((filename, data))
        parts.append({'name': name, 'path': filename, 'offset': offset, 'size': len(data),
                      'sha256': hashlib.sha256(data).hexdigest()})
    manifest = {'schema': 1, 'profile': PROFILE, 'version': version, 'chip': 'ESP32',
                'flashSize': '16MB', 'stepsPerRevolution': 800, 'environment': ENVIRONMENT, 'parts': parts}
    output.mkdir(parents=True, exist_ok=True)
    for name, data in payloads:
        (output / name).write_bytes(data)
    temporary = output / 'manifest.json.tmp'
    temporary.write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
    temporary.replace(output / 'manifest.json')
    print(f'Exported {version}: {len(parts)} images, {sum(part["size"] for part in parts):,} bytes to {output}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument('--output', type=Path, default=Path(__file__).resolve().parent / 'firmware')
    parser.add_argument('--framework', type=Path, default=Path.home() / '.platformio/packages/framework-arduinoespressif32')
    parser.add_argument('--skip-build', action='store_true', help='Export a current build without rebuilding; stale builds are rejected.')
    args = parser.parse_args()
    if not args.skip_build:
        subprocess.run([sys.executable, '-m', 'platformio', 'run', '-e', ENVIRONMENT], cwd=args.repo, check=True)
    export_package(args.repo.resolve(), args.output.resolve(), args.framework.resolve())
