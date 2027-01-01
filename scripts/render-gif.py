#!/usr/bin/env python3
"""Render demo/transcript.txt as a terminal-style GIF.

Frames reveal the transcript a few lines at a time, like a screen
recording of the real command. Requires Pillow and a monospace font.
"""
import os
import sys

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TRANSCRIPT = os.path.join(ROOT, "demo", "transcript.txt")
OUT = os.path.join(ROOT, "demo", "diffsweep-demo.gif")

W, H = 960, 600
BG = (13, 17, 23)
FG = (201, 209, 217)
GREEN = (63, 185, 80)
RED = (248, 81, 73)
YELLOW = (210, 153, 34)
MUTED = (139, 148, 158)
FONT_CANDIDATES = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf",
]


def load_font(size=14):
    for path in FONT_CANDIDATES:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def color_for(line):
    if "EXPOSED" in line:
        return RED
    if "REVIEW" in line:
        return YELLOW
    if "CLEAR" in line or line.endswith(" OK"):
        return GREEN
    if line.startswith("$") or line.startswith("=="):
        return MUTED
    return FG


def main():
    with open(TRANSCRIPT, encoding="utf-8") as fh:
        lines = [ln.rstrip("\n")[:102] for ln in fh]
    font = load_font()
    line_h = 19
    visible = (H - 32) // line_h
    step = 3
    frames = []
    shown = step
    while True:
        img = Image.new("RGB", (W, H), BG)
        draw = ImageDraw.Draw(img)
        window = lines[max(0, shown - visible):shown]
        y = 16
        for line in window:
            draw.text((16, y), line, font=font, fill=color_for(line))
            y += line_h
        frames.append(img)
        if shown >= len(lines):
            break
        shown = min(len(lines), shown + step)
    # Hold the final frame.
    frames.extend([frames[-1]] * 6)
    frames[0].save(
        OUT,
        save_all=True,
        append_images=frames[1:],
        duration=420,
        loop=0,
        optimize=True,
    )
    print(f"wrote {OUT}: {len(frames)} frames, {W}x{H}, {os.path.getsize(OUT)} bytes")


if __name__ == "__main__":
    sys.exit(main())
