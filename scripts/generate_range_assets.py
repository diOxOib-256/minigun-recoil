"""Generate photorealistic indoor firing range textures (WebP) and 3D prop models (GLB) on Colab GPU.

Reproducible Track A pipeline for minigun-recoil (minigun-range-modeling-004).

Usage on Google Colab CLI:
  colab new -s range-gen --gpu L4   # fallback: --gpu T4
  trap 'colab stop -s range-gen >/dev/null 2>&1 || true' EXIT
  colab exec -s range-gen -f scripts/generate_range_assets.py --timeout 0
  colab download -s range-gen /content/range_out.tar.gz /tmp/minigun-range-modeling-004/range_out.tar.gz
  colab stop -s range-gen

Outputs (packaged in /content/range_out.tar.gz):
  - textures/floor.webp, wall.webp, backwall.webp, ceiling.webp (512x512, <= 80KB each)
  - models/target_stand.glb, ceiling_light.glb, ballistic_panel.glb (200..1200 tris, <= 80KB each)
  - previews/*.png (visual inspection renders for all textures and GLB models)
  - status.json (full stats, GPU model, validation checks)
"""

import json
import math
import os
import struct
import subprocess
import sys
import tarfile
import traceback

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

OUT_ROOT = "/content/range_out"
TEX_DIR = os.path.join(OUT_ROOT, "textures")
MODEL_DIR = os.path.join(OUT_ROOT, "models")
PREVIEW_DIR = os.path.join(OUT_ROOT, "previews")
os.makedirs(TEX_DIR, exist_ok=True)
os.makedirs(MODEL_DIR, exist_ok=True)
os.makedirs(PREVIEW_DIR, exist_ok=True)


# ---------------------------------------------------------------------------
# 1. GPU Photorealistic PBR Texture Synthesis (PyTorch CUDA fBm + Normal/Bump)
# ---------------------------------------------------------------------------

def gpu_periodic_noise(size, freq, device, gen):
    """Generate a seamlessly tileable 2D periodic noise field on CUDA."""
    import torch
    import torch.nn.functional as F

    grid = torch.randn((1, 1, freq, freq), generator=gen, device=device, dtype=torch.float32)
    # Pad periodically by 1 cell on all sides before bicubic upsampling for C1-smooth seamless wrap
    grid_pad = F.pad(grid, (1, 1, 1, 1), mode="circular")
    up = F.interpolate(
        grid_pad,
        size=(size + 2 * (size // freq), size + 2 * (size // freq)),
        mode="bicubic",
        align_corners=False,
    )
    margin = size // freq
    crop = up[:, :, margin : margin + size, margin : margin + size]
    return (crop - crop.mean()) / (crop.std() + 1e-6)


def gpu_fbm(size, freqs_weights, device, seed):
    """Multi-octave seamless fractional Brownian motion on CUDA."""
    import torch

    gen = torch.Generator(device=device).manual_seed(seed)
    acc = torch.zeros((1, 1, size, size), device=device, dtype=torch.float32)
    w_sum = 0.0
    for freq, w in freqs_weights:
        acc = acc + gpu_periodic_noise(size, freq, device, gen) * w
        w_sum += w
    return acc / (w_sum + 1e-6)


def synthesize_gpu_material_albedo(name, size, device):
    """Synthesize clean, photorealistic seamless material base albedo & micro-height on CUDA."""
    import torch
    import torch.nn.functional as F

    seed_base = {"floor": 1101, "wall": 2203, "backwall": 3307, "ceiling": 4409}[name]

    if name == "floor":
        # Poured industrial concrete + fine mineral pores + subtle rubber mat wear
        macro = gpu_fbm(size, [(4, 0.45), (8, 0.35), (16, 0.20)], device, seed_base)
        mid = gpu_fbm(size, [(16, 0.40), (32, 0.35), (64, 0.25)], device, seed_base + 11)
        fine = gpu_fbm(size, [(64, 0.45), (128, 0.35), (256, 0.20)], device, seed_base + 23)
        gen_p = torch.Generator(device=device).manual_seed(seed_base + 37)
        pores = (torch.rand((1, 1, size, size), generator=gen_p, device=device) < 0.018).float()
        pores = F.avg_pool2d(F.pad(pores, (1, 1, 1, 1), mode="circular"), 3, stride=1)

        base_l = 0.34 + 0.032 * macro + 0.022 * mid + 0.016 * fine - 0.055 * pores
        # Subtle warm/cool mineral variation in concrete
        r = base_l * (0.98 + 0.015 * macro)
        g = base_l * 0.99
        b = base_l * (1.02 - 0.012 * macro)
        micro_h = 0.5 + 0.14 * mid + 0.18 * fine - 0.25 * pores

    elif name == "wall":
        # Smooth architectural precast concrete / powder-coated ballistic steel panels
        macro = gpu_fbm(size, [(4, 0.50), (8, 0.35), (16, 0.15)], device, seed_base)
        mid = gpu_fbm(size, [(16, 0.45), (32, 0.35), (64, 0.20)], device, seed_base + 11)
        fine = gpu_fbm(size, [(64, 0.40), (128, 0.35), (256, 0.25)], device, seed_base + 23)
        # Subtle vertical formwork / brushed grain
        v_streak = F.avg_pool2d(F.pad(fine, (0, 0, 4, 4), mode="circular"), kernel_size=(9, 1), stride=1)

        base_l = 0.41 + 0.026 * macro + 0.018 * mid + 0.014 * fine + 0.010 * v_streak
        r = base_l * 0.96
        g = base_l * 0.99
        b = base_l * 1.03
        micro_h = 0.5 + 0.12 * mid + 0.16 * fine + 0.10 * v_streak

    elif name == "backwall":
        # Heavy brushed gunmetal rolled armor steel plates (anisotropic horizontal brushed grain)
        macro = gpu_fbm(size, [(4, 0.45), (8, 0.35), (16, 0.20)], device, seed_base)
        fine = gpu_fbm(size, [(32, 0.30), (64, 0.35), (128, 0.35)], device, seed_base + 17)
        gen_s = torch.Generator(device=device).manual_seed(seed_base + 29)
        raw_s = torch.randn((1, 1, size, size), generator=gen_s, device=device)
        # Horizontal brushed metal streaks
        brushed = F.avg_pool2d(F.pad(raw_s, (10, 10, 0, 0), mode="circular"), kernel_size=(1, 21), stride=1)
        brushed = brushed / (brushed.std() + 1e-6)

        base_l = 0.28 + 0.024 * macro + 0.012 * fine + 0.020 * brushed
        r = base_l * 0.93
        g = base_l * 0.97
        b = base_l * 1.04
        micro_h = 0.5 + 0.10 * fine + 0.18 * brushed

    else:  # ceiling
        # Industrial cast concrete slab & acoustic fiber tile micro-stipple
        macro = gpu_fbm(size, [(4, 0.50), (8, 0.35), (16, 0.15)], device, seed_base)
        mid = gpu_fbm(size, [(16, 0.40), (32, 0.35), (64, 0.25)], device, seed_base + 13)
        fine = gpu_fbm(size, [(64, 0.35), (128, 0.35), (256, 0.30)], device, seed_base + 27)
        gen_p = torch.Generator(device=device).manual_seed(seed_base + 41)
        stipple = torch.randn((1, 1, size, size), generator=gen_p, device=device) * 0.022

        base_l = 0.27 + 0.022 * macro + 0.016 * mid + 0.014 * fine + stipple
        r = base_l * 0.94
        g = base_l * 0.97
        b = base_l * 1.02
        micro_h = 0.5 + 0.12 * mid + 0.20 * fine + stipple * 3.0

    t_rgb = torch.clamp(torch.cat([r, g, b], dim=1), 0.02, 0.95)
    t_micro_h = torch.clamp(micro_h, 0.0, 1.0)
    return t_rgb, t_micro_h


def _draw_bolts(draw, positions, r=2, color=220):
    for cx, cy in positions:
        draw.ellipse((cx - r, cy - r, cx + r, cy + r), fill=color)


def build_architectural_maps(name, size=512):
    """Build crisp seamless architectural heightmap (0..1), AO mask (0..1), and tint overlay."""
    h_img = Image.new("L", (size, size), 140)
    ao_img = Image.new("L", (size, size), 255)
    hd = ImageDraw.Draw(h_img)
    ad = ImageDraw.Draw(ao_img)

    if name == "floor":
        # Concrete expansion joints (2x2 slabs) + recessed anti-slip rubber mat strips
        for pos in (0, 256):
            hd.rectangle((pos, 0, pos + 4, size), fill=45)
            hd.rectangle((0, pos, size, pos + 4), fill=45)
            ad.rectangle((pos - 2, 0, pos + 6, size), fill=150)
            ad.rectangle((0, pos - 2, size, pos + 6), fill=150)
            # Chamfer highlight next to joint
            hd.rectangle((pos + 5, 0, pos + 7, size), fill=165)
            hd.rectangle((0, pos + 5, size, pos + 7), fill=165)
        # Secondary score lines
        for pos in (128, 384):
            hd.rectangle((pos, 0, pos + 1, size), fill=95)
            ad.rectangle((pos - 1, 0, pos + 2, size), fill=215)
        # Subtle anti-slip diamond/rib micro-tread along lane strips
        for y in range(16, size, 32):
            hd.line((0, y, size, y), fill=152, width=1)
        # Subtle rubber mat bevel border
        for x in (64, 192, 320, 448):
            hd.line((x, 0, x, size), fill=125, width=1)

    elif name == "wall":
        # Vertical ballistic concrete / steel panels (4 columns per 512px)
        cols = [0, 128, 256, 384]
        for x in cols:
            hd.rectangle((x, 0, x + 4, size), fill=40)
            ad.rectangle((x - 3, 0, x + 7, size), fill=140)
            hd.rectangle((x + 5, 0, x + 8, size), fill=175)
        # Horizontal panel seam & steel wainscot rail
        for y in (0, 256):
            hd.rectangle((0, y, size, y + 4), fill=50)
            ad.rectangle((0, y - 3, size, y + 7), fill=155)
            hd.rectangle((0, y + 5, size, y + 7), fill=170)
        # Acoustic vertical micro-ribs inside panels
        for x in range(16, size, 16):
            if x % 128 > 8 and x % 128 < 120:
                hd.line((x, 0, x, size), fill=152, width=1)
                ad.line((x + 1, 0, x + 1, size), fill=232, width=1)
        # Corner mounting bolts
        bolts = []
        for cx in cols:
            for cy in (20, 128, 236, 276, 384, 492):
                bolts.append(((cx + 14) % size, cy))
                bolts.append(((cx - 10) % size, cy))
        _draw_bolts(hd, bolts, r=3, color=215)
        _draw_bolts(ad, bolts, r=4, color=180)

    elif name == "backwall":
        # Horizontal angled steel bullet-trap baffles (8 heavy horizontal louvers)
        step = 64
        for i in range(0, size, step):
            # Gradual slope across each baffle plate (tilted armor slat)
            for dy in range(step):
                val = int(105 + (dy / float(step - 1)) * 95)
                hd.line((0, i + dy, size, i + dy), fill=val)
            # Deep shadow gap under each baffle lip
            hd.rectangle((0, i, size, i + 7), fill=25)
            ad.rectangle((0, i, size, i + 12), fill=95)
            # Bright metallic beveled lip
            hd.rectangle((0, i + step - 4, size, i + step - 1), fill=225)
            ad.rectangle((0, i + step - 3, size, i + step - 1), fill=255)
        # Vertical armor plate splice seams & rivets
        for x in (0, 256):
            hd.rectangle((x, 0, x + 3, size), fill=55)
            ad.rectangle((x - 2, 0, x + 5, size), fill=150)
            for y in range(28, size, step):
                _draw_bolts(hd, [((x + 12) % size, y), ((x - 10) % size, y)], r=3, color=220)

    elif name == "ceiling":
        # Structural dark steel H-beams (2 major beams) + transverse purlins + acoustic slab panels
        for y in (0, 256):
            # Main steel H-beam flange
            hd.rectangle((0, y, size, y + 22), fill=215)
            hd.rectangle((0, y + 22, size, y + 28), fill=45)
            ad.rectangle((0, y + 20, size, y + 34), fill=115)
            if y == 0:
                hd.rectangle((0, size - 5, size, size), fill=55)
            else:
                hd.rectangle((0, y - 5, size, y), fill=55)
            # Rivet line along beam
            for x in range(16, size, 32):
                _draw_bolts(hd, [(x, y + 11)], r=2, color=245)
        # Cross steel joists
        for x in (0, 256):
            hd.rectangle((x, 0, x + 12, size), fill=190)
            ad.rectangle((x - 4, 0, x + 16, size), fill=175)
        # Acoustic ceiling tile grid seams
        for x in (128, 384):
            hd.rectangle((x, 0, x + 2, size), fill=75)
            ad.rectangle((x - 1, 0, x + 3, size), fill=190)
        for y in (128, 384):
            hd.rectangle((0, y, size, y + 2), fill=75)
            ad.rectangle((0, y - 1, size, y + 3), fill=190)

    h_blur = h_img.filter(ImageFilter.GaussianBlur(radius=1.0))
    ao_blur = ao_img.filter(ImageFilter.GaussianBlur(radius=2.0))
    h_arr = np.asarray(h_blur, dtype=np.float32) / 255.0
    ao_arr = np.asarray(ao_blur, dtype=np.float32) / 255.0
    return h_arr, ao_arr


def gpu_synthesize_texture(name, device):
    """Synthesize photorealistic seamless texture on CUDA with Sobel normal/bump lighting & architectural AO."""
    import torch
    import torch.nn.functional as F

    size = 512
    t_eq, t_micro_h = synthesize_gpu_material_albedo(name, size, device)
    arch_h, arch_ao = build_architectural_maps(name, size)
    t_arch_h = torch.from_numpy(arch_h).unsqueeze(0).unsqueeze(0).to(device)
    t_arch_ao = torch.from_numpy(arch_ao).unsqueeze(0).unsqueeze(0).to(device)

    # Combine micro-surface height with crisp architectural heightmap
    micro_weight = {"floor": 0.42, "wall": 0.36, "backwall": 0.24, "ceiling": 0.34}[name]
    height = t_micro_h * micro_weight + t_arch_h * (1.0 - micro_weight)

    # GPU circular Sobel gradients -> surface normal map
    sobel_x = torch.tensor(
        [[-1.0, 0.0, 1.0], [-2.0, 0.0, 2.0], [-1.0, 0.0, 1.0]],
        device=device,
        dtype=torch.float32,
    ).view(1, 1, 3, 3)
    sobel_y = torch.tensor(
        [[-1.0, -2.0, -1.0], [0.0, 0.0, 0.0], [1.0, 2.0, 1.0]],
        device=device,
        dtype=torch.float32,
    ).view(1, 1, 3, 3)

    h_pad = F.pad(height, (1, 1, 1, 1), mode="circular")
    gx = F.conv2d(h_pad, sobel_x)
    gy = F.conv2d(h_pad, sobel_y)

    bump_strength = {"floor": 2.4, "wall": 2.5, "backwall": 3.4, "ceiling": 2.8}[name]
    nx = -gx * bump_strength
    ny = -gy * bump_strength
    nz = torch.ones_like(nx)
    n_len = torch.sqrt(nx * nx + ny * ny + nz * nz + 1e-8)
    nx, ny, nz = nx / n_len, ny / n_len, nz / n_len

    # Directional studio/range overhead light
    light_dirs = {
        "floor": (0.25, -0.35, 0.90),
        "wall": (0.22, -0.58, 0.78),
        "backwall": (0.15, -0.68, 0.72),
        "ceiling": (0.20, 0.45, 0.87),
    }
    lx, ly, lz = light_dirs[name]
    l_norm = math.sqrt(lx * lx + ly * ly + lz * lz)
    lx, ly, lz = lx / l_norm, ly / l_norm, lz / l_norm

    ndotl = torch.clamp(nx * lx + ny * ly + nz * lz, 0.0, 1.0)
    spec_power = {"floor": 16.0, "wall": 20.0, "backwall": 28.0, "ceiling": 18.0}[name]
    spec_amt = {"floor": 0.06, "wall": 0.08, "backwall": 0.16, "ceiling": 0.08}[name]
    hx, hy, hz = lx, ly, lz + 1.0
    h_norm = math.sqrt(hx * hx + hy * hy + hz * hz)
    ndoth = torch.clamp((nx * hx + ny * hy + nz * hz) / h_norm, 0.0, 1.0)
    spec = torch.pow(ndoth, spec_power) * spec_amt

    # Combine albedo + bump diffuse + specular + architectural AO
    shade = (0.56 + 0.58 * ndotl) * (0.40 + 0.60 * t_arch_ao)
    lit = t_eq * shade + spec * t_arch_ao

    # Calibrate indoor firing range luminance (readable contrast for target/reticle/minigun)
    target_mean = {"floor": 0.30, "wall": 0.37, "backwall": 0.25, "ceiling": 0.24}[name]
    cur_mean = lit.mean().clamp(min=0.05)
    lit = lit * (target_mean / cur_mean)
    lit = torch.clamp((lit - target_mean) * 1.18 + target_mean, 0.04, 0.88)

    out_np = (lit.squeeze(0).permute(1, 2, 0).cpu().numpy() * 255.0).round().astype(np.uint8)
    return Image.fromarray(out_np, mode="RGB")


def save_webp_under_limit(img, path, max_bytes=80 * 1024):
    for q in (88, 84, 80, 76, 72, 66, 60):
        img.save(path, format="WEBP", quality=q, method=6)
        size = os.path.getsize(path)
        if size <= max_bytes:
            return size, q
    return os.path.getsize(path), 60


# ---------------------------------------------------------------------------
# 2. GLB Geometry Primitives & Exporter (glbLoader.ts compatible)
# ---------------------------------------------------------------------------

def _normalize(v):
    l = math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) or 1.0
    return (v[0] / l, v[1] / l, v[2] / l)


def _cross(a, b):
    return (
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    )


def _sub(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def make_box(x0, x1, y0, y1, z0, z1):
    """Axis-aligned box in +X right, +Y up, +Z forward with outward normals."""
    faces = [
        ((0, 0, 1), [(x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)]),
        ((0, 0, -1), [(x1, y0, z0), (x0, y0, z0), (x0, y1, z0), (x1, y1, z0)]),
        ((0, 1, 0), [(x0, y1, z1), (x1, y1, z1), (x1, y1, z0), (x0, y1, z0)]),
        ((0, -1, 0), [(x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1)]),
        ((1, 0, 0), [(x1, y0, z1), (x1, y0, z0), (x1, y1, z0), (x1, y1, z1)]),
        ((-1, 0, 0), [(x0, y0, z0), (x0, y0, z1), (x0, y1, z1), (x0, y1, z0)]),
    ]
    verts, norms, indices = [], [], []
    for n, pts in faces:
        base = len(verts)
        verts.extend(pts)
        norms.extend([n] * 4)
        indices.extend([base, base + 1, base + 2, base, base + 2, base + 3])
    return verts, norms, indices


def make_prism_from_quads(quads):
    """Build flat-shaded mesh from list of 4-vertex CCW quads."""
    verts, norms, indices = [], [], []
    for q in quads:
        n = _normalize(_cross(_sub(q[1], q[0]), _sub(q[2], q[0])))
        base = len(verts)
        verts.extend(q)
        norms.extend([n] * 4)
        indices.extend([base, base + 1, base + 2, base, base + 2, base + 3])
    return verts, norms, indices


def make_strut(p0, p1, wx, wy):
    """Rectangular beam from p0 to p1 with cross-section (wx, wy)."""
    dx, dy, dz = p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]
    axis = _normalize((dx, dy, dz))
    ref = (1.0, 0.0, 0.0) if abs(axis[0]) < 0.8 else (0.0, 1.0, 0.0)
    u = _normalize(_cross(axis, ref))
    v = _normalize(_cross(axis, u))

    def pt(p, su, sv):
        return (
            p[0] + su * (wx * 0.5) * u[0] + sv * (wy * 0.5) * v[0],
            p[1] + su * (wx * 0.5) * u[1] + sv * (wy * 0.5) * v[1],
            p[2] + su * (wx * 0.5) * u[2] + sv * (wy * 0.5) * v[2],
        )

    c0 = [pt(p0, -1, -1), pt(p0, 1, -1), pt(p0, 1, 1), pt(p0, -1, 1)]
    c1 = [pt(p1, -1, -1), pt(p1, 1, -1), pt(p1, 1, 1), pt(p1, -1, 1)]
    quads = [
        [c0[0], c0[1], c1[1], c1[0]],
        [c0[1], c0[2], c1[2], c1[1]],
        [c0[2], c0[3], c1[3], c1[2]],
        [c0[3], c0[0], c1[0], c1[3]],
        [c0[3], c0[2], c0[1], c0[0]],
        [c1[0], c1[1], c1[2], c1[3]],
    ]
    return make_prism_from_quads(quads)


def make_ring_z(cx, cy, z0, z1, r_inner, r_outer, segments=20):
    """Hollow ring / bezel aligned along Z axis."""
    verts, norms, indices = [], [], []
    for i in range(segments):
        a0 = (2.0 * math.pi * i) / segments
        a1 = (2.0 * math.pi * ((i + 1) % segments)) / segments
        c0, s0 = math.cos(a0), math.sin(a0)
        c1, s1 = math.cos(a1), math.sin(a1)

        in0_f = (cx + r_inner * c0, cy + r_inner * s0, z0)
        in1_f = (cx + r_inner * c1, cy + r_inner * s1, z0)
        out0_f = (cx + r_outer * c0, cy + r_outer * s0, z0)
        out1_f = (cx + r_outer * c1, cy + r_outer * s1, z0)

        in0_b = (cx + r_inner * c0, cy + r_inner * s0, z1)
        in1_b = (cx + r_inner * c1, cy + r_inner * s1, z1)
        out0_b = (cx + r_outer * c0, cy + r_outer * s0, z1)
        out1_b = (cx + r_outer * c1, cy + r_outer * s1, z1)

        quads = [
            [in0_f, out0_f, out1_f, in1_f],  # front (-Z)
            [out0_b, in0_b, in1_b, out1_b],  # back (+Z)
            [out0_f, out0_b, out1_b, out1_f],  # outer
            [in1_f, in1_b, in0_b, in0_f],  # inner
        ]
        qv, qn, qi = make_prism_from_quads(quads)
        off = len(verts)
        verts.extend(qv)
        norms.extend(qn)
        indices.extend([idx + off for idx in qi])
    return verts, norms, indices


def make_disc_z(cx, cy, z0, z1, radius, segments=16):
    """Solid cylindrical disc aligned along Z axis."""
    verts, norms, indices = [], [], []
    # Side wall
    for i in range(segments):
        a0 = (2.0 * math.pi * i) / segments
        a1 = (2.0 * math.pi * ((i + 1) % segments)) / segments
        am = 0.5 * (a0 + a1)
        nx, ny = math.cos(am), math.sin(am)
        x0, y0 = cx + radius * math.cos(a0), cy + radius * math.sin(a0)
        x1, y1 = cx + radius * math.cos(a1), cy + radius * math.sin(a1)
        base = len(verts)
        # Winding must give an outward geometric normal (tangent x +Z = outward);
        # the previous order was inward and made the disc rim cull inside-out.
        verts.extend([(x0, y0, z0), (x1, y1, z0), (x1, y1, z1), (x0, y0, z1)])
        norms.extend([(nx, ny, 0.0)] * 4)
        indices.extend([base, base + 1, base + 2, base, base + 2, base + 3])

    # Front cap (z0, normal -Z)
    c_idx = len(verts)
    verts.append((cx, cy, z0))
    norms.append((0.0, 0.0, -1.0))
    r0 = len(verts)
    for i in range(segments):
        a = (2.0 * math.pi * i) / segments
        verts.append((cx + radius * math.cos(a), cy + radius * math.sin(a), z0))
        norms.append((0.0, 0.0, -1.0))
    for i in range(segments):
        nxt = (i + 1) % segments
        indices.extend([c_idx, r0 + nxt, r0 + i])

    # Back cap (z1, normal +Z)
    c_idx = len(verts)
    verts.append((cx, cy, z1))
    norms.append((0.0, 0.0, 1.0))
    r1 = len(verts)
    for i in range(segments):
        a = (2.0 * math.pi * i) / segments
        verts.append((cx + radius * math.cos(a), cy + radius * math.sin(a), z1))
        norms.append((0.0, 0.0, 1.0))
    for i in range(segments):
        nxt = (i + 1) % segments
        indices.extend([c_idx, r1 + i, r1 + nxt])

    return verts, norms, indices


class MeshBuilder:
    def __init__(self):
        self.primitives = []

    def add(self, material_idx, verts, norms, indices):
        self.primitives.append((material_idx, verts, norms, indices))

    def merge_by_material(self):
        grouped = {}
        for mat_idx, v, n, idx in self.primitives:
            if mat_idx not in grouped:
                grouped[mat_idx] = ([], [], [])
            gv, gn, gi = grouped[mat_idx]
            offset = len(gv)
            gv.extend(v)
            gn.extend(n)
            gi.extend([i + offset for i in idx])
        return grouped


def export_glb(output_path, materials, node_meshes):
    bin_chunks = bytearray()
    buffer_views = []
    accessors = []
    meshes_json = []
    nodes_json = []

    total_verts = 0
    total_tris = 0
    all_pts = []

    def append_buffer(data_bytes, target):
        pad = (4 - (len(bin_chunks) % 4)) % 4
        if pad:
            bin_chunks.extend(b"\x00" * pad)
        byte_offset = len(bin_chunks)
        bin_chunks.extend(data_bytes)
        bv_idx = len(buffer_views)
        buffer_views.append({
            "buffer": 0,
            "byteOffset": byte_offset,
            "byteLength": len(data_bytes),
            "target": target,
        })
        return bv_idx

    for node_name, grouped in node_meshes:
        primitives_json = []
        for mat_idx, (verts, norms, indices) in sorted(grouped.items()):
            v_arr = np.asarray(verts, dtype=np.float32)
            n_arr = np.asarray(norms, dtype=np.float32)
            i_arr = np.asarray(indices, dtype=np.uint16)

            all_pts.append(v_arr)
            total_verts += len(v_arr)
            total_tris += len(i_arr) // 3

            v_bv = append_buffer(v_arr.tobytes(), 34962)
            n_bv = append_buffer(n_arr.tobytes(), 34962)
            i_bv = append_buffer(i_arr.tobytes(), 34963)

            v_acc = len(accessors)
            accessors.append({
                "bufferView": v_bv,
                "componentType": 5126,
                "count": len(v_arr),
                "type": "VEC3",
                "min": v_arr.min(axis=0).tolist(),
                "max": v_arr.max(axis=0).tolist(),
            })
            n_acc = len(accessors)
            accessors.append({
                "bufferView": n_bv,
                "componentType": 5126,
                "count": len(n_arr),
                "type": "VEC3",
            })
            i_acc = len(accessors)
            accessors.append({
                "bufferView": i_bv,
                "componentType": 5123,
                "count": len(i_arr),
                "type": "SCALAR",
            })

            primitives_json.append({
                "attributes": {"POSITION": v_acc, "NORMAL": n_acc},
                "indices": i_acc,
                "material": mat_idx,
            })

        mesh_idx = len(meshes_json)
        meshes_json.append({"name": node_name, "primitives": primitives_json})
        nodes_json.append({"name": node_name, "mesh": mesh_idx})

    bin_pad = (4 - (len(bin_chunks) % 4)) % 4
    if bin_pad:
        bin_chunks.extend(b"\x00" * bin_pad)

    gltf = {
        "asset": {"version": "2.0", "generator": "minigun-recoil range-modeling-004"},
        "scene": 0,
        "scenes": [{"nodes": list(range(len(nodes_json)))}],
        "nodes": nodes_json,
        "meshes": meshes_json,
        "materials": materials,
        "buffers": [{"byteLength": len(bin_chunks)}],
        "bufferViews": buffer_views,
        "accessors": accessors,
    }

    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    json_pad = (4 - (len(json_bytes) % 4)) % 4
    if json_pad:
        json_bytes += b" " * json_pad

    total_length = 12 + 8 + len(json_bytes) + 8 + len(bin_chunks)
    with open(output_path, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, total_length))
        f.write(struct.pack("<II", len(json_bytes), 0x4E4F534A))
        f.write(json_bytes)
        f.write(struct.pack("<II", len(bin_chunks), 0x004E4942))
        f.write(bin_chunks)

    merged_pts = np.vstack(all_pts)
    return {
        "path": output_path,
        "sizeBytes": os.path.getsize(output_path),
        "vertices": int(total_verts),
        "triangles": int(total_tris),
        "nodes": [n["name"] for n in nodes_json],
        "materials": len(materials),
        "boundsMin": [round(float(x), 4) for x in merged_pts.min(axis=0)],
        "boundsMax": [round(float(x), 4) for x in merged_pts.max(axis=0)],
    }, merged_pts


# ---------------------------------------------------------------------------
# 3. Three Range Prop Models
# ---------------------------------------------------------------------------

def build_target_stand():
    """Heavy industrial steel target stand.

    Origin (0, 0, 0) = floor at (0, 0, 4.0). Target center = (0, 1.6, 0), radius = 0.9m.
    Strict clearance:
      - Front target zone (z <= 0.02, radius <= 0.92 around (0, 1.6, 0)) has ZERO geometry.
      - Any geometry with z < 0.02 is strictly floor base feet with y <= 0.14.
    """
    materials = [
        {"name": "steel_dark", "pbrMetallicRoughness": {"baseColorFactor": [0.17, 0.19, 0.22, 1.0], "metallicFactor": 0.85, "roughnessFactor": 0.42}},
        {"name": "steel_mid", "pbrMetallicRoughness": {"baseColorFactor": [0.30, 0.34, 0.39, 1.0], "metallicFactor": 0.88, "roughnessFactor": 0.35}},
        {"name": "rubber_pad", "pbrMetallicRoughness": {"baseColorFactor": [0.10, 0.11, 0.12, 1.0], "metallicFactor": 0.05, "roughnessFactor": 0.90}},
        {"name": "plywood_backer", "pbrMetallicRoughness": {"baseColorFactor": [0.46, 0.37, 0.25, 1.0], "metallicFactor": 0.02, "roughnessFactor": 0.82}},
        {"name": "hazard_amber", "pbrMetallicRoughness": {"baseColorFactor": [0.84, 0.60, 0.12, 1.0], "metallicFactor": 0.25, "roughnessFactor": 0.45}},
        {"name": "armor_plate", "pbrMetallicRoughness": {"baseColorFactor": [0.22, 0.25, 0.29, 1.0], "metallicFactor": 0.90, "roughnessFactor": 0.38}},
    ]

    base = MeshBuilder()
    frame = MeshBuilder()
    backer = MeshBuilder()

    # --- Floor base skids & feet (y <= 0.14 when z < 0.02) ---
    for sx in (-1.0, 1.0):
        cx = sx * 0.72
        # Heavy skid beam z: -0.35..+0.45, y: 0.02..0.09
        base.add(0, *make_box(cx - 0.065, cx + 0.065, 0.02, 0.09, -0.35, 0.45))
        # Upper flange lip along skid
        base.add(1, *make_box(cx - 0.05, cx + 0.05, 0.09, 0.115, -0.30, 0.42))
        # Rubber anti-vibration foot pads (front & rear)
        base.add(2, *make_box(cx - 0.075, cx + 0.075, 0.0, 0.02, -0.35, -0.21))
        base.add(2, *make_box(cx - 0.075, cx + 0.075, 0.0, 0.02, 0.31, 0.45))
        # Front hazard tip cap (y <= 0.11, z: -0.35..-0.29)
        base.add(4, *make_box(cx - 0.068, cx + 0.068, 0.025, 0.095, -0.35, -0.29))
        # Low front reinforcement gusset (strictly y <= 0.14, z: -0.08..+0.02)
        base.add(1, *make_box(cx - 0.035, cx + 0.035, 0.115, 0.14, -0.08, 0.02))

    # Floor crossbars connecting left & right skids
    base.add(0, *make_box(-0.66, 0.66, 0.03, 0.09, 0.28, 0.38))
    base.add(0, *make_box(-0.66, 0.66, 0.03, 0.08, -0.31, -0.23))
    base.add(1, *make_box(-0.56, 0.56, 0.04, 0.085, 0.08, 0.16))

    # --- Vertical steel uprights & rear struts (strictly z >= 0.06) ---
    for sx in (-1.0, 1.0):
        cx = sx * 0.72
        # Main vertical post: y 0.11..2.52, z 0.08..0.20
        frame.add(0, *make_box(cx - 0.045, cx + 0.045, 0.11, 2.52, 0.08, 0.20))
        # Collar flange at base of upright
        frame.add(1, *make_box(cx - 0.062, cx + 0.062, 0.11, 0.24, 0.06, 0.23))
        # Mid-height clamping collar
        frame.add(1, *make_box(cx - 0.056, cx + 0.056, 1.52, 1.68, 0.07, 0.22))
        # Diagonal rear stabilizer strut from rear skid up to upright
        frame.add(1, *make_strut((cx, 0.11, 0.40), (cx, 1.08, 0.18), 0.042, 0.042))
        # Secondary upper rear brace
        frame.add(0, *make_strut((cx, 0.11, 0.40), (cx, 0.55, 0.18), 0.032, 0.032))

    # Top gantry crossbar (y: 2.50..2.58, z: 0.06..0.22)
    frame.add(0, *make_box(-0.78, 0.78, 2.50, 2.58, 0.06, 0.22))
    frame.add(4, *make_box(-0.78, -0.66, 2.505, 2.575, 0.055, 0.225))
    frame.add(4, *make_box(0.66, 0.78, 2.505, 2.575, 0.055, 0.225))
    frame.add(1, *make_box(-0.14, 0.14, 2.48, 2.58, 0.055, 0.23))

    # Horizontal rear cross-rails behind target
    for ry in (0.68, 1.60, 2.46):
        frame.add(1, *make_box(-0.70, 0.70, ry - 0.03, ry + 0.03, 0.11, 0.18))

    # --- Target backing plate, outer armor ring & rear deflector (strictly z >= 0.04) ---
    # Plywood/rubber backing disc behind the target plane (z: 0.05..0.095, r=0.93)
    backer.add(3, *make_disc_z(0.0, 1.60, 0.05, 0.095, 0.93, segments=20))
    # Dark steel outer armor rim bezel (z: 0.04..0.125, inner r=0.925, outer r=0.985)
    backer.add(5, *make_ring_z(0.0, 1.60, 0.04, 0.125, 0.925, 0.985, segments=20))
    # Rear X-brace behind backing disc (z: 0.10..0.15)
    backer.add(0, *make_strut((-0.66, 0.88, 0.13), (0.66, 2.32, 0.13), 0.045, 0.035))
    backer.add(0, *make_strut((0.66, 0.88, 0.13), (-0.66, 2.32, 0.13), 0.045, 0.035))
    # Rear armored bullet-deflector hood (z: 0.20..0.46, y: 0.90..2.30)
    backer.add(5, *make_box(-0.62, 0.62, 0.92, 2.28, 0.22, 0.28))
    # Angled rear armor side cheeks & top visor
    backer.add(0, *make_box(-0.64, -0.58, 0.92, 2.28, 0.20, 0.44))
    backer.add(0, *make_box(0.58, 0.64, 0.92, 2.28, 0.20, 0.44))
    backer.add(1, *make_box(-0.64, 0.64, 2.24, 2.30, 0.20, 0.46))
    backer.add(1, *make_box(-0.64, 0.64, 0.90, 0.96, 0.20, 0.46))

    return materials, [
        ("base", base.merge_by_material()),
        ("frame", frame.merge_by_material()),
        ("backer", backer.merge_by_material()),
    ]


def build_ceiling_light():
    """Industrial indoor shooting range ceiling LED/fluorescent fixture.

    Origin (0, 0, 0), bounds: x in [-0.90, 0.90], y in [-0.14, 0.0], z in [-0.16, 0.16].
    """
    materials = [
        {"name": "aluminum_housing", "pbrMetallicRoughness": {"baseColorFactor": [0.48, 0.52, 0.56, 1.0], "metallicFactor": 0.85, "roughnessFactor": 0.32}},
        {"name": "dark_steel_bracket", "pbrMetallicRoughness": {"baseColorFactor": [0.18, 0.20, 0.23, 1.0], "metallicFactor": 0.82, "roughnessFactor": 0.45}},
        {"name": "endcap_charcoal", "pbrMetallicRoughness": {"baseColorFactor": [0.14, 0.16, 0.19, 1.0], "metallicFactor": 0.40, "roughnessFactor": 0.55}},
        {"name": "diffuser_warm_white", "pbrMetallicRoughness": {"baseColorFactor": [0.97, 0.95, 0.88, 1.0], "metallicFactor": 0.0, "roughnessFactor": 0.20}},
        {"name": "reflector_silver", "pbrMetallicRoughness": {"baseColorFactor": [0.74, 0.77, 0.80, 1.0], "metallicFactor": 0.90, "roughnessFactor": 0.22}},
    ]

    housing = MeshBuilder()
    diffuser = MeshBuilder()

    # Ceiling mount spine & suspension brackets (y: -0.05..0.0)
    housing.add(1, *make_box(-0.76, 0.76, -0.018, 0.0, -0.055, 0.055))
    for sx in (-0.64, 0.64):
        housing.add(1, *make_box(sx - 0.045, sx + 0.045, -0.055, 0.0, -0.09, 0.09))
        housing.add(0, *make_box(sx - 0.025, sx + 0.025, -0.06, -0.015, -0.11, 0.11))

    # Main extruded aluminum body (y: -0.115..-0.045, x: -0.86..+0.86)
    housing.add(0, *make_box(-0.86, 0.86, -0.095, -0.045, -0.155, 0.155))
    # Top heat-sink fins
    for zf in (-0.11, -0.055, 0.0, 0.055, 0.11):
        housing.add(1, *make_box(-0.82, 0.82, -0.045, -0.032, zf - 0.008, zf + 0.008))

    # Heavy molded end-caps (x: ±0.86..±0.90)
    housing.add(2, *make_box(-0.90, -0.86, -0.135, -0.04, -0.16, 0.16))
    housing.add(2, *make_box(0.86, 0.90, -0.135, -0.04, -0.16, 0.16))

    # Angled side reflector skirts (y: -0.135..-0.095, z: ±0.125..±0.16)
    housing.add(4, *make_box(-0.86, 0.86, -0.132, -0.095, -0.16, -0.13))
    housing.add(4, *make_box(-0.86, 0.86, -0.132, -0.095, 0.13, 0.16))

    # Luminous warm-white diffuser panels (3 bays separated by aluminum louver ribs)
    bays = [(-0.84, -0.305), (-0.285, 0.285), (0.305, 0.84)]
    for x0, x1 in bays:
        diffuser.add(3, *make_box(x0, x1, -0.14, -0.105, -0.122, 0.122))

    # Cross-baffle ribs & protective wire-guard bars
    for rx in (-0.295, 0.295):
        housing.add(0, *make_box(rx - 0.014, rx + 0.014, -0.138, -0.095, -0.145, 0.145))
    for rx in (-0.58, 0.0, 0.58):
        housing.add(1, *make_box(rx - 0.008, rx + 0.008, -0.14, -0.13, -0.135, 0.135))
    # Longitudinal protective steel guard rails
    for rz in (-0.06, 0.06):
        housing.add(1, *make_box(-0.86, 0.86, -0.14, -0.134, rz - 0.006, rz + 0.006))

    return materials, [
        ("housing", housing.merge_by_material()),
        ("diffuser", diffuser.merge_by_material()),
    ]


def build_ballistic_panel():
    """Ballistic side baffle / protective wall pillar panel.

    Origin (0, 0, 0), bounds: x in [-0.14, 0.14], y in [0.0, 3.4], z in [-0.28, 0.28].
    Symmetric in X so it mounts cleanly on both left (-3.38) and right (+3.38) walls.
    """
    materials = [
        {"name": "steel_frame", "pbrMetallicRoughness": {"baseColorFactor": [0.16, 0.18, 0.21, 1.0], "metallicFactor": 0.85, "roughnessFactor": 0.42}},
        {"name": "ballistic_steel", "pbrMetallicRoughness": {"baseColorFactor": [0.27, 0.31, 0.36, 1.0], "metallicFactor": 0.90, "roughnessFactor": 0.34}},
        {"name": "acoustic_rubber", "pbrMetallicRoughness": {"baseColorFactor": [0.12, 0.13, 0.15, 1.0], "metallicFactor": 0.08, "roughnessFactor": 0.88}},
        {"name": "bolt_silver", "pbrMetallicRoughness": {"baseColorFactor": [0.58, 0.62, 0.66, 1.0], "metallicFactor": 0.92, "roughnessFactor": 0.25}},
        {"name": "safety_amber", "pbrMetallicRoughness": {"baseColorFactor": [0.82, 0.56, 0.12, 1.0], "metallicFactor": 0.25, "roughnessFactor": 0.45}},
    ]

    frame = MeshBuilder()
    armor = MeshBuilder()

    # Heavy floor anchor plate (y: 0..0.08) & ceiling anchor cap (y: 3.32..3.40)
    frame.add(0, *make_box(-0.14, 0.14, 0.0, 0.08, -0.28, 0.28))
    frame.add(0, *make_box(-0.14, 0.14, 3.32, 3.40, -0.28, 0.28))

    # Corner anchor bolts on base plate
    for bx in (-0.11, 0.11):
        for bz in (-0.23, 0.23):
            frame.add(3, *make_box(bx - 0.015, bx + 0.015, 0.08, 0.105, bz - 0.015, bz + 0.015))

    # Vertical steel outer posts (front & rear edges along Z)
    frame.add(0, *make_box(-0.12, 0.12, 0.08, 3.32, -0.28, -0.21))
    frame.add(0, *make_box(-0.12, 0.12, 0.08, 3.32, 0.21, 0.28))

    # Horizontal structural stiffener beams
    for hy in (0.85, 1.70, 2.55):
        frame.add(0, *make_box(-0.125, 0.125, hy - 0.04, hy + 0.04, -0.27, 0.27))

    # Angled / chamfered ballistic steel core plates (faceted V-profile on ±X faces)
    # 4 vertical bays between stiffeners
    bays = [(0.08, 0.81), (0.89, 1.66), (1.74, 2.51), (2.59, 3.32)]
    for y0, y1 in bays:
        # Chamfered hexagonal cross-section in XZ: wide at center (x=±0.115, z=±0.10), tapered to x=±0.075 at z=±0.21
        pts_bot = [
            (-0.075, y0, -0.21), (-0.115, y0, -0.09), (-0.115, y0, 0.09), (-0.075, y0, 0.21),
            (0.075, y0, 0.21), (0.115, y0, 0.09), (0.115, y0, -0.09), (0.075, y0, -0.21),
        ]
        pts_top = [(x, y1, z) for (x, _, z) in pts_bot]
        quads = []
        n = len(pts_bot)
        for i in range(n):
            j = (i + 1) % n
            quads.append([pts_bot[i], pts_bot[j], pts_top[j], pts_top[i]])
        armor.add(1, *make_prism_from_quads(quads))

    # Acoustic absorption rubber ribs along both ±X faces
    for ry in (0.26, 0.44, 0.62, 1.08, 1.48, 1.94, 2.12, 2.30, 2.78, 2.96, 3.14):
        armor.add(2, *make_box(-0.135, 0.135, ry - 0.022, ry + 0.022, -0.15, 0.15))

    # Range safety amber identification band at eye/chest height (y: 1.22..1.34)
    armor.add(4, *make_box(-0.138, 0.138, 1.22, 1.34, -0.18, 0.18))

    return materials, [
        ("frame", frame.merge_by_material()),
        ("armor", armor.merge_by_material()),
    ]


# ---------------------------------------------------------------------------
# 4. Pure-Python Software Rasterizer for Visual Inspection Previews
# ---------------------------------------------------------------------------

def render_texture_preview(tex_paths, out_path):
    """Create a 2x2 gallery showing each texture (left: 1x tile, right: 2x2 seamless check)."""
    cell = 512
    canvas = Image.new("RGB", (cell * 2 + 40, cell * 2 + 90), (24, 26, 30))
    draw = ImageDraw.Draw(canvas)
    order = ["floor", "wall", "backwall", "ceiling"]
    for idx, name in enumerate(order):
        r, c = divmod(idx, 2)
        ox = 15 + c * (cell + 10)
        oy = 40 + r * (cell + 35)
        img = Image.open(tex_paths[name]).convert("RGB")
        # Left half: 1x view (256x256), Right half: 2x2 tiled seamless check (256x256)
        single = img.resize((256, 256), Image.LANCZOS)
        q = img.resize((128, 128), Image.LANCZOS)
        tiled = Image.new("RGB", (256, 256))
        tiled.paste(q, (0, 0))
        tiled.paste(q, (128, 0))
        tiled.paste(q, (0, 128))
        tiled.paste(q, (128, 128))

        canvas.paste(single, (ox, oy))
        canvas.paste(tiled, (ox + 256, oy))
        draw.line((ox + 256, oy, ox + 256, oy + 256), fill=(220, 180, 40), width=1)
        kb = os.path.getsize(tex_paths[name]) / 1024.0
        draw.text((ox + 4, oy - 18), f"{name}.webp (512x512, {kb:.1f}KB) | Left: 1x  Right: 2x2 tile", fill=(235, 240, 245))
    canvas.save(out_path)


def render_glb_preview(materials, node_meshes, title, out_path, show_target_disc=False):
    """Render 3 orthographic/perspective views (Front, 3/4 Iso, Side) using Painter's algorithm."""
    # Extract all triangles with colors
    tris = []
    all_v = []
    for _, grouped in node_meshes:
        for mat_idx, (verts, norms, indices) in grouped.items():
            fc = materials[mat_idx]["pbrMetallicRoughness"]["baseColorFactor"]
            rgb = (fc[0] * 255.0, fc[1] * 255.0, fc[2] * 255.0)
            for i in range(0, len(indices), 3):
                a = verts[indices[i]]
                b = verts[indices[i + 1]]
                c = verts[indices[i + 2]]
                na = norms[indices[i]]
                nb = norms[indices[i + 1]]
                nc = norms[indices[i + 2]]
                n = _normalize((na[0] + nb[0] + nc[0], na[1] + nb[1] + nc[1], na[2] + nb[2] + nc[2]))
                tris.append((a, b, c, n, rgb))
                all_v.extend([a, b, c])

    # Optional semi-reference target disc at z=0, center=(0,1.6,0), r=0.90 to verify clearance
    if show_target_disc:
        segs = 24
        for i in range(segs):
            a0 = 2.0 * math.pi * i / segs
            a1 = 2.0 * math.pi * ((i + 1) % segs) / segs
            p0 = (0.0, 1.6, 0.0)
            p1 = (0.9 * math.cos(a0), 1.6 + 0.9 * math.sin(a0), 0.0)
            p2 = (0.9 * math.cos(a1), 1.6 + 0.9 * math.sin(a1), 0.0)
            col = (210, 60, 60) if (i % 2 == 0) else (235, 235, 235)
            tris.append((p0, p1, p2, (0.0, 0.0, -1.0), col))

    v_np = np.asarray(all_v, dtype=np.float32)
    center = (v_np.min(axis=0) + v_np.max(axis=0)) * 0.5
    extent = float(np.max(v_np.max(axis=0) - v_np.min(axis=0))) or 1.0

    w_panel, h_panel = 360, 360
    canvas = Image.new("RGB", (w_panel * 3, h_panel + 36), (26, 30, 36))
    draw = ImageDraw.Draw(canvas)
    draw.text((12, 10), title, fill=(240, 245, 250))

    views = [
        ("Front (-Z -> +Z)", 0.0, 0.0),
        ("3/4 Iso", 0.62, 0.28),
        ("Side (+X -> -X)", 1.5708, 0.05),
    ]
    light = _normalize((0.35, 0.72, -0.60))

    for v_idx, (label, yaw, pitch) in enumerate(views):
        ox = v_idx * w_panel
        oy = 36
        draw.rectangle((ox + 2, oy + 2, ox + w_panel - 2, oy + h_panel - 2), fill=(34, 39, 46), outline=(70, 78, 90))
        cy, sy = math.cos(yaw), math.sin(yaw)
        cp, sp = math.cos(pitch), math.sin(pitch)

        def rot(p):
            x, y, z = p[0] - center[0], p[1] - center[1], p[2] - center[2]
            x1 = x * cy + z * sy
            z1 = -x * sy + z * cy
            y2 = y * cp - z1 * sp
            z2 = y * sp + z1 * cp
            return (x1, y2, z2)

        projected = []
        scale = (min(w_panel, h_panel) * 0.78) / extent
        for a, b, c, n, rgb in tris:
            ra, rb, rc = rot(a), rot(b), rot(c)
            depth = (ra[2] + rb[2] + rc[2]) / 3.0
            ndotl = abs(n[0] * light[0] + n[1] * light[1] + n[2] * light[2])
            shade = 0.36 + 0.64 * ndotl
            col = (
                int(min(255, rgb[0] * shade)),
                int(min(255, rgb[1] * shade)),
                int(min(255, rgb[2] * shade)),
            )
            pts2d = [
                (ox + w_panel * 0.5 + ra[0] * scale, oy + h_panel * 0.5 - ra[1] * scale),
                (ox + w_panel * 0.5 + rb[0] * scale, oy + h_panel * 0.5 - rb[1] * scale),
                (ox + w_panel * 0.5 + rc[0] * scale, oy + h_panel * 0.5 - rc[1] * scale),
            ]
            projected.append((depth, pts2d, col))

        # Back-to-front (+Z is farther from front camera)
        projected.sort(key=lambda item: item[0], reverse=True)
        for _, pts2d, col in projected:
            draw.polygon(pts2d, fill=col)

        draw.text((ox + 10, oy + 8), label, fill=(220, 226, 232))

    canvas.save(out_path)


# ---------------------------------------------------------------------------
# 5. Main Pipeline
# ---------------------------------------------------------------------------

def main():
    status = {"ok": False, "step": "init"}
    try:
        import torch

        if not torch.cuda.is_available():
            raise RuntimeError("CUDA GPU is not available on this Colab runtime")

        device = "cuda"
        gpu_name = torch.cuda.get_device_name(0)
        gpu_short = "L4" if "L4" in gpu_name else ("T4" if "T4" in gpu_name else gpu_name)
        print(f"[gpu] Active GPU: {gpu_name} ({gpu_short})")
        status["gpuFullName"] = gpu_name
        status["gpu"] = gpu_short

        # 1. Synthesize photorealistic seamless textures on GPU
        status["step"] = "textures"
        tex_stats = {}
        tex_paths = {}
        for name in ("floor", "wall", "backwall", "ceiling"):
            final_img = gpu_synthesize_texture(name, device)
            out_path = os.path.join(TEX_DIR, f"{name}.webp")
            size_bytes, qual = save_webp_under_limit(final_img, out_path, max_bytes=78 * 1024)
            w, h = final_img.size
            if w != 512 or h != 512 or size_bytes > 80 * 1024:
                raise RuntimeError(f"Texture {name} failed constraints: {w}x{h}, {size_bytes}B")
            tex_paths[name] = out_path
            tex_stats[name] = {
                "path": f"public/textures/range/{name}.webp",
                "width": w,
                "height": h,
                "sizeBytes": size_bytes,
                "webpQuality": qual,
            }
            print(f"[tex] Saved {name}.webp: {w}x{h}, {size_bytes} bytes (q={qual})")

        render_texture_preview(tex_paths, os.path.join(PREVIEW_DIR, "textures_preview.png"))

        # 2. Generate 3D GLB models & validate geometry
        status["step"] = "models"
        builders = {
            "target_stand": (build_target_stand, True),
            "ceiling_light": (build_ceiling_light, False),
            "ballistic_panel": (build_ballistic_panel, False),
        }
        model_stats = {}
        for name, (fn, show_disc) in builders.items():
            materials, node_meshes = fn()
            out_path = os.path.join(MODEL_DIR, f"{name}.glb")
            info, pts = export_glb(out_path, materials, node_meshes)

            if not (200 <= info["triangles"] <= 1200):
                raise RuntimeError(f"{name}.glb triangles out of range: {info['triangles']}")
            if info["sizeBytes"] > 80 * 1024:
                raise RuntimeError(f"{name}.glb too large: {info['sizeBytes']} bytes")

            # Strict target_stand clearance check
            if name == "target_stand":
                for x, y, z in pts:
                    if z <= 0.025:
                        if y > 0.145:
                            raise RuntimeError(f"target_stand vertex violates front floor-only rule: ({x:.3f}, {y:.3f}, {z:.3f})")
                        if math.hypot(x, y - 1.6) <= 0.92:
                            raise RuntimeError(f"target_stand vertex enters target disc zone: ({x:.3f}, {y:.3f}, {z:.3f})")

            model_stats[name] = {
                "path": f"public/models/range/{name}.glb",
                "sizeBytes": info["sizeBytes"],
                "vertices": info["vertices"],
                "triangles": info["triangles"],
                "nodes": info["nodes"],
                "materials": info["materials"],
                "boundsMin": info["boundsMin"],
                "boundsMax": info["boundsMax"],
            }
            print(
                f"[glb] Saved {name}.glb: {info['triangles']} tris, {info['sizeBytes']} bytes, "
                f"min={info['boundsMin']}, max={info['boundsMax']}"
            )
            render_glb_preview(
                materials,
                node_meshes,
                f"{name}.glb ({info['triangles']} tris, {info['sizeBytes']/1024:.1f}KB)",
                os.path.join(PREVIEW_DIR, f"{name}_preview.png"),
                show_target_disc=show_disc,
            )

        status["ok"] = True
        status["step"] = "done"
        status["textures"] = tex_stats
        status["models"] = model_stats

    except Exception as exc:
        status["ok"] = False
        status["error"] = f"{type(exc).__name__}: {exc}"
        status["traceback"] = traceback.format_exc()
        print(status["traceback"], file=sys.stderr)

    status_path = os.path.join(OUT_ROOT, "status.json")
    with open(status_path, "w", encoding="utf-8") as f:
        json.dump(status, f, indent=2)

    tar_path = "/content/range_out.tar.gz"
    with tarfile.open(tar_path, "w:gz") as tf:
        tf.add(OUT_ROOT, arcname="range_out")
    print(f"[done] Packaged {tar_path} (ok={status['ok']})")


if __name__ == "__main__":
    main()
