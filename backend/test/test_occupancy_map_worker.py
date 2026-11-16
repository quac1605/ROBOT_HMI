"""Pure encode_map tests without requiring a running ROS installation."""

import base64
import importlib.util
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import patch


def load_worker(path=None):
    rclpy = types.ModuleType("rclpy")
    executors = types.ModuleType("rclpy.executors")
    executors.ExternalShutdownException = type("ExternalShutdownException", (Exception,), {})
    qos = types.ModuleType("rclpy.qos")
    for name in ("DurabilityPolicy", "QoSProfile", "ReliabilityPolicy"):
        setattr(qos, name, object())
    nav_msgs = types.ModuleType("nav_msgs")
    nav_msg = types.ModuleType("nav_msgs.msg")
    nav_msg.OccupancyGrid = object
    module_names = {
        "rclpy": rclpy,
        "rclpy.executors": executors,
        "rclpy.qos": qos,
        "nav_msgs": nav_msgs,
        "nav_msgs.msg": nav_msg,
    }
    path = path or Path(__file__).resolve().parents[1] / "src/ros/occupancy_map_worker.py"
    spec = importlib.util.spec_from_file_location("occupancy_map_worker", path)
    module = importlib.util.module_from_spec(spec)
    with patch.dict(sys.modules, module_names):
        spec.loader.exec_module(module)
    return module


class TrackedBytes(bytes):
    def __new__(cls, value):
        result = super().__new__(cls, value)
        result.count_calls = 0
        return result

    def count(self, value):
        self.count_calls += 1
        return super().count(value)


def stamp():
    return types.SimpleNamespace(sec=0, nanosec=0)


def map_message(raw):
    orientation = types.SimpleNamespace(x=0.0, y=0.0, z=0.0, w=1.0)
    position = types.SimpleNamespace(x=0.0, y=0.0, z=0.0)
    info = types.SimpleNamespace(width=2, height=2, resolution=0.05,
                                 origin=types.SimpleNamespace(position=position, orientation=orientation),
                                 map_load_time=stamp())
    header = types.SimpleNamespace(frame_id="map", stamp=stamp())
    return types.SimpleNamespace(info=info, header=header,
                                 data=types.SimpleNamespace(tobytes=lambda: raw))


class EncodeMapTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.worker = load_worker()

    def test_new_map_counts_cells_and_emits_png(self):
        raw = TrackedBytes([255, 0, 100, 42])
        result = self.worker.encode_map(map_message(raw))
        self.assertEqual(result["contentHash"],
                         "df2464ef20d6b87d92df257e178b49458fc79541f0abf8d4ff5f7dcbd51f9d0a")
        self.assertEqual(result["counts"], {"unknown": 1, "free": 1, "occupied": 1, "other": 1})
        self.assertEqual(raw.count_calls, 3)
        self.assertTrue(base64.b64decode(result["pngBase64"]).startswith(b"\x89PNG\r\n\x1a\n"))

    def test_duplicate_map_skips_counts_but_still_validates_data(self):
        raw = TrackedBytes([255, 0, 100, 42])
        message = map_message(raw)
        revision = self.worker.encode_map(message)["revision"]
        raw.count_calls = 0
        message.header.stamp.sec = 99
        self.assertIsNone(self.worker.encode_map(message, skip_revision=revision))
        self.assertEqual(raw.count_calls, 0)

        message.data = types.SimpleNamespace(tobytes=lambda: bytes([255, 0, 100, 254]))
        with self.assertRaisesRegex(ValueError, "cell value is invalid"):
            self.worker.encode_map(message, skip_revision=revision)

    def test_cell_domain_matches_occupancy_grid_contract(self):
        for value in (*range(101), 255):
            with self.subTest(valid=value):
                self.assertIsNotNone(self.worker.encode_map(map_message(bytes([value] * 4))))
        for value in range(101, 255):
            with self.subTest(invalid=value):
                with self.assertRaisesRegex(ValueError, "cell value is invalid"):
                    self.worker.encode_map(map_message(bytes([value] * 4)))


if __name__ == "__main__":
    unittest.main()
