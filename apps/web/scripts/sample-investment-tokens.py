import hashlib
import colorsys
from PIL import Image
import numpy as np

path = 'C:/Users/MF/.gemini/antigravity/brain/9e261649-dbba-4dbf-87d8-d387c5027c2d/.user_uploaded/media_1793552028799_c7f53c7a.jpg'
with open(path, 'rb') as f:
    sha256 = hashlib.sha256(f.read()).hexdigest()

img = Image.open(path).convert('RGB')
w, h = img.size
arr = np.array(img)

print(f"File: {path}")
print(f"SHA256: {sha256}")
print(f"Dimensions: {w}x{h}")

def sample_5x5_median(cx, cy):
    patch = arr[cy-2:cy+3, cx-2:cx+3]
    med = np.median(patch, axis=(0, 1)).astype(int)
    hsv = colorsys.rgb_to_hsv(med[0]/255, med[1]/255, med[2]/255)
    hex_code = f"#{med[0]:02x}{med[1]:02x}{med[2]:02x}"
    return med, hex_code, hsv

print("\n--- 5x5 Median Sampling (Off-Text) ---")
targets = [
    ("Page background (dark canvas)", 253, 175),
    ("Hero card surface", 253, 100),
    ("Hero pill background (center)", 180, 137),
    ("Hero pill text (off-text glow)", 158, 137),
    ("Hero wallet glow", 70, 130),
    ("Clouds card border", 484, 250),
    ("Clouds card button", 436, 350),
    ("Gold card border", 363, 250),
    ("Gold card button", 315, 350),
    ("Equity card border", 243, 250),
    ("Equity card button", 195, 350),
    ("Stocks card border", 123, 250),
    ("Stocks card button", 75, 350),
    ("Donut Purple slice (Top/35%)", 118, 449),
    ("Donut Gold slice (Right/20%)", 98, 492),
    ("Donut Green slice (Bottom/25%)", 51, 481),
    ("Donut Blue slice (Upper-Left/20%)", 45, 442),
    ("CTA banner surface", 253, 740),
    ("CTA button", 459, 725),
]

for label, x, y in targets:
    rgb, hex_code, hsv = sample_5x5_median(x, y)
    print(f"{label} at ({x}, {y}) -> {hex_code} (RGB: {rgb[0]},{rgb[1]},{rgb[2]}, H={hsv[0]*360:.1f}deg, S={hsv[1]*100:.1f}%, V={hsv[2]*100:.1f}%)")

print("\n--- Hero Pill Row Profile Along y=137 (x=140 to x=210) ---")
for x in range(140, 215, 5):
    rgb, hex_code, hsv = sample_5x5_median(x, 137)
    print(f"x={x}: {hex_code} (RGB: {rgb[0]},{rgb[1]},{rgb[2]})")

print("\n--- Clouds vs Direct Stocks Accent Separation ---")
_, clouds_hex, clouds_hsv = sample_5x5_median(448, 229)
_, stocks_hex, stocks_hsv = sample_5x5_median(88, 222)
print(f"Clouds (sample 448,229): {clouds_hex} (Hue: {clouds_hsv[0]*360:.1f}deg)")
print(f"Stocks (sample 88,222):  {stocks_hex} (Hue: {stocks_hsv[0]*360:.1f}deg)")
print(f"Hue Difference: {abs(clouds_hsv[0]*360 - stocks_hsv[0]*360):.1f}deg")

