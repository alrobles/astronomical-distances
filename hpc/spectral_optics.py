"""Spectral tables, CIE 1931 2-deg observer, RGB9_E5 codec, and planetary optics.

Provides 41-band (380-780 nm, 10 nm step) solar irradiance, molecular absorption
profiles (Ozone Chappuis, Karkoschka CH4), surface spectral reflectance, and
vertical optical extinction/scattering profiles for the 11 unique columns
covering all 13 scenarios of astronomical-distances.
"""

from __future__ import annotations

import math
from typing import Any

import numpy as np

AU_M = 149_597_870_700.0
R_SUN_M = 695_700_000.0

WL_NM = np.linspace(380.0, 780.0, 41, dtype=np.float64)
D_WL = 10.0

SOLAR_SSI_41 = np.array([
    1.110, 1.125, 1.540, 1.750, 1.760, 1.680, 1.860, 2.040, 2.080, 2.050,
    2.075, 1.950, 1.945, 1.885, 1.850, 1.875, 1.865, 1.855, 1.825, 1.815,
    1.805, 1.775, 1.750, 1.715, 1.680, 1.640, 1.605, 1.565, 1.535, 1.500,
    1.465, 1.425, 1.390, 1.355, 1.320, 1.285, 1.250, 1.220, 1.190, 1.160,
    1.130,
], dtype=np.float64)

CIE_X_41 = np.array([
    0.0014, 0.0042, 0.0143, 0.0435, 0.1344, 0.2839, 0.3483, 0.3362, 0.2908, 0.1954,
    0.0956, 0.0320, 0.0049, 0.0093, 0.0633, 0.1655, 0.2904, 0.4334, 0.5945, 0.7621,
    0.9163, 1.0263, 1.0622, 1.0026, 0.8544, 0.6424, 0.4479, 0.2835, 0.1649, 0.0874,
    0.0468, 0.0227, 0.0114, 0.0058, 0.0029, 0.0014, 0.0007, 0.0003, 0.0002, 0.0001,
    0.0000,
], dtype=np.float64)

CIE_Y_41 = np.array([
    0.0000, 0.0001, 0.0004, 0.0012, 0.0040, 0.0116, 0.0230, 0.0380, 0.0600, 0.0910,
    0.1390, 0.2080, 0.3230, 0.5030, 0.7100, 0.8620, 0.9540, 0.9950, 0.9950, 0.9520,
    0.8700, 0.7570, 0.6310, 0.5030, 0.3810, 0.2650, 0.1750, 0.1070, 0.0610, 0.0320,
    0.0170, 0.0082, 0.0041, 0.0021, 0.0010, 0.0005, 0.0002, 0.0001, 0.0001, 0.0000,
    0.0000,
], dtype=np.float64)

CIE_Z_41 = np.array([
    0.0065, 0.0201, 0.0679, 0.2074, 0.6456, 1.3856, 1.7471, 1.7721, 1.6692, 1.2876,
    0.8130, 0.4652, 0.2720, 0.1582, 0.0782, 0.0422, 0.0203, 0.0087, 0.0039, 0.0021,
    0.0017, 0.0011, 0.0008, 0.0003, 0.0002, 0.0000, 0.0000, 0.0000, 0.0000, 0.0000,
    0.0000, 0.0000, 0.0000, 0.0000, 0.0000, 0.0000, 0.0000, 0.0000, 0.0000, 0.0000,
    0.0000,
], dtype=np.float64)

_RAW_LUX = 683.0 * float(np.sum(SOLAR_SSI_41 * CIE_Y_41 * D_WL))
SOLAR_SSI_41 = SOLAR_SSI_41 * (127_500.0 / _RAW_LUX)
_RAW_X = float(np.sum(SOLAR_SSI_41 * CIE_X_41 * D_WL))
_RAW_Y = float(np.sum(SOLAR_SSI_41 * CIE_Y_41 * D_WL))
_RAW_Z = float(np.sum(SOLAR_SSI_41 * CIE_Z_41 * D_WL))
# Radiometric D65-white-balanced CIE XYZ observer so 1 au solar beam maps to Y=1361.0
# and XYZ_TO_REC709 * (CIE_CMFS @ SOLAR_SSI_41) == [1361.0, 1361.0, 1361.0] (matching L1):
CIE_CMFS = np.stack([
    CIE_X_41 * D_WL * (0.95047 * 1361.0 / _RAW_X),
    CIE_Y_41 * D_WL * (1.00000 * 1361.0 / _RAW_Y),
    CIE_Z_41 * D_WL * (1.08883 * 1361.0 / _RAW_Z),
], axis=0)

IDX8_SLICES = [(0, 5), (5, 10), (10, 15), (15, 20), (20, 25), (25, 30), (30, 35), (35, 41)]
WL_32 = np.linspace(386.25, 773.75, 32, dtype=np.float64)

CK_WEIGHTS = np.array([0.42, 0.33, 0.18, 0.07], dtype=np.float64)
CK_MULTS = np.array([0.14, 0.62, 1.85, 5.15], dtype=np.float64)

PROFILES: dict[str, dict[str, Any]] = {
    "mercury": {"radius_km": 2439.7, "base_km": 0.0, "top_km": 40.0, "r_au": 0.387098, "vacuum": True},
    "venus_column": {"radius_km": 6051.8, "base_km": 0.0, "top_km": 105.0, "r_au": 0.723332, "vacuum": False},
    "earth": {"radius_km": 6371.0, "base_km": 0.0, "top_km": 85.0, "r_au": 1.000000, "vacuum": False},
    "mars": {"radius_km": 3389.5, "base_km": 0.0, "top_km": 65.0, "r_au": 1.523679, "vacuum": False},
    "jupiter": {"radius_km": 69911.0, "base_km": 0.0, "top_km": 180.0, "r_au": 5.2044, "vacuum": False},
    "europa": {"radius_km": 1560.8, "base_km": 0.0, "top_km": 30.0, "r_au": 5.2044, "vacuum": True},
    "saturn": {"radius_km": 58232.0, "base_km": 0.0, "top_km": 260.0, "r_au": 9.5826, "vacuum": False},
    "titan": {"radius_km": 2574.7, "base_km": 0.0, "top_km": 320.0, "r_au": 9.5826, "vacuum": False},
    "uranus": {"radius_km": 25362.0, "base_km": 0.0, "top_km": 200.0, "r_au": 19.1913, "vacuum": False},
    "neptune": {"radius_km": 24622.0, "base_km": 0.0, "top_km": 190.0, "r_au": 30.0690, "vacuum": False},
    "pluto": {"radius_km": 1188.3, "base_km": 0.0, "top_km": 180.0, "r_au": 39.482, "vacuum": False},
}

WORLD_TO_PROFILE: dict[str, tuple[str, float]] = {
    "mercury": ("mercury", 0.0017),
    "venus_surface": ("venus_column", 0.0017),
    "venus_clouds": ("venus_column", 55.0),
    "venus_top": ("venus_column", 72.0),
    "earth": ("earth", 0.0017),
    "mars": ("mars", 0.0017),
    "jupiter": ("jupiter", 0.002),
    "europa": ("europa", 0.0017),
    "saturn": ("saturn", 0.002),
    "titan": ("titan", 0.0017),
    "uranus": ("uranus", 0.002),
    "neptune": ("neptune", 0.002),
    "pluto": ("pluto", 0.0017),
}


def methane_cross_section_rel(wl_nm: np.ndarray) -> np.ndarray:
    """Relative Karkoschka (1998) visible/NIR CH4 absorption bands."""
    bands = [
        (486.0, 6.0, 0.008), (543.0, 8.5, 0.085), (576.0, 10.0, 0.045),
        (619.0, 11.5, 0.480), (666.0, 13.0, 0.140), (702.0, 12.0, 0.340),
        (727.0, 14.5, 1.950), (784.0, 18.0, 2.600),
    ]
    prof = np.full_like(wl_nm, 0.0015, dtype=np.float64)
    for center, sigma, amp in bands:
        prof += amp * np.exp(-0.5 * ((wl_nm - center) / sigma) ** 2)
    return prof


def ozone_chappuis_rel(wl_nm: np.ndarray) -> np.ndarray:
    """Relative Ozone Chappuis absorption band (450-720 nm, double peak 574/603 nm)."""
    p1 = 0.88 * np.exp(-0.5 * ((wl_nm - 574.0) / 36.0) ** 2)
    p2 = 1.00 * np.exp(-0.5 * ((wl_nm - 603.0) / 28.0) ** 2)
    wing = 0.26 * np.exp(-0.5 * ((wl_nm - 525.0) / 42.0) ** 2)
    return p1 + p2 + wing


def ground_spectral_albedo(profile_id: str, wl_nm: np.ndarray) -> np.ndarray:
    """Representative spectral surface/deck reflectance across 380-780 nm."""
    u = (wl_nm - 380.0) / 400.0
    table = {
        "mars": 0.048 + 0.235 / (1.0 + np.exp(-(wl_nm - 575.0) / 38.0)),
        "venus_column": 0.025 + 0.075 * (u ** 1.3),
        "earth": 0.09 + 0.04 * u + 0.04 * np.exp(-0.5 * ((wl_nm - 550.0) / 28.0) ** 2) + 0.14 / (1.0 + np.exp(-(wl_nm - 710.0) / 14.0)),
        "titan": 0.04 + 0.15 * (u ** 1.5),
        "pluto": 0.31 + 0.17 * (u ** 0.85),
        "europa": 0.71 - 0.08 * u,
        "jupiter": 0.46 + 0.32 / (1.0 + np.exp(-(wl_nm - 480.0) / 45.0)),
        "saturn": 0.46 + 0.32 / (1.0 + np.exp(-(wl_nm - 480.0) / 45.0)),
        "uranus": np.clip(0.74 - 0.42 * (u ** 1.6), 0.18, 0.76),
        "neptune": np.clip(0.76 - 0.58 * (u ** 1.5), 0.10, 0.78),
    }
    return table.get(profile_id, np.clip(0.085 + 0.040 * u, 0.05, 0.20))


def _exp_weight(z_km: np.ndarray, scale_km: float, top_km: float, base_km: float = 0.0) -> np.ndarray:
    active = z_km >= base_km
    denom = scale_km * (1.0 - math.exp(-max(1e-3, top_km - base_km) / scale_km))
    out = np.zeros_like(z_km)
    out[active] = np.exp(-(z_km[active] - base_km) / scale_km) / denom
    return out


def _gauss_weight(z_km: np.ndarray, center_km: float, sigma_km: float, top_km: float) -> np.ndarray:
    norm = sigma_km * math.sqrt(0.5 * math.pi) * (
        math.erf((top_km - center_km) / (math.sqrt(2.0) * sigma_km))
        + math.erf(center_km / (math.sqrt(2.0) * sigma_km))
    )
    return np.exp(-0.5 * ((z_km - center_km) / sigma_km) ** 2) / max(1e-9, norm)


def evaluate_vertical_optics(profile_id: str, z_km: np.ndarray) -> dict[str, np.ndarray]:
    """Return (NZ, 41) arrays of optical coefficients for profile_id."""
    top_km = float(PROFILES[profile_id]["top_km"])
    nz, n_wl = z_km.shape[0], WL_NM.shape[0]
    ray_rel = (550.0 / WL_NM) ** 4.05

    b_sr = np.zeros((nz, n_wl), dtype=np.float64)
    b_sm = np.zeros((nz, n_wl), dtype=np.float64)
    b_ac = np.zeros((nz, n_wl), dtype=np.float64)
    b_ak = np.zeros((nz, n_wl), dtype=np.float64)
    g1 = np.full((nz, n_wl), 0.70, dtype=np.float64)
    g2, alpha = -0.20, 0.90

    if profile_id == "earth":
        wr, wm = _exp_weight(z_km, 8.4, top_km)[:, None], _exp_weight(z_km, 1.4, top_km)[:, None]
        wo3 = _gauss_weight(z_km, 22.0, 5.5, top_km)[:, None]
        b_sr = wr * (0.0973 * ray_rel)[None, :]
        tau_m = 0.080 * ((550.0 / WL_NM) ** 1.15)
        b_sm = wm * (0.95 * tau_m)[None, :]
        b_ac = wm * (0.05 * tau_m)[None, :] + wo3 * (0.032 * ozone_chappuis_rel(WL_NM))[None, :]
        g1[:], g2, alpha = 0.68, -0.20, 0.92
    elif profile_id == "mars":
        wr, wm = _exp_weight(z_km, 10.8, top_km)[:, None], _exp_weight(z_km, 11.2, top_km)[:, None]
        b_sr = wr * (0.0010 * ray_rel)[None, :]
        tau_d = 0.57 * ((550.0 / WL_NM) ** 0.22)
        w0_d = 0.67 + 0.275 / (1.0 + np.exp(-(WL_NM - 545.0) / 36.0))
        b_sm, b_ac = wm * (tau_d * w0_d)[None, :], wm * (tau_d * (1.0 - w0_d))[None, :]
        g1[:], g2, alpha = (0.875 - 0.185 * ((WL_NM - 380.0) / 400.0))[None, :], -0.25, 0.91
    elif profile_id == "venus_column":
        wr = _exp_weight(z_km, 15.9, top_km)[:, None]
        wc_main = _gauss_weight(z_km, 56.5, 6.2, top_km)[:, None]
        wc_haze = _exp_weight(z_km, 4.5, top_km, base_km=68.0)[:, None]
        tau_r = 4.15 * ray_rel
        w0_r = np.clip(0.999 - 0.065 * np.exp(-((WL_NM - 380.0) / 85.0) ** 2), 0.90, 0.9995)
        b_sr, b_ac = wr * (tau_r * w0_r)[None, :], wr * (tau_r * (1.0 - w0_r))[None, :]
        uv_abs = 0.0012 + 0.036 * np.exp(-((WL_NM - 380.0) / 78.0) ** 2)
        tau_c = 31.5 * ((550.0 / WL_NM) ** 0.18)
        b_sm = wc_main * (tau_c * (1.0 - uv_abs))[None, :] + wc_haze * 0.08
        b_ac += wc_main * (tau_c * uv_abs)[None, :] + wc_haze * (0.08 * uv_abs * 2.5)[None, :]
        b_ak = wr * (0.04 * np.exp(-((WL_NM - 780.0) / 25.0) ** 2))[None, :]
        g1[:], g2, alpha = (0.775 - 0.025 * ((WL_NM - 380.0) / 400.0))[None, :], -0.20, 0.92
    elif profile_id == "titan":
        wr = _exp_weight(z_km, 21.0, top_km)[:, None]
        ws1 = np.where((z_km >= 0.0) & (z_km <= 30.0), 1.0 / 30.0, 0.0)[:, None]
        ws2 = np.where((z_km > 30.0) & (z_km <= 80.0), 1.0 / 50.0, 0.0)[:, None]
        ws3 = _exp_weight(z_km, 45.0, top_km, base_km=80.0)[:, None]
        b_sr = wr * (0.63 * ray_rel)[None, :]
        th_tau = (550.0 / WL_NM) ** 1.65
        w0_th = np.clip(0.54 + 0.42 * ((WL_NM - 380.0) / 400.0) ** 0.85, 0.50, 0.96)
        wm_tot = ws1 * 3.45 + ws2 * 3.05 + ws3 * 1.61
        b_sm, b_ac = wm_tot * (th_tau * w0_th)[None, :], wm_tot * (th_tau * (1.0 - w0_th))[None, :]
        b_ak = wr * (0.28 * methane_cross_section_rel(WL_NM))[None, :]
        g1[:], g2, alpha = (0.84 - 0.09 * ((WL_NM - 380.0) / 400.0))[None, :], -0.16, 0.90
    elif profile_id in ("jupiter", "saturn"):
        is_jup = profile_id == "jupiter"
        wr = _exp_weight(z_km, 27.0 if is_jup else 59.5, top_km)[:, None]
        wm = _exp_weight(z_km, 16.0 if is_jup else 32.0, top_km)[:, None]
        b_sr = wr * ((0.075 if is_jup else 0.083) * ray_rel)[None, :]
        chromo = np.clip(0.78 + 0.20 * ((WL_NM - 380.0) / 400.0), 0.76, 0.985)
        tau_m = (0.25 if is_jup else 0.32) * ((550.0 / WL_NM) ** 0.55)
        b_sm, b_ac = wm * (tau_m * chromo)[None, :], wm * (tau_m * (1.0 - chromo))[None, :]
        b_ak = wr * (0.045 * methane_cross_section_rel(WL_NM))[None, :]
        g1[:], g2, alpha = 0.73, -0.20, 0.89
    elif profile_id in ("uranus", "neptune"):
        is_nep = profile_id == "neptune"
        wr = _exp_weight(z_km, 20.3 if is_nep else 27.7, top_km)[:, None]
        wm = _exp_weight(z_km, 12.0 if is_nep else 15.0, top_km)[:, None]
        wch4 = _exp_weight(z_km, 15.0 if is_nep else 18.0, top_km)[:, None]
        b_sr = wr * ((0.122 if is_nep else 0.110) * ray_rel)[None, :]
        tau_m = (0.12 if is_nep else 0.27) * ((550.0 / WL_NM) ** 0.35)
        b_sm, b_ac = wm * (0.98 * tau_m)[None, :], wm * (0.02 * tau_m)[None, :]
        b_ak = wch4 * ((2.65 if is_nep else 1.55) * methane_cross_section_rel(WL_NM))[None, :]
        g1[:], g2, alpha = 0.70, -0.20, 0.88
    elif profile_id == "pluto":
        wm = _exp_weight(z_km, 50.0, top_km) * (1.0 + 0.35 * np.sin(2.0 * math.pi * z_km / 3.8) * np.exp(-z_km / 38.0))
        tau_h = 0.011 * ((550.0 / WL_NM) ** 1.85)
        b_sm, b_ac = wm[:, None] * (0.96 * tau_h)[None, :], wm[:, None] * (0.04 * tau_h)[None, :]
        g1[:], g2, alpha = (0.79 - 0.08 * ((WL_NM - 380.0) / 400.0))[None, :], -0.15, 0.90

    return {
        "b_sca_r": b_sr, "b_sca_m": b_sm, "b_abs_c": b_ac, "b_abs_k": b_ak,
        "g1": g1, "g2": np.array([g2], dtype=np.float64), "alpha": np.array([alpha], dtype=np.float64),
    }


def encode_rgb9_e5(xyz: np.ndarray) -> np.ndarray:
    """Pack positive float array (..., 3) into OpenGL UNSIGNED_INT_5_9_9_9_REV (uint32)."""
    clamped = np.clip(xyz, 0.0, 65408.0)
    max_c = np.maximum(np.maximum(clamped[..., 0], clamped[..., 1]), clamped[..., 2])
    nz = max_c > 1e-12
    exp_raw = np.floor(np.log2(np.where(nz, max_c, 1.0))).astype(np.int32) + 16
    exp_s = np.where(nz, np.clip(exp_raw, 0, 31), 0)
    denom = np.ldexp(1.0, exp_s - 24)
    bump = (np.floor(max_c / denom + 0.5).astype(np.int32) == 512) & (exp_s < 31)
    exp_s = np.where(bump, exp_s + 1, exp_s)
    denom = np.ldexp(1.0, exp_s - 24)

    r_m = np.clip(np.floor(clamped[..., 0] / denom + 0.5).astype(np.uint32), 0, 511)
    g_m = np.clip(np.floor(clamped[..., 1] / denom + 0.5).astype(np.uint32), 0, 511)
    b_m = np.clip(np.floor(clamped[..., 2] / denom + 0.5).astype(np.uint32), 0, 511)
    return r_m | (g_m << np.uint32(9)) | (b_m << np.uint32(18)) | (exp_s.astype(np.uint32) << np.uint32(27))


def decode_rgb9_e5(packed: np.ndarray) -> np.ndarray:
    """Inverse of encode_rgb9_e5 for round-trip verification."""
    r_m = (packed & np.uint32(0x1FF)).astype(np.float64)
    g_m = ((packed >> np.uint32(9)) & np.uint32(0x1FF)).astype(np.float64)
    b_m = ((packed >> np.uint32(18)) & np.uint32(0x1FF)).astype(np.float64)
    exp_s = ((packed >> np.uint32(27)) & np.uint32(0x1F)).astype(np.int32)
    scale = np.ldexp(1.0, exp_s - 24)
    return np.stack([r_m * scale, g_m * scale, b_m * scale], axis=-1)
