#!/usr/bin/env bash
set -eo pipefail

readonly ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
readonly ROS_SETUP=/opt/ros/jazzy/setup.bash
readonly HMI_SETUP="${ROOT}/ros2_ws/install/setup.bash"
readonly BIND_ADDRESS="${ROSBRIDGE_BIND_ADDRESS:-127.0.0.1}"
readonly PORT="${ROSBRIDGE_PORT:-9090}"

python3 - "${BIND_ADDRESS}" "${PORT}" <<'PY'
import ipaddress
import sys

try:
    ipaddress.IPv4Address(sys.argv[1])
    port = int(sys.argv[2])
    if not 1 <= port <= 65535:
        raise ValueError
except ValueError:
    raise SystemExit('ROSBRIDGE_BIND_ADDRESS must be IPv4 and ROSBRIDGE_PORT must be 1..65535')
PY

if [[ ! -r "${ROS_SETUP}" ]]; then
  echo "Missing ROS 2 Jazzy setup: ${ROS_SETUP}" >&2
  exit 1
fi
if [[ ! -r "${HMI_SETUP}" ]]; then
  echo "Missing ROBOT_HMI ROS overlay: ${HMI_SETUP}; build robot_hmi_msgs first." >&2
  exit 1
fi

# Source both environments here so rosbridge can resolve the custom CmdIn type.
# ROS_DOMAIN_ID and RMW_IMPLEMENTATION are inherited from the terminal.
# shellcheck source=/dev/null
source "${ROS_SETUP}"
# shellcheck source=/dev/null
source "${HMI_SETUP}"
set -u

if [[ "${ROS_DISTRO:-}" != jazzy ]] || ! ros2 interface show robot_hmi_msgs/msg/CmdIn >/dev/null; then
  echo 'ROS 2 Jazzy or robot_hmi_msgs/msg/CmdIn is unavailable in this environment.' >&2
  exit 1
fi

echo "Starting one rosbridge on ${BIND_ADDRESS}:${PORT} (ROS_DOMAIN_ID=${ROS_DOMAIN_ID:-0})."
exec ros2 launch rosbridge_server rosbridge_websocket_launch.xml \
  "address:=${BIND_ADDRESS}" "port:=${PORT}"
