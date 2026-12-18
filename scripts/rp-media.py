"""Regenerate the original monochrome frame animations (requires Pillow)."""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
ASSETS = {
    'hug':'profile','kiss':'confirm','pat':'profile','embrace':'learning',
    'nibble':'error','tickle':'ai','slap':'speed','boop':'speed',
    'shake':'connect','five':'confirm','flowers':'geography','smile':'profile',
    'bow':'back','wink':'ai','praise':'stats','support':'support','calm':'settings',
    'hold':'connect','luck':'ai',
}
output = ROOT / 'assets/rp'
output.mkdir(exist_ok=True)
for action, icon in ASSETS.items():
    glyph = Image.open(ROOT / f'assets/icons/{icon}.png').convert('RGBA').resize((42, 42))
    for variant in (0, 1):
        frames = []
        for tick in range(10):
            canvas = Image.new('RGBA',(192,128),'#edf1f5' if variant == 0 else '#e4e9ef')
            draw = ImageDraw.Draw(canvas)
            shift = min(tick, 9-tick)*3
            for x in (45+shift,147-shift):
                draw.ellipse((x-11,49,x+11,71),outline='#43546e',width=3)
                draw.arc((x-22,72,x+22,108),180,360,fill='#43546e',width=3)
            canvas.alpha_composite(glyph,(75,18+shift//2))
            frames.append(canvas.convert('P', palette=Image.Palette.ADAPTIVE,colors=32))
        frames[0].save(output / f'{action}-{variant}.gif',save_all=True,append_images=frames[1:],duration=105,loop=0,optimize=True)
