#!/usr/bin/env bash
# The Android launcher icons, from frontend/public/icon.svg, into src-tauri/icons/android and the Android
# project's own copy (gen/android/app/src/main/res).
#
# Not `tauri icon` alone: it makes the adaptive foreground from the whole square image, dark field included
# and with no safe-zone margin, so launchers clip the mark. Android wants a transparent foreground whose
# subject sits inside the central 66 of its 108 units, on a background colour. So: the mark alone (the
# SVG without its background rect), scaled into that circle, on the brand's #0f1216.
# Also flattens the iOS app icons (App Store Connect refuses an icon with an alpha channel).
# Re-run after `tauri icon`. Needs rsvg-convert (librsvg2-bin) and python3 with Pillow (for the iOS flatten).
set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)" # apps/tauri
repo="$(cd "$here/../.." && pwd)"
brand="$repo/frontend/public/icon.svg"
out="$here/src-tauri/icons/android"
res="$here/src-tauri/gen/android/app/src/main/res"
background="#0f1216"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

python3 - "$brand" "$work" "$background" <<'PY'
import re
import sys

brand, work, background = sys.argv[1:]
svg = open(brand).read()
inner = re.sub(r'<rect[^>]*/>', "", svg, count=1)
inner = re.sub(r'^\s*<svg[^>]*>', "", inner)
inner = re.sub(r'</svg>\s*$', "", inner)
if "<circle" not in inner:
    sys.exit("android-icons: the brand SVG no longer looks like this script expects")
# The 512-unit mark spans about 96-416 (corner circles); scale it into the 66/108 safe circle: its half
# diagonal (~226 units with the circle radius) must fit 33 of 108 -> scale .62 of 108/512 per unit.
scale = 0.135
offset = 54 - 256 * scale
with open(f"{work}/foreground.svg", "w") as f:
    f.write(
        '<svg xmlns="http://www.w3.org/2000/svg" width="108" height="108" viewBox="0 0 108 108">'
        f'<g transform="translate({offset} {offset}) scale({scale})">{inner}</g></svg>'
    )
with open(f"{work}/round.svg", "w") as f:
    f.write(
        '<svg xmlns="http://www.w3.org/2000/svg" width="108" height="108" viewBox="0 0 108 108">'
        f'<circle cx="54" cy="54" r="54" fill="{background}"/>'
        f'<g transform="translate({offset} {offset}) scale({scale})">{inner}</g></svg>'
    )
PY

# Launcher icons are 48dp, adaptive layers 108dp, at each density's scale.
for density in mdpi:2 hdpi:3 xhdpi:4 xxhdpi:6 xxxhdpi:8; do
  name="${density%%:*}"
  half="${density##*:}" # scale x 2, so the sizes stay integers
  legacy=$((48 * half / 2))
  layer=$((108 * half / 2))
  dir="$out/mipmap-$name"
  mkdir -p "$dir"
  rsvg-convert -w "$legacy" -h "$legacy" "$brand" -o "$dir/ic_launcher.png"
  rsvg-convert -w "$legacy" -h "$legacy" "$work/round.svg" -o "$dir/ic_launcher_round.png"
  rsvg-convert -w "$layer" -h "$layer" "$work/foreground.svg" -o "$dir/ic_launcher_foreground.png"
done

mkdir -p "$out/values" "$out/mipmap-anydpi-v26"
cat >"$out/values/ic_launcher_background.xml" <<XML
<?xml version="1.0" encoding="utf-8"?>
<resources>
  <color name="ic_launcher_background">$background</color>
</resources>
XML
for icon in ic_launcher ic_launcher_round; do
  cat >"$out/mipmap-anydpi-v26/$icon.xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
  <background android:drawable="@color/ic_launcher_background"/>
  <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
XML
done

# The Android project ships its own copy.
cp -R "$out/." "$res/"
rm -f "$res/drawable/ic_launcher_background.xml" "$res/drawable-v24/ic_launcher_foreground.xml"

python3 - "$here/src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset" <<'PY'
import sys
from pathlib import Path
from PIL import Image

for p in Path(sys.argv[1]).glob("*.png"):
    im = Image.open(p)
    if im.mode != "RGB":
        flat = Image.new("RGB", im.size, "#0f1216")
        flat.paste(im, mask=im.getchannel("A") if "A" in im.getbands() else None)
        flat.save(p)
PY
echo "android-icons: wrote $out, synced $res, flattened the iOS icons"
