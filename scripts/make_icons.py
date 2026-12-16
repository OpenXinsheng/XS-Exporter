"""生成扩展图标（512px 母版，再缩小到 Chrome 需要的尺寸）。"""

from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter


ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "icons"
SIZE = 512


def lerp(a, b, t):
    return tuple(round(x + (y - x) * t) for x, y in zip(a, b))


def make_icon():
    # 圆角方形渐变底
    bg = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    px = bg.load()
    start, end = (79, 70, 229), (14, 116, 218)
    for y in range(SIZE):
        for x in range(SIZE):
            t = (x * 0.38 + y * 0.62) / SIZE
            px[x, y] = (*lerp(start, end, t), 255)
    mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(mask).rounded_rectangle((16, 16, SIZE - 16, SIZE - 16), radius=112, fill=255)
    bg.putalpha(mask)

    # 柔和投影 + 白色文档
    shadow = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle((137, 100, 382, 445), radius=34, fill=(15, 23, 42, 100))
    shadow = shadow.filter(ImageFilter.GaussianBlur(15))
    bg.alpha_composite(shadow)

    draw = ImageDraw.Draw(bg)
    draw.rounded_rectangle((122, 72, 360, 416), radius=32, fill=(255, 255, 255, 247))
    # 折角
    draw.polygon([(286, 72), (360, 146), (286, 146)], fill=(199, 210, 254, 255))
    draw.line([(286, 72), (286, 146), (360, 146)], fill=(165, 180, 252, 255), width=5, joint="curve")

    # 文档文字线条
    for y, color, width in [(218, (165, 180, 252), 16), (256, (199, 210, 254), 14), (290, (199, 210, 254), 14)]:
        draw.rounded_rectangle((166, y - width // 2, 318 if y == 218 else 298, y + width // 2), radius=8, fill=(*color, 255))

    # Markdown 向下导出箭头
    accent = (67, 56, 202, 255)
    draw.rounded_rectangle((223, 303, 259, 352), radius=16, fill=accent)
    draw.polygon([(202, 344), (280, 344), (241, 390)], fill=accent)
    draw.rounded_rectangle((195, 391, 287, 402), radius=5, fill=accent)

    OUT.mkdir(parents=True, exist_ok=True)
    for size in (16, 32, 48, 128):
        bg.resize((size, size), Image.Resampling.LANCZOS).save(OUT / f"icon{size}.png", optimize=True)
    bg.save(OUT / "icon-master.png", optimize=True)
    print("icons written:", ", ".join(str(p.name) for p in sorted(OUT.glob("icon*.png"))))


if __name__ == "__main__":
    make_icon()
