"""Regenerate web/material-lens.png from an original rounded lens profile."""
import math
from pathlib import Path
import struct
import zlib

N = 144
radius = 0.125
rim = 0.145
data = bytearray()
for iy in range(N):
    data.append(0)  # PNG filter: none
    y = (iy + 0.5) / N - 0.5
    for ix in range(N):
        x = (ix + 0.5) / N - 0.5
        qx = abs(x) - (0.5 - radius)
        qy = abs(y) - (0.5 - radius)
        px, py = max(qx, 0), max(qy, 0)
        hyp = math.hypot(px, py)
        distance = radius - hyp - min(max(qx, qy), 0)
        if hyp:
            nx, ny = px / hyp, py / hyp
        else:
            nx, ny = (1, 0) if qx > qy else (0, 1)
        # Clear center, inward radial distortion strongest in the rolled rim.
        u = min(1.0, max(0.0, 1 - distance / rim))
        shift = u * u * (3 - 2 * u) * 118
        data.extend((round(128 - math.copysign(nx, x) * shift),
                     round(128 - math.copysign(ny, y) * shift), 128))


def chunk(tag, payload):
    return (struct.pack('!I', len(payload)) + tag + payload
            + struct.pack('!I', zlib.crc32(tag + payload)))


png = (b'\x89PNG\r\n\x1a\n'
       + chunk(b'IHDR', struct.pack('!2I5B', N, N, 8, 2, 0, 0, 0))
       + chunk(b'sRGB', b'\x00')
       + chunk(b'IDAT', zlib.compress(bytes(data), 9))
       + chunk(b'IEND', b''))
Path(__file__).resolve().parents[1].joinpath('web/material-lens.png').write_bytes(png)
