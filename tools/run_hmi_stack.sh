#!/usr/bin/env bash
# Start the five local groups in section 5 of the startup guide.
# The SLAM command listener runs separately on the robot.
set -euo pipefail

readonly ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
readonly CAMERA_SETUP="${HMI_CAMERA_SETUP:-/home/vistar/projects/ros2_ws/install/setup.bash}"
readonly LAN_IP="${HMI_LAN_IP:-10.1.10.32}"
readonly BRIDGE_PORT="${ROSBRIDGE_PORT:-9090}"
declare -a pids=() labels=()

cleanup() {
  trap - EXIT INT TERM
  local i
  for ((i=${#pids[@]}-1; i>=0; i--)); do
    echo "Stopping ${labels[i]} (PID ${pids[i]})"
    kill -TERM "${pids[i]}" 2>/dev/null || true
    wait "${pids[i]}" 2>/dev/null || true
  done
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

start() {
  local label="$1"
  shift
  "$@" &
  pids+=("$!")
  labels+=("${label}")
  echo "Started ${label} (PID ${pids[-1]})"
}

alive() {
  kill -0 "$1" 2>/dev/null
}

wait_tcp() {
  local label="$1" host="$2" port="$3" pid="$4"
  local attempt
  for ((attempt=0; attempt<80; attempt++)); do
    if ! alive "${pid}"; then
      echo "${label} exited before port ${port} became ready." >&2
      return 1
    fi
    if (exec 3<>"/dev/tcp/${host}/${port}") 2>/dev/null; then
      return 0
    fi
    sleep 0.25
  done
  echo "${label} did not open ${host}:${port}." >&2
  return 1
}

publisher_count() {
  local count output
  if ! grep -Fxq -- "$1" <<<"${topics}"; then
    printf '0\n'
    return 0
  fi
  output="$(timeout 10 ros2 topic info "$1" 2>/dev/null)" || return 1
  count="$(awk '/^Publisher count:/ {print $3}' <<<"${output}")"
  [[ "${count}" =~ ^[0-9]+$ ]] || return 1
  printf '%s\n' "${count}"
}

camera_frames() {
  local topic
  for topic in /image_front /image_rear; do
    echo "Waiting for a fresh ${topic} frame (up to 35 seconds)."
    # Give the type explicitly: immediately after launch, ROS discovery may
    # not know the publisher yet, but the subscriber can already wait for it.
    if ! timeout 40 ros2 topic echo "${topic}" sensor_msgs/msg/Image --once --timeout 35 \
      --field header --qos-profile sensor_data >/dev/null; then
      echo "No fresh ${topic} frame; check camera, USB and ROS domain." >&2
      return 1
    fi
  done
}

start_hmi() {
  export NVM_DIR="${NVM_DIR:-${HOME}/.nvm}"
  # shellcheck source=/dev/null
  source "${NVM_DIR}/nvm.sh"
  nvm use --silent
  exec bash tools/run_hmi_lan.sh
}

cd "${ROOT}"
export HMI_LAN_IP="${LAN_IP}"
[[ -r /opt/ros/jazzy/setup.bash ]] || { echo 'ROS Jazzy setup is missing.' >&2; exit 1; }
[[ -r "${CAMERA_SETUP}" ]] || { echo "Camera overlay is missing: ${CAMERA_SETUP}" >&2; exit 1; }
[[ -r ros2_ws/install/setup.bash ]] || { echo 'HMI ROS overlay is missing.' >&2; exit 1; }
[[ -r backend/.env ]] || { echo 'backend/.env is missing.' >&2; exit 1; }
[[ -r "${NVM_DIR:-${HOME}/.nvm}/nvm.sh" ]] || { echo 'nvm.sh is missing.' >&2; exit 1; }
[[ -x tools/ros-camera/.bin/mediamtx ]] || { echo 'MediaMTX is not installed.' >&2; exit 1; }
[[ -r "tools/ros-camera/.local/lan-${LAN_IP}.crt" && -r "tools/ros-camera/.local/lan-${LAN_IP}.key" ]] || {
  echo "LAN TLS certificate/key for ${LAN_IP} is missing." >&2
  exit 1
}
[[ "${ROSBRIDGE_BIND_ADDRESS:-127.0.0.1}" == 127.0.0.1 ]] || {
  echo 'The combined script requires rosbridge on 127.0.0.1; use the separate terminal instructions for a remote bridge.' >&2
  exit 1
}

# Avoid attaching to or stopping processes that this script did not start.
listeners="$(ss -H -lntu)" || { echo 'Cannot inspect listening ports with ss.' >&2; exit 1; }
if awk -v bridge_port="${BRIDGE_PORT}" '$5 ~ ":(3001|5173|8889|8189|5004|5006|" bridge_port ")$" {found=1} END {exit !found}' <<<"${listeners}"; then
  echo 'An HMI port is already in use; inspect ss -lntup before starting a second stack.' >&2
  exit 1
fi
if pgrep -f '[r]os_camera_gateway.py' >/dev/null || pgrep -x mediamtx >/dev/null; then
  echo 'A camera gateway or MediaMTX process already exists; inspect it before starting.' >&2
  exit 1
fi

# The camera source can be shared with another application. Never open it twice.
set +u
# shellcheck source=/dev/null
source /opt/ros/jazzy/setup.bash
# shellcheck source=/dev/null
source "${CAMERA_SETUP}"
set -u
topics="$(timeout 15 ros2 topic list)" || { echo 'Cannot inspect the ROS topic graph.' >&2; exit 1; }
front_count="$(publisher_count /image_front)" || { echo 'Cannot inspect /image_front publishers.' >&2; exit 1; }
rear_count="$(publisher_count /image_rear)" || { echo 'Cannot inspect /image_rear publishers.' >&2; exit 1; }
if ((front_count > 0 && rear_count > 0)); then
  echo 'Using the existing ROS camera publisher.'
elif ((front_count > 0 || rear_count > 0)) || pgrep -f '(^|/)intel_camera_node([[:space:]]|$)' >/dev/null; then
  echo 'Only part of the camera source is visible; check ROS domain/DDS and camera node.' >&2
  exit 1
else
  start 'S camera' ros2 launch camera camera.launch.py
fi
camera_frames

start 'R rosbridge' bash tools/run_rosbridge.sh
wait_tcp 'Rosbridge' 127.0.0.1 "${BRIDGE_PORT}" "${pids[-1]}"

start 'A backend + Vite' start_hmi
wait_tcp 'Backend' 127.0.0.1 3001 "${pids[-1]}"
wait_tcp 'Vite' "${LAN_IP}" 5173 "${pids[-1]}"

start 'B MediaMTX' bash tools/ros-camera/run_mediamtx.sh
wait_tcp 'MediaMTX' "${LAN_IP}" 8889 "${pids[-1]}"

start 'C camera gateway' python3 -u tools/ros-camera/ros_camera_gateway.py
echo "HMI ready at https://${LAN_IP}:5173/login; Ctrl+C stops processes started here."

if wait -n -p stopped_pid "${pids[@]}"; then
  status=0
else
  status=$?
fi
echo "${stopped_pid:-A service} exited (status ${status}); stopping this stack." >&2
exit 1
