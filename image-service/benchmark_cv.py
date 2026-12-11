import statistics
import time

import cv2
import numpy as np

import cv_engine


def build_12mp_sample() -> bytes:
    rng = np.random.default_rng(2026)
    img = np.full((3000, 4000, 3), (35, 50, 75), dtype=np.uint8)
    for _ in range(400):
        x, y = int(rng.integers(0, 4000)), int(rng.integers(0, 3000))
        r = int(rng.integers(30, 140))
        color = (int(rng.integers(10, 40)), int(rng.integers(145, 240)), int(rng.integers(15, 55)))
        cv2.circle(img, (x, y), r, color, -1)
    ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 92])
    assert ok
    return buf.tobytes()


def main():
    raw_12mp = build_12mp_sample()
    stored_500 = [f"{i:016x}" for i in range(1, 501)]

    # Warmup
    out = cv_engine._run_local_cv(raw_12mp, stored_500, 12.9022, 77.5186, 500.0)
    ai_size = len(out["ai_jpeg"])

    times_ms = []
    for _ in range(10):
        t0 = time.perf_counter()
        cv_engine._run_local_cv(raw_12mp, stored_500, 12.9022, 77.5186, 500.0)
        times_ms.append((time.perf_counter() - t0) * 1000.0)

    print("=== GreenWatch CV Engine 12 MP Benchmark (500-hash scan) ===")
    print(f"Input 12 MP JPEG size : {len(raw_12mp) / 1024:.1f} KB")
    print(f"AI-bound JPEG size    : {ai_size / 1024:.1f} KB ({(1 - ai_size / len(raw_12mp)) * 100:.1f}% smaller)")
    print(f"Blur score            : {out['blur_score']}")
    print(f"Foliage ExG+VARI %    : {out['foliage_pct']}%")
    print(f"Median local CV time  : {statistics.median(times_ms):.1f} ms")
    print(f"Min / Max time        : {min(times_ms):.1f} ms / {max(times_ms):.1f} ms")


if __name__ == "__main__":
    main()
