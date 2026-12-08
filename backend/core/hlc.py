"""Generate lexically sortable M1 hybrid logical timestamps."""

import re
from threading import Lock
from time import time_ns

DEVICE_ID = r"[A-Za-z0-9_-]{1,64}"
STAMP = re.compile(rf"([0-9]{{13}})-([0-9]{{4}})-{DEVICE_ID}")


def _clock_parts(stamp: str | None) -> tuple[int, int]:
    if not stamp:
        return (0, 0)
    if match := STAMP.fullmatch(stamp):
        return (int(match[1]), int(match[2]))
    raise ValueError("Invalid stored DAAM hybrid logical timestamp")


class HybridLogicalClock:
    def __init__(self, device_id: str, last_hlc: str | None = None):
        if re.fullmatch(DEVICE_ID, device_id) is None:
            raise ValueError("Invalid DAAM device id")
        self.device_id = device_id
        self._last = _clock_parts(last_hlc)
        self._lock = Lock()

    def next(self, last_hlc: str | None = None) -> str:
        with self._lock:
            wall_ms, counter = max(self._last, _clock_parts(last_hlc))
            now_ms = time_ns() // 1_000_000
            if now_ms > wall_ms:
                wall_ms, counter = now_ms, 0
            elif counter == 9999:
                wall_ms, counter = wall_ms + 1, 0
            else:
                counter += 1
            if not 0 <= wall_ms < 10**13:
                raise OverflowError("DAAM hybrid logical timestamp is out of range")
            self._last = (wall_ms, counter)
            return f"{wall_ms:013d}-{counter:04d}-{self.device_id}"
