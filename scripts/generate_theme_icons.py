#!/usr/bin/env python3
"""
generate_theme_icons.py - Build alternate app icons for each accent theme.

Every accent gets a variant with the theme's gradient behind the same white
glyph. Output is written to MusicLab/Resources/Icons/ as loose, opaque RGB PNGs
(no alpha channel), which is what iOS requires for CFBundleAlternateIcons;
asset catalogs are not supported by xtool. The primary icon
(Resources/AppIcon.png) remains the untouched default.

Usage: python3 scripts/generate_theme_icons.py
"""

import sys
from pathlib import Path

import numpy as np
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parent.parent
SOURCE_ICON = REPO_ROOT / "MusicLab" / "Resources" / "AppIcon.png"
OUT_DIR = REPO_ROOT / "MusicLab" / "Resources" / "Icons"

SIZE = 1024
BACKGROUND = (11, 11, 15)
SIZES = {
    "@2x": 120,
    "@3x": 180,
    "@2x~ipad": 152,
    "@3x~ipad": 167,
}

# Keep in sync with AccentOption.gradient in MusicLab/Sources/MusicLab/DesignSystem/Theme.swift.
# (start, end) for diagonal gradients; pride is a six-stop vertical rainbow.
GRADIENTS = {
    "MusicRed": [(0.980, 0.160, 0.280), (0.850, 0.100, 0.450)],
    "Pride": [
        (0.894, 0.012, 0.012),
        (1.000, 0.549, 0.000),
        (1.000, 0.929, 0.000),
        (0.000, 0.502, 0.149),
        (0.141, 0.251, 0.557),
        (0.451, 0.161, 0.510),
    ],
    "Blue": [(0.000, 0.478, 1.000), (0.039, 0.518, 1.000)],
    "Green": [(0.204, 0.780, 0.349), (0.000, 0.780, 0.753)],
    "Purple": [(0.686, 0.322, 0.871), (0.369, 0.361, 0.902)],
    "Orange": [(1.000, 0.584, 0.000), (1.000, 0.420, 0.000)],
    "Indigo": [(0.345, 0.337, 0.839), (0.369, 0.361, 0.902)],
}

# Icon names are part of iOS's alternate-icon cache key. Bump a name (append 2,
# 3, ...) whenever that icon's artwork changes, otherwise devices keep showing
# the previously cached image even after an app update.
ICON_BASENAMES = {
    "Blue": "AppIcon-Blue2",
    "Indigo": "AppIcon-Indigo2",
}


def gradient_layer(colors, vertical=False):
    coords = np.linspace(0.0, 1.0, SIZE, dtype=np.float32)
    if vertical:
        t = np.repeat(coords[:, None], SIZE, axis=1)
    else:
        t = (coords[:, None] + coords[None, :]) / 2.0

    stops = np.array(colors, dtype=np.float32)
    if len(stops) == 2:
        out = ((1.0 - t)[..., None] * stops[0] + t[..., None] * stops[1])
    else:
        scaled = t * (len(stops) - 1)
        lower = np.floor(scaled).astype(np.int32)
        upper = np.minimum(lower + 1, len(stops) - 1)
        frac = (scaled - lower)[..., None]
        out = (1.0 - frac) * stops[lower] + frac * stops[upper]

    rgb = np.round(out * 255.0).astype(np.uint8)
    return Image.fromarray(rgb, "RGB")


def glyph_mask():
    src = np.asarray(Image.open(SOURCE_ICON).convert("RGB"), dtype=np.float32)
    luminance = src.mean(axis=2)
    bg = float(np.mean(BACKGROUND))
    mask = np.clip((luminance - bg) / (255.0 - bg), 0.0, 1.0)
    return Image.fromarray(np.round(mask * 255.0).astype(np.uint8), "L")


def render(colors, vertical=False):
    # iOS renders icons that carry an alpha channel as a black square, so keep
    # the output as opaque RGB.
    canvas = gradient_layer(colors, vertical=vertical)
    white = Image.new("RGB", canvas.size, (255, 255, 255))
    canvas.paste(white, mask=glyph_mask())
    return canvas


def main():
    if not SOURCE_ICON.exists():
        sys.exit(f"Source icon not found: {SOURCE_ICON}")

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for name, colors in GRADIENTS.items():
        base = ICON_BASENAMES.get(name, f"AppIcon-{name}")
        master = render(colors, vertical=(name == "Pride"))
        for suffix, size in SIZES.items():
            icon = master if size == SIZE else master.resize((size, size), Image.LANCZOS)
            path = OUT_DIR / f"{base}{suffix}.png"
            icon.save(path, "PNG", optimize=True)
            print(f"wrote {path.relative_to(REPO_ROOT)}")


if __name__ == "__main__":
    main()
