"""Submit and assemble Blender 4.2.7 Cycles planetary sky renders on Slurm HPC.

Supports two Slurm execution modes on `sixhour`:
- `gpu`: 1 array task per scene (`--gres=gpu:1`, excluding non-CUDA MI210 nodes).
- `cpu-sharded`: 56-way 2D sharded array (`7 scenes × 8 shards`, 24 CPUs/task =
  1,344 parallel CPU cores across idle `sixhour` nodes) for zero-wait turnaround
  when per-user GPU slots are occupied.

Enforces `--python-exit-code 1`, validates contiguous `1..N` PNG sequences and
hero stills before FFmpeg encoding, and passes zero hardcoded host/cluster paths.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import shlex
import shutil
import subprocess
import sys
from pathlib import Path

SCENE_ORDER = ("mercury", "venus_clouds", "earth", "mars", "saturn", "neptune", "pluto")
PANO_SCENE_ORDER = (
    "mercury", "venus_surface", "venus_clouds", "venus_top", "earth", "mars",
    "jupiter", "europa", "saturn", "titan", "uranus", "neptune", "pluto",
)

DEFAULT_EXCLUDE_GPU = (
    "r06r06n01,r06r08n01,r06r10n01,r06r16n01,r06r18n01,r06r20n01,r06r26n01,r06r28n01,r06r30n01,"
    "r07r06n01,r07r08n01,r07r10n01,r07r16n01,r07r18n01,r07r20n01,r07r26n01,r07r28n01,r07r30n01,"
    "r08r06n01,r08r08n01,r08r10n01,r08r16n01,r08r18n01,r08r20n01,r08r26n01,r08r28n01,r08r30n01,"
    "r21r27n01,r31r20n01,r20r20n03"
)
DEFAULT_EXCLUDE_CPU = "r21r27n01,r31r20n01,r20r20n03"
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def build_sbatch_script(
    remote_dir: str,
    blender_bin: str,
    account: str,
    partition: str,
    frames: int,
    samples: int,
    mode: str,
    shards_per_scene: int,
) -> str:
    """Generate Slurm job-array script for GPU or sharded multi-node CPU execution."""
    scenes_bash = " ".join(SCENE_ORDER)
    still_spp = max(96, samples + 32)
    if mode == "gpu":
        max_idx = len(SCENE_ORDER) - 1
        return "\n".join([
            "#!/usr/bin/env bash",
            "#SBATCH --job-name=astro-sky-cycles",
            f"#SBATCH --account={account}",
            f"#SBATCH --partition={partition}",
            "#SBATCH --time=02:00:00",
            "#SBATCH --cpus-per-task=8",
            "#SBATCH --mem=32G",
            f"#SBATCH --array=0-{max_idx}",
            "#SBATCH --gres=gpu:1",
            f"#SBATCH --exclude={DEFAULT_EXCLUDE_GPU}",
            f"#SBATCH --output={remote_dir}/logs/%x_%A_%a.out",
            f"#SBATCH --error={remote_dir}/logs/%x_%A_%a.err",
            "",
            "set -euo pipefail",
            f"SCENES=({scenes_bash})",
            'SCENE="${SCENES[$SLURM_ARRAY_TASK_ID]}"',
            f"REMOTE={shlex.quote(remote_dir)}",
            f"BLENDER={shlex.quote(blender_bin)}",
            '"$BLENDER" -b -noaudio --python-exit-code 1 --python "$REMOTE/blender_sky_worker.py" -- \\',
            '  --scene "$SCENE" --out-dir "$REMOTE/renders" \\',
            f"  --frames {frames} --start-frame 1 --end-frame {frames} \\",
            f"  --samples {samples} --still-samples {still_spp}",
            "",
        ])

    total_tasks = len(SCENE_ORDER) * shards_per_scene
    chunk = (frames + shards_per_scene - 1) // shards_per_scene
    return "\n".join([
        "#!/usr/bin/env bash",
        "#SBATCH --job-name=astro-sky-cpu",
        f"#SBATCH --account={account}",
        f"#SBATCH --partition={partition}",
        "#SBATCH --time=00:45:00",
        "#SBATCH --cpus-per-task=24",
        "#SBATCH --mem=32G",
        f"#SBATCH --array=0-{total_tasks - 1}",
        f"#SBATCH --exclude={DEFAULT_EXCLUDE_CPU}",
        f"#SBATCH --output={remote_dir}/logs/%x_%A_%a.out",
        f"#SBATCH --error={remote_dir}/logs/%x_%A_%a.err",
        "",
        "set -euo pipefail",
        f"SCENES=({scenes_bash})",
        f"SHARDS={shards_per_scene}",
        f"CHUNK={chunk}",
        f"TOTAL_FRAMES={frames}",
        "SCENE_IDX=$(( SLURM_ARRAY_TASK_ID / SHARDS ))",
        "SHARD_IDX=$(( SLURM_ARRAY_TASK_ID % SHARDS ))",
        'SCENE="${SCENES[$SCENE_IDX]}"',
        "START=$(( SHARD_IDX * CHUNK + 1 ))",
        "END=$(( (SHARD_IDX + 1) * CHUNK ))",
        'if [ "$START" -gt "$TOTAL_FRAMES" ]; then echo "[astro-sky-cpu] shard $SHARD_IDX idle"; exit 0; fi',
        'if [ "$END" -gt "$TOTAL_FRAMES" ]; then END="$TOTAL_FRAMES"; fi',
        f"REMOTE={shlex.quote(remote_dir)}",
        f"BLENDER={shlex.quote(blender_bin)}",
        'echo "[astro-sky-cpu] $SCENE frames $START..$END on $(hostname)"',
        '"$BLENDER" -b -noaudio -t 24 --python-exit-code 1 --python "$REMOTE/blender_sky_worker.py" -- \\',
        '  --scene "$SCENE" --out-dir "$REMOTE/renders" \\',
        f'  --frames {frames} --start-frame "$START" --end-frame "$END" \\',
        f"  --samples {samples} --still-samples {still_spp}",
        "",
    ])


def run_checked(cmd: list[str]) -> str:
    """Execute subprocess and return stdout, raising RuntimeError on failure."""
    res = subprocess.run(cmd, check=False, capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"Command failed ({res.returncode}): {' '.join(cmd)}\n{res.stderr}")
    return res.stdout


def resolve_ffmpeg_bin(explicit: str) -> str:
    """Locate an executable FFmpeg binary via explicit path, PATH, or imageio_ffmpeg."""
    if explicit:
        found_explicit = shutil.which(explicit)
        if found_explicit:
            return found_explicit
        candidate = Path(explicit)
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
        raise FileNotFoundError(f"Configured ffmpeg binary is not executable: {explicit}")

    on_path = shutil.which("ffmpeg")
    if on_path:
        return on_path

    if importlib.util.find_spec("imageio_ffmpeg") is not None:
        import imageio_ffmpeg  # type: ignore[import-not-found]

        return str(imageio_ffmpeg.get_ffmpeg_exe())

    raise FileNotFoundError("ffmpeg not found on PATH; pass --ffmpeg-bin or set FFMPEG_BIN.")


def cmd_submit(args: argparse.Namespace) -> None:
    """Upload worker + sbatch script to HPC scratch and submit Slurm array."""
    worker_src = Path(__file__).resolve().parent / "blender_sky_worker.py"
    sbatch_text = build_sbatch_script(
        remote_dir=args.remote_dir,
        blender_bin=args.blender_bin,
        account=args.account,
        partition=args.partition,
        frames=args.frames,
        samples=args.samples,
        mode=args.mode,
        shards_per_scene=args.shards_per_scene,
    )
    local_sbatch = worker_src.parent / f".work_astro_sky.{os.getpid()}.sbatch"
    local_sbatch.write_text(sbatch_text, encoding="utf-8")
    quoted_remote = shlex.quote(args.remote_dir)
    prep_cmd = (
        f"rm -rf {quoted_remote}/renders && mkdir -p {quoted_remote}/logs {quoted_remote}/renders"
        if args.clean
        else f"mkdir -p {quoted_remote}/logs {quoted_remote}/renders"
    )
    try:
        run_checked(["ssh", args.ssh_host, prep_cmd])
        run_checked([
            "scp",
            str(worker_src),
            str(local_sbatch),
            f"{args.ssh_host}:{args.remote_dir}/",
        ])
        out = run_checked([
            "ssh",
            args.ssh_host,
            f"cd {quoted_remote} && mv {shlex.quote(local_sbatch.name)} astro_sky.sbatch && sbatch astro_sky.sbatch",
        ])
        print(out.strip())
    finally:
        if local_sbatch.exists():
            local_sbatch.unlink()


def verify_png_file(fp: Path) -> None:
    """Verify a PNG file exists and contains both PNG header signature and IEND trailer."""
    if not fp.exists():
        raise FileNotFoundError(f"Missing PNG file: {fp}")
    raw = fp.read_bytes()
    if len(raw) < 128 or not raw.startswith(PNG_SIGNATURE) or b"IEND" not in raw[-32:]:
        raise ValueError(f"Corrupt or incomplete PNG file: {fp}")


def verify_contiguous_pngs(frames_dir: Path, expected_count: int) -> None:
    """Verify every frame_0001.png .. frame_NNNN.png exists and is a complete PNG."""
    for idx in range(1, expected_count + 1):
        verify_png_file(frames_dir / f"frame_{idx:04d}.png")


def encode_scene_videos(
    scene_dir: Path,
    out_assets_dir: Path,
    scene: str,
    fps: int,
    ffmpeg_bin: str,
) -> dict[str, object]:
    """Validate hero PNG + contiguous PNG sequence and encode looping WebM (VP9) and MP4 (H.264)."""
    out_assets_dir.mkdir(parents=True, exist_ok=True)
    meta_src = scene_dir / "render_meta.json"
    if not meta_src.exists():
        raise FileNotFoundError(f"Missing render_meta.json in {scene_dir}")
    meta = json.loads(meta_src.read_text(encoding="utf-8"))
    expected = int(meta["frames"])
    verify_contiguous_pngs(scene_dir / "frames", expected)

    still_src = scene_dir / f"{scene}_still.png"
    verify_png_file(still_src)
    still_dst = out_assets_dir / f"{scene}.png"
    still_dst.write_bytes(still_src.read_bytes())

    pattern = str(scene_dir / "frames" / "frame_%04d.png")
    mp4_dst = out_assets_dir / f"{scene}.mp4"
    webm_dst = out_assets_dir / f"{scene}.webm"

    loop_mode = str(meta.get("loop_mode", "pingpong"))
    vf_chain = (
        "format=yuv420p"
        if loop_mode == "forward"
        else "split[main][rev];[rev]reverse[r];[main][r]concat=n=2:v=1:a=0,format=yuv420p"
    )
    run_checked([
        ffmpeg_bin, "-y", "-framerate", str(fps), "-i", pattern,
        "-vf", vf_chain, "-c:v", "libx264", "-crf", "20", "-pix_fmt", "yuv420p",
        "-movflags", "+faststart", str(mp4_dst),
    ])
    run_checked([
        ffmpeg_bin, "-y", "-framerate", str(fps), "-i", pattern,
        "-vf", vf_chain, "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "28",
        str(webm_dst),
    ])
    if mp4_dst.stat().st_size < 1024 or webm_dst.stat().st_size < 1024:
        raise ValueError(f"Encoded video unexpectedly small for scene {scene}")
    for out_file in (still_dst, mp4_dst, webm_dst):
        out_file.chmod(0o644)

    meta["frame_count_raw"] = expected
    meta["encoded_frames"] = expected if loop_mode == "forward" else expected * 2
    meta["fps"] = fps
    return meta


def cmd_fetch(args: argparse.Namespace) -> None:
    """Pull completed renders from HPC (unless --skip-rsync) and encode verified web assets."""
    ffmpeg_bin = resolve_ffmpeg_bin(args.ffmpeg_bin)
    staging = args.staging_dir
    staging.mkdir(parents=True, exist_ok=True)
    if not args.skip_rsync:
        if not args.remote_dir:
            raise ValueError("--remote-dir (or HPC_REMOTE_DIR) is required unless --skip-rsync is set.")
        run_checked(["rsync", "-az", f"{args.ssh_host}:{args.remote_dir}/renders/", f"{staging}/"])

    manifest: list[dict[str, object]] = []
    for scene in SCENE_ORDER:
        sdir = staging / scene
        if not sdir.exists():
            raise FileNotFoundError(f"Missing required scene directory in staging: {sdir}")
        info = encode_scene_videos(sdir, args.assets_dir, scene, args.fps, ffmpeg_bin)
        manifest.append(info)

    tmp_manifest = args.assets_dir / f".manifest.{os.getpid()}.tmp"
    tmp_manifest.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    tmp_manifest.replace(args.assets_dir / "manifest.json")
    print(f"Encoded {len(manifest)} verified scenes into {args.assets_dir}")


def build_pano_sbatch_script(
    remote_dir: str,
    blender_bin: str,
    account: str,
    partition: str,
    pano_width: int,
    pano_samples: int,
    hero_samples: int,
) -> str:
    """Generate 13-task Slurm array script for 360-deg OpenEXR panoramas + 1080p heroes."""
    scenes_bash = " ".join(PANO_SCENE_ORDER)
    max_idx = len(PANO_SCENE_ORDER) - 1
    return "\n".join([
        "#!/usr/bin/env bash",
        "#SBATCH --job-name=astro-pano360",
        f"#SBATCH --account={account}",
        f"#SBATCH --partition={partition}",
        "#SBATCH --time=01:15:00",
        "#SBATCH --cpus-per-task=24",
        "#SBATCH --mem=32G",
        f"#SBATCH --array=0-{max_idx}",
        f"#SBATCH --exclude={DEFAULT_EXCLUDE_CPU}",
        f"#SBATCH --output={remote_dir}/logs/%x_%A_%a.out",
        f"#SBATCH --error={remote_dir}/logs/%x_%A_%a.err",
        "",
        "set -euo pipefail",
        f"SCENES=({scenes_bash})",
        'SCENE="${SCENES[$SLURM_ARRAY_TASK_ID]}"',
        f"REMOTE={shlex.quote(remote_dir)}",
        f"BLENDER={shlex.quote(blender_bin)}",
        'echo "[astro-pano360] rendering $SCENE on $(hostname)"',
        '"$BLENDER" -b -noaudio -t 24 --python-exit-code 1 --python "$REMOTE/cycles_panorama_worker.py" -- \\',
        '  --scene "$SCENE" --dem-dir "$REMOTE/dem" --out-dir "$REMOTE/panos" --force-cpu \\',
        f"  --pano-width {pano_width} --pano-samples {pano_samples} --hero-samples {hero_samples}",
        "",
    ])


def cmd_submit_panos(args: argparse.Namespace) -> None:
    """Upload DEM binaries + 360 panorama worker to HPC scratch and submit 13-task Slurm array."""
    hpc_dir = Path(__file__).resolve().parent
    worker_src = hpc_dir / "cycles_panorama_worker.py"
    sbatch_text = build_pano_sbatch_script(
        remote_dir=args.remote_dir,
        blender_bin=args.blender_bin,
        account=args.account,
        partition=args.partition,
        pano_width=args.pano_width,
        pano_samples=args.pano_samples,
        hero_samples=args.hero_samples,
    )
    local_sbatch = hpc_dir / f".work_astro_pano.{os.getpid()}.sbatch"
    local_sbatch.write_text(sbatch_text, encoding="utf-8")
    quoted_remote = shlex.quote(args.remote_dir)
    try:
        run_checked(["ssh", args.ssh_host, f"mkdir -p {quoted_remote}/logs {quoted_remote}/dem {quoted_remote}/panos"])
        run_checked(["rsync", "-az", f"{args.dem_dir}/", f"{args.ssh_host}:{args.remote_dir}/dem/"])
        run_checked(["scp", str(worker_src), str(local_sbatch), f"{args.ssh_host}:{args.remote_dir}/"])
        out = run_checked([
            "ssh",
            args.ssh_host,
            f"cd {quoted_remote} && mv {shlex.quote(local_sbatch.name)} astro_pano360.sbatch && sbatch astro_pano360.sbatch",
        ])
        print(out.strip())
    finally:
        if local_sbatch.exists():
            local_sbatch.unlink()


def cmd_fetch_panos(args: argparse.Namespace) -> None:
    """Fetch rendered OpenEXR 360 panoramas from HPC and encode Dual-WebP HDR packages."""
    staging = args.staging_dir
    staging.mkdir(parents=True, exist_ok=True)
    if not args.skip_rsync:
        if not args.remote_dir:
            raise ValueError("--remote-dir is required unless --skip-rsync is set.")
        run_checked(["rsync", "-az", f"{args.ssh_host}:{args.remote_dir}/panos/", f"{staging}/"])

    for scene in PANO_SCENE_ORDER:
        exr_p = staging / scene / f"{scene}_pano.exr"
        if not exr_p.exists():
            raise FileNotFoundError(f"Missing rendered OpenEXR panorama for {scene}: {exr_p}")

    packager = Path(__file__).resolve().parent / "hdr_packager.py"
    cmd = [args.python_bin, str(packager), "--staging-dir", str(staging), "--out-dir", str(args.assets_dir)]
    if args.blender_bin:
        cmd.extend(["--blender-bin", args.blender_bin])
    out = run_checked(cmd)
    print(out.strip())


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description="Manage Slurm Blender Cycles renders for astronomical-distances.")
    sub = ap.add_subparsers(dest="command", required=True)

    p_sub = sub.add_parser("submit", help="Upload worker and submit Slurm job array.")
    p_sub.add_argument("--ssh-host", default=os.environ.get("HPC_SSH_HOST", "kuhpc"))
    p_sub.add_argument("--remote-dir", default=os.environ.get("HPC_REMOTE_DIR", ""), required=not bool(os.environ.get("HPC_REMOTE_DIR")))
    p_sub.add_argument("--blender-bin", default=os.environ.get("HPC_BLENDER_BIN", ""), required=not bool(os.environ.get("HPC_BLENDER_BIN")))
    p_sub.add_argument("--account", default=os.environ.get("HPC_ACCOUNT", "kbs"))
    p_sub.add_argument("--partition", default=os.environ.get("HPC_PARTITION", "sixhour"))
    p_sub.add_argument("--mode", choices=("gpu", "cpu-sharded"), default="cpu-sharded")
    p_sub.add_argument("--shards-per-scene", type=int, default=8)
    p_sub.add_argument("--frames", type=int, default=24)
    p_sub.add_argument("--samples", type=int, default=48)
    p_sub.add_argument("--clean", action="store_true", help="Remove existing remote renders directory before submission.")

    p_fet = sub.add_parser("fetch", help="Fetch rendered frames and encode MP4/WebM assets.")
    p_fet.add_argument("--ssh-host", default=os.environ.get("HPC_SSH_HOST", "kuhpc"))
    p_fet.add_argument("--remote-dir", default=os.environ.get("HPC_REMOTE_DIR", ""))
    p_fet.add_argument("--skip-rsync", action="store_true", help="Encode directly from an already downloaded local staging directory.")
    p_fet.add_argument("--staging-dir", type=Path, default=Path("data/kuhpc_renders/animations_png"))
    p_fet.add_argument("--assets-dir", type=Path, default=Path("assets/renders"))
    p_fet.add_argument("--fps", type=int, default=12)
    p_fet.add_argument("--ffmpeg-bin", default=os.environ.get("FFMPEG_BIN", ""))

    p_psub = sub.add_parser("submit-panos", help="Upload DEMs + worker and submit 13-scene 360 HDR Slurm array.")
    p_psub.add_argument("--ssh-host", default=os.environ.get("HPC_SSH_HOST", "kuhpc"))
    p_psub.add_argument("--remote-dir", default=os.environ.get("HPC_REMOTE_DIR", ""), required=not bool(os.environ.get("HPC_REMOTE_DIR")))
    p_psub.add_argument("--blender-bin", default=os.environ.get("HPC_BLENDER_BIN", ""), required=not bool(os.environ.get("HPC_BLENDER_BIN")))
    p_psub.add_argument("--dem-dir", type=Path, default=Path("assets/dem"))
    p_psub.add_argument("--account", default=os.environ.get("HPC_ACCOUNT", "kbs"))
    p_psub.add_argument("--partition", default=os.environ.get("HPC_PARTITION", "sixhour"))
    p_psub.add_argument("--pano-width", type=int, default=4096)
    p_psub.add_argument("--pano-samples", type=int, default=72)
    p_psub.add_argument("--hero-samples", type=int, default=96)

    p_pfet = sub.add_parser("fetch-panos", help="Fetch 360 OpenEXR panoramas and encode Dual-WebP HDR assets.")
    p_pfet.add_argument("--ssh-host", default=os.environ.get("HPC_SSH_HOST", "kuhpc"))
    p_pfet.add_argument("--remote-dir", default=os.environ.get("HPC_REMOTE_DIR", ""))
    p_pfet.add_argument("--skip-rsync", action="store_true")
    p_pfet.add_argument("--staging-dir", type=Path, default=Path("data/kuhpc_renders/panos_exr"))
    p_pfet.add_argument("--assets-dir", type=Path, default=Path("assets/panos"))
    p_pfet.add_argument("--python-bin", default=sys.executable)
    p_pfet.add_argument("--blender-bin", default=os.environ.get("BLENDER_BIN", ""))
    return ap


def main() -> None:
    args = build_parser().parse_args()
    if args.command == "submit":
        cmd_submit(args)
    elif args.command == "fetch":
        cmd_fetch(args)
    elif args.command == "submit-panos":
        cmd_submit_panos(args)
    elif args.command == "fetch-panos":
        cmd_fetch_panos(args)


if __name__ == "__main__":
    main()
