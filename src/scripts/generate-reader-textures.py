"""Generate the eight built-in reader backgrounds from geometry and seeded noise on macOS."""
import math
import random
import subprocess
import tempfile
from pathlib import Path

SIZE = 512
IMAGES = Path(__file__).resolve().parents[1] / 'app/public/images'
PALETTES = {
    'concrete-texture.png': (192, 190, 184),
    'paper-texture.png': (247, 243, 232),
    'sand-texture.jpg': (220, 197, 152),
    'parchment-paper.jpg': (227, 206, 165),
    'scrapbook-texture.jpg': (214, 197, 174),
    'leaves-pattern.jpg': (205, 219, 195),
    'moon-sky.jpg': (34, 48, 73),
    'night-sky.jpg': (19, 32, 57),
}


def make_texture(name, base, seed):
    rng = random.Random(seed)
    pixels = bytearray()
    # A repeating grid of softly blended shades underlies the fine paper grain.
    grid = [[rng.uniform(-1, 1) for _ in range(8)] for _ in range(8)]
    for y in range(SIZE):
        gy, fy = divmod(y, 64)
        v = (1 - math.cos(math.pi * fy / 64)) / 2
        for x in range(SIZE):
            gx, fx = divmod(x, 64)
            u = (1 - math.cos(math.pi * fx / 64)) / 2
            top = grid[gy][gx] * (1 - u) + grid[gy][(gx + 1) % 8] * u
            bottom = grid[(gy + 1) % 8][gx] * (1 - u) + grid[(gy + 1) % 8][(gx + 1) % 8] * u
            cloud = top * (1 - v) + bottom * v
            grain = rng.uniform(-1, 1)
            shade = 4 * cloud + 3 * grain
            if name.startswith('concrete'):
                shade = 14 * cloud + 8 * grain
            elif name.startswith('sand'):
                shade = 8 * cloud + 9 * grain + 3 * math.sin(math.tau * (y / 32 + cloud))
            elif name.startswith('parchment'):
                shade = 18 * cloud + 4 * grain
            elif name.startswith('scrapbook'):
                shade += 2 if (x + y // 8) % 4 == 0 else -1
                shade += 3 if y % 6 == 0 else 0
            elif name.startswith('leaves'):
                # Staggered pairs of tapered leaves and a pale central vein.
                lx = (x + (y // 64 % 2) * 32) % 64 - 32
                ly = y % 64 - 32
                vein = ly + lx * 0.55
                if abs(lx) < 24 and abs(vein) < 9 * (1 - (lx / 24) ** 2):
                    shade += 2 if abs(vein) < 1 else -13
            elif name in ('moon-sky.jpg', 'night-sky.jpg'):
                shade = 5 * cloud + grain + 5 * math.cos(math.tau * y / SIZE)
                if rng.random() < 0.0008:
                    shade += rng.uniform(30, 100)
                if name == 'moon-sky.jpg' and math.hypot(x - 375, y - 105) < 31 and math.hypot(x - 388, y - 96) > 29:
                    shade += 155
            pixels.extend(max(0, min(255, round(channel + shade))) for channel in base)
    return pixels


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as temp:
        ppm = Path(temp) / 'texture.ppm'
        for seed, (name, base) in enumerate(PALETTES.items(), start=1):
            ppm.write_bytes(f'P6\n{SIZE} {SIZE}\n255\n'.encode() + make_texture(name, base, seed))
            fmt = 'png' if name.endswith('.png') else 'jpeg'
            subprocess.run(['sips', '-s', 'format', fmt, str(ppm), '--out', str(IMAGES / name)], check=True)
