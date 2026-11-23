"""Intel VA-API pipeline shared by the gateway and hardware preflight.

Only the encoder uses the GPU; ROS deserialization and BGR -> NV12 conversion
still use CPU. No software encoder or generated image source is provided.
"""

import os
from pathlib import Path
import shutil
import subprocess
import sys

WIDTH, HEIGHT, FPS = 640, 360, 15
BITRATE_KBPS = 700
RUNTIME = Path(__file__).resolve().parent / ".local" / "h264-runtime"


def encoder_environment():
    env = os.environ.copy()
    # Optional Ubuntu packages extracted locally by install_h264_runtime.sh.
    # These variables apply only to GStreamer children, not ROS/DDS or the OS.
    if RUNTIME.is_dir():
        libraries = RUNTIME / "root/usr/lib/x86_64-linux-gnu"
        for key, path in (("LD_LIBRARY_PATH", libraries),
                          ("GST_PLUGIN_PATH", RUNTIME / "plugins")):
            env[key] = str(path) + (":" + env[key] if env.get(key) else "")
        env["GST_REGISTRY"] = str(RUNTIME / "registry.bin")
    return env


def check_hardware(env):
    """Check real device access and installed elements without generating frames."""
    if not any(os.access(path, os.R_OK | os.W_OK)
               for path in Path("/dev/dri").glob("renderD*")):
        raise RuntimeError("Không truy cập được GPU /dev/dri/renderD*. "
                           "Chạy trên máy robot với quyền render device.")
    for executable in ("gst-launch-1.0", "gst-inspect-1.0"):
        if not shutil.which(executable):
            raise RuntimeError(f"Thiếu {executable}; cần gstreamer1.0-tools.")
    for element in ("fdsrc", "rawvideoparse", "videoconvert", "vah264enc",
                    "h264parse", "rtph264pay", "udpsink"):
        result = subprocess.run(["gst-inspect-1.0", element], env=env,
                                capture_output=True, text=True, timeout=15)
        if result.returncode:
            raise RuntimeError(
                f"Không dùng được {element}. Cần plugin VA-API và Intel media driver; "
                "chạy bash tools/ros-camera/install_h264_runtime.sh nếu thiếu plugin. "
                f"Không fallback CPU.\n{result.stderr.strip()}")
        if element == "vah264enc" and "constrained-baseline" not in result.stdout:
            raise RuntimeError("GPU không cung cấp H.264 constrained-baseline cho WebRTC.")


def encoder_command(port):
    # VA bitrate uses kbps (VP8 previously used bits/s). Baseline, no B-frames,
    # one IDR/second and in-band SPS/PPS let a new WebRTC viewer decode promptly.
    return [
        "gst-launch-1.0", "-q", "fdsrc", "fd=0", "do-timestamp=true",
        "!", "rawvideoparse", "format=bgr", f"width={WIDTH}",
        f"height={HEIGHT}", f"framerate={FPS}/1",
        "!", "videoconvert", "n-threads=1", "!", "video/x-raw,format=NV12",
        "!", "vah264enc", f"bitrate={BITRATE_KBPS}", "rate-control=cbr",
        f"key-int-max={FPS}", "b-frames=0", "cabac=false", "dct8x8=false",
        "!", "video/x-h264,profile=constrained-baseline",
        "!", "h264parse",
        "!", "rtph264pay", "pt=96", "config-interval=-1",
        "aggregate-mode=zero-latency", "mtu=1200",
        "!", "udpsink", "host=127.0.0.1", f"port={port}",
        "sync=false", "async=false",
    ]


if __name__ == "__main__":
    try:
        check_hardware(encoder_environment())
    except (RuntimeError, OSError, subprocess.TimeoutExpired) as error:
        sys.exit(str(error))
    print("GPU và plugin H.264 sẵn sàng. Cần ảnh ROS thật để kiểm chứng mã hóa/WebRTC.")
