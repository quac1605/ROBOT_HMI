#!/usr/bin/env bash
set -euo pipefail

# Ubuntu 24.04 amd64: supply only the missing VA/H.264 plugins to this gateway.
# apt-get download verifies packages against the configured APT repository
# metadata. No sudo, system package replacement, driver change or fake video.
readonly ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly DEST="${ROOT}/.local/h264-runtime"
if [[ -d "${DEST}" ]]; then
  echo "Runtime already exists: ${DEST}"
  exit 0
fi
source /etc/os-release
[[ "${ID}" == ubuntu && "${VERSION_ID}" == 24.04 && "$(dpkg --print-architecture)" == amd64 ]] || {
  echo 'This local runtime installer supports Ubuntu 24.04 amd64 only.' >&2
  echo 'On other systems, install GStreamer VA/H.264 plugins with the OS package manager.' >&2
  exit 1
}
mkdir -p "${ROOT}/.local"
stage=$(mktemp -d "${ROOT}/.local/h264-install.XXXXXX")
trap 'rm -rf -- "${stage}"' EXIT
mkdir -p "${stage}/downloads" "${stage}/runtime/plugins"
cd "${stage}/downloads"
apt-get download gstreamer1.0-plugins-bad libgstreamer-plugins-bad1.0-0 vainfo libva-wayland2
for package in ./*.deb; do
  dpkg-deb -x "${package}" "${stage}/runtime/root"
  dpkg-deb -W "${package}" >> "${stage}/runtime/packages.txt"
done
sha256sum ./*.deb > "${stage}/runtime/packages.sha256"
readonly LIBS="${stage}/runtime/root/usr/lib/x86_64-linux-gnu"
# Do not register unrelated plugins from plugins-bad or their dependencies.
cp "${LIBS}/gstreamer-1.0/libgstva.so" \
   "${LIBS}/gstreamer-1.0/libgstvideoparsersbad.so" "${stage}/runtime/plugins/"
for plugin in "${stage}/runtime/plugins/"*.so; do
  dependencies=$(LD_LIBRARY_PATH="${LIBS}${LD_LIBRARY_PATH:+:${LD_LIBRARY_PATH}}" ldd "${plugin}")
  if [[ "${dependencies}" == *"not found"* ]]; then
    printf '%s\n' "${dependencies}" >&2
    exit 1
  fi
done
mv "${stage}/runtime" "${DEST}"
echo "Installed gateway-local H.264 runtime: ${DEST}"
echo "Next: python3 ${ROOT}/hardware_h264.py"
