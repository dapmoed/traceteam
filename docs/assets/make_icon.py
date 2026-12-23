#!/usr/bin/env python3
"""Рисует исходный знак TraceTeam (1024×1024, PNG) без внешних зависимостей.

Тот же знак, что в шапке приложения: тёмно-синий квадрат с бирюзовой
диагональю. Готовый PNG — источник для `npm run tauri -- icon`.
"""
import struct
import zlib
from pathlib import Path

SIZE = 1024
BG = (14, 32, 56, 255)
FG = (61, 198, 192, 255)
WHITE = (232, 238, 245, 255)


def write_png(path: Path, pixels: bytearray) -> None:
    raw = bytearray()
    stride = SIZE * 4
    for y in range(SIZE):
        raw.append(0)  # фильтр None
        raw.extend(pixels[y * stride:(y + 1) * stride])

    def chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    header = struct.pack(">IIBBBBB", SIZE, SIZE, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header)
    png += chunk(b"IDAT", zlib.compress(bytes(raw), 9))
    png += chunk(b"IEND", b"")
    path.write_bytes(png)


def inside_triangle(x: float, y: float, pts) -> bool:
    def sign(a, b, c):
        return (a[0] - c[0]) * (b[1] - c[1]) - (b[0] - c[0]) * (a[1] - c[1])

    d1 = sign((x, y), pts[0], pts[1])
    d2 = sign((x, y), pts[1], pts[2])
    d3 = sign((x, y), pts[2], pts[0])
    has_neg = (d1 < 0) or (d2 < 0) or (d3 < 0)
    has_pos = (d1 > 0) or (d2 > 0) or (d3 > 0)
    return not (has_neg and has_pos)


def main() -> None:
    px = bytearray()
    triangle = ((120, 120), (430, 120), (120, 430))
    for y in range(SIZE):
        for x in range(SIZE):
            color = BG
            if inside_triangle(x + 0.5, y + 0.5, triangle):
                color = FG
            # диагональная полоса в правой половине знака
            if abs((x - 560) - (y - 464)) <= 34 and 560 <= x <= 880:
                color = WHITE
            px.extend(color)
    out = Path(__file__).with_name("traceteam-icon.png")
    write_png(out, px)
    print(out)


if __name__ == "__main__":
    main()
