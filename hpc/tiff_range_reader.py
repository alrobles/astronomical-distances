"""HTTP Range reader for public-domain NASA PDS / USGS GeoTIFFs & Terrarium DEMs.

Fetches compact regional windows (256x256 - 512x512) directly from uncompressed
stripped ClassicTIFF / BigTIFF rasters on USGS Astrogeology S3 (`asc-pds-services`)
and USGS-3DEP / Mapzen Terrarium elevation tiles without downloading multi-GB files.
"""

from __future__ import annotations

import io
import math
import struct
import urllib.request
from typing import Any

import numpy as np
from PIL import Image

TYPE_SIZES = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 8: 2, 9: 4, 16: 8, 17: 8}
TYPE_FMTS = {1: "B", 3: "H", 4: "I", 8: "h", 9: "i", 16: "Q", 17: "q"}


def _http_range(url: str, start: int, end_incl: int, timeout: int = 30) -> bytes:
    req = urllib.request.Request(
        url,
        headers={"Range": f"bytes={start}-{end_incl}", "User-Agent": "astronomical-distances-dem/2.0"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def _read_tag_array(url: str, head_buf: bytes, endian: str, typ: int, count: int, val_bytes: bytes, ptr_sz: int) -> list[int]:
    elem_sz = TYPE_SIZES[typ]
    total_bytes = elem_sz * count
    fmt = endian + str(count) + TYPE_FMTS[typ]
    if total_bytes <= ptr_sz:
        return list(struct.unpack_from(fmt, val_bytes, 0))
    offset = struct.unpack_from(endian + ("Q" if ptr_sz == 8 else "I"), val_bytes, 0)[0]
    if offset + total_bytes <= len(head_buf):
        raw = head_buf[offset : offset + total_bytes]
    else:
        raw = _http_range(url, offset, offset + total_bytes - 1)
    return list(struct.unpack_from(fmt, raw, 0))


def read_stripped_tiff_info(url: str) -> dict[str, Any]:
    """Read ClassicTIFF or BigTIFF IFD metadata and StripOffsets via HTTP Range."""
    head = _http_range(url, 0, 65535)
    endian = "<" if head[:2] == b"II" else ">"
    ver = struct.unpack_from(endian + "H", head, 2)[0]
    is_big = ver == 43
    ptr_sz = 8 if is_big else 4
    ifd_off = struct.unpack_from(endian + ("Q" if is_big else "I"), head, 8 if is_big else 4)[0]

    if ifd_off + 4096 <= len(head):
        ibuf = head[ifd_off:]
    else:
        ibuf = _http_range(url, ifd_off, ifd_off + 16383)

    cnt = struct.unpack_from(endian + ("Q" if is_big else "H"), ibuf, 0)[0]
    hdr_step = 8 if is_big else 2
    entry_sz = 20 if is_big else 12
    raw_tags: dict[int, tuple[int, int, bytes]] = {}
    for idx in range(min(int(cnt), 64)):
        pos = hdr_step + idx * entry_sz
        tag, typ = struct.unpack_from(endian + "HH", ibuf, pos)
        n_el = struct.unpack_from(endian + ("Q" if is_big else "I"), ibuf, pos + 4)[0]
        v_bytes = ibuf[pos + 4 + ptr_sz : pos + entry_sz]
        raw_tags[tag] = (typ, int(n_el), v_bytes)

    def scalar(tag_id: int, default: int = 0) -> int:
        if tag_id not in raw_tags:
            return default
        t, n, vb = raw_tags[tag_id]
        return _read_tag_array(url, head, endian, t, min(1, n), vb, ptr_sz)[0]

    width = scalar(256)
    height = scalar(257)
    bps = scalar(258, 16)
    comp = scalar(259, 1)
    rps = scalar(278, 1)
    sfmt = scalar(339, 1)
    if comp != 1:
        raise ValueError(f"Expected uncompressed stripped TIFF (comp=1), got comp={comp} for {url}")

    t_off, n_off, vb_off = raw_tags[273]
    # Only need StripOffsets header metadata; defer reading full strip table if huge:
    strip_elem_sz = TYPE_SIZES[t_off]
    strip_table_off = struct.unpack_from(endian + ("Q" if is_big else "I"), vb_off, 0)[0] if strip_elem_sz * n_off > ptr_sz else -1

    return {
        "url": url,
        "endian": endian,
        "width": width,
        "height": height,
        "bps": bps,
        "rps": rps,
        "sample_format": sfmt,
        "strip_type": t_off,
        "strip_count": n_off,
        "strip_elem_sz": strip_elem_sz,
        "strip_table_off": strip_table_off,
        "head_buf": head,
        "vb_off": vb_off,
        "ptr_sz": ptr_sz,
    }


def _get_strip_offsets_slice(info: dict[str, Any], s0: int, s1_excl: int) -> list[int]:
    endian = str(info["endian"])
    typ = int(info["strip_type"])
    elem_sz = int(info["strip_elem_sz"])
    count = s1_excl - s0
    if int(info["strip_table_off"]) < 0:
        all_offs = _read_tag_array(
            str(info["url"]), info["head_buf"], endian, typ, int(info["strip_count"]), info["vb_off"], int(info["ptr_sz"])
        )
        return all_offs[s0:s1_excl]
    byte_start = int(info["strip_table_off"]) + s0 * elem_sz
    byte_end = byte_start + count * elem_sz - 1
    raw = _http_range(str(info["url"]), byte_start, byte_end)
    fmt = endian + str(count) + TYPE_FMTS[typ]
    return list(struct.unpack_from(fmt, raw, 0))


def fetch_equirect_window(
    url: str,
    lat_deg: float,
    lon_east_deg: float,
    center_lon_deg: float,
    win_px: int = 256,
    stride_px: int = 1,
    multiplier: float = 1.0,
) -> tuple[np.ndarray, np.ndarray, float]:
    """Fetch a (win_px, win_px) window centered at (lat_deg, lon_east_deg) via HTTP Range."""
    info = read_stripped_tiff_info(url)
    width, height = int(info["width"]), int(info["height"])
    bps, rps = int(info["bps"]), int(info["rps"])
    bytes_per_px = bps // 8

    # Map (lat_deg, lon_east_deg) to pixel coordinates:
    lon_rel = ((lon_east_deg - center_lon_deg + 180.0) % 360.0) - 180.0
    cx = int(round((lon_rel / 360.0 + 0.5) * width)) % width
    cy = int(np.clip(round((0.5 - lat_deg / 180.0) * height), 0, height - 1))

    half_span = (win_px * stride_px) // 2
    y_indices = np.clip(cy + np.arange(-half_span, half_span, stride_px, dtype=np.int64)[:win_px], 0, height - 1)
    x_indices = (cx + np.arange(-half_span, half_span, stride_px, dtype=np.int64)[:win_px]) % width

    s_first = int(y_indices[0]) // rps
    s_last = int(y_indices[-1]) // rps
    offsets = _get_strip_offsets_slice(info, s_first, s_last + 1)

    row_bytes = width * bytes_per_px
    strip_bytes = rps * row_bytes
    # Fetch contiguous byte range covering [s_first .. s_last] in chunks <= 28 MB:
    dtype_str = str(info["endian"]) + ("i2" if (bps == 16 and int(info["sample_format"]) == 2) else ("u2" if bps == 16 else "u1"))
    out = np.zeros((win_px, win_px), dtype=np.float64)

    # Check if strips are contiguous so we can fetch in 1-2 HTTP Range calls:
    byte_min = offsets[0]
    byte_max_excl = offsets[-1] + strip_bytes
    if byte_max_excl - byte_min <= 64 * 1024 * 1024:
        blob = _http_range(url, byte_min, byte_max_excl - 1, timeout=45)
        for iy, y_glob in enumerate(y_indices):
            s_idx = int(y_glob) // rps - s_first
            in_strip_row = int(y_glob) % rps
            r_start = (offsets[s_idx] - byte_min) + in_strip_row * row_bytes
            row_arr = np.frombuffer(blob, dtype=dtype_str, count=width, offset=r_start)
            out[iy] = row_arr[x_indices].astype(np.float64)
    else:
        for iy, y_glob in enumerate(y_indices):
            s_idx = int(y_glob) // rps - s_first
            in_strip_row = int(y_glob) % rps
            r_abs = offsets[s_idx] + in_strip_row * row_bytes
            rb = _http_range(url, r_abs, r_abs + row_bytes - 1, timeout=20)
            row_arr = np.frombuffer(rb, dtype=dtype_str, count=width)
            out[iy] = row_arr[x_indices].astype(np.float64)

    if bps == 16 and int(info["sample_format"]) == 2:
        valid = out > -32000.0
    else:
        valid = out > 0.0

    scaled = np.where(valid, out * multiplier, np.nan)
    # Fill isolated NaNs if any by nearest row/col median while keeping `valid` mask honest:
    if not np.all(valid):
        med = float(np.nanmedian(scaled)) if np.any(valid) else 0.0
        scaled = np.where(valid, scaled, med)
    deg_per_px = (360.0 / float(width)) * stride_px
    return scaled, valid, deg_per_px


def fetch_terrarium_hawaii_window(lat_deg: float, lon_deg: float, zoom: int = 12, out_px: int = 256) -> tuple[np.ndarray, np.ndarray, float]:
    """Fetch 2x2 USGS-3DEP/Mapzen Terrarium tiles around (lat, lon) and return (elev_m, is_land, cell_m)."""
    n_tiles = 2 ** zoom
    lat_rad = math.radians(lat_deg)
    fx = (lon_deg + 180.0) / 360.0 * n_tiles
    fy = (1.0 - math.log(math.tan(lat_rad) + 1.0 / math.cos(lat_rad)) / math.pi) / 2.0 * n_tiles
    tx0 = int(math.floor(fx - 0.5))
    ty0 = int(math.floor(fy - 0.5))

    mosaic = np.zeros((512, 512), dtype=np.float64)
    for dy in range(2):
        for dx in range(2):
            tx = (tx0 + dx) % n_tiles
            ty = max(0, min(n_tiles - 1, ty0 + dy))
            t_url = f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{zoom}/{tx}/{ty}.png"
            raw_png = urllib.request.urlopen(t_url, timeout=15).read()
            rgb = np.asarray(Image.open(io.BytesIO(raw_png)).convert("RGB"), dtype=np.float64)
            elev = (rgb[..., 0] * 256.0 + rgb[..., 1] + rgb[..., 2] / 256.0) - 32768.0
            mosaic[dy * 256 : (dy + 1) * 256, dx * 256 : (dx + 1) * 256] = elev

    cx = int(np.clip(round((fx - tx0) * 256.0), 128, 384))
    cy = int(np.clip(round((fy - ty0) * 256.0), 128, 384))
    crop = mosaic[cy - 128 : cy + 128, cx - 128 : cx + 128]
    if out_px != 256:
        pil_f = Image.fromarray(crop.astype(np.float32), mode="F").resize((out_px, out_px), Image.Resampling.BILINEAR)
        crop = np.asarray(pil_f, dtype=np.float64)
    is_land = crop > 0.25
    clamped = np.maximum(0.0, crop)
    cell_m = (156543.03392 * math.cos(lat_rad) / float(n_tiles)) * (256.0 / float(out_px))
    return clamped, is_land, cell_m
