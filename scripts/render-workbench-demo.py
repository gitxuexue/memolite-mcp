"""Render a 15-second README demo from *actual* local API browser captures.

First run scripts/workbench-pulse-demo.mjs (or workbench-live-demo.mjs). The snapshots use a real SQLite store
with synthetic seed records, keyword/graph search, and the production HTTP UI.
The visual labels are explicit; no inference or user data is simulated.
Requires Pillow: python scripts/render-workbench-demo.py [frames dir] [assets dir]
For the compact README GIF, run after rendering:
  gifsicle -O3 --lossy=30 --colors 128 workbench-demo.gif -o compact.gif
The v3.1.1 source frames retain their original dimensions and timing.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
import sys

frames = Path(sys.argv[1] if len(sys.argv) > 1 else ".memolite/workbench-pulse")
assets = Path(sys.argv[2] if len(sys.argv) > 2 else "docs/assets")
assets.mkdir(parents=True, exist_ok=True)
items = [
    ("01-overview.png", "01 / KNOWLEDGE GRAPH", "Explore connected project memories"),
    ("02-revision.png", "02 / REVISION DIFF", "Inspect actual before-and-after changes"),
    ("03-search.png", "03 / SEARCH X-RAY", "See lexical and graph ranking signals"),
    ("04-hygiene.png", "04 / MEMORY HYGIENE", "Find superseded, expired and conflicting records"),
    ("05-replay.png", "05 / REPLAY", "Review local estimated token savings"),
    ("06-curate.png", "06 / CURATE", "Review drafts and make guarded local changes"),
]
sources = [("01-overview.png", "workbench.webp"), ("03-search.png", "workbench-search.webp"), ("light.png", "workbench-light.webp")]
if (frames / "01-before.png").exists():
    items = [
        ("01-before.png", "01 / BEFORE", "Live stream connected · eight stored memories"),
        ("02-live.png", "02 / LIVE PULSE", "Independent stdio MCP process writes to the same SQLite database"),
        ("03-inspect.png", "03 / RECORD DETAIL", "Inspect newly stored knowledge"),
        ("04-local.png", "04 / LOCAL EDIT", "Authenticated edit propagates via metadata-only event"),
        ("05-search.png", "05 / SEARCH X-RAY", "Inspect fresh retrieval results and ranking signals"),
        ("06-reconnect.png", "06 / RECONNECT", "Missed changes recovered by refetch · light theme"),
    ]
    sources = [("02-live.png", "workbench.webp"), ("05-search.png", "workbench-search.webp"), ("06-reconnect.png", "workbench-light.webp")]
width = 1056
caption_height = 60
frames_out = []
try:
    heading_font = ImageFont.truetype("DejaVuSansMono.ttf", 13)
    body_font = ImageFont.truetype("DejaVuSans.ttf", 17)
except OSError:
    heading_font = ImageFont.load_default()
    body_font = ImageFont.load_default()

for filename, heading, description in items:
    source = Image.open(frames / filename).convert("RGB")
    image = source.resize((width, int(source.height * width / source.width)), Image.Resampling.LANCZOS)
    canvas = Image.new("RGB", (width, image.height + caption_height), "#0d1727")
    canvas.paste(image, (0, 0))
    draw = ImageDraw.Draw(canvas)
    y = image.height
    draw.line((0, y, width, y), fill="#37566b", width=1)
    draw.text((20, y + 8), heading, fill="#5eead4", font=heading_font)
    draw.text((20, y + 29), description, fill="#eaf1fb", font=body_font)
    draw.text((width - 22, y + 11), "LIVE LOCAL API  /  SYNTHETIC SEED DATA",
              fill="#9aaac0", font=heading_font, anchor="ra")
    frames_out.append(canvas.quantize(colors=160, method=Image.Quantize.MEDIANCUT))

gif = assets / "workbench-demo.gif"
frames_out[0].save(gif, save_all=True, append_images=frames_out[1:], duration=2500, loop=0, optimize=True, disposal=2)
with Image.open(gif) as image:
    duration = 0
    for i in range(image.n_frames):
        image.seek(i)
        duration += image.info["duration"]
    assert image.n_frames == len(items) and duration == 15000, (image.n_frames, duration)
    print(f"{gif}: {image.n_frames} actual screenshots, {duration / 1000:g}s, {gif.stat().st_size:,} bytes")

for source_name, output_name in sources:
    source = Image.open(frames / source_name).convert("RGB")
    target = assets / output_name
    source.save(target, "WEBP", quality=90, method=6)
    print(f"{target}: {source.width}×{source.height}, {target.stat().st_size:,} bytes")
