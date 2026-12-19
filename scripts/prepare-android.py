#!/usr/bin/env python3
"""Patch the Capacitor-generated android/ project: portrait, fullscreen
theme, INTERNET permission, launcher icons from icon-512.png.
Run in CI after `npx cap add android && npx cap sync android`."""
import re
import sys
from pathlib import Path

from PIL import Image

root = Path(__file__).resolve().parent.parent
manifest = root / "android/app/src/main/AndroidManifest.xml"
text = manifest.read_text(encoding="utf-8")

if "android.permission.INTERNET" not in text:
    text = text.replace(
        "<application",
        '<uses-permission android:name="android.permission.INTERNET" />\n    <application',
        1,
    )

# MainActivity: force portrait
def patch_activity(m):
    tag = m.group(0)
    if "screenOrientation" not in tag:
        tag = tag.replace(
            "android:name=\".MainActivity\"",
            'android:name=".MainActivity"\n            android:screenOrientation="portrait"',
        )
    return tag

text = re.sub(r'<activity[^>]*android:name="\.MainActivity"[^>]*>', patch_activity, text, count=1)
manifest.write_text(text, encoding="utf-8")

# Fullscreen dark theme (no action bar, dark status/nav bars)
styles = root / "android/app/src/main/res/values/styles.xml"
if styles.exists():
    s = styles.read_text(encoding="utf-8")
    if "windowFullscreen" not in s:
        s = s.replace(
            "</style>",
            '        <item name="android:windowFullscreen">true</item>\n'
            '        <item name="android:statusBarColor">#0a0c10</item>\n'
            '        <item name="android:navigationBarColor">#0a0c10</item>\n'
            "    </style>",
            1,
        )
        styles.write_text(s, encoding="utf-8")

# Launcher icons at every density from the existing 512px icon.
# The repo copy of icon-*.png may be base64 text (pushed via text API);
# detect and decode so CI works either way, and repair the web assets.
import base64
import io

def load_icon(path):
    raw = path.read_bytes()
    if raw[:8] != b"\x89PNG\r\n\x1a\n":
        raw = base64.b64decode(raw)
        path.write_bytes(raw)
    return Image.open(io.BytesIO(raw)).convert("RGBA")

src = load_icon(root / "icon-512.png")
load_icon(root / "icon-192.png")
for asset in (root / "android/app/src/main/assets/public").glob("icon-*.png"):
    load_icon(asset)
densities = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
res = root / "android/app/src/main/res"
for name, size in densities.items():
    folder = res / f"mipmap-{name}"
    folder.mkdir(parents=True, exist_ok=True)
    icon = src.resize((size, size), Image.LANCZOS)
    icon.save(folder / "ic_launcher.png")
    icon.save(folder / "ic_launcher_round.png")
    # Adaptive-icon foreground: 108dp canvas, mask shows centre ~72dp.
    # Inset the icon to 72% on black so the ALeft wordmark (already at
    # 60% width in icon-512) stays inside the safe zone, unclipped.
    canvas = size * 9 // 4
    inset = int(canvas * 0.72)
    fg = Image.new("RGBA", (canvas, canvas), (0, 0, 0, 255))
    fg.paste(src.resize((inset, inset), Image.LANCZOS),
             ((canvas - inset) // 2, (canvas - inset) // 2))
    fg.save(folder / "ic_launcher_foreground.png")

# Adaptive-icon background: black to match the icon (Capacitor default is white)
bg = res / "values/ic_launcher_background.xml"
if bg.exists():
    b = bg.read_text(encoding="utf-8")
    b = re.sub(r'(<color name="ic_launcher_background">)[^<]*(</color>)',
               r"\g<1>#000000\g<2>", b)
    bg.write_text(b, encoding="utf-8")

print("prepare-android: manifest, theme, icons patched")
sys.exit(0)
