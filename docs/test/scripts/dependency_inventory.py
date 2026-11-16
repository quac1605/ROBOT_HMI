"""Inventory lockfile v3 entries/edges without npm install or network access.

Usage: python3 docs/test/scripts/dependency_inventory.py [repo] [output.json]
External file: links are resolved against their own package's lockfile. Optional
platform packages remain in the inventory even if not installed on this host.
"""
import json
import posixpath
from pathlib import Path
import re
import subprocess
import sys

root = Path(sys.argv[1] if len(sys.argv) > 1 else '.').resolve()
output = Path(sys.argv[2] if len(sys.argv) > 2 else root / 'DEPENDENCY_INVENTORY.json')
owners = ['frontend', 'backend', 'packages/contracts', 'packages/control-domain']
kinds = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
locks = {owner: json.loads((root / owner / 'package-lock.json').read_text()) for owner in owners}
manifests = {owner: json.loads((root / owner / 'package.json').read_text()) for owner in owners}
tracked = subprocess.check_output(['git', 'ls-files', '--cached', '--others', '--exclude-standard', '-z'], cwd=root).decode().split('\0')
sources = []
for name in set(tracked):
    file = root / name
    if file.is_file() and file.suffix in ['.js', '.jsx', '.mjs', '.json'] and file.name != 'package-lock.json':
        sources.append((name, file.read_text()))

def name_of(key, entry):
    return entry.get('name') or key.rsplit('node_modules/', 1)[-1]

def resolve(owner, key, name):
    # External package metadata in consumer lockfiles points to its real owner.
    if key.startswith('../'):
        external = posixpath.normpath(posixpath.join(owner, key))
        if external in locks:
            return resolve(external, '', name)
    current = key
    while True:
        candidate = posixpath.join(current, 'node_modules', name)
        if candidate in locks[owner]['packages']:
            return owner + ':' + candidate
        if not current:
            return None
        current = posixpath.dirname(current)
        if current.endswith('node_modules'):
            current = posixpath.dirname(current)

entries, edges, direct = [], [], []
for owner, lock in locks.items():
    for key, entry in lock['packages'].items():
        if key:
            entries.append(dict(id=owner + ':' + key, owner=owner, location=key,
                name=name_of(key, entry), lockedVersion=entry.get('version') or
                    lock['packages'].get(entry.get('resolved'), {}).get('version'),
                resolved=entry.get('resolved'), link=entry.get('link', False),
                classification={'production': not entry.get('dev', False),
                    'development': entry.get('dev', False), 'peer': entry.get('peer', False),
                    'optional': entry.get('optional', False), 'devOptional': entry.get('devOptional', False)},
                os=entry.get('os', []), cpu=entry.get('cpu', []), incoming=[]))
        for kind in kinds:
            for name, spec in entry.get(kind, {}).items():
                edge = dict(source=owner + ':' + (key or '<manifest>'), name=name,
                    declaredVersion=spec, kind=kind, target=resolve(owner, key, name),
                    optionalPeer=entry.get('peerDependenciesMeta', {}).get(name, {}).get('optional', False))
                edges.append(edge)
        if entry.get('link'):
            target = entry['resolved']
            external_owner = posixpath.normpath(posixpath.join(owner, target))
            edges.append(dict(source=owner+':'+key, name=name_of(key, entry),
                declaredVersion='file:'+target, kind='localLink', target=external_owner+':<manifest>'))
    for kind in kinds:
        for name, version in manifests[owner].get(kind, {}).items():
            pattern = re.compile(r'''['"]''' + re.escape(name) + r'''(?:/[^'"\s]*)?['"]''')
            uses = [f'{file}:{i}' for file, text in sources
                if (file.startswith(owner + '/') or file.startswith('docs/test/'))
                and file != owner + '/package.json'
                for i, line in enumerate(text.splitlines(), 1) if pattern.search(line)]
            target = resolve(owner, '', name)
            row = next((r for r in entries if r['id'] == target), None)
            direct.append(dict(owner=owner, name=name, declaredVersion=version,
                lockedVersion=row['lockedVersion'] if row else None, kind=kind, usage=sorted(uses)))

by_id = {entry['id']: entry for entry in entries}
for edge in edges:
    if edge['target'] in by_id:
        by_id[edge['target']]['incoming'].append(edge)
for entry in entries:
    entry['declaredVersions'] = sorted({e['declaredVersion'] for e in entry['incoming']})
    entry['reason'] = ('Local package link; install its own dependencies separately.' if entry['link'] else
        'External local-package metadata mirrored by this consumer lockfile.' if entry['location'].startswith('../') else
        'Required by the incoming dependency/peer/optional edges; lock flags describe installation scope.')

external = [
    ('Node.js/npm', '.nvmrc; frontend/package.json; backend/src/server.js', '22.23.3; npm 10.9.9 measured', 'runtime/build; four separate installs'),
    ('Python', 'backend/src/ros/rosMapService.js; tools/ros-camera/ros_camera_gateway.py', 'Python 3 / system ROS interpreter', 'worker subprocess; no pip packages needed by map encoder'),
    ('ROS 2 Jazzy + rclpy', 'tools/run_rosbridge.sh; backend/src/ros/occupancy_map_worker.py', 'Jazzy overlay', 'DDS graph, QoS, ROS worker'),
    ('nav_msgs, geometry_msgs, tf2_msgs, std_msgs, sensor_msgs', 'backend/config/ros_status.yaml; tools/ros-camera/ros_camera_gateway.py; ros2_ws/src/robot_hmi_msgs/package.xml', 'ROS distro packages', 'OccupancyGrid, Odometry, Twist, TF, String, Int32, Image'),
    ('robot_hmi_msgs; ament_cmake; rosidl_default_generators/runtime; colcon', 'ros2_ws/src/robot_hmi_msgs', 'repository messages; system build tools', 'CmdIn custom message; source install/setup.bash'),
    ('rosbridge_server', 'tools/run_rosbridge.sh; backend/src/ros/rosbridgeClient.js', 'ROS distro package', 'single WebSocket for commands/status; /map uses rclpy'),
    ('PostgreSQL + psql', 'backend/migrations; backend/scripts; HUONG_DAN_CAI_DAT_MAY_TIN_MOI.md', '16 target Ubuntu 24.04; verify server locally', 'users, sessions, maps history, jobs/routes/missions; psql provisioning'),
    ('GStreamer', 'tools/ros-camera/ros_camera_gateway.py:63', 'system packages', 'gst-launch-1.0: fdsrc, rawvideoparse, videoconvert, vp8enc, rtpvp8pay, udpsink; tools/base/good/bad plugins'),
    ('MediaMTX', 'tools/ros-camera/install_mediamtx.sh', 'v1.21.2 pinned SHA256; linux_amd64 installer', 'RTP ingest, WHEP, ICE; separate executable'),
    ('FFmpeg/libx264', 'docs/test/scripts/generate_demo_camera_assets.mjs', 'system ffmpeg supporting lavfi/libx264', 'generate two synthetic MP4; needed once for clean build, also remote demo mode'),
    ('Chromium + OS libraries', 'frontend/playwright.config.js; frontend/test/*.mjs', 'Playwright-managed browser revision', 'browser tests; npx playwright install chromium'),
    ('bash/coreutils/findutils/grep/awk/iproute2', 'tools/run_hmi_lan.sh; tools/run_rosbridge.sh; tools/ros-camera/*.sh', 'system tools', 'IP checks, process lifecycle, source ROS setup, checksum/tar utilities'),
    ('curl/OpenSSL/tar', 'tools/ros-camera/*.sh; tools/run_hmi_lan.sh', 'system tools', 'MediaMTX download, hash/version verification, TLS certs, API health'),
    ('git/OpenSSH/ca-certificates', 'HUONG_DAN_CAI_DAT_MAY_TIN_MOI.md', 'system tools', 'repository checkout and verified HTTPS/SSH'),
    ('C++ toolchain/make/node-gyp/Python', 'backend/package-lock.json:argon2', 'conditional native build fallback', 'argon2 uses prebuilt binary when available; compilation only if target lacks one'),
    ('Robot SLAM/map loader', '/home/vistar/goi_nhom_dien_tu/run_on_command.py (outside repo)', 'external deployment', 'SLAM cmd_in + map_name subscriber; selected_map loader still required'),
    ('Camera/gesture publishers and models', 'tools/ros-camera/README.md; readme_ros.md', 'external robot repositories/hardware', 'publish /image_front,/image_rear,/gesture; not an HMI npm dependency'),
]
output.write_text(json.dumps(dict(formatVersion=1, owners=owners,
    rootLock='Removed: empty v3 packages {}, no root package.json or installer references.',
    direct=direct, packages=entries, edges=edges,
    unresolvedEdges=[e for e in edges if e.get('target') is None],
    external=[dict(name=n,evidence=e,version=v,reason=r) for n,e,v,r in external]), indent=2, ensure_ascii=False)+'\n')
print(f'{len(direct)} direct declarations; {len(entries)} lock entries; {len(edges)} edges -> {output}')
