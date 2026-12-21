#!/usr/bin/env python3
"""
Media Asset Pipeline (`scripts/build_media.py`).
- Builds noir/black monochrome cover motion assets from
  `backup/v1-before-catalogue-renewal:assets/home-motion/{landscape,sprites}.webp`:
    - `assets/home-motion/landscape-black.webp` (1586x992 RGB, zero EXIF/XMP/IPTC)
    - `assets/home-motion/sprites-black.webp`   (1536x1024 RGBA, zero EXIF/XMP/IPTC)
- Builds monochrome portrait (`assets/profile-bw.webp`), apple-touch-icon,
  and updated black monochrome OG image (`assets/og-catalogue.png`).
- Strips ALL EXIF/XMP/IPTC metadata from every output file.
"""

import io
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageEnhance, ImageFont, ImageOps

REPO_ROOT = Path(__file__).resolve().parent.parent
HOME_MOTION_DIR = REPO_ROOT / "assets" / "home-motion"
FONT_DIR = Path("/Users/kimwonho/Library/Fonts")


def clamp(v: float, lo: int = 0, hi: int = 255) -> int:
    iv = int(round(v))
    return lo if iv < lo else (hi if iv > hi else iv)


def clean_save_webp(im: Image.Image, dest: Path, max_edge: int | None = None, quality: int = 88, keep_alpha: bool = False) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    im = ImageOps.exif_transpose(im)
    if keep_alpha:
        if im.mode != "RGBA":
            im = im.convert("RGBA")
    else:
        if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
            bg = Image.new("RGB", im.size, (255, 255, 255))
            rgba = im.convert("RGBA")
            bg.paste(rgba, mask=rgba.split()[3])
            im = bg
        elif im.mode != "RGB":
            im = im.convert("RGB")
    if max_edge is not None:
        w, h = im.size
        if max(w, h) > max_edge:
            scale = max_edge / float(max(w, h))
            im = im.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.Resampling.LANCZOS)
    clean = Image.frombytes(im.mode, im.size, im.tobytes())
    clean.save(dest, format="WEBP", quality=quality, method=6)


def clean_save_png(im: Image.Image, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if im.mode != "RGB":
        im = im.convert("RGB")
    clean = Image.frombytes(im.mode, im.size, im.tobytes())
    clean.save(dest, format="PNG", optimize=True)


def git_show_bytes(spec: str) -> bytes:
    return subprocess.check_output(["git", "-C", str(REPO_ROOT), "show", spec])


def build_black_landscape() -> Image.Image:
    raw = git_show_bytes("backup/v1-before-catalogue-renewal:assets/home-motion/landscape.webp")
    im = Image.open(io.BytesIO(raw)).convert("RGB")
    w, h = im.size
    src = im.load()
    out = Image.new("RGB", (w, h))
    dst = out.load()

    for y in range(h):
        ny = y / float(h)
        for x in range(w):
            nx = x / float(w)
            r, g, b = src[x, y]
            mx = max(r, g, b)
            mn = min(r, g, b)
            sat = (mx - mn) / float(mx) if mx else 0.0
            lum = 0.299 * r + 0.587 * g + 0.114 * b

            # Meadow horizon slope: left side meadow starts around ny=0.80, right side rises to ny=0.46
            meadow_top = 0.80 - 0.35 * nx

            # 1. Foreground bright flowers (strictly on the meadow slope, never in sky/clouds)
            is_flower = (
                ny > meadow_top
                and (
                    (r > g + 16 and mx > 130)
                    or (r > 205 and g > 175 and b < 175)
                    or (r > 212 and g > 212 and b > 205)
                    or (b > g + 16 and r > 125 and ny > 0.72)
                )
            )

            # 2. Blue daytime sky vs lower-left lake vs clouds (above meadow slope)
            is_blue = b > r + 24 and b >= g and b > 95 and not (g > b - 4 and g > r + 25)
            is_lake = is_blue and ny > 0.67 and nx < 0.36
            is_cloud = (
                ny < meadow_top + 0.04
                and not is_flower
                and b >= r - 12
                and (
                    (lum > 180 and sat < 0.44)
                    or (r > 132 and g > 176 and b > 212 and sat < 0.48)
                )
            )
            is_sky = is_blue and not is_lake and not is_cloud and ny < meadow_top + 0.04

            # 3. Tree trunk / wooden fence (warm brown)
            is_wood = r > g + 8 and g > b + 6 and r < 218 and sat > 0.22 and not is_flower

            # 4. Distant misty mountains (muted cyan/slate around horizon left-center)
            is_mountain = (
                0.56 <= ny <= 0.76
                and nx < 0.55
                and b >= r + 5
                and g >= r
                and sat < 0.52
                and not is_lake
                and not is_cloud
            )

            if is_sky:
                # Deep obsidian black zenith (#090909) -> subtle atmospheric charcoal near horizon (#191919)
                # Slightly lighter right behind the person/ridge so silhouettes separate cleanly
                horizon_lift = max(0.0, (ny - 0.12) / 0.62) ** 1.35 * 14.0
                v = clamp(8.5 + horizon_lift + (lum - 135.0) * 0.04, 7, 26)
            elif is_cloud:
                # Smooth dark charcoal clouds (#202020 shadow -> #4C4C4C highlight) with no threshold jumps
                t = max(0.0, min(1.0, (lum - 155.0) / 100.0))
                v = clamp(26.0 + t * 50.0, 22, 78)
            elif is_lake:
                # Dark obsidian lake with subtle silver sheen
                t = max(0.0, min(1.0, (lum - 85.0) / 150.0))
                v = clamp(18.0 + t * 38.0, 16, 62)
            elif is_mountain:
                # Dark layered monochrome ridge silhouettes
                t = max(0.0, min(1.0, (lum - 80.0) / 140.0))
                v = clamp(20.0 + t * 28.0, 18, 52)
            elif is_flower:
                # Subtle nocturnal silver-gray petals so they read poetically without overpowering rabbits
                t = max(0.0, min(1.0, (lum - 110.0) / 145.0))
                v = clamp(88.0 + t * 76.0, 82, 168)
            elif is_wood:
                # Tree bark & wooden fence in weathered graphite
                t = max(0.0, min(1.0, (lum - 55.0) / 145.0))
                v = clamp(24.0 + t * 62.0, 20, 92)
            else:
                # Meadow grass, bushes, and tree foliage: matte dark monochrome relief (#121212 -> #4A4A4A)
                # Preserves every pixel-art tuft & lighting gradation while keeping white rabbits > 9:1 contrast
                t = max(0.0, min(1.0, (lum - 48.0) / 162.0))
                # Gentle S-curve for rich pixel contrast
                t_curved = t * t * (3.0 - 2.0 * t)
                v = clamp(15.0 + t_curved * 58.0, 12, 78)

            dst[x, y] = (v, v, v)

    dest = HOME_MOTION_DIR / "landscape-black.webp"
    clean_save_webp(out, dest, max_edge=None, quality=90, keep_alpha=False)
    print(f"  [home-motion] {dest.relative_to(REPO_ROOT)} ({out.size})")
    return out


def build_black_sprites() -> Image.Image:
    raw = git_show_bytes("backup/v1-before-catalogue-renewal:assets/home-motion/sprites.webp")
    im = Image.open(io.BytesIO(raw)).convert("RGBA")
    w, h = im.size
    src = im.load()
    out = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    dst = out.load()

    for y in range(h):
        is_person = y < 610
        for x in range(w):
            r, g, b, a = src[x, y]
            if a == 0:
                continue
            mx = max(r, g, b)
            mn = min(r, g, b)
            sat = (mx - mn) / float(mx) if mx else 0.0
            lum = 0.299 * r + 0.587 * g + 0.114 * b

            if is_person:
                # Pure achromatic monochrome running figure tuned for black meadow contrast
                if lum < 28:
                    # Crisp outer ink outline
                    v = 10
                elif b > r + 18 and lum < 175:
                    # Eyes behind glasses -> expressive charcoal iris
                    v = clamp(42.0 + (lum - 50.0) * 0.45, 36, 98)
                elif lum < 92 and sat < 0.25:
                    # Black hair & black sweater -> lifted rich graphite so texture & silhouette pop against black sky
                    t = max(0.0, min(1.0, (lum - 28.0) / 64.0))
                    v = clamp(44.0 + t * 50.0, 42, 98)
                elif r > g > b and lum < 172 and sat > 0.20:
                    # Khaki pants -> crisp mid-bright gray so legs stand out against dark grass
                    t = max(0.0, min(1.0, (lum - 70.0) / 102.0))
                    v = clamp(128.0 + t * 58.0, 122, 188)
                elif r > g and lum >= 140 and sat > 0.14:
                    # Skin (face, ears, hands) -> bright luminous monochrome silver-ivory
                    t = max(0.0, min(1.0, (lum - 140.0) / 105.0))
                    v = clamp(192.0 + t * 50.0, 186, 244)
                else:
                    # White collar, hem, sneaker accents, lens highlights
                    v = clamp(lum * 0.98 + 6.0, 18, 250)
            else:
                # Rabbits (Row 1): bright moonlit silver-white fur with crisp black ink outlines, zero pink/red
                if lum < 55:
                    v = 10
                elif r > g + 35 and lum < 145:
                    # Mouth / dark eye shading -> deep charcoal
                    v = clamp(32.0 + lum * 0.18, 24, 58)
                elif r > g + 14 and lum >= 145:
                    # Pink inner ear & blush cheeks -> soft cool silver-gray
                    t = max(0.0, min(1.0, (lum - 145.0) / 100.0))
                    v = clamp(168.0 + t * 44.0, 162, 214)
                else:
                    # White fur & subtle belly shadows
                    t = max(0.0, min(1.0, (lum - 150.0) / 105.0))
                    v = clamp(194.0 + t * 58.0, 180, 252)

            dst[x, y] = (v, v, v, a)

    dest = HOME_MOTION_DIR / "sprites-black.webp"
    clean_save_webp(out, dest, max_edge=None, quality=92, keep_alpha=True)
    print(f"  [home-motion] {dest.relative_to(REPO_ROOT)} ({out.size})")
    return out


def build_profile_bw() -> None:
    raw = git_show_bytes("backup/v1-before-catalogue-renewal:profile.jpg")
    im = Image.open(io.BytesIO(raw))
    im = ImageOps.exif_transpose(im).convert("L")
    im = ImageEnhance.Contrast(im).enhance(1.12)
    clean_save_webp(im, REPO_ROOT / "assets" / "profile-bw.webp", max_edge=900, quality=88)
    print("  [asset] assets/profile-bw.webp")


def find_font(candidates: list[str], size: int) -> ImageFont.FreeTypeFont:
    for name in candidates:
        p = FONT_DIR / name
        if p.exists():
            return ImageFont.truetype(str(p), size=size)
    return ImageFont.load_default()


def build_apple_touch_icon() -> None:
    size = 180
    im = Image.new("RGB", (size, size), (14, 14, 14))
    draw = ImageDraw.Draw(im)
    draw.rectangle([0, 0, 90, size], fill=(14, 14, 14))
    draw.rectangle([90, 0, 135, size], fill=(20, 20, 20))
    draw.rectangle([135, 0, size, size], fill=(26, 26, 26))
    draw.line([(90, 0), (90, size)], fill=(48, 48, 48), width=1)
    draw.line([(135, 0), (135, size)], fill=(48, 48, 48), width=1)

    font_big = find_font(["KoPub Dotum_Pro Bold.otf", "KoPub Dotum Bold.ttf"], 54)
    font_sub = find_font(["KoPub Dotum_Pro Medium.otf", "KoPub Dotum Medium.ttf"], 15)

    draw.text((22, 46), "김", font=font_big, fill=(255, 255, 255))
    draw.text((22, 118), "KWH", font=font_sub, fill=(184, 184, 184))

    for out in [REPO_ROOT / "assets" / "apple-touch-icon.png", REPO_ROOT / "apple-touch-icon.png"]:
        clean_save_png(im, out)
        print(f"  [asset] {out.relative_to(REPO_ROOT)}")


def composite_cover_preview(landscape: Image.Image, sprites: Image.Image, dest: Path) -> None:
    """Render an inspection preview of the black meadow with person + 5 rabbits."""
    canvas = landscape.copy().convert("RGBA")
    W, H = canvas.size
    # Exact frame 0 for person, staggered frames 0..3 for 5 rabbits
    actors = [
        # (is_person, frame, left%, top%, width%, height%)
        (True, 0, 0.551, 0.344, 0.16, 0.40),
        (False, 0, 0.136, 0.730, 0.092, 0.1472),
        (False, 1, 0.301, 0.671, 0.097, 0.1552),
        (False, 2, 0.434, 0.731, 0.100, 0.1600),
        (False, 3, 0.702, 0.710, 0.097, 0.1552),
        (False, 1, 0.820, 0.621, 0.100, 0.1600),
    ]
    for is_person, frame, lx, ty, ww, hh in actors:
        # Exact sprite sheet geometry: person = 384x600 (y=0..600), rabbit = 384x384 (y=640..1024)
        y_src0, y_src1 = (0, 600) if is_person else (640, 1024)
        cell = sprites.crop((frame * 384, y_src0, (frame + 1) * 384, y_src1))
        aw = int(round(W * ww))
        ah = int(round(H * hh))
        resized = cell.resize((aw, ah), Image.Resampling.NEAREST)
        x0 = int(round(W * lx))
        y0 = int(round(H * ty))
        canvas.alpha_composite(resized, (x0, y0))
    dest.parent.mkdir(parents=True, exist_ok=True)
    clean_save_png(canvas.convert("RGB"), dest)
    print(f"  [preview] {dest}")


def build_og_image(landscape: Image.Image, sprites: Image.Image) -> None:
    W, H = 1200, 630
    im = Image.new("RGB", (W, H), (13, 13, 15))
    draw = ImageDraw.Draw(im)

    # 3-band black monochrome architecture (50% / 25% / 25%)
    draw.rectangle([0, 0, 600, H], fill=(13, 13, 15))
    draw.rectangle([600, 0, 900, H], fill=(19, 19, 21))
    draw.rectangle([900, 0, W, H], fill=(24, 24, 27))

    # Right 50% (x=600..1200, y=74..630): black meadow vignette with running poet & rabbits
    scene_box = (600, 74, W, H)
    tw, th = W - 600, H - 74
    # Build miniature black scene with person & rabbits
    scene_full = landscape.copy().convert("RGBA")
    sw, sh = scene_full.size
    for is_person, frame, lx, ty, ww, hh in [
        (True, 0, 0.551, 0.344, 0.16, 0.40),
        (False, 0, 0.136, 0.730, 0.092, 0.1472),
        (False, 1, 0.301, 0.671, 0.097, 0.1552),
        (False, 2, 0.434, 0.731, 0.100, 0.1600),
        (False, 3, 0.702, 0.710, 0.097, 0.1552),
        (False, 1, 0.820, 0.621, 0.100, 0.1600),
    ]:
        y_src0, y_src1 = (0, 600) if is_person else (640, 1024)
        cell = sprites.crop((frame * 384, y_src0, (frame + 1) * 384, y_src1))
        aw = int(round(sw * ww))
        ah = int(round(sh * hh))
        resized = cell.resize((aw, ah), Image.Resampling.NEAREST)
        x0 = int(round(sw * lx))
        y0 = int(round(sh * ty))
        scene_full.alpha_composite(resized, (x0, y0))

    vignette = ImageOps.fit(scene_full.convert("RGB"), (tw, th), method=Image.Resampling.LANCZOS, centering=(0.56, 0.65))
    im.paste(vignette, (600, 74))

    draw = ImageDraw.Draw(im)
    draw.line([(600, 0), (600, H)], fill=(54, 54, 58), width=1)
    draw.line([(900, 0), (900, 74)], fill=(54, 54, 58), width=1)
    draw.line([(0, 74), (W, 74)], fill=(54, 54, 58), width=1)

    font_nav = find_font(["KoPub Dotum_Pro Medium.otf"], 16)
    font_h1 = find_font(["KoPub Dotum_Pro Bold.otf"], 56)
    font_hanja = find_font(["KoPub Batang_Pro Medium.otf"], 34)
    font_role = find_font(["KoPub Dotum_Pro Medium.otf"], 24)
    font_en = find_font(["KoPub Dotum_Pro Medium.otf"], 18)

    # Top bar: 3-item navigation aligned to 50% : 25% : 25%
    for label, x in [("표지", 32), ("소개·연보", 628), ("심사평·소감·인터뷰", 928)]:
        draw.text((x, 26), label, font=font_nav, fill=(224, 224, 228))

    # Left 50% lockup
    draw.text((54, 198), "김원호", font=font_h1, fill=(255, 255, 255))
    draw.text((240, 214), "|  金元晧", font=font_hanja, fill=(205, 205, 205))
    draw.text((56, 286), "시 · 산문", font=font_role, fill=(235, 235, 235))
    draw.text((56, 336), "KIM WONHO", font=font_en, fill=(165, 165, 165))
    draw.text((56, 548), "https://kimwonho-poet.github.io/", font=font_en, fill=(140, 140, 140))

    clean_save_png(im, REPO_ROOT / "assets" / "og-catalogue.png")
    print("  [asset] assets/og-catalogue.png")


def main() -> None:
    print("1. Building black monochrome cover motion assets...")
    landscape = build_black_landscape()
    sprites = build_black_sprites()

    if "--preview" in sys.argv:
        idx = sys.argv.index("--preview")
        preview_path = Path(sys.argv[idx + 1])
        composite_cover_preview(landscape, sprites, preview_path)

    print("2. Building monochrome portrait, favicon, and OG image...")
    build_profile_bw()
    build_apple_touch_icon()
    build_og_image(landscape, sprites)
    print("Done.")


if __name__ == "__main__":
    main()
