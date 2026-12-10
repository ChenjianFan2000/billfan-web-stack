"""Local, branded QR cards. Artwork stays outside an intact four-module quiet zone."""
from functools import lru_cache
import io
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
import segno

BASE = Path(__file__).parent
PUBLIC_ORIGIN = "https://vote.billfan.cn"
BRAND = "#991401"
PAPER = "#fffaf3"


@lru_cache(maxsize=8)
def font(size):
    return ImageFont.truetype(str(BASE / "resources/NotoSansSC-Regular.otf"), size)


def centered(draw, text, y, size, *, color=BRAND, width=850):
    face = font(size)
    while draw.textbbox((0, 0), text, font=face)[2] > width and size > 24:
        size -= 2
        face = font(size)
    if draw.textbbox((0, 0), text, font=face)[2] > width:
        while text and draw.textbbox((0, 0), text + "…", font=face)[2] > width:
            text = text[:-1]
        text += "…"
    draw.text((480, y), text, fill=color, font=face, anchor="mt")


@lru_cache(maxsize=64)
def render(slug: str, title: str) -> bytes:
    url = PUBLIC_ORIGIN + "/s/" + slug
    image = Image.new("RGB", (960, 1200), PAPER)
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((15, 15, 945, 1185), radius=42, outline=BRAND, width=4)
    draw.rounded_rectangle((38, 38, 922, 242), radius=26, fill=BRAND)
    # Crop only blank margins from the supplied logo and mascot artwork.
    with Image.open(BASE / "static/assets/brand-logo.jpg") as source:
        logo = source.crop((0, 500, 1279, 1779)).resize((166, 166), Image.Resampling.LANCZOS)
    mask = Image.new("L", (166, 166))
    ImageDraw.Draw(mask).ellipse((0, 0, 165, 165), fill=255)
    image.paste(logo, (74, 57), mask)
    draw.text((276, 80), "旦口喜剧", fill=PAPER, font=font(57))
    draw.text((280, 163), "DANKOU  /  LIVE VOTING", fill="#ffd766", font=font(24))
    centered(draw, title, 271, 43)
    centered(draw, "你的这一票，让快乐被看见", 337, 25, color="#805520")
    # H correction, square modules and a full white border remain untouched.
    qr = segno.make_qr(url, error="h", boost_error=False)
    modules = qr.symbol_size(scale=1, border=4)[0]
    scale = max(1, 590 // modules)
    stream = io.BytesIO()
    qr.save(stream, kind="png", scale=scale, border=4, dark=BRAND, light="white")
    stream.seek(0)
    code = Image.open(stream).convert("RGB")
    x, y = (960 - code.width) // 2, 396 + (590 - code.height) // 2
    draw.rounded_rectangle((167, 382, 793, 1000), radius=25, fill="white", outline="#e5c8a2", width=3)
    image.paste(code, (x, y))
    # Small mascot sticker in the margin never overlaps the QR symbol or quiet zone.
    with Image.open(BASE / "static/assets/mascot-jump.jpg") as source:
        mascot = source.crop((170, 125, 665, 665)).convert("RGBA")
    alpha = mascot.getchannel("A")
    pixels = mascot.load()
    alpha_pixels = alpha.load()
    for row in range(mascot.height):
        for col in range(mascot.width):
            r, g, b, _ = pixels[col, row]
            alpha_pixels[col, row] = min(255, max(0, (255 - min(r, g, b)) * 8))
    mascot.putalpha(alpha)
    mascot.thumbnail((142, 164), Image.Resampling.LANCZOS)
    image.paste(mascot, (795, 823), mascot)
    centered(draw, "微信扫一扫 · 进入本场投票", 1023, 31)
    centered(draw, url, 1086, 22, color="#805520", width=860)
    draw.line((288, 1151, 672, 1151), fill="#ffd766", width=5)
    output = io.BytesIO()
    image.save(output, format="PNG", optimize=True)
    return output.getvalue()
