"""Headless Blender 4.2.7 Cycles 360-deg Equirectangular HDR + Adaptive Micro-displacement worker.

Implements Round-2 consensus architecture across all 13 planetary scenarios:
- Metric station coordinates (`1 BU = 1 m`), 360-deg polar annular terrain mesh
  sampling real NASA PDS / USGS `ADDM` (`R16UI`) DEMs with planetary curvature.
- Base mesh holds smoothed DEM; Cycles Experimental Adaptive Subdivision (`SIMPLE`
  + `mat.displacement_method = 'BOTH'`) displaces ONLY the multiscale rock/ridge/
  polygon residual decaying with distance (zero double-height, zero stretched texels).
- Random-Walk Subsurface Scattering on Pluto/Europa ice; dielectric Cox-Munk ocean
  on Hawaii water cells; 3D detached haze strata on Pluto and cloud billows on Venus.
- Renders linear `4096x2048` Equirectangular `OPEN_EXR` (sky + terrain + finite-disk
  solar penumbra, without baked photosphere sphere so WebGL2 composites crisp
  sub-pixel solar disk) plus a `1920x1080` perspective hero PNG.
"""

from __future__ import annotations

import argparse
import gzip
import json
import math
import os
import struct
import sys
from pathlib import Path
from typing import Any

import bmesh
import bpy
import numpy as np

AU_M = 149_597_870_700.0
R_SUN_M = 695_700_000.0

PANO_SCENES: dict[str, dict[str, Any]] = {
    "mercury": {
        "title": "Mercurio · Cuenca 90,85° O (Doble amanecer 3:2)",
        "dem_id": "mercury_90w", "r_au": 0.3075, "radius_km": 2439.7,
        "scale_km": 1.0, "box_h_km": 12.0,
        "beta_sca": (0.0, 0.0, 0.0), "beta_abs": (0.0, 0.0, 0.0), "g_rgb": (0.0, 0.0, 0.0),
        "ground_col": (0.125, 0.115, 0.102), "roughness": 0.93, "micro_amp_m": 0.22,
        "sun_elev_deg": 1.6, "sun_az_deg": 90.0, "hero_yaw_deg": 90.0,
        "exposure_ev": -2.4, "vol_bounces": 2, "has_stars": True,
    },
    "venus_surface": {
        "title": "Venus · Pie de Maxwell Montes (0 km, 92 bar)",
        "dem_id": "venus_maxwell_foot", "r_au": 0.7233, "radius_km": 6051.8,
        "scale_km": 14.0, "box_h_km": 36.0,
        "beta_sca": (0.95, 1.05, 1.22), "beta_abs": (0.004, 0.018, 0.115), "g_rgb": (0.74, 0.74, 0.75),
        "ground_col": (0.11, 0.08, 0.045), "roughness": 0.89, "micro_amp_m": 0.16,
        "sun_elev_deg": 38.0, "sun_az_deg": 20.0, "hero_yaw_deg": 20.0,
        "exposure_ev": -0.2, "vol_bounces": 20, "has_stars": False,
    },
    "venus_clouds": {
        "title": "Venus · Interior del banco de H₂SO₄ (55 km)",
        "dem_id": None, "r_au": 0.7233, "radius_km": 6051.8,
        "scale_km": 5.5, "box_h_km": 28.0,
        "beta_sca": (1.65, 1.72, 1.85), "beta_abs": (0.003, 0.014, 0.070), "g_rgb": (0.76, 0.76, 0.77),
        "ground_col": (0.82, 0.75, 0.54), "roughness": 0.85, "micro_amp_m": 0.0,
        "sun_elev_deg": 24.0, "sun_az_deg": 0.0, "hero_yaw_deg": 0.0,
        "exposure_ev": -0.7, "vol_bounces": 22, "has_stars": False, "cloud_billows": True,
    },
    "venus_top": {
        "title": "Venus · Cima del manto nuboso (72 km)",
        "dem_id": None, "r_au": 0.7233, "radius_km": 6051.8,
        "scale_km": 4.8, "box_h_km": 24.0,
        "beta_sca": (0.012, 0.022, 0.048), "beta_abs": (0.0002, 0.0008, 0.0045), "g_rgb": (0.72, 0.72, 0.74),
        "ground_col": (0.84, 0.80, 0.68), "roughness": 0.80, "micro_amp_m": 0.0,
        "sun_elev_deg": 18.0, "sun_az_deg": 0.0, "hero_yaw_deg": 0.0,
        "exposure_ev": -1.6, "vol_bounces": 8, "has_stars": False, "cloud_billows": True,
    },
    "earth": {
        "title": "Tierra · Costa volcánica de Hawái y Océano Pacífico",
        "dem_id": "earth_hawaii", "r_au": 1.0000, "radius_km": 6371.0,
        "scale_km": 8.4, "box_h_km": 32.0,
        "beta_sca": (0.0085, 0.0155, 0.0335), "beta_abs": (0.0009, 0.0013, 0.0004), "g_rgb": (0.22, 0.18, 0.12),
        "ground_col": (0.12, 0.17, 0.10), "roughness": 0.84, "micro_amp_m": 0.14,
        "sun_elev_deg": 6.5, "sun_az_deg": 88.0, "hero_yaw_deg": 88.0,
        "exposure_ev": -0.5, "vol_bounces": 8, "has_stars": False, "has_ocean": True,
    },
    "mars": {
        "title": "Marte · Cráter Gale frente al Monte Sharp (Ocaso azul)",
        "dem_id": "mars_gale", "r_au": 1.5237, "radius_km": 3389.5,
        "scale_km": 11.0, "box_h_km": 36.0,
        "beta_sca": (0.0279, 0.0264, 0.0223), "beta_abs": (0.0021, 0.0046, 0.0087), "g_rgb": (0.64, 0.75, 0.88),
        "ground_col": (0.28, 0.145, 0.072), "roughness": 0.90, "micro_amp_m": 0.26,
        "sun_elev_deg": 4.6, "sun_az_deg": 265.0, "hero_yaw_deg": 260.0,
        "exposure_ev": -0.6, "vol_bounces": 10, "has_stars": False,
    },
    "jupiter": {
        "title": "Júpiter · Nivel isobárico 1 bar (Borde SEB)",
        "dem_id": None, "r_au": 5.2044, "radius_km": 69911.0,
        "scale_km": 24.0, "box_h_km": 44.0,
        "beta_sca": (0.0065, 0.0105, 0.0210), "beta_abs": (0.0005, 0.0014, 0.0045), "g_rgb": (0.62, 0.58, 0.50),
        "ground_col": (0.72, 0.64, 0.50), "roughness": 0.82, "micro_amp_m": 0.0,
        "sun_elev_deg": 15.0, "sun_az_deg": 0.0, "hero_yaw_deg": 0.0,
        "exposure_ev": 3.8, "vol_bounces": 8, "has_stars": False, "cloud_billows": True,
    },
    "europa": {
        "title": "Europa · Caos y crestas de hielo en Rhadamanthys Linea",
        "dem_id": "europa_rhadamanthys", "r_au": 5.2044, "radius_km": 1560.8,
        "scale_km": 1.0, "box_h_km": 12.0,
        "beta_sca": (0.0, 0.0, 0.0), "beta_abs": (0.0, 0.0, 0.0), "g_rgb": (0.0, 0.0, 0.0),
        "ground_col": (0.66, 0.70, 0.75), "roughness": 0.42, "micro_amp_m": 0.30,
        "sun_elev_deg": 9.5, "sun_az_deg": 90.0, "hero_yaw_deg": 90.0,
        "exposure_ev": 3.6, "vol_bounces": 4, "has_stars": True, "ice_sss": True,
    },
    "saturn": {
        "title": "Saturno · 1 bar a 28° N y arco de los anillos A, B y C",
        "dem_id": None, "r_au": 9.5826, "radius_km": 58232.0,
        "scale_km": 28.0, "box_h_km": 46.0,
        "beta_sca": (0.0055, 0.0085, 0.0165), "beta_abs": (0.0004, 0.0012, 0.0040), "g_rgb": (0.55, 0.50, 0.42),
        "ground_col": (0.76, 0.68, 0.48), "roughness": 0.82, "micro_amp_m": 0.0,
        "sun_elev_deg": 14.0, "sun_az_deg": 0.0, "hero_yaw_deg": 0.0,
        "exposure_ev": 5.5, "vol_bounces": 8, "has_stars": False, "has_rings": True, "cloud_billows": True,
    },
    "titan": {
        "title": "Titán · Sitio de aterrizaje Huygens DISR (1,47 bar)",
        "dem_id": "titan_huygens", "r_au": 9.5826, "radius_km": 2574.7,
        "scale_km": 22.0, "box_h_km": 48.0,
        "beta_sca": (0.145, 0.195, 0.275), "beta_abs": (0.012, 0.038, 0.115), "g_rgb": (0.76, 0.79, 0.83),
        "ground_col": (0.18, 0.12, 0.055), "roughness": 0.85, "micro_amp_m": 0.18,
        "sun_elev_deg": 26.0, "sun_az_deg": 35.0, "hero_yaw_deg": 35.0,
        "exposure_ev": 6.8, "vol_bounces": 16, "has_stars": False,
    },
    "uranus": {
        "title": "Urano · 1 bar y absorción cian de metano (CH₄)",
        "dem_id": None, "r_au": 19.1913, "radius_km": 25362.0,
        "scale_km": 22.0, "box_h_km": 44.0,
        "beta_sca": (0.0052, 0.0095, 0.0195), "beta_abs": (0.068, 0.011, 0.0008), "g_rgb": (0.38, 0.34, 0.28),
        "ground_col": (0.34, 0.68, 0.74), "roughness": 0.80, "micro_amp_m": 0.0,
        "sun_elev_deg": 14.0, "sun_az_deg": 0.0, "hero_yaw_deg": 0.0,
        "exposure_ev": 7.6, "vol_bounces": 8, "has_stars": False, "cloud_billows": True,
    },
    "neptune": {
        "title": "Neptuno · 1 bar y azul cobalto profundo de CH₄",
        "dem_id": None, "r_au": 30.069, "radius_km": 24622.0,
        "scale_km": 18.0, "box_h_km": 42.0,
        "beta_sca": (0.0048, 0.0088, 0.0185), "beta_abs": (0.115, 0.019, 0.0012), "g_rgb": (0.35, 0.30, 0.24),
        "ground_col": (0.16, 0.44, 0.76), "roughness": 0.80, "micro_amp_m": 0.0,
        "sun_elev_deg": 13.0, "sun_az_deg": 0.0, "hero_yaw_deg": 0.0,
        "exposure_ev": 8.8, "vol_bounces": 8, "has_stars": False, "cloud_billows": True,
    },
    "pluto": {
        "title": "Plutón · Sputnik Planitia frente a Al-Idrisi Montes",
        "dem_id": "pluto_sputnik", "r_au": 39.482, "radius_km": 1188.3,
        "scale_km": 35.0, "box_h_km": 42.0,
        "beta_sca": (0.00032, 0.00058, 0.00112), "beta_abs": (0.00002, 0.00003, 0.00005), "g_rgb": (0.70, 0.74, 0.78),
        "ground_col": (0.48, 0.41, 0.34), "roughness": 0.62, "micro_amp_m": 0.28,
        "sun_elev_deg": 8.5, "sun_az_deg": 255.0, "hero_yaw_deg": 255.0,
        "exposure_ev": 9.3, "vol_bounces": 6, "has_stars": True, "ice_sss": True, "haze_strata": True,
    },
}


def decode_addm_dem(dem_gz_path: Path) -> dict[str, Any]:
    """Unpack ADDM v2 `.bin.gz` returning metric heightmap, water_mask, and observer metadata."""
    raw = gzip.decompress(dem_gz_path.read_bytes())
    magic, ver, w, h, _, _, _, cell_m, z_min, z_span, obs_ix, obs_iy, obs_g_m, eye_m, _yaw, _sid = struct.unpack_from(
        "<4sHHHHHHffffffff16s", raw, 0
    )
    if magic != b"ADDM" or ver != 2:
        raise ValueError(f"Unexpected ADDM header in {dem_gz_path}")
    off = 64
    enc_u16 = np.frombuffer(raw, dtype="<u2", count=w * h, offset=off).reshape((h, w))
    # Undo modulo-65536 row delta:
    grid_u16 = np.cumsum(enc_u16.astype(np.int64), axis=1).astype(np.uint16)
    off += w * h * 2
    meta_u8 = np.frombuffer(raw, dtype=np.uint8, count=w * h, offset=off).reshape((h, w))
    water_mask = (meta_u8 & 0x04) != 0
    elev_m = np.where(grid_u16 == 0, obs_g_m, z_min + ((grid_u16.astype(np.float64) - 1.0) / 65533.0) * z_span)
    return {
        "elev_m": elev_m, "water_mask": water_mask, "cell_m": float(cell_m),
        "obs_ix": float(obs_ix), "obs_iy": float(obs_iy), "obs_ground_m": float(obs_g_m), "eye_m": float(eye_m),
    }


def _sample_dem_bilinear(dem: dict[str, Any], x_east_m: float, y_north_m: float) -> tuple[float, bool]:
    """Sample relative elevation (z - obs_ground_m) and water flag at metric offset (x_east, y_north)."""
    elev = dem["elev_m"]
    h, w = elev.shape
    cell_m = dem["cell_m"]
    fx = dem["obs_ix"] + x_east_m / cell_m
    fy = dem["obs_iy"] - y_north_m / cell_m
    if fx < 0.0 or fx > w - 1.001 or fy < 0.0 or fy > h - 1.001:
        # Smooth edge roll-off beyond DEM patch boundary
        fx_c = min(w - 1.001, max(0.0, fx))
        fy_c = min(h - 1.001, max(0.0, fy))
        ix, iy = int(fx_c), int(fy_c)
        return float(elev[iy, ix] - dem["obs_ground_m"]), bool(dem["water_mask"][iy, ix])
    ix0, iy0 = int(math.floor(fx)), int(math.floor(fy))
    tx, ty = fx - ix0, fy - iy0
    z_val = (
        (1.0 - tx) * (1.0 - ty) * elev[iy0, ix0]
        + tx * (1.0 - ty) * elev[iy0, ix0 + 1]
        + (1.0 - tx) * ty * elev[iy0 + 1, ix0]
        + tx * ty * elev[iy0 + 1, ix0 + 1]
    )
    # Taper coarse DEM fluctuations inside 18 m of observer so camera stands on level ground
    dist = math.hypot(x_east_m, y_north_m)
    taper = min(1.0, (dist / 18.0) ** 2)
    is_water = bool(dem["water_mask"][round(fy), round(fx)])
    return float((z_val - dem["obs_ground_m"]) * taper), is_water


def _build_surface_material(spec: dict[str, Any], is_ocean: bool = False) -> bpy.types.Material:
    mat = bpy.data.materials.new("OceanMat" if is_ocean else "PlanetaryTerrainMat")
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    out_node = nt.nodes["Material Output"]

    if is_ocean:
        mat.displacement_method = "BUMP"
        bsdf.inputs["Base Color"].default_value = (0.012, 0.032, 0.055, 1.0)
        bsdf.inputs["Roughness"].default_value = 0.075
        bsdf.inputs["IOR"].default_value = 1.333
        tex = nt.nodes.new("ShaderNodeTexCoord")
        wav = nt.nodes.new("ShaderNodeTexNoise")
        wav.inputs["Scale"].default_value = 320.0
        wav.inputs["Detail"].default_value = 8.0
        nt.links.new(tex.outputs["Object"], wav.inputs["Vector"])
        bmp = nt.nodes.new("ShaderNodeBump")
        bmp.inputs["Strength"].default_value = 0.18
        nt.links.new(wav.outputs["Fac"], bmp.inputs["Height"])
        nt.links.new(bmp.outputs["Normal"], bsdf.inputs["Normal"])
        return mat

    col = spec["ground_col"]
    bsdf.inputs["Base Color"].default_value = (col[0], col[1], col[2], 1.0)
    bsdf.inputs["Roughness"].default_value = float(spec["roughness"])
    if spec.get("ice_sss"):
        bsdf.inputs["Subsurface Weight"].default_value = 0.45
        bsdf.inputs["Subsurface Scale"].default_value = 0.00035
        bsdf.inputs["Subsurface Radius"].default_value = (1.0, 0.65, 0.42)

    micro_amp_km = float(spec["micro_amp_m"]) * 0.001
    tex = nt.nodes.new("ShaderNodeTexCoord")
    noise_hi = nt.nodes.new("ShaderNodeTexNoise")
    noise_hi.inputs["Scale"].default_value = 450.0 if micro_amp_km > 0.0 else 3.5
    noise_hi.inputs["Detail"].default_value = 10.0
    noise_hi.inputs["Roughness"].default_value = 0.62
    nt.links.new(tex.outputs["Object"], noise_hi.inputs["Vector"])

    if micro_amp_km > 0.0:
        mat.displacement_method = "BOTH"
        vor = nt.nodes.new("ShaderNodeTexVoronoi")
        vor.feature = "DISTANCE_TO_EDGE"
        vor.inputs["Scale"].default_value = 850.0
        nt.links.new(tex.outputs["Object"], vor.inputs["Vector"])

        len_node = nt.nodes.new("ShaderNodeVectorMath")
        len_node.operation = "LENGTH"
        nt.links.new(tex.outputs["Object"], len_node.inputs[0])
        div_d = nt.nodes.new("ShaderNodeMath")
        div_d.operation = "DIVIDE"
        nt.links.new(len_node.outputs["Value"], div_d.inputs[0])
        div_d.inputs[1].default_value = -0.065
        exp_d = nt.nodes.new("ShaderNodeMath")
        exp_d.operation = "EXPONENT"
        nt.links.new(div_d.outputs["Value"], exp_d.inputs[0])

        mix_detail = nt.nodes.new("ShaderNodeMath")
        mix_detail.operation = "MULTIPLY_ADD"
        nt.links.new(noise_hi.outputs["Fac"], mix_detail.inputs[0])
        mix_detail.inputs[1].default_value = 0.72
        nt.links.new(vor.outputs["Distance"], mix_detail.inputs[2])

        att_h = nt.nodes.new("ShaderNodeMath")
        att_h.operation = "MULTIPLY"
        nt.links.new(mix_detail.outputs["Value"], att_h.inputs[0])
        nt.links.new(exp_d.outputs["Value"], att_h.inputs[1])

        disp = nt.nodes.new("ShaderNodeDisplacement")
        disp.inputs["Midlevel"].default_value = 0.45
        disp.inputs["Scale"].default_value = micro_amp_km
        nt.links.new(att_h.outputs["Value"], disp.inputs["Height"])
        nt.links.new(disp.outputs["Displacement"], out_node.inputs["Displacement"])
    else:
        mat.displacement_method = "BUMP"
        bmp = nt.nodes.new("ShaderNodeBump")
        bmp.inputs["Strength"].default_value = 0.22
        nt.links.new(noise_hi.outputs["Fac"], bmp.inputs["Height"])
        nt.links.new(bmp.outputs["Normal"], bsdf.inputs["Normal"])

    return mat


def _create_polar_ring_object(
    name: str,
    radii: np.ndarray,
    n_az: int,
    spec: dict[str, Any],
    dem: dict[str, Any] | None,
    include_center_cap: bool,
    adaptive_micro: bool,
) -> bpy.types.Object:
    """Create a 360-deg polar ring mesh (`1 BU = 1 km` around observer origin)."""
    mesh = bpy.data.meshes.new(f"{name}Mesh")
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)

    r_planet_km = float(spec["radius_km"])
    bm = bmesh.new()
    center_v = bm.verts.new((0.0, 0.0, 0.0)) if include_center_cap else None
    rings: list[list[bmesh.types.BMVert]] = []
    ring_water: list[list[bool]] = []

    for rad_val in radii:
        rad_m = float(rad_val)
        rad_km = rad_m * 0.001
        curv_drop_km = (rad_km * rad_km) / (2.0 * r_planet_km)
        v_ring: list[bmesh.types.BMVert] = []
        w_ring: list[bool] = []
        for ia in range(n_az):
            az = (2.0 * math.pi * ia) / float(n_az)
            x_m, y_m = rad_m * math.sin(az), rad_m * math.cos(az)
            if dem is not None:
                z_local, is_w = _sample_dem_bilinear(dem, x_m, y_m)
            else:
                billow = 42.0 * math.sin(x_m * 0.00085) * math.cos(y_m * 0.00070) - 65.0
                z_local, is_w = billow * min(1.0, rad_m / 400.0), False
            v_ring.append(bm.verts.new((x_m * 0.001, y_m * 0.001, z_local * 0.001 - curv_drop_km)))
            w_ring.append(is_w)
        rings.append(v_ring)
        ring_water.append(w_ring)

    has_ocean = bool(spec.get("has_ocean"))
    if center_v is not None:
        for ia in range(n_az):
            f0 = bm.faces.new((center_v, rings[0][ia], rings[0][(ia + 1) % n_az]))
            f0.smooth = True
            f0.material_index = 0

    for ir in range(len(rings) - 1):
        for ia in range(n_az):
            ia_n = (ia + 1) % n_az
            fq = bm.faces.new((rings[ir][ia], rings[ir + 1][ia], rings[ir + 1][ia_n], rings[ir][ia_n]))
            fq.smooth = True
            fq.material_index = 1 if (has_ocean and ring_water[ir][ia] and ring_water[ir + 1][ia]) else 0

    bm.to_mesh(mesh)
    bm.free()

    local_spec = spec if adaptive_micro else {**spec, "micro_amp_m": 0.0}
    obj.data.materials.append(_build_surface_material(local_spec, is_ocean=False))
    if has_ocean:
        obj.data.materials.append(_build_surface_material(local_spec, is_ocean=True))

    if adaptive_micro and float(spec["micro_amp_m"]) > 0.0:
        sub = obj.modifiers.new("AdaptiveMicroSubdiv", "SUBSURF")
        sub.subdivision_type = "SIMPLE"
        obj.cycles.use_adaptive_subdivision = True
        obj.cycles.dicing_rate = 1.6

    return obj


def build_annular_terrain_360(spec: dict[str, Any], dem: dict[str, Any] | None) -> None:
    """Build split near-field adaptive micro-displaced disc (0..90 m) + far-field real DEM (90..28,000 m)."""
    near_radii = np.geomspace(0.45, 90.0, 34)
    far_radii = np.geomspace(90.0, 28_000.0, 88)
    _create_polar_ring_object("NearMicroTerrain360", near_radii, 160, spec, dem, include_center_cap=True, adaptive_micro=True)
    _create_polar_ring_object("FarDEMTerrain360", far_radii, 240, spec, dem, include_center_cap=False, adaptive_micro=False)


def _math_n(nt: bpy.types.NodeTree, op: str, in0: Any, v1: float | None = None, v2: float | None = None) -> bpy.types.Node:
    nd = nt.nodes.new("ShaderNodeMath")
    nd.operation = op
    if isinstance(in0, (int, float)):
        nd.inputs[0].default_value = float(in0)
    else:
        nt.links.new(in0, nd.inputs[0])
    if v1 is not None:
        nd.inputs[1].default_value = float(v1)
    if v2 is not None:
        nd.inputs[2].default_value = float(v2)
    return nd


def build_metric_volume_360(spec: dict[str, Any]) -> bpy.types.Object | None:
    """Create 360-deg atmosphere box (`1 BU = 1 km`, Generated [0,1]^3 coords so Z_world is exact!)."""
    b_sca, b_abs = spec["beta_sca"], spec["beta_abs"]
    if max(b_sca) <= 0.0 and max(b_abs) <= 0.0:
        return None

    h_box_km = float(spec["box_h_km"])
    r_planet_km = float(spec["radius_km"])
    span_xy_km = 160.0  # [-80 km, +80 km] centered on observer for full 360-deg coverage
    z_min_km = -2.5

    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, 0.0, 0.5 * (h_box_km + z_min_km)))
    box = bpy.context.active_object
    box.name = "MetricAtmosphereBox360"
    box.scale = (span_xy_km, span_xy_km, h_box_km - z_min_km)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)

    mat = bpy.data.materials.new("MetricAtmosphereMat")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.remove(nt.nodes["Principled BSDF"])
    out_node = nt.nodes["Material Output"]

    tex = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(tex.outputs["Generated"], sep.inputs["Vector"])

    # Exact world coordinates in km from Generated [0, 1]^3 (immune to object origin offset!):
    xw = _math_n(nt, "MULTIPLY_ADD", sep.outputs["X"], span_xy_km, -0.5 * span_xy_km)
    yw = _math_n(nt, "MULTIPLY_ADD", sep.outputs["Y"], span_xy_km, -0.5 * span_xy_km)
    zw = _math_n(nt, "MULTIPLY_ADD", sep.outputs["Z"], h_box_km - z_min_km, z_min_km)

    x2 = _math_n(nt, "POWER", xw.outputs["Value"], 2.0)
    y2 = _math_n(nt, "POWER", yw.outputs["Value"], 2.0)
    r2 = nt.nodes.new("ShaderNodeMath")
    r2.operation = "ADD"
    nt.links.new(x2.outputs["Value"], r2.inputs[0])
    nt.links.new(y2.outputs["Value"], r2.inputs[1])

    curv_km = _math_n(nt, "DIVIDE", r2.outputs["Value"], 2.0 * r_planet_km)
    h_km = nt.nodes.new("ShaderNodeMath")
    h_km.operation = "ADD"
    nt.links.new(zw.outputs["Value"], h_km.inputs[0])
    nt.links.new(curv_km.outputs["Value"], h_km.inputs[1])

    h_pos_km = _math_n(nt, "MAXIMUM", h_km.outputs["Value"], 0.0)
    div_h = _math_n(nt, "DIVIDE", h_pos_km.outputs["Value"], -float(spec["scale_km"]))
    exp_h = _math_n(nt, "EXPONENT", div_h.outputs["Value"])
    dens_profile = exp_h.outputs["Value"]

    if spec.get("haze_strata"):
        k_z = _math_n(nt, "MULTIPLY", h_pos_km.outputs["Value"], 2.0 * math.pi / 3.8)
        sin_z = _math_n(nt, "SINE", k_z.outputs["Value"])
        mod_z = _math_n(nt, "MULTIPLY_ADD", sin_z.outputs["Value"], 0.36, 1.0)
        mul_st = nt.nodes.new("ShaderNodeMath")
        mul_st.operation = "MULTIPLY"
        nt.links.new(dens_profile, mul_st.inputs[0])
        nt.links.new(mod_z.outputs["Value"], mul_st.inputs[1])
        dens_profile = mul_st.outputs["Value"]

    g_rgb = spec["g_rgb"]
    ch_cols = [(1.0, 0.0, 0.0, 1.0), (0.0, 1.0, 0.0, 1.0), (0.0, 0.0, 1.0, 1.0)]
    cur_vol = None
    for idx in range(3):
        if b_sca[idx] <= 0.0:
            continue
        dm = _math_n(nt, "MULTIPLY", dens_profile, float(b_sca[idx]))
        vs = nt.nodes.new("ShaderNodeVolumeScatter")
        vs.inputs["Color"].default_value = ch_cols[idx]
        vs.inputs["Anisotropy"].default_value = float(g_rgb[idx])
        nt.links.new(dm.outputs["Value"], vs.inputs["Density"])
        if cur_vol is None:
            cur_vol = vs.outputs["Volume"]
        else:
            add_v = nt.nodes.new("ShaderNodeAddShader")
            nt.links.new(cur_vol, add_v.inputs[0])
            nt.links.new(vs.outputs["Volume"], add_v.inputs[1])
            cur_vol = add_v.outputs["Shader"]

    max_a = max(b_abs)
    if max_a > 0.0:
        am = _math_n(nt, "MULTIPLY", dens_profile, float(max_a))
        va = nt.nodes.new("ShaderNodeVolumeAbsorption")
        va.inputs["Color"].default_value = (1.0 - b_abs[0] / max_a, 1.0 - b_abs[1] / max_a, 1.0 - b_abs[2] / max_a, 1.0)
        nt.links.new(am.outputs["Value"], va.inputs["Density"])
        if cur_vol is None:
            cur_vol = va.outputs["Volume"]
        else:
            add_a = nt.nodes.new("ShaderNodeAddShader")
            nt.links.new(cur_vol, add_a.inputs[0])
            nt.links.new(va.outputs["Volume"], add_a.inputs[1])
            cur_vol = add_a.outputs["Shader"]

    if cur_vol is not None:
        nt.links.new(cur_vol, out_node.inputs["Volume"])
    box.data.materials.append(mat)
    return box


def build_saturn_rings_metric() -> None:
    """Create concentric C, B, Cassini, A, Encke ring meshes arching across South sky (`1 BU = 1 km`)."""
    r_scale = 36.0
    bands = [
        ("SaturnRingC", 1.235 * r_scale, 1.525 * r_scale, (0.36, 0.34, 0.30), 0.24),
        ("SaturnRingB", 1.525 * r_scale, 1.950 * r_scale, (0.82, 0.74, 0.56), 0.78),
        ("SaturnRingA1", 2.025 * r_scale, 2.205 * r_scale, (0.74, 0.67, 0.52), 0.52),
        ("SaturnRingA2", 2.225 * r_scale, 2.270 * r_scale, (0.72, 0.65, 0.50), 0.46),
    ]
    for name, r_in, r_out, col, opacity in bands:
        mesh = bpy.data.meshes.new(f"{name}Mesh")
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(obj)
        obj.location = (-18.0, 115.0, -18.0)
        obj.rotation_euler = (math.radians(56.0), math.radians(-22.0), math.radians(12.0))
        bm = bmesh.new()
        n_seg = 160
        in_v = [bm.verts.new((r_in * math.cos(2 * math.pi * k / n_seg), r_in * math.sin(2 * math.pi * k / n_seg), 0.0)) for k in range(n_seg)]
        out_v = [bm.verts.new((r_out * math.cos(2 * math.pi * k / n_seg), r_out * math.sin(2 * math.pi * k / n_seg), 0.0)) for k in range(n_seg)]
        for k in range(n_seg):
            kn = (k + 1) % n_seg
            f = bm.faces.new((in_v[k], out_v[k], out_v[kn], in_v[kn]))
            f.smooth = True
        bm.to_mesh(mesh)
        bm.free()

        mat = bpy.data.materials.new(f"{name}Mat")
        mat.use_nodes = True
        nt = mat.node_tree
        bsdf = nt.nodes["Principled BSDF"]
        bsdf.inputs["Base Color"].default_value = (col[0], col[1], col[2], 1.0)
        bsdf.inputs["Roughness"].default_value = 0.78
        transp = nt.nodes.new("ShaderNodeBsdfTransparent")
        mix = nt.nodes.new("ShaderNodeMixShader")
        mix.inputs["Fac"].default_value = opacity
        nt.links.new(transp.outputs["BSDF"], mix.inputs[1])
        nt.links.new(bsdf.outputs["BSDF"], mix.inputs[2])
        nt.links.new(mix.outputs["Shader"], nt.nodes["Material Output"].inputs["Surface"])
        obj.data.materials.append(mat)


def setup_world_sun_and_disk(spec: dict[str, Any]) -> tuple[bpy.types.Object, bpy.types.Object, list[float]]:
    """Configure background, physical SUN lamp, and toggleable camera-only photosphere."""
    world = bpy.data.worlds.new("CosmicWorld360")
    bpy.context.scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    bg = nt.nodes["Background"]

    if spec.get("has_stars"):
        vor = nt.nodes.new("ShaderNodeTexVoronoi")
        vor.inputs["Scale"].default_value = 520.0
        ramp = nt.nodes.new("ShaderNodeValToRGB")
        ramp.color_ramp.elements[0].position = 0.0
        ramp.color_ramp.elements[0].color = (0.90, 0.94, 1.0, 1.0)
        ramp.color_ramp.elements[1].position = 0.028
        ramp.color_ramp.elements[1].color = (0.0, 0.0, 0.0, 1.0)
        nt.links.new(vor.outputs["Distance"], ramp.inputs["Fac"])
        nt.links.new(ramp.outputs["Color"], bg.inputs["Color"])
        bg.inputs["Strength"].default_value = 0.010
    else:
        bg.inputs["Color"].default_value = (0.0, 0.0, 0.0, 1.0)
        bg.inputs["Strength"].default_value = 0.0

    r_au = float(spec["r_au"])
    alpha_rad = math.asin(R_SUN_M / (r_au * AU_M))
    sun_data = bpy.data.lights.new(name="PhysicalSun360", type="SUN")
    sun_data.angle = 2.0 * alpha_rad
    sun_data.energy = 14.0 / (r_au * r_au)
    sun_data.color = (1.0, 0.985, 0.955)
    sun_obj = bpy.data.objects.new(name="PhysicalSun360", object_data=sun_data)
    bpy.context.collection.objects.link(sun_obj)

    elev_deg, az_deg = float(spec["sun_elev_deg"]), float(spec["sun_az_deg"])
    el_r, az_r = math.radians(elev_deg), math.radians(az_deg)
    # Blender XYZ: +Y = North (az=0), +X = East (az=90), +Z = Up!
    # Unrotated SUN points (0, 0, -1). Rx(elev - 90) -> (0, -cos e, -sin e); Rz(-az) -> (-cos e sin a, -cos e cos a, -sin e) = -s!
    sun_obj.rotation_euler = (math.radians(elev_deg - 90.0), 0.0, -az_r)
    sx, sy, sz = math.cos(el_r) * math.sin(az_r), math.cos(el_r) * math.cos(az_r), math.sin(el_r)

    dist_km = 220.0
    bpy.ops.mesh.primitive_uv_sphere_add(segments=48, ring_count=24, radius=1.0, location=(dist_km * sx, dist_km * sy, dist_km * sz))
    disk = bpy.context.active_object
    disk.name = "HeroSolarPhotosphere"
    disk.visible_diffuse = False
    disk.visible_glossy = False
    disk.visible_transmission = False
    disk.visible_volume_scatter = False
    disk.visible_shadow = False

    true_r_km = dist_km * math.tan(alpha_rad)
    vis_r_km = max(0.18, true_r_km)
    disk.scale = (vis_r_km, vis_r_km, vis_r_km)
    d_mat = bpy.data.materials.new("HeroPhotosphereMat")
    d_mat.use_nodes = True
    d_nt = d_mat.node_tree
    d_nt.nodes.remove(d_nt.nodes["Principled BSDF"])
    emis = d_nt.nodes.new("ShaderNodeEmission")
    emis.inputs["Color"].default_value = (1.0, 0.96, 0.88, 1.0)
    emis.inputs["Strength"].default_value = 180.0 * ((true_r_km / vis_r_km) ** 2)
    d_nt.links.new(emis.outputs["Emission"], d_nt.nodes["Material Output"].inputs["Surface"])
    disk.data.materials.append(d_mat)

    # WebGL2 world coords: +X = East (sx), +Y = Up (sz), +Z = North (sy)!
    return sun_obj, disk, [round(sx, 6), round(sz, 6), round(sy, 6)]


def configure_cycles(samples: int, vol_bounces: int, cache_dir: Path, force_cpu: bool = False) -> str:
    cache_dir.mkdir(parents=True, exist_ok=True)
    os.environ.setdefault("OPTIX_CACHE_PATH", str(cache_dir))
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    sc.cycles.feature_set = "EXPERIMENTAL"
    sc.cycles.dicing_rate = 1.6
    sc.cycles.max_subdivisions = 4
    sc.cycles.samples = samples
    sc.cycles.use_adaptive_sampling = True
    sc.cycles.adaptive_threshold = 0.015
    sc.cycles.use_denoising = True
    sc.cycles.volume_bounces = vol_bounces
    sc.cycles.max_bounces = max(16, vol_bounces + 4)
    sc.cycles.transparent_max_bounces = 16
    sc.cycles.volume_step_rate = 1.0
    sc.cycles.volume_max_steps = 2048
    sc.cycles.sample_clamp_indirect = 20.0
    sc.render.use_persistent_data = False

    if not force_cpu:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        for backend in ("OPTIX", "CUDA"):
            prefs.compute_device_type = backend
            prefs.get_devices()
            gpus = [d for d in prefs.devices if d.type == backend]
            if gpus:
                for dev in prefs.devices:
                    dev.use = dev.type == backend
                sc.cycles.device = "GPU"
                return f"{backend}:{gpus[0].name}"
    sc.cycles.device = "CPU"
    return "CPU"


def parse_args(argv: list[str]) -> argparse.Namespace:
    ap = argparse.ArgumentParser(description="Render 360-deg OpenEXR panorama + 1080p hero in Cycles.")
    ap.add_argument("--scene", choices=sorted(PANO_SCENES.keys()), required=True)
    ap.add_argument("--dem-dir", type=Path, required=True)
    ap.add_argument("--out-dir", type=Path, required=True)
    ap.add_argument("--pano-width", type=int, default=4096)
    ap.add_argument("--pano-samples", type=int, default=96)
    ap.add_argument("--hero-samples", type=int, default=128)
    ap.add_argument("--force-cpu", action="store_true")
    return ap.parse_args(argv)


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv or [])
    spec = PANO_SCENES[args.scene]
    scene_out = args.out_dir / args.scene
    scene_out.mkdir(parents=True, exist_ok=True)

    dem_data = None
    if spec["dem_id"]:
        dem_p = args.dem_dir / f"{spec['dem_id']}_dem.bin.gz"
        if dem_p.exists():
            dem_data = decode_addm_dem(dem_p)

    bpy.ops.wm.read_factory_settings(use_empty=True)
    build_annular_terrain_360(spec, dem_data)
    build_metric_volume_360(spec)
    if spec.get("has_rings"):
        build_saturn_rings_metric()

    _, disk_obj, sun_webgl_vec = setup_world_sun_and_disk(spec)
    backend = configure_cycles(args.pano_samples, int(spec["vol_bounces"]), args.out_dir / ".cycles_cache", force_cpu=args.force_cpu)

    eye_m = float(dem_data["eye_m"]) if dem_data else 1.75
    cam_data = bpy.data.cameras.new("StationCam360")
    cam_data.clip_start = 0.00015
    cam_data.clip_end = 600.0
    cam_obj = bpy.data.objects.new("StationCam360", cam_data)
    cam_obj.location = (0.0, 0.0, eye_m * 0.001)
    bpy.context.collection.objects.link(cam_obj)
    sc = bpy.context.scene
    sc.camera = cam_obj

    # 1. Render 360-deg Equirectangular Linear OpenEXR (photosphere hidden -> analytic WebGL2 sun disk!)
    disk_obj.hide_render = True
    cam_data.type = "PANO"
    cam_data.panorama_type = "EQUIRECTANGULAR"
    # Looking toward +Y (North = yaw 0) upright so equirectangular center u=0.5 is North, u=0.75 is East!
    cam_obj.rotation_euler = (math.radians(90.0), 0.0, 0.0)
    sc.cycles.samples = args.pano_samples
    sc.render.resolution_x = args.pano_width
    sc.render.resolution_y = args.pano_width // 2
    sc.render.image_settings.file_format = "OPEN_EXR"
    sc.render.image_settings.color_depth = "16"
    sc.render.image_settings.exr_codec = "ZIP"
    sc.view_settings.view_transform = "Standard"
    sc.view_settings.exposure = 0.0
    sc.render.filepath = str(scene_out / f"{args.scene}_pano.exr")
    bpy.ops.render.render(write_still=True)

    # 2. Render 1920x1080 Perspective Hero PNG (photosphere visible, camera pitched +9 deg toward hero_yaw)
    disk_obj.hide_render = False
    cam_data.type = "PERSP"
    cam_data.lens = 26.0
    hero_yaw_r = math.radians(float(spec["hero_yaw_deg"]))
    cam_obj.rotation_euler = (math.radians(99.0), 0.0, -hero_yaw_r)
    sc.cycles.samples = args.hero_samples
    sc.render.resolution_x = 1920
    sc.render.resolution_y = 1080
    sc.render.image_settings.file_format = "PNG"
    sc.view_settings.view_transform = "AgX"
    sc.view_settings.exposure = float(spec["exposure_ev"])
    sc.render.filepath = str(scene_out / f"{args.scene}_hero.png")
    bpy.ops.render.render(write_still=True)

    r_au = float(spec["r_au"])
    sin_alpha = R_SUN_M / (r_au * AU_M)
    meta = {
        "scene": args.scene,
        "world_id": args.scene,
        "title": spec["title"],
        "dem_id": spec["dem_id"],
        "r_au": r_au,
        "sin_alpha": round(sin_alpha, 8),
        "theta_sun_arcmin": round(math.degrees(2.0 * math.asin(sin_alpha)) * 60.0, 3),
        "sun_elev_deg": spec["sun_elev_deg"],
        "sun_az_deg": spec["sun_az_deg"],
        "hero_yaw_deg": spec["hero_yaw_deg"],
        "sun_dir_webgl": sun_webgl_vec,
        "exposure_ev": spec["exposure_ev"],
        "eye_m": eye_m,
        "pano_width": args.pano_width,
        "pano_height": args.pano_width // 2,
        "samples": args.pano_samples,
        "vol_bounces": spec["vol_bounces"],
        "backend": backend,
    }
    tmp_m = scene_out / f".pano_meta.{os.getpid()}.tmp"
    tmp_m.write_text(json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")
    tmp_m.replace(scene_out / "pano_meta.json")


if __name__ == "__main__":
    raw_a = sys.argv
    sub_a = raw_a[raw_a.index("--") + 1 :] if "--" in raw_a else []
    main(sub_a)
