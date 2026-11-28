"""Headless Blender 4.2.7 Cycles volumetric planetary sky & horizon renderer.

Incorporates Round 1 & Round 2 physics/rendering verifications:
- Camera pitched upward (+8.5° above +Y horizon) and SUN placed in front of
  camera (`elev_deg - 90.0`) paired with a `visible_camera`-only solar disk
  (zero double illumination, visible limb-darkened photosphere through volume).
- True parabolic spherical-shell altitude `h = max(0, z + (x² + y²)/(2 R_p))`
  in `AtmosphereShellBox`, with exact `1 - Color` Cycles 4.2.7 Volume Absorption
  and per-channel RGB Volume Scatter anisotropy `g(λ)` for Martian blue sunsets.
- Mercury 3:2 spin-orbit resonance sampled across `[-8.2, +8.2]` days at
  `90.85° W` with an unobstructed central sunrise notch so all three contacts
  (rise → set → rise) appear chronologically on the rendered horizon.
- Saturn concentric ring geometry (C, B, Cassini gap, A, Encke gap) arching
  across the front sky with Transparent + Principled BSDF.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
from pathlib import Path
from typing import Any

import bmesh
import bpy

AU_M = 149_597_870_700.0
R_SUN_M = 695_700_000.0


SCENES: dict[str, dict[str, Any]] = {
    "mercury": {
        "title": "Mercurio · Doble amanecer en resonancia 3:2",
        "r_au": 0.3075,
        "radius_km": 2439.7,
        "scale_km": 1.0,
        "box_height_km": 12.0,
        "beta_sca": (0.0, 0.0, 0.0),
        "beta_abs": (0.0, 0.0, 0.0),
        "g_rgb": (0.0, 0.0, 0.0),
        "terrain": "crater_notch",
        "ground_col": (0.13, 0.12, 0.105),
        "roughness": 0.92,
        "sun_elev_start": -0.45,
        "sun_elev_end": 1.25,
        "exposure_ev": -2.4,
        "vol_bounces": 4,
        "has_stars": True,
        "kepler_mercury_lon_w": 90.85,
        "loop_mode": "forward",
    },
    "venus_clouds": {
        "title": "Venus · Interior del banco de H₂SO₄ (55 km)",
        "r_au": 0.7233,
        "radius_km": 6051.8,
        "scale_km": 5.5,
        "box_height_km": 28.0,
        "beta_sca": (1.85, 1.92, 2.05),
        "beta_abs": (0.004, 0.015, 0.075),
        "g_rgb": (0.76, 0.76, 0.77),
        "terrain": "cloud_waves",
        "ground_col": (0.82, 0.75, 0.54),
        "roughness": 0.85,
        "sun_elev_start": 34.0,
        "sun_elev_end": 12.0,
        "exposure_ev": -0.6,
        "vol_bounces": 24,
        "has_stars": False,
        "loop_mode": "pingpong",
    },
    "earth": {
        "title": "Tierra · Dispersión de Rayleigh y hora dorada",
        "r_au": 1.0000,
        "radius_km": 6371.0,
        "scale_km": 8.4,
        "box_height_km": 32.0,
        "beta_sca": (0.0085, 0.0155, 0.0335),
        "beta_abs": (0.0008, 0.0011, 0.0004),
        "g_rgb": (0.22, 0.18, 0.12),
        "terrain": "hills",
        "ground_col": (0.14, 0.17, 0.12),
        "roughness": 0.86,
        "sun_elev_start": 15.0,
        "sun_elev_end": 2.0,
        "exposure_ev": -0.4,
        "vol_bounces": 8,
        "has_stars": False,
        "loop_mode": "pingpong",
    },
    "mars": {
        "title": "Marte · Polvo de hematita y atardecer azul",
        "r_au": 1.5237,
        "radius_km": 3389.5,
        "scale_km": 11.0,
        "box_height_km": 36.0,
        "beta_sca": (0.0279, 0.0264, 0.0223),
        "beta_abs": (0.0021, 0.0046, 0.0087),
        "g_rgb": (0.64, 0.75, 0.88),
        "terrain": "mesas",
        "ground_col": (0.26, 0.135, 0.068),
        "roughness": 0.90,
        "sun_elev_start": 9.5,
        "sun_elev_end": 1.4,
        "exposure_ev": -1.4,
        "vol_bounces": 10,
        "has_stars": False,
        "loop_mode": "pingpong",
    },
    "saturn": {
        "title": "Saturno · 1 bar y arco de los anillos A, B y C",
        "r_au": 9.5826,
        "radius_km": 58232.0,
        "scale_km": 28.0,
        "box_height_km": 44.0,
        "beta_sca": (0.0055, 0.0085, 0.0165),
        "beta_abs": (0.0004, 0.0012, 0.0040),
        "g_rgb": (0.55, 0.50, 0.42),
        "terrain": "cloud_waves",
        "ground_col": (0.76, 0.68, 0.48),
        "roughness": 0.82,
        "sun_elev_start": 16.0,
        "sun_elev_end": 5.5,
        "exposure_ev": 5.5,
        "vol_bounces": 8,
        "has_stars": False,
        "has_rings": True,
        "loop_mode": "pingpong",
    },
    "neptune": {
        "title": "Neptuno · Absorción roja de CH₄ y Sol de 1,06'",
        "r_au": 30.069,
        "radius_km": 24622.0,
        "scale_km": 18.0,
        "box_height_km": 42.0,
        "beta_sca": (0.0048, 0.0088, 0.0185),
        "beta_abs": (0.115, 0.019, 0.0012),
        "g_rgb": (0.35, 0.30, 0.24),
        "terrain": "cloud_waves",
        "ground_col": (0.16, 0.44, 0.76),
        "roughness": 0.80,
        "sun_elev_start": 15.0,
        "sun_elev_end": 5.0,
        "exposure_ev": 8.8,
        "vol_bounces": 8,
        "has_stars": False,
        "loop_mode": "pingpong",
    },
    "pluto": {
        "title": "Plutón · Montes de hielo de N₂ y bruma azul tenue",
        "r_au": 39.482,
        "radius_km": 1188.3,
        "scale_km": 35.0,
        "box_height_km": 40.0,
        "beta_sca": (0.00030, 0.00055, 0.00105),
        "beta_abs": (0.00002, 0.00003, 0.00005),
        "g_rgb": (0.70, 0.74, 0.78),
        "terrain": "ice_peaks",
        "ground_col": (0.46, 0.40, 0.33),
        "roughness": 0.76,
        "sun_elev_start": 12.5,
        "sun_elev_end": 3.8,
        "exposure_ev": 9.3,
        "vol_bounces": 6,
        "has_stars": True,
        "loop_mode": "pingpong",
    },
}


def solve_kepler_e(mean_anom: float, ecc: float) -> float:
    """Solve Kepler's equation M = E - e sin(E) via Halley's method."""
    wrapped = mean_anom - 2.0 * math.pi * math.floor((mean_anom + math.pi) / (2.0 * math.pi))
    est = wrapped + ecc * math.sin(wrapped)
    for _ in range(10):
        sin_e, cos_e = math.sin(est), math.cos(est)
        f_val = est - ecc * sin_e - wrapped
        fp_val = 1.0 - ecc * cos_e
        step = -f_val / (fp_val - 0.5 * f_val * ecc * sin_e / fp_val)
        est += step
        if abs(step) < 1e-13:
            break
    return est


def mercury_sun_state(t_days: float, lon_w_deg: float) -> tuple[float, float]:
    """Return (r_au, topocentric_center_elev_deg) for Mercury's 3:2 resonance."""
    ecc = 0.205630
    a_au = 0.387098
    r_merc_km = 2439.7
    n_rad = (2.0 * math.pi) / 87.9691
    mean_m = n_rad * t_days
    turns = round(mean_m / (2.0 * math.pi))
    rem_m = mean_m - turns * 2.0 * math.pi
    ecc_e = solve_kepler_e(rem_m, ecc)
    nu_rem = 2.0 * math.atan2(
        math.sqrt(1.0 + ecc) * math.sin(0.5 * ecc_e),
        math.sqrt(1.0 - ecc) * math.cos(0.5 * ecc_e),
    )
    nu_rad = turns * 2.0 * math.pi + nu_rem
    r_au = (a_au * (1.0 - ecc * ecc)) / (1.0 + ecc * math.cos(nu_rad))
    q_rad = 1.5 * n_rad * t_days - nu_rad
    h_rad = q_rad - math.radians(lon_w_deg)
    h_wrap = h_rad - 2.0 * math.pi * math.floor((h_rad + math.pi) / (2.0 * math.pi))
    eg_rad = 0.5 * math.pi - abs(h_wrap)
    r_km = r_au * (AU_M / 1000.0)
    z_top = r_km * math.sin(eg_rad) - r_merc_km
    rho_top = r_km * math.cos(eg_rad)
    return r_au, math.degrees(math.atan2(z_top, rho_top))


def terrain_height_km(kind: str, x_km: float, y_km: float) -> float:
    """Procedural horizon relief (1 BU = 1 km); preserves clear notch at x≈0 on Mercury."""
    dist = math.hypot(x_km, y_km)
    ramp = min(1.0, max(0.0, (dist - 0.35) / 3.2))
    wave_a = math.sin(x_km * 0.65 + 0.4) * math.cos(y_km * 0.55 - 0.3)
    wave_b = math.sin(x_km * 1.65 - y_km * 1.35) * 0.30
    if kind == "crater_notch":
        az = math.atan2(x_km, max(0.1, y_km))
        notch = 1.0 - 0.94 * math.exp(-(az * az) / 0.032)
        flank = math.exp(-((dist - 6.5) ** 2) / 3.5) * 0.42 * notch
        return ramp * (flank + 0.018 * wave_b * notch) - 0.008
    if kind == "ice_peaks":
        az = math.atan2(x_km, max(0.1, y_km))
        pass_gap = 1.0 - 0.72 * math.exp(-(az * az) / 0.05)
        ridge = (abs(math.sin(x_km * 0.42 + 0.3 * math.cos(y_km * 0.35))) ** 1.7) * pass_gap
        return ramp * (0.48 * ridge + 0.05 * wave_a) - 0.012
    if kind == "mesas":
        mesa = math.tanh(2.2 * (0.42 * wave_a + 0.25 * wave_b)) * 0.11
        return ramp * (mesa + 0.06) - 0.012
    if kind == "cloud_waves":
        billow = 0.045 * math.sin(x_km * 0.85) * math.cos(y_km * 0.70) + 0.018 * wave_b
        return billow - 0.075
    return ramp * (0.09 * (0.5 + 0.5 * wave_a) + 0.025 * wave_b) - 0.012


def build_terrain_mesh(spec: dict[str, Any]) -> bpy.types.Object:
    """Create procedural planetary horizon surface mesh (1 BU = 1 km)."""
    mesh = bpy.data.meshes.new("PlanetarySurfaceMesh")
    obj = bpy.data.objects.new("PlanetarySurface", mesh)
    bpy.context.collection.objects.link(obj)

    bm = bmesh.new()
    nx, ny = 128, 128
    span_x, y_min, y_max = 22.0, -1.5, 28.0
    grid: list[list[bmesh.types.BMVert]] = []
    kind = str(spec["terrain"])
    for iy in range(ny):
        fy = iy / float(ny - 1)
        y_km = y_min + (y_max - y_min) * (fy * fy)
        row: list[bmesh.types.BMVert] = []
        for ix in range(nx):
            fx = (ix / float(nx - 1)) * 2.0 - 1.0
            x_km = span_x * fx * (0.18 + 0.82 * fy)
            z_km = terrain_height_km(kind, x_km, y_km)
            row.append(bm.verts.new((x_km, y_km, z_km)))
        grid.append(row)

    for iy in range(ny - 1):
        for ix in range(nx - 1):
            face = bm.faces.new((grid[iy][ix], grid[iy][ix + 1], grid[iy + 1][ix + 1], grid[iy + 1][ix]))
            face.smooth = True
    bm.to_mesh(mesh)
    bm.free()

    mat = bpy.data.materials.new("SurfaceMat")
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    col = spec["ground_col"]
    bsdf.inputs["Base Color"].default_value = (col[0], col[1], col[2], 1.0)
    bsdf.inputs["Roughness"].default_value = float(spec["roughness"])

    tex = nt.nodes.new("ShaderNodeTexCoord")
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 6.5
    noise.inputs["Detail"].default_value = 8.0
    nt.links.new(tex.outputs["Object"], noise.inputs["Vector"])
    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.24
    nt.links.new(noise.outputs["Fac"], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    obj.data.materials.append(mat)
    return obj


def _add_math_node(
    nt: bpy.types.NodeTree,
    op: str,
    in0: Any,
    val1: float | None = None,
    val2: float | None = None,
) -> bpy.types.Node:
    node = nt.nodes.new("ShaderNodeMath")
    node.operation = op
    if isinstance(in0, (int, float)):
        node.inputs[0].default_value = float(in0)
    else:
        nt.links.new(in0, node.inputs[0])
    if val1 is not None:
        node.inputs[1].default_value = float(val1)
    if val2 is not None:
        node.inputs[2].default_value = float(val2)
    return node


def build_volume_domain(spec: dict[str, Any]) -> bpy.types.Object | None:
    """Create parabolic spherical-shell atmosphere box `h = max(0, z + (x²+y²)/(2 R_p))`."""
    b_sca = spec["beta_sca"]
    b_abs = spec["beta_abs"]
    if max(b_sca) <= 0.0 and max(b_abs) <= 0.0:
        return None

    h_box = float(spec["box_height_km"])
    r_planet = float(spec["radius_km"])
    # Box spans x ∈ [-60, 60], y ∈ [-20, 140], z ∈ [-1, h_box]
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, 60.0, 0.5 * (h_box - 1.0)))
    box = bpy.context.active_object
    box.name = "AtmosphereShellBox"
    box.scale = (120.0, 160.0, h_box + 1.0)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)

    mat = bpy.data.materials.new("AtmosphereVolumeMat")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.remove(nt.nodes["Principled BSDF"])
    out_node = nt.nodes["Material Output"]

    tex = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(tex.outputs["Generated"], sep.inputs["Vector"])

    # Exact world coordinates from Generated ∈ [0, 1]³:
    x_w = _add_math_node(nt, "MULTIPLY_ADD", sep.outputs["X"], 120.0, -60.0)
    y_w = _add_math_node(nt, "MULTIPLY_ADD", sep.outputs["Y"], 160.0, -20.0)
    z_w = _add_math_node(nt, "MULTIPLY_ADD", sep.outputs["Z"], h_box + 1.0, -1.0)

    x2 = _add_math_node(nt, "POWER", x_w.outputs["Value"], 2.0)
    y2 = _add_math_node(nt, "POWER", y_w.outputs["Value"], 2.0)
    r2_xy = nt.nodes.new("ShaderNodeMath")
    r2_xy.operation = "ADD"
    nt.links.new(x2.outputs["Value"], r2_xy.inputs[0])
    nt.links.new(y2.outputs["Value"], r2_xy.inputs[1])

    curv = _add_math_node(nt, "DIVIDE", r2_xy.outputs["Value"], 2.0 * r_planet)
    h_raw = nt.nodes.new("ShaderNodeMath")
    h_raw.operation = "ADD"
    nt.links.new(z_w.outputs["Value"], h_raw.inputs[0])
    nt.links.new(curv.outputs["Value"], h_raw.inputs[1])

    h_pos = _add_math_node(nt, "MAXIMUM", h_raw.outputs["Value"], 0.0)
    div_h = _add_math_node(nt, "DIVIDE", h_pos.outputs["Value"], -float(spec["scale_km"]))
    exp_h = _add_math_node(nt, "EXPONENT", div_h.outputs["Value"])

    g_rgb = spec["g_rgb"]
    channel_vecs = [(1.0, 0.0, 0.0, 1.0), (0.0, 1.0, 0.0, 1.0), (0.0, 0.0, 1.0, 1.0)]
    current_vol = None
    for idx in range(3):
        if b_sca[idx] <= 0.0:
            continue
        dens_mul = _add_math_node(nt, "MULTIPLY", exp_h.outputs["Value"], float(b_sca[idx]))
        v_sca = nt.nodes.new("ShaderNodeVolumeScatter")
        v_sca.inputs["Color"].default_value = channel_vecs[idx]
        v_sca.inputs["Anisotropy"].default_value = float(g_rgb[idx])
        nt.links.new(dens_mul.outputs["Value"], v_sca.inputs["Density"])
        if current_vol is None:
            current_vol = v_sca.outputs["Volume"]
        else:
            add_sh = nt.nodes.new("ShaderNodeAddShader")
            nt.links.new(current_vol, add_sh.inputs[0])
            nt.links.new(v_sca.outputs["Volume"], add_sh.inputs[1])
            current_vol = add_sh.outputs["Shader"]

    max_abs = max(b_abs)
    if max_abs > 0.0:
        abs_mul = _add_math_node(nt, "MULTIPLY", exp_h.outputs["Value"], float(max_abs))
        v_abs = nt.nodes.new("ShaderNodeVolumeAbsorption")
        v_abs.inputs["Color"].default_value = (
            1.0 - b_abs[0] / max_abs,
            1.0 - b_abs[1] / max_abs,
            1.0 - b_abs[2] / max_abs,
            1.0,
        )
        nt.links.new(abs_mul.outputs["Value"], v_abs.inputs["Density"])
        if current_vol is None:
            current_vol = v_abs.outputs["Volume"]
        else:
            add_abs = nt.nodes.new("ShaderNodeAddShader")
            nt.links.new(current_vol, add_abs.inputs[0])
            nt.links.new(v_abs.outputs["Volume"], add_abs.inputs[1])
            current_vol = add_abs.outputs["Shader"]

    if current_vol is not None:
        nt.links.new(current_vol, out_node.inputs["Volume"])
    box.data.materials.append(mat)
    return box


def build_saturn_rings_backdrop() -> list[bpy.types.Object]:
    """Create concentric C, B, and A ring meshes (with open Cassini & Encke gaps) in front sky."""
    # Relative radii normalized to outer A-ring = 110 km at (0, 120, 48) arching across upper sky
    r_scale = 48.0
    bands = [
        ("SaturnRingC", 1.235 * r_scale, 1.525 * r_scale, (0.36, 0.34, 0.30), 0.24),
        ("SaturnRingB", 1.525 * r_scale, 1.950 * r_scale, (0.82, 0.74, 0.56), 0.78),
        ("SaturnRingA1", 2.025 * r_scale, 2.205 * r_scale, (0.74, 0.67, 0.52), 0.52),
        ("SaturnRingA2", 2.225 * r_scale, 2.270 * r_scale, (0.72, 0.65, 0.50), 0.46),
    ]
    created: list[bpy.types.Object] = []
    center = (-28.0, 155.0, -24.0)
    rot = (math.radians(56.0), math.radians(-22.0), math.radians(12.0))

    for name, r_in, r_out, col, opacity in bands:
        mesh = bpy.data.meshes.new(f"{name}Mesh")
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(obj)
        obj.location = center
        obj.rotation_euler = rot

        bm = bmesh.new()
        n_seg = 160
        inner_v = [bm.verts.new((r_in * math.cos(2 * math.pi * k / n_seg), r_in * math.sin(2 * math.pi * k / n_seg), 0.0)) for k in range(n_seg)]
        outer_v = [bm.verts.new((r_out * math.cos(2 * math.pi * k / n_seg), r_out * math.sin(2 * math.pi * k / n_seg), 0.0)) for k in range(n_seg)]
        for k in range(n_seg):
            kn = (k + 1) % n_seg
            face = bm.faces.new((inner_v[k], outer_v[k], outer_v[kn], inner_v[kn]))
            face.smooth = True
        bm.to_mesh(mesh)
        bm.free()

        mat = bpy.data.materials.new(f"{name}Mat")
        mat.use_nodes = True
        nt = mat.node_tree
        bsdf = nt.nodes["Principled BSDF"]
        bsdf.inputs["Base Color"].default_value = (col[0], col[1], col[2], 1.0)
        bsdf.inputs["Roughness"].default_value = 0.78
        bsdf.inputs["Emission Color"].default_value = (col[0], col[1], col[2], 1.0)
        bsdf.inputs["Emission Strength"].default_value = 0.015
        transp = nt.nodes.new("ShaderNodeBsdfTransparent")
        mix = nt.nodes.new("ShaderNodeMixShader")
        mix.inputs["Fac"].default_value = opacity
        nt.links.new(transp.outputs["BSDF"], mix.inputs[1])
        nt.links.new(bsdf.outputs["BSDF"], mix.inputs[2])
        nt.links.new(mix.outputs["Shader"], nt.nodes["Material Output"].inputs["Surface"])
        obj.data.materials.append(mat)
        created.append(obj)
    return created


def setup_world_and_sun(spec: dict[str, Any]) -> tuple[bpy.types.Object, bpy.types.Object]:
    """Configure cosmic background + physical SUN lamp + camera-only photosphere sphere."""
    world = bpy.data.worlds.new("CosmicWorld")
    bpy.context.scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    bg = nt.nodes["Background"]

    if spec.get("has_stars"):
        vor = nt.nodes.new("ShaderNodeTexVoronoi")
        vor.inputs["Scale"].default_value = 460.0
        ramp = nt.nodes.new("ShaderNodeValToRGB")
        ramp.color_ramp.elements[0].position = 0.0
        ramp.color_ramp.elements[0].color = (0.90, 0.94, 1.0, 1.0)
        ramp.color_ramp.elements[1].position = 0.032
        ramp.color_ramp.elements[1].color = (0.0, 0.0, 0.0, 1.0)
        nt.links.new(vor.outputs["Distance"], ramp.inputs["Fac"])
        nt.links.new(ramp.outputs["Color"], bg.inputs["Color"])
        bg.inputs["Strength"].default_value = 0.012
    else:
        bg.inputs["Color"].default_value = (0.0, 0.0, 0.0, 1.0)
        bg.inputs["Strength"].default_value = 0.0

    r_au = float(spec["r_au"])
    theta_sun = 2.0 * math.asin(R_SUN_M / (r_au * AU_M))
    sun_data = bpy.data.lights.new(name="PhysicalSun", type="SUN")
    sun_data.angle = theta_sun
    sun_data.energy = 14.0 / (r_au * r_au)
    sun_data.color = (1.0, 0.985, 0.955)
    sun_obj = bpy.data.objects.new(name="PhysicalSun", object_data=sun_data)
    bpy.context.collection.objects.link(sun_obj)

    # Camera-only solar photosphere sphere at D = 320 km (outside volume box y_max = 140 km)
    # Visible ONLY to primary camera rays (`visible_camera = True`, all bounce/shadow flags False)
    # so Cycles attenuates the disk naturally through the volume with ZERO double illumination!
    bpy.ops.mesh.primitive_uv_sphere_add(segments=48, ring_count=24, radius=1.0, location=(0.0, 320.0, 20.0))
    disk = bpy.context.active_object
    disk.name = "CameraSolarPhotosphere"
    disk.visible_camera = True
    disk.visible_diffuse = False
    disk.visible_glossy = False
    disk.visible_transmission = False
    disk.visible_volume_scatter = False
    disk.visible_shadow = False

    d_mat = bpy.data.materials.new("SolarPhotosphereMat")
    d_mat.use_nodes = True
    d_nt = d_mat.node_tree
    d_nt.nodes.remove(d_nt.nodes["Principled BSDF"])
    lw = d_nt.nodes.new("ShaderNodeLayerWeight")
    lw.inputs["Blend"].default_value = 0.45
    ramp = d_nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = (1.0, 0.99, 0.95, 1.0)
    ramp.color_ramp.elements[1].position = 0.95
    ramp.color_ramp.elements[1].color = (0.72, 0.42, 0.22, 1.0)
    emis = d_nt.nodes.new("ShaderNodeEmission")
    # Surface radiance of resolved photosphere is invariant with r_au (Liouville)!
    # For sub-pixel outer worlds we enlarge disk radius to 1.2 px and scale radiance by (r_true/r_vis)² to conserve flux.
    d_nt.links.new(lw.outputs["Facing"], ramp.inputs["Fac"])
    d_nt.links.new(ramp.outputs["Color"], emis.inputs["Color"])
    emis.inputs["Strength"].default_value = 180.0
    d_nt.links.new(emis.outputs["Emission"], d_nt.nodes["Material Output"].inputs["Surface"])
    disk.data.materials.append(d_mat)

    return sun_obj, disk


def configure_cycles_engine(
    samples: int,
    vol_bounces: int,
    exposure_ev: float,
    res_x: int,
    res_y: int,
    cache_dir: Path,
) -> str:
    """Configure Blender 4.2.7 Cycles GPU (OPTIX/CUDA) and volumetric integrator."""
    cache_dir.mkdir(parents=True, exist_ok=True)
    os.environ.setdefault("OPTIX_CACHE_PATH", str(cache_dir))

    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    sc.cycles.samples = samples
    sc.cycles.use_adaptive_sampling = True
    sc.cycles.adaptive_threshold = 0.015
    sc.cycles.use_denoising = True
    sc.cycles.volume_bounces = vol_bounces
    sc.cycles.max_bounces = max(18, vol_bounces + 4)
    sc.cycles.transparent_max_bounces = 16
    sc.cycles.volume_step_rate = 1.0
    sc.cycles.volume_max_steps = 2048
    sc.cycles.light_sampling_threshold = 0.0
    sc.cycles.sample_clamp_indirect = 16.0
    sc.render.use_persistent_data = True
    sc.render.resolution_x = res_x
    sc.render.resolution_y = res_y
    sc.render.resolution_percentage = 100
    sc.render.image_settings.file_format = "PNG"
    sc.view_settings.exposure = exposure_ev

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


def animate_sun_trajectory(
    sun_obj: bpy.types.Object,
    disk_obj: bpy.types.Object,
    spec: dict[str, Any],
    n_frames: int,
) -> dict[str, Any]:
    """Keyframe solar direction in FRONT of camera (+Y) and flux-conserving photosphere sphere."""
    sc = bpy.context.scene
    sc.frame_start = 1
    sc.frame_end = n_frames
    merc_lon = spec.get("kepler_mercury_lon_w")
    dist_km = 320.0
    min_vis_rad_km = 0.26  # ~1.4 px minimum radius at 960x540 so outer-planet Sun never misses pixel centers
    emis_node = disk_obj.data.materials[0].node_tree.nodes["Emission"]
    elev_samples: list[float] = []

    for f_idx in range(1, n_frames + 1):
        u_frac = (f_idx - 1) / float(max(1, n_frames - 1))
        if merc_lon is not None:
            t_days = -8.2 + 16.4 * u_frac
            r_au, elev_deg = mercury_sun_state(t_days, float(merc_lon))
            az_deg = 0.0
        else:
            r_au = float(spec["r_au"])
            e0 = float(spec["sun_elev_start"])
            e1 = float(spec["sun_elev_end"])
            elev_deg = e0 + (e1 - e0) * u_frac
            az_deg = -6.0 + 12.0 * u_frac

        elev_samples.append(round(elev_deg, 4))
        alpha_rad = math.asin(R_SUN_M / (r_au * AU_M))
        sun_obj.data.angle = 2.0 * alpha_rad
        sun_obj.data.energy = 14.0 / (r_au * r_au)
        sun_obj.data.keyframe_insert(data_path="angle", frame=f_idx)
        sun_obj.data.keyframe_insert(data_path="energy", frame=f_idx)

        # Place Sun in FRONT of camera (+Y): rays travel from s = (cos e sin a, cos e cos a, sin e) toward origin!
        # In Blender, unrotated SUN points along (0, 0, -1). Rx(elev - 90°) maps (0,0,-1) -> (0, -cos e, -sin e),
        # and Rz(-az) maps that to (-cos e sin a, -cos e cos a, -sin e) = -s!
        el_r = math.radians(elev_deg)
        az_r = math.radians(az_deg)
        sun_obj.rotation_euler = (math.radians(elev_deg - 90.0), 0.0, -az_r)
        sun_obj.keyframe_insert(data_path="rotation_euler", frame=f_idx)

        sx = math.cos(el_r) * math.sin(az_r)
        sy = math.cos(el_r) * math.cos(az_r)
        sz = math.sin(el_r)
        disk_obj.location = (dist_km * sx, dist_km * sy, dist_km * sz)
        disk_obj.keyframe_insert(data_path="location", frame=f_idx)

        true_rad_km = dist_km * math.tan(alpha_rad)
        vis_rad_km = max(min_vis_rad_km, true_rad_km)
        disk_obj.scale = (vis_rad_km, vis_rad_km, vis_rad_km)
        disk_obj.keyframe_insert(data_path="scale", frame=f_idx)

        # Liouville constant surface radiance 180.0 when resolved; scaled by (true_r / vis_r)² when sub-pixel!
        flux_scale = (true_rad_km / vis_rad_km) ** 2
        emis_node.inputs["Strength"].default_value = 180.0 * flux_scale
        emis_node.inputs["Strength"].keyframe_insert(data_path="default_value", frame=f_idx)

    return {"elev_deg_first": elev_samples[0], "elev_deg_last": elev_samples[-1]}


def parse_args(argv: list[str]) -> argparse.Namespace:
    ap = argparse.ArgumentParser(description="Render planetary sky scene in Blender 4.2.7 Cycles.")
    ap.add_argument("--scene", choices=sorted(SCENES.keys()), required=True)
    ap.add_argument("--out-dir", type=Path, required=True)
    ap.add_argument("--frames", type=int, default=32)
    ap.add_argument("--start-frame", type=int, default=1)
    ap.add_argument("--end-frame", type=int, default=32)
    ap.add_argument("--samples", type=int, default=80)
    ap.add_argument("--still-samples", type=int, default=144)
    ap.add_argument("--width", type=int, default=960)
    ap.add_argument("--height", type=int, default=540)
    ap.add_argument("--still-only", action="store_true")
    return ap.parse_args(argv)


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv or [])
    if args.start_frame > args.frames:
        return
    spec = SCENES[args.scene]
    scene_out = args.out_dir / args.scene
    frames_dir = scene_out / "frames"
    frames_dir.mkdir(parents=True, exist_ok=True)

    bpy.ops.wm.read_factory_settings(use_empty=True)
    build_terrain_mesh(spec)
    build_volume_domain(spec)
    if spec.get("has_rings"):
        build_saturn_rings_backdrop()

    sun_obj, disk_obj = setup_world_and_sun(spec)
    cam_data = bpy.data.cameras.new("HorizonCam")
    cam_data.lens = 28.0
    cam_data.clip_start = 0.002
    cam_data.clip_end = 1200.0
    cam_obj = bpy.data.objects.new("HorizonCam", cam_data)
    cam_obj.location = (0.0, 0.0, 0.022)
    # 98.5° around +X looks +8.5° UPWARD toward +Y so horizon sits in lower third of frame
    cam_obj.rotation_euler = (math.radians(98.5), 0.0, 0.0)
    bpy.context.collection.objects.link(cam_obj)
    bpy.context.scene.camera = cam_obj

    traj_info = animate_sun_trajectory(sun_obj, disk_obj, spec, args.frames)
    backend_info = configure_cycles_engine(
        samples=args.samples,
        vol_bounces=int(spec["vol_bounces"]),
        exposure_ev=float(spec["exposure_ev"]),
        res_x=args.width,
        res_y=args.height,
        cache_dir=args.out_dir / ".cycles_cache",
    )

    sc = bpy.context.scene
    hero_frame = max(1, args.frames - 3) if args.scene == "mars" else max(1, args.frames // 3)
    if args.start_frame == 1:
        sc.cycles.samples = args.still_samples
        sc.render.resolution_x = max(args.width, 1280)
        sc.render.resolution_y = max(args.height, 720)
        sc.frame_set(hero_frame)
        sc.render.filepath = str(scene_out / f"{args.scene}_still.png")
        bpy.ops.render.render(write_still=True)

    if not args.still_only:
        sc.cycles.samples = args.samples
        sc.render.resolution_x = args.width
        sc.render.resolution_y = args.height
        end_f = min(args.frames, args.end_frame)
        for f_num in range(args.start_frame, end_f + 1):
            out_png = frames_dir / f"frame_{f_num:04d}.png"
            sc.frame_set(f_num)
            sc.render.filepath = str(out_png)
            bpy.ops.render.render(write_still=True)

    if args.start_frame == 1:
        meta = {
            "scene": args.scene,
            "title": spec["title"],
            "r_au_ref": spec["r_au"],
            "theta_sun_arcmin": round(math.degrees(2.0 * math.asin(R_SUN_M / (spec["r_au"] * AU_M))) * 60.0, 3),
            "exposure_ev": spec["exposure_ev"],
            "view_transform": sc.view_settings.view_transform,
            "loop_mode": spec.get("loop_mode", "pingpong"),
            "backend": backend_info,
            "frames": args.frames,
            "samples": args.samples,
            "vol_bounces": spec["vol_bounces"],
            **traj_info,
        }
        tmp_meta = scene_out / f".render_meta.{os.getpid()}.tmp"
        tmp_meta.write_text(json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")
        tmp_meta.replace(scene_out / "render_meta.json")


if __name__ == "__main__":
    raw = sys.argv
    sub_argv = raw[raw.index("--") + 1 :] if "--" in raw else []
    main(sub_argv)
