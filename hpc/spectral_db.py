"""Generate precomputed 41-band spectral radiative-transfer database (ADL2).

Solves spherical-shell multi-scattering with azimuthal Fourier modes (m=0..2)
and 4-point correlated-k molecular absorption across 380-780 nm (10 nm step),
projecting image tables to linear CIE 1931 2-deg XYZ in WebGL2 RGB9_E5 format
with strict two-branch horizon separation (no sky/ground cross-filtering),
8-band finite-range path tables for mountain aerial perspective, and 32-band
lazy spectrometer tiles (W m^-2 sr^-1 nm^-1).
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import math
import struct
import sys
from pathlib import Path
from typing import Any

import numpy as np

if __package__ is None or __package__ == "":
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from spectral_optics import (  # noqa: E402
    CIE_CMFS,
    CK_MULTS,
    CK_WEIGHTS,
    IDX8_SLICES,
    PROFILES,
    SOLAR_SSI_41,
    WL_32,
    WL_NM,
    WORLD_TO_PROFILE,
    encode_rgb9_e5,
    evaluate_vertical_optics,
    ground_spectral_albedo,
)


def _spherical_airmass(r_km: float, h_km: float, h_scale_km: float, mu: float) -> float:
    y_val = (r_km + h_km) / max(0.5, h_scale_km)
    cos_z = max(-0.22, mu)
    return math.sqrt((y_val * cos_z) ** 2 + 2.0 * y_val + 1.0) - y_val * cos_z


def _phase_fourier_matrices(
    mu_nodes: np.ndarray,
    mu_weights: np.ndarray,
    f_ray: float,
    g1_val: float,
    g2_val: float,
    alpha_val: float,
) -> tuple[np.ndarray, np.ndarray]:
    """Build Fourier azimuth harmonics m=0,1,2 of phase function over 16 streams."""
    n_dir = mu_nodes.shape[0]
    n_phi = 32
    phi = ((np.arange(n_phi, dtype=np.float64) + 0.5) / n_phi) * math.pi
    sin_n = np.sqrt(np.maximum(0.0, 1.0 - mu_nodes * mu_nodes))
    cg = mu_nodes[:, None, None] * mu_nodes[None, :, None] + (sin_n[:, None, None] * sin_n[None, :, None]) * np.cos(phi)[None, None, :]
    p_r = (3.0 / (16.0 * math.pi)) * (1.0 + cg * cg)
    d1 = np.maximum(1e-6, 1.0 + g1_val * g1_val - 2.0 * g1_val * cg)
    d2 = np.maximum(1e-6, 1.0 + g2_val * g2_val - 2.0 * g2_val * cg)
    p_m1 = (1.0 - g1_val * g1_val) / (4.0 * math.pi * d1 * np.sqrt(d1))
    p_m2 = (1.0 - g2_val * g2_val) / (4.0 * math.pi * d2 * np.sqrt(d2))
    p_tot = f_ray * p_r + (1.0 - f_ray) * (alpha_val * p_m1 + (1.0 - alpha_val) * p_m2)

    m0 = (2.0 * math.pi / n_phi) * np.sum(p_tot, axis=2)
    for _ in range(10):
        row_s = np.sum(m0 * mu_weights[None, :], axis=1)
        sc = np.where(row_s > 0.0, 1.0 / np.sqrt(row_s), 1.0)
        m0 = m0 * (sc[:, None] * sc[None, :])

    m_harm = np.zeros((3, n_dir, n_dir), dtype=np.float64)
    m_harm[0] = m0
    m_harm[1] = (2.0 * math.pi / n_phi) * np.sum(p_tot * np.cos(phi)[None, None, :], axis=2)
    m_harm[2] = (2.0 * math.pi / n_phi) * np.sum(p_tot * np.cos(2.0 * phi)[None, None, :], axis=2)
    return m_harm, sin_n


def _sweep_radiance(
    j_src: np.ndarray,
    exp_cell: np.ndarray,
    one_minus_exp: np.ndarray,
    base_up: float = 0.0,
) -> np.ndarray:
    """Perform exact exponential downward (0..7) and upward (8..15) radiative transfer sweep."""
    nz = j_src.shape[0]
    out = np.zeros((nz + 1, 16), dtype=np.float64)
    for jz in range(nz - 1, -1, -1):
        out[jz, :8] = out[jz + 1, :8] * exp_cell[jz, ::-1] + j_src[jz, :8] * one_minus_exp[jz, ::-1]
    out[0, 8:] = base_up
    for jz in range(nz):
        out[jz + 1, 8:] = out[jz, 8:] * exp_cell[jz] + j_src[jz, 8:] * one_minus_exp[jz]
    return out


def _solve_single_fourier_mode(
    m_idx: int,
    w0: np.ndarray,
    f_solar_1au: float,
    t_mid: np.ndarray,
    t_base: float,
    mu_pos: float,
    albedo_g: float,
    s_vec: np.ndarray,
    w_mat: np.ndarray,
    exp_cell: np.ndarray,
    one_minus_exp: np.ndarray,
    dn_flux_w: np.ndarray,
    thick_col: bool,
) -> tuple[np.ndarray, np.ndarray]:
    """Solve order-1 and multi-scattering (orders >= 2) for azimuth mode m_idx."""
    j_s = (w0 * f_solar_1au * t_mid)[:, None] * s_vec[None, :]
    cur1 = _sweep_radiance(j_s, exp_cell, one_minus_exp, base_up=0.0)
    cell_mean = 0.5 * (cur1[:-1] + cur1[1:])

    if m_idx == 0 and albedo_g > 0.0 and mu_pos > 0.0:
        ig0 = (albedo_g / math.pi) * (f_solar_1au * mu_pos * t_base)
        g_up = _sweep_radiance(np.zeros_like(j_s), exp_cell, one_minus_exp, base_up=ig0)[:, 8:]
        cell_mean[:, 8:] += 0.5 * (g_up[:-1] + g_up[1:])

    acc_ms = np.zeros_like(cur1)
    prev_norm = 0.0
    max_ord = 48 if (m_idx == 0 and thick_col) else 18

    for order in range(2, max_ord + 1):
        j_ms = w0[:, None] * (cell_mean @ w_mat.T)
        nxt_dn = _sweep_radiance(j_ms, exp_cell, one_minus_exp, base_up=0.0)
        b_up = 0.0
        if m_idx == 0 and albedo_g > 0.0:
            f_dn = 2.0 * math.pi * float(np.sum(nxt_dn[0, :8] * dn_flux_w))
            if order == 2:
                f_dn += 2.0 * math.pi * float(np.sum(cur1[0, :8] * dn_flux_w))
            b_up = (albedo_g / math.pi) * f_dn
        nxt = _sweep_radiance(j_ms, exp_cell, one_minus_exp, base_up=b_up) if b_up > 0.0 else nxt_dn

        cur_norm = float(np.max(np.abs(nxt)))
        if order == max_ord and m_idx == 0 and prev_norm > 1e-12 and 0.0 < cur_norm / prev_norm < 0.985:
            acc_ms += nxt / (1.0 - cur_norm / prev_norm)
        else:
            acc_ms += nxt
        if cur_norm < 1e-8:
            break
        cell_mean = 0.5 * (nxt[:-1] + nxt[1:])
        prev_norm = cur_norm

    return cur1, acc_ms


def _solve_wavelength_ms(
    d_tau_c: np.ndarray,
    d_tau_k: np.ndarray,
    b_sca_dz: np.ndarray,
    f_ray_col: float,
    g1_col: float,
    g2_col: float,
    alpha_col: float,
    albedo_g: float,
    f_solar_1au: float,
    r_km: float,
    z_edges: np.ndarray,
    mu_s_grid: np.ndarray,
    phi_grid: np.ndarray,
    h_idx_nodes: np.ndarray,
    mu8_x: np.ndarray,
    mu8_w: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Solve correlated-k azimuthal Fourier SOS (orders >= 2) + order 1 for one wavelength."""
    nz = d_tau_c.shape[0]
    nodes = np.concatenate([-mu8_x[::-1], mu8_x])
    weights = np.concatenate([mu8_w[::-1], mu8_w])
    m_harm, sin_nodes = _phase_fourier_matrices(nodes, weights, f_ray_col, g1_col, g2_col, alpha_col)

    has_ck = float(np.sum(d_tau_k)) > 1e-6
    q_weights = CK_WEIGHTS if has_ck else np.array([1.0], dtype=np.float64)
    q_mults = CK_MULTS if has_ck else np.array([0.0], dtype=np.float64)

    nh, ns, nphi = h_idx_nodes.shape[0], mu_s_grid.shape[0], phi_grid.shape[0]
    cos_m_phi = np.stack([np.ones_like(phi_grid), np.cos(phi_grid), np.cos(2.0 * phi_grid)], axis=0)
    dn_flux_w = mu8_x[::-1] * mu8_w[::-1]

    ms_streams = np.zeros((nh, ns, nphi, 16), dtype=np.float64)
    tot_streams_h = np.zeros((nh, ns, nphi, 16), dtype=np.float64)
    t_sun_eff = np.zeros((nh, ns), dtype=np.float64)
    e_diff_h = np.zeros((nh, ns), dtype=np.float64)
    e_dir_h = np.zeros((nh, ns), dtype=np.float64)
    h_eff_scale = max(2.0, 0.22 * float(z_edges[-1] - z_edges[0]))
    az = ((np.arange(24, dtype=np.float64) + 0.5) / 24.0) * math.pi

    for qw, qm in zip(q_weights, q_mults, strict=True):
        dt = d_tau_c + qm * d_tau_k
        w0 = np.clip(b_sca_dz / np.maximum(1e-9, dt), 0.0, 0.999999)
        tau_above = np.zeros(nz + 1, dtype=np.float64)
        tau_above[:-1] = np.cumsum(dt[::-1])[::-1]
        thick_col = float(np.sum(dt)) > 8.0

        x_cell = dt[:, None] / mu8_x[None, :]
        exp_cell = np.exp(-np.minimum(x_cell, 80.0))
        one_minus_exp = np.where(x_cell < 1e-4, x_cell * (1.0 - 0.5 * x_cell), 1.0 - exp_cell)

        for isun, mu_s in enumerate(mu_s_grid):
            am_s = _spherical_airmass(r_km, float(z_edges[0]), h_eff_scale, float(mu_s))
            if mu_s <= -0.14 or am_s > 65.0:
                continue
            t_profile = np.exp(-np.minimum(tau_above * am_s, 85.0))
            t_mid = np.exp(-np.minimum((tau_above[1:] + 0.5 * dt) * am_s, 85.0))
            t_sun_eff[:, isun] += qw * t_profile[h_idx_nodes]
            mu_pos = max(0.0, float(mu_s))
            e_dir_h[:, isun] += qw * f_solar_1au * mu_pos * t_profile[h_idx_nodes]

            sin_s = math.sqrt(max(0.0, 1.0 - min(1.0, float(mu_s * mu_s))))
            cg_s = (-max(-0.25, float(mu_s))) * nodes[:, None] + sin_s * sin_nodes[:, None] * np.cos(az)[None, :]
            pr_s = (3.0 / (16.0 * math.pi)) * (1.0 + cg_s * cg_s)
            d1s = np.maximum(1e-6, 1.0 + g1_col * g1_col - 2.0 * g1_col * cg_s)
            d2s = np.maximum(1e-6, 1.0 + g2_col * g2_col - 2.0 * g2_col * cg_s)
            pm_s = alpha_col * (1.0 - g1_col * g1_col) / (4.0 * math.pi * d1s * np.sqrt(d1s)) + (
                (1.0 - alpha_col) * (1.0 - g2_col * g2_col) / (4.0 * math.pi * d2s * np.sqrt(d2s))
            )
            p_s = f_ray_col * pr_s + (1.0 - f_ray_col) * pm_s
            s_harm = np.stack([
                np.mean(p_s, axis=1),
                2.0 * np.mean(p_s * np.cos(az)[None, :], axis=1),
                2.0 * np.mean(p_s * np.cos(2.0 * az)[None, :], axis=1),
            ], axis=0)

            i1_modes = np.zeros((3, nz + 1, 16), dtype=np.float64)
            ims_modes = np.zeros((3, nz + 1, 16), dtype=np.float64)
            for m_idx in range(3):
                w_mat = m_harm[m_idx] * (weights[None, :] * (1.0 if m_idx == 0 else 0.5))
                i1_modes[m_idx], ims_modes[m_idx] = _solve_single_fourier_mode(
                    m_idx, w0, f_solar_1au, t_mid, float(t_profile[0]), mu_pos, albedo_g,
                    s_harm[m_idx], w_mat, exp_cell, one_minus_exp, dn_flux_w, thick_col,
                )

            ms_streams[:, isun, :, :] += qw * np.maximum(0.0, np.einsum("mhd,mp->hpd", ims_modes[:, h_idx_nodes, :], cos_m_phi))
            tot_streams_h[:, isun, :, :] += qw * np.maximum(0.0, np.einsum("mhd,mp->hpd", i1_modes[:, h_idx_nodes, :] + ims_modes[:, h_idx_nodes, :], cos_m_phi))
            i_tot_dn = i1_modes[0, h_idx_nodes, :8] + ims_modes[0, h_idx_nodes, :8]
            e_diff_h[:, isun] += qw * 2.0 * math.pi * np.sum(i_tot_dn * dn_flux_w[None, :], axis=1)

    return ms_streams, tot_streams_h, t_sun_eff, e_diff_h, e_dir_h


def _interp_streams_to_branches(
    ms_streams: np.ndarray,
    mu8_x: np.ndarray,
    h_nodes_km: np.ndarray,
    r_km: float,
    nv_sky: int,
    nv_gnd: int,
) -> tuple[np.ndarray, np.ndarray]:
    """Map 16 Gauss streams onto strict two-branch sky [mu_g, 1] and ground [-1, mu_g] grids."""
    nh, ns, nphi, _ = ms_streams.shape
    sky_src = ms_streams[..., :8][..., ::-1]
    gnd_src = ms_streams[..., 8:]

    t_sky = np.linspace(0.0, 1.0, nv_sky, dtype=np.float64)
    t_gnd = np.linspace(0.0, 1.0, nv_gnd, dtype=np.float64)
    out_sky = np.zeros((nh, ns, nphi, nv_sky), dtype=np.float64)
    out_gnd = np.zeros((nh, ns, nphi, nv_gnd), dtype=np.float64)

    for ih, hk in enumerate(h_nodes_km):
        hp = max(0.0, float(hk))
        mu_g = -math.sqrt(hp * (2.0 * r_km + hp)) / (r_km + hp)
        eff_sky = np.clip(np.abs(mu_g + (1.0 - mu_g) * (t_sky * t_sky)), mu8_x[0], mu8_x[-1])
        eff_gnd = np.clip(np.abs(mu_g - (1.0 + mu_g) * (t_gnd * t_gnd)), mu8_x[0], mu8_x[-1])

        idx_s = np.clip(np.searchsorted(mu8_x, eff_sky) - 1, 0, 6)
        f_s = (eff_sky - mu8_x[idx_s]) / (mu8_x[idx_s + 1] - mu8_x[idx_s])
        s_ih = sky_src[ih]
        out_sky[ih] = s_ih[:, :, idx_s] * (1.0 - f_s)[None, None, :] + s_ih[:, :, idx_s + 1] * f_s[None, None, :]

        idx_g = np.clip(np.searchsorted(mu8_x, eff_gnd) - 1, 0, 6)
        f_g = (eff_gnd - mu8_x[idx_g]) / (mu8_x[idx_g + 1] - mu8_x[idx_g])
        g_ih = gnd_src[ih]
        out_gnd[ih] = g_ih[:, :, idx_g] * (1.0 - f_g)[None, None, :] + g_ih[:, :, idx_g + 1] * f_g[None, None, :]

    return out_sky, out_gnd


def _write_type2_tile(
    out_dir: Path,
    tile_id: str,
    spec_41_slice: np.ndarray,
    t_sun_41_slice: np.ndarray,
    e_tot_41_slice: np.ndarray,
    mu_s_grid: np.ndarray,
    phi_grid: np.ndarray,
    nv_sky: int,
    nv_gnd: int,
    r_km: float,
    base_km: float,
    top_km: float,
) -> tuple[Path, int, bytes]:
    ns, nphi = mu_s_grid.shape[0], phi_grid.shape[0]
    spec_32 = np.zeros((ns, nphi, nv_sky + nv_gnd, 32), dtype=np.float16)
    t_zen_32 = np.zeros((ns, 32), dtype=np.float16)
    e_tot_32 = np.zeros((ns, 32), dtype=np.float16)
    for k32, wl_c in enumerate(WL_32):
        pos = min(39.999, max(0.0, (float(wl_c) - 380.0) / 10.0))
        i0 = int(math.floor(pos))
        fr = pos - i0
        spec_32[..., k32] = ((1.0 - fr) * spec_41_slice[..., i0] + fr * spec_41_slice[..., i0 + 1]).astype(np.float16)
        t_zen_32[:, k32] = ((1.0 - fr) * t_sun_41_slice[:, i0] + fr * t_sun_41_slice[:, i0 + 1]).astype(np.float16)
        e_tot_32[:, k32] = ((1.0 - fr) * e_tot_41_slice[:, i0] + fr * e_tot_41_slice[:, i0 + 1]).astype(np.float16)

    hdr_t2 = struct.pack(
        "<4sHHHHHHHHfffffII16s",
        b"ADL2", 2, 2, 1, nv_sky, nv_gnd, ns, nphi, 32,
        float(r_km), float(base_km), float(top_km), 1.0, 0.0, 0, 0,
        tile_id.encode("ascii")[:16].ljust(16, b"\x00"),
    )
    raw_t2 = b"".join([
        hdr_t2, WL_32.astype("<f4").tobytes(), mu_s_grid.astype("<f4").tobytes(),
        phi_grid.astype("<f4").tobytes(), spec_32.astype("<f2").tobytes(),
        t_zen_32.astype("<f2").tobytes(), e_tot_32.astype("<f2").tobytes(),
    ])
    t2_path = out_dir / f"{tile_id}_spec32.bin.gz"
    t2_gz = gzip.compress(raw_t2, compresslevel=9, mtime=0)
    t2_path.write_bytes(t2_gz)
    return t2_path, len(raw_t2), t2_gz


def build_profile_adl2(profile_id: str, out_dir: Path) -> dict[str, Any]:
    """Compute 41-band spectral RT for one profile and write Type-1 & Type-2 ADL2 .bin.gz files."""
    spec = PROFILES[profile_id]
    r_km, base_km, top_km = float(spec["radius_km"]), float(spec["base_km"]), float(spec["top_km"])
    is_vac = bool(spec["vacuum"])

    # nh * ns = 12 * 20 = 240 <= 256 (fits WebGL2 MAX_3D_TEXTURE_SIZE minimum guarantee everywhere!)
    nh, nv_sky, nv_gnd, ns, nphi = (2, 8, 4, 8, 4) if is_vac else (12, 20, 12, 20, 12)
    nz = 66
    z_edges = base_km + (top_km - base_km) * (np.linspace(0.0, 1.0, nz + 1) ** 2.0)
    h_idx_nodes = np.array([0, nz], dtype=np.int32) if is_vac else (np.arange(nh, dtype=np.int32) * 6)
    h_nodes_exact = z_edges[h_idx_nodes]

    u_s = np.linspace(-0.42, 1.0, ns, dtype=np.float64)
    mu_s_grid = np.sign(u_s) * (u_s * u_s)
    phi_grid = 0.5 * math.pi * (1.0 - np.cos(math.pi * np.linspace(0.0, 1.0, nphi, dtype=np.float64)))

    mu8_x, mu8_w = np.polynomial.legendre.leggauss(8)
    mu8_x, mu8_w = 0.5 * (mu8_x + 1.0), 0.5 * mu8_w

    ms_sky_xyz = np.zeros((nh, ns, nphi, nv_sky, 3), dtype=np.float64)
    ms_gnd_xyz = np.zeros((nh, ns, nphi, nv_gnd, 3), dtype=np.float64)
    t_sun_41 = np.ones((nh, ns, 41), dtype=np.float64)
    e_diff_41 = np.zeros((nh, ns, 41), dtype=np.float64)
    e_dir_41 = np.zeros((nh, ns, 41), dtype=np.float64)
    spec_41_all_h = np.zeros((nh, ns, nphi, nv_sky + nv_gnd, 41), dtype=np.float64)

    dz = z_edges[1:] - z_edges[:-1]
    opt = evaluate_vertical_optics(profile_id, 0.5 * (z_edges[:-1] + z_edges[1:]))
    alb_41 = ground_spectral_albedo(profile_id, WL_NM)

    if not is_vac:
        for iwl in range(41):
            b_sr, b_sm = opt["b_sca_r"][:, iwl], opt["b_sca_m"][:, iwl]
            b_sca_dz = (b_sr + b_sm) * dz
            tot_sca = float(np.sum(b_sca_dz))
            f_ray_col = float(np.sum(b_sr * dz)) / tot_sca if tot_sca > 1e-12 else 1.0
            g1_col = float(np.sum(opt["g1"][:, iwl] * b_sm * dz) / max(1e-12, float(np.sum(b_sm * dz))))

            ms_str, tot_h_str, t_s, e_df, e_dr = _solve_wavelength_ms(
                (b_sr + b_sm + opt["b_abs_c"][:, iwl]) * dz, opt["b_abs_k"][:, iwl] * dz, b_sca_dz,
                f_ray_col, g1_col, float(opt["g2"][0]), float(opt["alpha"][0]),
                float(alb_41[iwl]), float(SOLAR_SSI_41[iwl]), r_km, z_edges,
                mu_s_grid, phi_grid, h_idx_nodes, mu8_x, mu8_w,
            )
            sky_b, gnd_b = _interp_streams_to_branches(ms_str, mu8_x, h_nodes_exact, r_km, nv_sky, nv_gnd)
            cmf_w = CIE_CMFS[:, iwl]
            ms_sky_xyz += sky_b[..., None] * cmf_w[None, None, None, None, :]
            ms_gnd_xyz += gnd_b[..., None] * cmf_w[None, None, None, None, :]
            t_sun_41[:, :, iwl], e_diff_41[:, :, iwl], e_dir_41[:, :, iwl] = t_s, e_df, e_dr

            tot_sky, tot_gnd = _interp_streams_to_branches(tot_h_str, mu8_x, h_nodes_exact, r_km, nv_sky, nv_gnd)
            spec_41_all_h[:, :, :, :nv_sky, iwl] = tot_sky
            spec_41_all_h[:, :, :, nv_sky:, iwl] = tot_gnd
    else:
        t_sun_41[:, :, :] = (mu_s_grid > 0.0)[None, :, None].astype(np.float64)
        e_dir_41[:, :, :] = np.maximum(0.0, mu_s_grid)[None, :, None] * SOLAR_SSI_41[None, None, :]

    scale_ms = max(1e-6, float(np.max(ms_sky_xyz)), float(np.max(ms_gnd_xyz))) / 16384.0
    packed_sky = encode_rgb9_e5(ms_sky_xyz / scale_ms)
    packed_gnd = encode_rgb9_e5(ms_gnd_xyz / scale_ms)

    t_sun_8 = np.zeros((nh, ns, 8), dtype=np.float16)
    m_8_to_xyz = np.zeros((3, 8), dtype=np.float32)
    opt_36 = evaluate_vertical_optics(profile_id, base_km + (top_km - base_km) * (np.linspace(0.0, 1.0, 36) ** 2))
    b_ext_8 = np.zeros((36, 8), dtype=np.float16)
    b_sr_8 = np.zeros((36, 8), dtype=np.float16)
    b_sm_8 = np.zeros((36, 8), dtype=np.float16)
    g1_8 = np.zeros((36, 8), dtype=np.float16)
    alb_8 = np.zeros(8, dtype=np.float16)

    for b_idx, (a, b) in enumerate(IDX8_SLICES):
        ssi_w = SOLAR_SSI_41[a:b]
        t_sun_8[:, :, b_idx] = (np.sum(t_sun_41[:, :, a:b] * ssi_w[None, None, :], axis=2) / float(np.sum(ssi_w))).astype(np.float16)
        m_8_to_xyz[:, b_idx] = np.sum(CIE_CMFS[:, a:b] * ssi_w[None, :], axis=1).astype(np.float32)
        b_tot = opt_36["b_sca_r"][:, a:b] + opt_36["b_sca_m"][:, a:b] + opt_36["b_abs_c"][:, a:b] + opt_36["b_abs_k"][:, a:b]
        b_ext_8[:, b_idx] = np.mean(b_tot, axis=1).astype(np.float16)
        b_sr_8[:, b_idx] = np.mean(opt_36["b_sca_r"][:, a:b], axis=1).astype(np.float16)
        b_sm_8[:, b_idx] = np.mean(opt_36["b_sca_m"][:, a:b], axis=1).astype(np.float16)
        g1_8[:, b_idx] = np.mean(opt_36["g1"][:, a:b], axis=1).astype(np.float16)
        alb_8[b_idx] = float(np.mean(alb_41[a:b]))

    header = struct.pack(
        "<4sHHHHHHHHfffffII16s",
        b"ADL2", 2, 1, nh, nv_sky, nv_gnd, ns, nphi, 8,
        float(r_km), float(base_km), float(top_km), float(scale_ms), float(opt["g2"][0]),
        1 if is_vac else 0, int(float(opt["alpha"][0]) * 1_000_000),
        profile_id.encode("ascii")[:16].ljust(16, b"\x00"),
    )
    raw_t1 = b"".join([
        header,
        h_nodes_exact.astype("<f4").tobytes(),
        mu_s_grid.astype("<f4").tobytes(),
        phi_grid.astype("<f4").tobytes(),
        m_8_to_xyz.astype("<f4").tobytes(),
        alb_8.astype("<f2").tobytes(),
        packed_sky.astype("<u4").tobytes(),
        packed_gnd.astype("<u4").tobytes(),
        t_sun_8.astype("<f2").tobytes(),
        np.einsum("hsw,cw->hsc", e_diff_41, CIE_CMFS).astype("<f4").tobytes(),
        np.einsum("hsw,cw->hsc", e_dir_41, CIE_CMFS).astype("<f4").tobytes(),
        b_ext_8.astype("<f2").tobytes(),
        b_sr_8.astype("<f2").tobytes(),
        b_sm_8.astype("<f2").tobytes(),
        g1_8.astype("<f2").tobytes(),
    ])
    out_dir.mkdir(parents=True, exist_ok=True)
    t1_path = out_dir / f"{profile_id}_adl2.bin.gz"
    t1_gz = gzip.compress(raw_t1, compresslevel=9, mtime=0)
    t1_path.write_bytes(t1_gz)

    t2_path, raw_t2_len, t2_gz = _write_type2_tile(
        out_dir, profile_id, spec_41_all_h[0], t_sun_41[0], e_diff_41[0] + e_dir_41[0],
        mu_s_grid, phi_grid, nv_sky, nv_gnd, r_km, base_km, top_km,
    )
    if profile_id == "venus_column":
        for alt_id, alt_km in (("venus_clouds", 55.0), ("venus_top", 72.0)):
            uh = math.sqrt((alt_km - base_km) / (top_km - base_km)) * (nh - 1)
            ih0 = min(nh - 2, int(math.floor(uh)))
            fh = uh - ih0
            sp_h = (1.0 - fh) * spec_41_all_h[ih0] + fh * spec_41_all_h[ih0 + 1]
            ts_h = (1.0 - fh) * t_sun_41[ih0] + fh * t_sun_41[ih0 + 1]
            et_h = (1.0 - fh) * (e_diff_41[ih0] + e_dir_41[ih0]) + fh * (e_diff_41[ih0 + 1] + e_dir_41[ih0 + 1])
            _write_type2_tile(out_dir, alt_id, sp_h, ts_h, et_h, mu_s_grid, phi_grid, nv_sky, nv_gnd, r_km, base_km, top_km)

    return {
        "profile_id": profile_id,
        "vacuum": is_vac,
        "dims": {"nh": nh, "nv_sky": nv_sky, "nv_gnd": nv_gnd, "ns": ns, "nphi": nphi},
        "type1_file": t1_path.name,
        "type1_raw_bytes": len(raw_t1),
        "type1_gz_bytes": len(t1_gz),
        "type1_sha256": hashlib.sha256(t1_gz).hexdigest()[:16],
        "type2_file": t2_path.name,
        "type2_raw_bytes": raw_t2_len,
        "type2_gz_bytes": len(t2_gz),
        "type2_sha256": hashlib.sha256(t2_gz).hexdigest()[:16],
    }


def main() -> None:
    ap = argparse.ArgumentParser(description="Build 41-band ADL2 spectral radiative-transfer database.")
    ap.add_argument("--out-dir", type=Path, default=Path("assets/adl2"))
    ap.add_argument("--profile", choices=sorted(PROFILES.keys()), default=None)
    args = ap.parse_args()

    targets = [args.profile] if args.profile else list(PROFILES.keys())
    records = [build_profile_adl2(pid, args.out_dir) for pid in targets]
    manifest = {
        "schema": "ADL2-v2.0",
        "wavelength_grid_nm": {"min": 380.0, "max": 780.0, "step": 10.0, "count": 41},
        "observer": "CIE 1931 2-deg",
        "world_map": {wid: {"profile": p, "obs_alt_km": h} for wid, (p, h) in WORLD_TO_PROFILE.items()},
        "profiles": records,
    }
    (args.out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    tot_t1 = sum(int(r["type1_gz_bytes"]) for r in records) / 1024.0
    tot_t2 = sum(int(r["type2_gz_bytes"]) for r in records) / 1024.0
    print(f"Generated {len(records)} ADL2 profiles -> Type1={tot_t1:.1f} KiB gz, Type2={tot_t2:.1f} KiB gz")


if __name__ == "__main__":
    main()
