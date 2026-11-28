"""Encode linear OpenEXR 360-deg panoramas into RGB Gain-Map Dual-WebP HDR packages.

Implements the Round-2 consensus HDR delivery format:
- Reads linear Rec.709 OpenEXR (`4096x2048` equirectangular) rendered by Cycles.
- Applies filmic AgX-like chroma-preserving tone-mapping to produce a clean
  autonomous `4096x2048` SDR WebP (`<scene>_pano_sdr.webp`).
- Decodes the actual saved SDR WebP back to linear space `B_c` and computes a
  per-channel RGB log2 gain map `g_c = log2((H_c + eps) / (B_c + eps))` saved
  as `2048x1024` RGB WebP (`<scene>_pano_gain.webp`), preserving full aureole
  chromaticity even where SDR highlights desaturate toward white.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

os.environ["OPENCV_IO_ENABLE_OPENEXR"] = "1"

import cv2  # noqa: E402
import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402

# AgX-inspired inset matrix (Rec.709 linear -> inset working primaries to prevent skewing orange/cobalt hues)
AGX_INSET = np.array([
    [0.84247906, 0.07843360, 0.07922375],
    [0.04232824, 0.87846864, 0.07916613],
    [0.04237565, 0.07843360, 0.87914297],
], dtype=np.float64)

AGX_OUTSET = np.linalg.inv(AGX_INSET)


def srgb_encode(lin: np.ndarray) -> np.ndarray:
    c = np.clip(lin, 0.0, 1.0)
    return np.where(c <= 0.0031308, 12.92 * c, 1.055 * (np.maximum(c, 1e-8) ** (1.0 / 2.4)) - 0.055)


def srgb_decode(srgb: np.ndarray) -> np.ndarray:
    c = np.clip(srgb, 0.0, 1.0)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def agx_tonemap_linear(hdr_rgb: np.ndarray, exposure_ev: float) -> np.ndarray:
    """Apply exposure + AgX inset sigmoid curve returning linear [0, 1] display RGB."""
    exposed = np.maximum(0.0, hdr_rgb) * (2.0 ** exposure_ev)
    inset = np.einsum("...j,ij->...i", exposed, AGX_INSET)
    # Log2 encoding over [-12.47393, +4.026069] stops around middle gray 0.18:
    ev = np.clip((np.log2(np.maximum(inset, 1e-10)) + 12.47393) / 16.5, 0.0, 1.0)
    # Smooth 6th-order S-curve matching Blender AgX Base contrast:
    x2 = ev * ev
    x4 = x2 * x2
    sig = 15.5 * x4 * x2 - 40.14 * x4 * ev + 31.96 * x4 - 6.868 * x2 * ev + 0.4298 * x2 + 0.1191 * ev - 0.00232
    sig = np.clip(sig, 0.0, 1.0)
    lin_curve = sig ** 2.2
    out = np.einsum("...j,ij->...i", lin_curve, AGX_OUTSET)
    return np.clip(out, 0.0, 1.0)


def read_exr_rgb(exr_path: Path, blender_bin: str = "") -> np.ndarray:
    """Read linear float32 RGB image from OpenEXR via OpenCV or headless Blender fallback."""
    bgr = cv2.imread(str(exr_path), cv2.IMREAD_ANYCOLOR | cv2.IMREAD_ANYDEPTH)
    if bgr is not None:
        if bgr.ndim == 2:
            bgr = np.stack([bgr, bgr, bgr], axis=-1)
        rgb = bgr[..., :3][..., ::-1].astype(np.float64)
        return np.nan_to_num(rgb, nan=0.0, posinf=65000.0, neginf=0.0)

    bl_exe = blender_bin or os.environ.get("BLENDER_BIN", "") or (shutil.which("blender") or "")
    if not bl_exe:
        raise ValueError(f"OpenCV built without OpenEXR; pass --blender-bin to decode {exr_path}")
    with tempfile.NamedTemporaryFile(suffix=".npy", delete=False) as tmp_f:
        npy_path = Path(tmp_f.name)
    try:
        expr = (
            "import bpy, numpy as np; "
            f"im = bpy.data.images.load({str(exr_path)!r}); "
            "w, h = im.size; px = np.empty(w * h * 4, dtype=np.float32); "
            "im.pixels.foreach_get(px); "
            f"np.save({str(npy_path)!r}, px.reshape((h, w, 4))[::-1, :, :3])"
        )
        res = subprocess.run([bl_exe, "-b", "-noaudio", "--python-exit-code", "1", "--python-expr", expr], check=False, capture_output=True, text=True)
        if res.returncode != 0:
            raise RuntimeError(f"Blender EXR decode failed: {res.stderr}")
        arr = np.load(npy_path).astype(np.float64)
        return np.nan_to_num(arr, nan=0.0, posinf=65000.0, neginf=0.0)
    finally:
        if npy_path.exists():
            npy_path.unlink()


def encode_dual_webp_panorama(
    exr_path: Path,
    meta_path: Path,
    out_dir: Path,
    scene: str,
    blender_bin: str = "",
) -> dict[str, Any]:
    """Convert linear OpenEXR panorama into SDR Base WebP + RGB Log2 GainMap WebP."""
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    exposure_ev = float(meta.get("exposure_ev", 0.0))
    hdr_lin = read_exr_rgb(exr_path, blender_bin=blender_bin)

    # Apply exposure so reconstructed HDR is already in calibrated camera-exposed linear units,
    # OR store unexposed HDR with exposure_ev applied in WebGL2:
    # Storing exposure-normalized linear HDR `H_exp = hdr_lin * 2^exposure_ev` keeps gain values centered near 0!
    hdr_exp = np.clip(hdr_lin * (2.0 ** exposure_ev), 0.0, 65000.0)
    base_lin = agx_tonemap_linear(hdr_lin, exposure_ev)
    base_u8 = np.clip(srgb_encode(base_lin) * 255.0 + 0.5, 0, 255).astype(np.uint8)

    out_dir.mkdir(parents=True, exist_ok=True)
    sdr_path = out_dir / f"{scene}_pano_sdr.webp"
    buf_sdr = io.BytesIO()
    Image.fromarray(base_u8, mode="RGB").save(buf_sdr, format="WEBP", quality=88, method=6)
    sdr_bytes = buf_sdr.getvalue()
    sdr_path.write_bytes(sdr_bytes)
    sdr_path.chmod(0o644)

    # Decode the ACTUAL WebP bytes so per-channel gain compensates WebP lossy chroma/luma drift!
    dec_u8 = np.asarray(Image.open(io.BytesIO(sdr_bytes)).convert("RGB"), dtype=np.float64) / 255.0
    dec_lin = srgb_decode(dec_u8)

    eps = 1.0 / 1024.0
    gain_full = np.log2((hdr_exp + eps) / (dec_lin + eps))
    # Downsample gain map 2x (2048x1024) using area interpolation
    h_full, w_full, _ = gain_full.shape
    gain_half = cv2.resize(gain_full.astype(np.float32), (w_full // 2, h_full // 2), interpolation=cv2.INTER_AREA)

    g_min = float(np.percentile(gain_half, 0.05)) - 0.05
    g_max = max(g_min + 0.5, float(np.percentile(gain_half, 99.98)) + 0.05)
    g_norm = np.clip((gain_half - g_min) / (g_max - g_min), 0.0, 1.0)
    gain_u8 = np.clip(g_norm * 255.0 + 0.5, 0, 255).astype(np.uint8)

    gain_path = out_dir / f"{scene}_pano_gain.webp"
    Image.fromarray(gain_u8, mode="RGB").save(gain_path, format="WEBP", quality=86, method=6)
    gain_path.chmod(0o644)

    # Verify round-trip median relative error on bright sky pixels:
    dec_gain_u8 = np.asarray(Image.open(gain_path).convert("RGB"), dtype=np.float64) / 255.0
    dec_gain_up = cv2.resize(dec_gain_u8.astype(np.float32), (w_full, h_full), interpolation=cv2.INTER_LINEAR)
    g_rec = g_min + dec_gain_up.astype(np.float64) * (g_max - g_min)
    hdr_rec = np.maximum(0.0, (dec_lin + eps) * (2.0 ** g_rec) - eps)
    sky_mask = hdr_exp[..., 1] > 0.02
    med_rel_err = float(np.median(np.abs(hdr_rec[sky_mask, 1] - hdr_exp[sky_mask, 1]) / hdr_exp[sky_mask, 1])) if np.any(sky_mask) else 0.0

    still_src = exr_path.parent / f"{scene}_hero.png"
    hero_name = None
    if still_src.exists():
        hero_dst = out_dir / f"{scene}_hero.webp"
        Image.open(still_src).convert("RGB").save(hero_dst, format="WEBP", quality=88, method=6)
        hero_dst.chmod(0o644)
        hero_name = hero_dst.name

    return {
        **meta,
        "sdr_file": sdr_path.name,
        "sdr_bytes": len(sdr_bytes),
        "sdr_sha256": hashlib.sha256(sdr_bytes).hexdigest()[:16],
        "gain_file": gain_path.name,
        "gain_bytes": gain_path.stat().st_size,
        "gain_min_log2": round(g_min, 5),
        "gain_max_log2": round(g_max, 5),
        "gain_eps": eps,
        "median_rel_err": round(med_rel_err, 5),
        "hero_webp": hero_name,
    }


def main() -> None:
    ap = argparse.ArgumentParser(description="Package OpenEXR panoramas into Dual-WebP HDR assets.")
    ap.add_argument("--staging-dir", type=Path, required=True)
    ap.add_argument("--out-dir", type=Path, default=Path("assets/panos"))
    ap.add_argument("--blender-bin", default=os.environ.get("BLENDER_BIN", ""))
    args = ap.parse_args()

    records: list[dict[str, Any]] = []
    for scene_dir in sorted(p for p in args.staging_dir.iterdir() if p.is_dir() and not p.name.startswith(".")):
        exr_p = scene_dir / f"{scene_dir.name}_pano.exr"
        meta_p = scene_dir / "pano_meta.json"
        if not exr_p.exists() or not meta_p.exists():
            continue
        rec = encode_dual_webp_panorama(exr_p, meta_p, args.out_dir, scene_dir.name, blender_bin=args.blender_bin)
        records.append(rec)
        kb = (int(rec["sdr_bytes"]) + int(rec["gain_bytes"])) / 1024.0
        print(f"[PANO] {scene_dir.name}: {kb:.1f} KiB Dual-WebP, med_err={rec['median_rel_err']*100:.2f}%")

    manifest_path = args.out_dir / "manifest.json"
    manifest_path.write_text(json.dumps({"schema": "ADPANO-v2.0", "panoramas": records}, indent=2, ensure_ascii=False), encoding="utf-8")
    manifest_path.chmod(0o644)


if __name__ == "__main__":
    main()
