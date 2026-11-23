#!/usr/bin/env python3
"""Check real ROS images -> production gateway -> H.264/RTP -> hardware decode.

Run the real camera publisher first; stop gateway/MediaMTX to free 5004/5006.
No ROS publishers, generated frames, robot commands or permanent recordings.
This checks camera transport, not WebRTC/browser rendering or SLAM/odometry.
"""

import argparse
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import time

import rclpy
from rclpy.qos import qos_profile_sensor_data
from sensor_msgs.msg import Image

from hardware_h264 import FPS, WIDTH, HEIGHT, check_hardware, encoder_environment
from ros_camera_gateway import CAMERAS


class CameraEvidence:
    def __init__(self, name, port, directory):
        self.name = name
        self.socket = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            self.socket.bind(("127.0.0.1", port))
        except OSError:
            self.socket.close()
            raise RuntimeError(f"Port {port} đang được dùng. Dừng gateway/MediaMTX trước test.")
        self.socket.setblocking(False)
        self.path = Path(directory) / f"{name}.h264"
        self.stream = self.path.open("wb")
        self.ros_times = []
        self.rtp_times = {}
        self.nal_types = set()
        self.fragment = None
        self.last_seq = None
        self.packet_gaps = 0

    def receive_image(self, message):
        assert message.width == WIDTH and message.height == HEIGHT
        assert message.encoding == "bgr8" and message.step == WIDTH * 3
        assert len(message.data) == HEIGHT * message.step
        assert message.header.frame_id == CAMERAS[self.name][1]
        self.ros_times.append(time.monotonic())

    def write_nal(self, nal):
        if nal:
            self.nal_types.add(nal[0] & 31)
            self.stream.write(b"\x00\x00\x00\x01" + nal)

    def drain(self):
        while True:
            try:
                packet = self.socket.recv(65536)
            except BlockingIOError:
                return
            assert len(packet) >= 12 and packet[0] >> 6 == 2
            assert packet[1] & 127 == 96
            seq = int.from_bytes(packet[2:4], "big")
            if self.last_seq is not None and seq != (self.last_seq + 1) % 65536:
                self.packet_gaps += 1
                self.fragment = None
            self.last_seq = seq
            offset = 12 + 4 * (packet[0] & 15)
            if packet[0] & 16:
                offset += 4 + 4 * int.from_bytes(packet[offset + 2:offset + 4], "big")
            end = len(packet) - (packet[-1] if packet[0] & 32 else 0)
            payload = packet[offset:end]
            if not payload:
                continue
            timestamp = int.from_bytes(packet[4:8], "big")
            if packet[1] & 128:  # Last packet of an encoded frame.
                self.rtp_times.setdefault(timestamp, time.monotonic())
            kind = payload[0] & 31
            if 1 <= kind <= 23:
                self.write_nal(payload)
            elif kind == 24:  # STAP-A: SPS/PPS and slices may share one packet.
                pos = 1
                while pos + 2 <= len(payload):
                    length = int.from_bytes(payload[pos:pos + 2], "big")
                    pos += 2
                    assert length and pos + length <= len(payload)
                    self.write_nal(payload[pos:pos + length])
                    pos += length
            elif kind == 28 and len(payload) >= 2:  # FU-A fragmented NAL.
                if payload[1] & 128:
                    self.fragment = bytearray([(payload[0] & 224) | (payload[1] & 31)])
                if self.fragment is not None:
                    self.fragment.extend(payload[2:])
                    if payload[1] & 64:
                        self.write_nal(self.fragment)
                        self.fragment = None

    def result(self, env):
        self.stream.flush()
        rates = {}
        for label, times in (("ros_fps", self.ros_times),
                             ("rtp_fps", list(self.rtp_times.values()))):
            assert len(times) >= FPS * 3, f"{self.name}: thiếu frame thật ({label})"
            rate = (len(times) - 1) / (times[-1] - times[0])
            rates[label] = round(rate, 2)
            assert FPS * 0.8 <= rate <= FPS * 1.2, f"{self.name}: {label}={rate:.2f}"
        assert {5, 7, 8} <= self.nal_types, f"{self.name}: thiếu IDR/SPS/PPS"
        assert self.packet_gaps == 0, f"{self.name}: RTP bị gián đoạn trên loopback"
        decoded = subprocess.run([
            "gst-launch-1.0", "-v", "filesrc", f"location={self.path}",
            "!", "h264parse", "!", "vah264dec",
            "!", "fakesink", "silent=false", "sync=false",
        ], env=env, capture_output=True, text=True, timeout=30)
        count = decoded.stdout.count("last-message = chain")
        assert decoded.returncode == 0 and count >= FPS * 3, (
            f"{self.name}: giải mã H.264 thất bại ({count} frames)\n{decoded.stderr}")
        assert count >= len(self.rtp_times) * 0.95, f"{self.name}: mất frame khi giải mã"
        assert "profile=(string)constrained-baseline" in decoded.stdout
        assert f"width=(int){WIDTH}" in decoded.stdout
        assert f"height=(int){HEIGHT}" in decoded.stdout
        return dict(camera=self.name, **rates, ros_frames=len(self.ros_times),
                    rtp_frames=len(self.rtp_times), decoded_frames=count,
                    nal_types=sorted(self.nal_types), packet_gaps=self.packet_gaps)

    def close(self):
        self.stream.close()
        self.socket.close()


def stop_gateway(gateway):
    if gateway and gateway.poll() is None:
        gateway.send_signal(signal.SIGINT)
        try:
            gateway.wait(timeout=8)
        except subprocess.TimeoutExpired:
            # This test owns the process group, including both encoders.
            os.killpg(gateway.pid, signal.SIGKILL)
            gateway.wait()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seconds", type=int, default=15)
    args = parser.parse_args()
    if not 10 <= args.seconds <= 60:
        parser.error("--seconds must be between 10 and 60")
    env = encoder_environment()
    check_hardware(env)
    with tempfile.TemporaryDirectory(prefix="hmi-camera-live-") as directory:
        evidence, node, gateway = [], None, None
        rclpy.init()
        try:
            for name, (_, _, port) in CAMERAS.items():
                evidence.append(CameraEvidence(name, port, directory))
            node = rclpy.create_node("hmi_camera_live_check")
            for item in evidence:
                node.create_subscription(Image, CAMERAS[item.name][0], item.receive_image,
                                         qos_profile_sensor_data)
            gateway = subprocess.Popen([sys.executable, "-u", str(
                Path(__file__).with_name("ros_camera_gateway.py"))], start_new_session=True)
            deadline = time.monotonic() + args.seconds
            while time.monotonic() < deadline:
                if gateway.poll() is not None:
                    raise RuntimeError(f"Gateway exited: {gateway.returncode}")
                rclpy.spin_once(node, timeout_sec=0.01)
                for item in evidence:
                    item.drain()
            stop_gateway(gateway)
            for item in evidence:
                item.drain()
            for item in evidence:
                print(json.dumps(item.result(env)), flush=True)
        finally:
            stop_gateway(gateway)
            for item in evidence:
                item.close()
            if node:
                node.destroy_node()
            rclpy.try_shutdown()


if __name__ == "__main__":
    main()
