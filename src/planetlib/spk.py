"""Inspect a local JPL planetary SPK before offering it as an ephemeris."""

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
from jplephem.spk import SPK


# Body chains used by Astropy for the Sun, Earth, Moon, Mercury, Venus and Mars.
REQUIRED = ((0, 10), (0, 3), (3, 399), (3, 301), (0, 1), (1, 199), (0, 2), (2, 299), (0, 4))
J2000 = datetime(2000, 1, 1, 12, tzinfo=timezone.utc)
# Neptune's apparent position can require over four hours of light travel.
# The atlas queries a retarded time at the start, but only UTC -> TDB at the end.
OUTER_MARGIN_DAYS = 0.25
MARGIN_DAYS = 0.05


@dataclass(frozen=True)
class EphemerisKernel:
    path: Path
    name: str
    start: datetime
    end: datetime
    custom: bool

    @classmethod
    def open(cls, path, name=None, custom=False):
        path = Path(path).resolve()
        if path.suffix.lower() != ".bsp":
            raise ValueError("请选择 JPL 行星星历 .bsp 文件")
        try:
            with SPK.open(str(path)) as spk:
                segments = [spk[pair] for pair in REQUIRED]
                if any(segment.frame != 1 or segment.data_type not in (2, 3) for segment in segments):
                    raise ValueError("星历需要 ICRF 坐标与 SPK 2/3 型数据段")
                start = max(segment.start_jd for segment in segments)
                end = min(segment.end_jd for segment in segments)
                margin = OUTER_MARGIN_DAYS if (0, 8) in spk.pairs else MARGIN_DAYS
                if not np.isfinite([start, end]).all() or end - start < 0.2:
                    raise ValueError("星历各天体的数据段没有共同覆盖时段")
                for segment in segments:
                    if not np.isfinite(segment.compute((start + end) / 2)).all():
                        raise ValueError("星历数据段包含无效值")
        except KeyError as error:
            raise ValueError("星历必须包含太阳、地球、月球、水星、金星和火星的位置数据") from error
        except (OSError, TypeError, OverflowError, AssertionError) as error:
            raise ValueError("无法读取 SPK 星历文件") from error
        # Leave room at the ends for light-time iteration and the UTC/TDB offset.
        # At times outside Python's calendar cap these at the application's bounds.
        lower = max(start + margin, 2378496.5)  # 1800-01-01
        upper = min(end - MARGIN_DAYS, 2524958.5)  # 2201-01-01
        if lower >= upper:
            raise ValueError("星历未覆盖应用支持的 1800 至 2200 年")
        return cls(path, name or path.name, J2000 + timedelta(days=lower - 2451545.0),
                   J2000 + timedelta(days=upper - 2451545.0), custom)

    @property
    def last_date(self):
        return (self.end - timedelta(microseconds=1)).date()

    def check_date(self, when):
        if not self.start <= when < self.end:
            raise ValueError(f"当前星历的可用日期约为 {self.start.date()} 至 {self.last_date}（UTC）")

    def metadata(self):
        return {"name": self.name, "start": self.start.date().isoformat(),
                "end": self.last_date.isoformat(), "custom": self.custom}
