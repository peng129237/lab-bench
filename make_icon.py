"""画出实验登记本的图标。运行后覆盖 static/app.png 和 static/app.ico。"""

import struct
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "static"


def draw(size):
    image = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    pen = ImageDraw.Draw(image)
    edge = max(1, round(size * 0.04))
    pen.rounded_rectangle(
        (edge, edge, size - edge - 1, size - edge - 1),
        radius=round(size * 0.22),
        fill=(28, 72, 98, 255),
    )
    left = round(size * 0.30)
    right = round(size * 0.70)
    top = round(size * 0.18)
    bottom = round(size * 0.80)
    radius = max(2, round(size * 0.08))
    pen.rounded_rectangle((left, top, right, bottom), radius=radius, fill=(244, 249, 252, 255))
    liquid_top = round(size * 0.50)
    pen.rounded_rectangle((left, liquid_top, right, bottom), radius=radius, fill=(126, 186, 198, 255))
    pen.rectangle((left, liquid_top, right, liquid_top + radius), fill=(126, 186, 198, 255))
    cap_left = round(size * 0.36)
    cap_right = round(size * 0.64)
    cap_top = round(size * 0.12)
    cap_bottom = round(size * 0.22)
    pen.rounded_rectangle((cap_left, cap_top, cap_right, cap_bottom), radius=max(1, size // 32), fill=(232, 241, 246, 255))
    return image


def dib(image):
    size = image.width
    pixels = image.tobytes("raw", "BGRA")
    rows = [pixels[y * size * 4 : (y + 1) * size * 4] for y in range(size - 1, -1, -1)]
    xor_bitmap = b"".join(rows)
    mask_row = ((size + 31) // 32) * 4
    and_mask = b"\x00" * (mask_row * size)
    header = struct.pack(
        "<IiiHHIIiiII",
        40,
        size,
        size * 2,
        1,
        32,
        0,
        len(xor_bitmap) + len(and_mask),
        0,
        0,
        0,
        0,
    )
    return header + xor_bitmap + and_mask


def write_ico(path, images):
    count = len(images)
    header = struct.pack("<HHH", 0, 1, count)
    entries = b""
    payload = b""
    offset = 6 + 16 * count
    for image in images:
        bitmap = dib(image)
        width = 0 if image.width == 256 else image.width
        height = 0 if image.height == 256 else image.height
        entries += struct.pack("<BBBBHHII", width, height, 0, 0, 1, 32, len(bitmap), offset)
        payload += bitmap
        offset += len(bitmap)
    path.write_bytes(header + entries + payload)


def main():
    OUT.mkdir(exist_ok=True)
    sizes = [16, 24, 32, 48, 64, 128, 256]
    images = [draw(size) for size in sizes]
    images[-1].save(OUT / "app.png")
    write_ico(OUT / "app.ico", images)


if __name__ == "__main__":
    main()
