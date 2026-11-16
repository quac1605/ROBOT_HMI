"""Pure worker benchmark with ROS imports stubbed; no ROS node or command is started."""
import importlib.util
import json
from pathlib import Path
import resource
import random
import statistics
import sys
import time

root = Path(sys.argv[1]).resolve()
spec = importlib.util.spec_from_file_location("worker_tests", root / "backend/test/test_occupancy_map_worker.py")
tests = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tests)
worker = tests.load_worker(root / "backend/src/ros/occupancy_map_worker.py")
pattern = sys.argv[2] if len(sys.argv) > 2 else 'patterned'
raw = (random.Random(42).randbytes(12_000_000).translate(
    bytes(255 if i % 102 == 101 else i % 102 for i in range(256)))
    if pattern == 'noise' else bytes([255, 0, 100, 42]) * 3_000_000)
message = tests.map_message(raw)
message.info.width, message.info.height = 4000, 3000
first = worker.encode_map(message)
results = {}
for label, skip in [("new", None), ("duplicate", first["revision"]), ("after_source_lost", None)]:
    samples = []
    for _ in range(7):
        start, cpu = time.perf_counter(), time.process_time()
        result = worker.encode_map(message, skip_revision=skip)
        samples.append({"ms": (time.perf_counter() - start) * 1000,
                        "cpuMs": (time.process_time() - cpu) * 1000})
    results[label] = {"samples": samples, "medianMs": statistics.median(s["ms"] for s in samples),
                      "pngBase64Bytes": len(result["pngBase64"]) if result else 0}
print(json.dumps({"cells": len(raw), "pattern": pattern, "results": results,
                  "maxRssKiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss}))
