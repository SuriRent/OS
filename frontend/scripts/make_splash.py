"""Generate a branded SuriRent Kiosk splash (SR badge) with no Emergent branding."""
from PIL import Image, ImageDraw, ImageFont

NAVY = (11, 18, 32, 255)      # #0B1220
ORANGE = (242, 101, 34, 255)  # #F26522
WHITE = (255, 255, 255, 255)

SIZE = 512
img = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))  # transparent
d = ImageDraw.Draw(img)

# Rounded square badge
pad = 56
radius = 110
d.rounded_rectangle([pad, pad, SIZE - pad, SIZE - pad], radius=radius, fill=NAVY, outline=ORANGE, width=14)

# "SR" text
text = "SR"
font = None
for path in [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/freefont/FreeSansBold.ttf",
]:
    try:
        font = ImageFont.truetype(path, 220)
        break
    except Exception:
        continue
if font is None:
    font = ImageFont.load_default()

bbox = d.textbbox((0, 0), text, font=font)
tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
d.text(((SIZE - tw) / 2 - bbox[0], (SIZE - th) / 2 - bbox[1]), text, font=font, fill=ORANGE)

img.save("assets/images/splash-image.png")
print("wrote assets/images/splash-image.png")
