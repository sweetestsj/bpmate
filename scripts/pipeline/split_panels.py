"""Deterministic multi-panel composite figure splitter using Pillow.

Detects white or dark separator gutters via row/column luminance and standard
deviation profiles, splits composite grids (2x1, 1x2, 2x2, 2x3, etc.), and
optionally trims panel borders or corner letter labels (A, B, C, D).
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Literal

from PIL import Image

try:
    from .common import sanitize_slug
except ImportError:  # pragma: no cover - direct CLI script execution
    from common import sanitize_slug  # type: ignore[no-redef]

CornerPosition = Literal["top-left", "top-right", "bottom-left", "bottom-right"]
CropStrategy = Literal["horizontal-strip", "vertical-strip"]

_GRID_RE = re.compile(r"^\s*(\d+)\s*[xX×]\s*(\d+)\s*$")


@dataclass(frozen=True)
class GutterDetectionResult:
    """Detected outer content box and internal separator gutters."""

    width: int
    height: int
    content_box: tuple[int, int, int, int]
    horizontal_gutters: list[tuple[int, int]]
    vertical_gutters: list[tuple[int, int]]

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class PanelCrop:
    """Single extracted panel image and its coordinate metadata."""

    index: int
    row: int
    col: int
    label: str
    box: tuple[int, int, int, int]
    image: Image.Image

    @property
    def width(self) -> int:
        return self.image.size[0]

    @property
    def height(self) -> int:
        return self.image.size[1]


def parse_grid_spec(spec: str) -> tuple[int, int]:
    """Parse an RxC grid specification (e.g. '2x2', '2x3') fail-closed."""
    if not isinstance(spec, str):
        raise ValueError("Grid specification must be a string")
    match = _GRID_RE.match(spec)
    if not match:
        raise ValueError(f"Invalid grid specification {spec!r}; expected RxC like 2x2")
    rows = int(match.group(1))
    cols = int(match.group(2))
    if rows < 1 or cols < 1 or rows > 12 or cols > 12:
        raise ValueError(f"Grid dimensions {rows}x{cols} out of allowed range (1..12)")
    return rows, cols


def _line_mean_std(samples: bytes) -> tuple[float, float]:
    n = len(samples)
    if n == 0:
        return 0.0, 0.0
    total = sum(samples)
    mean = total / n
    sq_total = sum(v * v for v in samples)
    var = max(0.0, (sq_total / n) - (mean * mean))
    return mean, math.sqrt(var)


def _compute_line_profiles(
    image: Image.Image,
) -> tuple[list[tuple[float, float]], list[tuple[float, float]]]:
    gray = image.convert("L")
    width, height = gray.size
    if width <= 0 or height <= 0:
        return [], []

    raw = gray.tobytes()
    x_step = max(1, width // 320)
    y_step = max(1, height // 320)

    row_stats: list[tuple[float, float]] = []
    for y in range(height):
        start = y * width
        row_samples = raw[start : start + width : x_step]
        row_stats.append(_line_mean_std(row_samples))

    col_stats: list[tuple[float, float]] = []
    col_stride = width * y_step
    for x in range(width):
        col_samples = raw[x::col_stride]
        col_stats.append(_line_mean_std(col_samples))

    return row_stats, col_stats


def _find_uniform_runs(
    stats: list[tuple[float, float]],
    *,
    max_std: float,
    white_min_mean: float,
    dark_max_mean: float,
) -> list[tuple[int, int, str]]:
    runs: list[tuple[int, int, str]] = []
    in_run = False
    run_start = 0
    run_kind = ""

    for idx, (mean, std) in enumerate(stats):
        kind = ""
        if std <= max_std:
            if mean >= white_min_mean:
                kind = "white"
            elif mean <= dark_max_mean:
                kind = "dark"

        if kind and not in_run:
            in_run = True
            run_start = idx
            run_kind = kind
        elif kind and in_run and kind != run_kind:
            runs.append((run_start, idx, run_kind))
            run_start = idx
            run_kind = kind
        elif not kind and in_run:
            runs.append((run_start, idx, run_kind))
            in_run = False
            run_kind = ""

    if in_run:
        runs.append((run_start, len(stats), run_kind))
    return runs


def _trim_outer_runs(
    runs: list[tuple[int, int, str]],
    total_len: int,
    min_kept_ratio: float = 0.4,
) -> tuple[int, int, list[tuple[int, int]]]:
    start_bound = 0
    end_bound = total_len
    internal: list[tuple[int, int]] = []

    for r_start, r_end, _ in runs:
        if r_start == 0 and r_end < total_len:
            start_bound = r_end
        elif r_end == total_len and r_start > 0:
            end_bound = r_start
        elif r_start > 0 and r_end < total_len:
            internal.append((r_start, r_end))

    if end_bound - start_bound < max(16, int(total_len * min_kept_ratio)):
        start_bound = 0
        end_bound = total_len
        internal = [
            (r_start, r_end)
            for r_start, r_end, _ in runs
            if r_start > 0 and r_end < total_len
        ]
    else:
        internal = [
            (r_start, r_end)
            for r_start, r_end in internal
            if r_start > start_bound and r_end < end_bound
        ]

    return start_bound, end_bound, internal


def _filter_internal_gutters(
    candidates: list[tuple[int, int]],
    content_start: int,
    content_end: int,
    *,
    min_gutter_px: int,
    min_panel_px: int,
) -> list[tuple[int, int]]:
    filtered = [
        (s, e)
        for s, e in candidates
        if (e - s) >= min_gutter_px
        and (s - content_start) >= min_panel_px
        and (content_end - e) >= min_panel_px
    ]
    if not filtered:
        return []

    # Merge or pick strongest gutter when two bands are closer than min_panel_px.
    accepted: list[tuple[int, int]] = []
    for s, e in filtered:
        if not accepted:
            accepted.append((s, e))
            continue
        prev_s, prev_e = accepted[-1]
        if (s - prev_e) < min_panel_px:
            # If separated by a tiny 1-2px artifact inside a single divider, merge.
            if (s - prev_e) <= 3:
                accepted[-1] = (prev_s, e)
            elif (e - s) > (prev_e - prev_s):
                accepted[-1] = (s, e)
        else:
            accepted.append((s, e))
    return accepted


def detect_gutters(
    image: Image.Image,
    *,
    max_std: float = 12.0,
    white_min_mean: float = 248.0,
    dark_max_mean: float = 28.0,
    min_gutter_px: int = 2,
    min_panel_ratio: float = 0.14,
    min_panel_px: int = 48,
) -> GutterDetectionResult:
    """Detect uniform white or dark gutters separating multi-panel subfigures."""
    if image is None or image.size[0] <= 0 or image.size[1] <= 0:
        return GutterDetectionResult(
            width=0,
            height=0,
            content_box=(0, 0, 0, 0),
            horizontal_gutters=[],
            vertical_gutters=[],
        )

    width, height = image.size
    row_stats, col_stats = _compute_line_profiles(image)

    row_runs = _find_uniform_runs(
        row_stats,
        max_std=max_std,
        white_min_mean=white_min_mean,
        dark_max_mean=dark_max_mean,
    )
    col_runs = _find_uniform_runs(
        col_stats,
        max_std=max_std,
        white_min_mean=white_min_mean,
        dark_max_mean=dark_max_mean,
    )

    top, bottom, raw_h_gutters = _trim_outer_runs(row_runs, height)
    left, right, raw_v_gutters = _trim_outer_runs(col_runs, width)

    content_h = bottom - top
    content_w = right - left

    eff_min_h_panel = max(1, min(content_h // 3, max(min_panel_px, round(content_h * min_panel_ratio))))
    eff_min_w_panel = max(1, min(content_w // 3, max(min_panel_px, round(content_w * min_panel_ratio))))

    h_gutters = _filter_internal_gutters(
        raw_h_gutters,
        top,
        bottom,
        min_gutter_px=min_gutter_px,
        min_panel_px=eff_min_h_panel,
    )
    v_gutters = _filter_internal_gutters(
        raw_v_gutters,
        left,
        right,
        min_gutter_px=min_gutter_px,
        min_panel_px=eff_min_w_panel,
    )

    return GutterDetectionResult(
        width=width,
        height=height,
        content_box=(left, top, right, bottom),
        horizontal_gutters=h_gutters,
        vertical_gutters=v_gutters,
    )


def crop_panel_borders(
    image: Image.Image,
    *,
    top_pct: float = 0.0,
    right_pct: float = 0.0,
    bottom_pct: float = 0.0,
    left_pct: float = 0.0,
) -> Image.Image:
    """Safely crop fractional percentage borders from a single panel image."""
    for name, pct in (
        ("top_pct", top_pct),
        ("right_pct", right_pct),
        ("bottom_pct", bottom_pct),
        ("left_pct", left_pct),
    ):
        if not isinstance(pct, (int, float)) or math.isnan(pct) or math.isinf(pct):
            raise ValueError(f"{name} must be a finite number")
        if pct < 0.0 or pct >= 0.45:
            raise ValueError(f"{name} must be in [0.0, 0.45), got {pct}")

    if top_pct + bottom_pct >= 0.9 or left_pct + right_pct >= 0.9:
        raise ValueError("Combined opposing border crops exceed 90% of image dimension")

    width, height = image.size
    if width <= 1 or height <= 1:
        return image.copy()

    x0 = min(width - 1, max(0, round(width * left_pct)))
    y0 = min(height - 1, max(0, round(height * top_pct)))
    x1 = max(x0 + 1, min(width, width - round(width * right_pct)))
    y1 = max(y0 + 1, min(height, height - round(height * bottom_pct)))

    if x0 == 0 and y0 == 0 and x1 == width and y1 == height:
        return image.copy()
    return image.crop((x0, y0, x1, y1))


def crop_corner_label(
    image: Image.Image,
    *,
    corner_pct: float = 0.08,
    corner: CornerPosition = "top-left",
    strategy: CropStrategy = "horizontal-strip",
) -> Image.Image:
    """Strip panel corner labels (A/B/C/D) cleanly while preserving rectangular framing."""
    if not isinstance(corner_pct, (int, float)) or math.isnan(corner_pct) or math.isinf(corner_pct):
        raise ValueError("corner_pct must be a finite number")
    if corner_pct < 0.0 or corner_pct >= 0.45:
        raise ValueError(f"corner_pct must be in [0.0, 0.45), got {corner_pct}")
    if corner_pct == 0.0:
        return image.copy()

    if strategy == "horizontal-strip":
        if corner in ("top-left", "top-right"):
            return crop_panel_borders(image, top_pct=corner_pct)
        if corner in ("bottom-left", "bottom-right"):
            return crop_panel_borders(image, bottom_pct=corner_pct)
    elif strategy == "vertical-strip":
        if corner in ("top-left", "bottom-left"):
            return crop_panel_borders(image, left_pct=corner_pct)
        if corner in ("top-right", "bottom-right"):
            return crop_panel_borders(image, right_pct=corner_pct)
    else:
        raise ValueError(f"Unsupported crop strategy: {strategy}")

    raise ValueError(f"Unsupported corner position: {corner}")


def _intervals_from_gutters(
    start: int,
    end: int,
    gutters: list[tuple[int, int]],
) -> list[tuple[int, int]]:
    intervals: list[tuple[int, int]] = []
    cursor = start
    for g_start, g_end in gutters:
        if g_start > cursor:
            intervals.append((cursor, g_start))
        cursor = max(cursor, g_end)
    if end > cursor:
        intervals.append((cursor, end))
    return intervals


def _intervals_for_count(
    start: int,
    end: int,
    count: int,
    detected_gutters: list[tuple[int, int]],
) -> list[tuple[int, int]]:
    if count <= 1:
        return [(start, end)]
    span = end - start
    step = span / count
    tolerance = step * 0.22

    chosen: list[tuple[int, int]] = []
    for k in range(1, count):
        target = start + k * step
        best_gutter: tuple[int, int] | None = None
        best_dist = float("inf")
        for g_start, g_end in detected_gutters:
            mid = (g_start + g_end) / 2.0
            dist = abs(mid - target)
            if dist <= tolerance and dist < best_dist:
                if not chosen or g_start > chosen[-1][1]:
                    best_dist = dist
                    best_gutter = (g_start, g_end)
        if best_gutter is not None:
            chosen.append(best_gutter)
        else:
            split_pt = round(target)
            chosen.append((split_pt, split_pt))

    return _intervals_from_gutters(start, end, chosen)


def _panel_label(index: int) -> str:
    if 0 <= index < 26:
        return chr(ord("A") + index)
    return f"P{index + 1}"


def split_image_panels(
    image: Image.Image,
    *,
    grid: tuple[int, int] | None = None,
    crop_corner_pct: float = 0.0,
    corner: CornerPosition = "top-left",
    strategy: CropStrategy = "horizontal-strip",
    crop_top_pct: float = 0.0,
    crop_bottom_pct: float = 0.0,
    crop_left_pct: float = 0.0,
    crop_right_pct: float = 0.0,
    min_panel_dim: int = 32,
    max_std: float = 12.0,
    white_min_mean: float = 248.0,
    dark_max_mean: float = 28.0,
) -> list[PanelCrop]:
    """Split a composite pathology figure into individual cropped panel images."""
    if image is None or image.size[0] <= 0 or image.size[1] <= 0:
        raise ValueError("Input image has invalid dimensions")

    detection = detect_gutters(
        image,
        max_std=max_std,
        white_min_mean=white_min_mean,
        dark_max_mean=dark_max_mean,
        min_panel_px=max(16, min_panel_dim),
    )
    left, top, right, bottom = detection.content_box

    if grid is not None:
        rows, cols = grid
        if rows < 1 or cols < 1:
            raise ValueError(f"Invalid grid {rows}x{cols}")
        row_intervals = _intervals_for_count(
            top, bottom, rows, detection.horizontal_gutters
        )
        col_intervals = _intervals_for_count(
            left, right, cols, detection.vertical_gutters
        )
    else:
        row_intervals = _intervals_from_gutters(
            top, bottom, detection.horizontal_gutters
        )
        col_intervals = _intervals_from_gutters(
            left, right, detection.vertical_gutters
        )

    panels: list[PanelCrop] = []
    idx = 0
    for r_idx, (y0, y1) in enumerate(row_intervals):
        for c_idx, (x0, x1) in enumerate(col_intervals):
            if x1 <= x0 or y1 <= y0:
                continue
            cropped = image.crop((x0, y0, x1, y1))
            if (
                crop_top_pct > 0.0
                or crop_right_pct > 0.0
                or crop_bottom_pct > 0.0
                or crop_left_pct > 0.0
            ):
                cropped = crop_panel_borders(
                    cropped,
                    top_pct=crop_top_pct,
                    right_pct=crop_right_pct,
                    bottom_pct=crop_bottom_pct,
                    left_pct=crop_left_pct,
                )
            if crop_corner_pct > 0.0:
                cropped = crop_corner_label(
                    cropped,
                    corner_pct=crop_corner_pct,
                    corner=corner,
                    strategy=strategy,
                )
            if min(cropped.size) < min_panel_dim:
                continue
            panels.append(
                PanelCrop(
                    index=idx,
                    row=r_idx,
                    col=c_idx,
                    label=_panel_label(idx),
                    box=(x0, y0, x1, y1),
                    image=cropped,
                )
            )
            idx += 1

    return panels


_PNG_SUPPORTED_MODES = frozenset({"1", "L", "LA", "P", "RGB", "RGBA"})


def _prepare_panel_for_save(
    image: Image.Image, output_format: Literal["png", "webp"]
) -> Image.Image:
    mode = image.mode
    if output_format == "webp":
        if mode in ("RGBA", "LA", "PA", "RGBa") or (
            mode == "P" and "transparency" in image.info
        ):
            rgba = image.convert("RGBA")
            canvas = Image.new("RGB", rgba.size, (255, 255, 255))
            canvas.paste(rgba, mask=rgba.getchannel("A"))
            return canvas
        return image if mode == "RGB" else image.convert("RGB")

    # PNG output format
    if mode in ("PA", "RGBa"):
        return image.convert("RGBA")
    if mode in _PNG_SUPPORTED_MODES:
        return image
    return image.convert("RGB")


def split_panels_file(
    input_path: Path | str,
    out_dir: Path | str,
    *,
    grid: tuple[int, int] | None = None,
    crop_corner_pct: float = 0.0,
    corner: CornerPosition = "top-left",
    strategy: CropStrategy = "horizontal-strip",
    crop_top_pct: float = 0.0,
    crop_bottom_pct: float = 0.0,
    crop_left_pct: float = 0.0,
    crop_right_pct: float = 0.0,
    min_panel_dim: int = 32,
    output_format: Literal["png", "webp"] = "png",
) -> dict[str, Any]:
    """Split a composite image file on disk and save panels into out_dir."""
    in_path = Path(input_path)
    out_path = Path(out_dir)
    out_path.mkdir(parents=True, exist_ok=True)
    stem = sanitize_slug(in_path.stem, fallback="figure")

    with Image.open(in_path) as img:
        img.load()
        panels = split_image_panels(
            img,
            grid=grid,
            crop_corner_pct=crop_corner_pct,
            corner=corner,
            strategy=strategy,
            crop_top_pct=crop_top_pct,
            crop_bottom_pct=crop_bottom_pct,
            crop_left_pct=crop_left_pct,
            crop_right_pct=crop_right_pct,
            min_panel_dim=min_panel_dim,
        )

    written: list[dict[str, Any]] = []
    ext = ".webp" if output_format == "webp" else ".png"
    for panel in panels:
        filename = f"{stem}_panel_{panel.label.lower()}_r{panel.row + 1}c{panel.col + 1}{ext}"
        dest = out_path / filename
        out_image = _prepare_panel_for_save(panel.image, output_format)
        if output_format == "webp":
            out_image.save(dest, format="WEBP", quality=90, method=6)
        else:
            out_image.save(dest, format="PNG")
        written.append(
            {
                "index": panel.index,
                "label": panel.label,
                "row": panel.row,
                "col": panel.col,
                "box": list(panel.box),
                "width": panel.width,
                "height": panel.height,
                "path": str(dest),
            }
        )

    return {
        "ok": len(written) > 0,
        "input": str(in_path),
        "out_dir": str(out_path),
        "grid": f"{grid[0]}x{grid[1]}" if grid else "auto",
        "panel_count": len(written),
        "panels": written,
    }


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Split multi-panel pathology composite figures into individual slide panels."
    )
    parser.add_argument("input", help="Path to composite input image")
    parser.add_argument("--out-dir", required=True, help="Directory for output panels")
    parser.add_argument("--grid", help="Explicit grid e.g. 2x2, 1x2, 2x3 (auto-detects if omitted)")
    parser.add_argument(
        "--crop-corner-pct",
        type=float,
        default=0.0,
        help="Fractional strip [0.0..0.45) to crop corner panel labels (e.g. 0.08)",
    )
    parser.add_argument(
        "--corner",
        choices=("top-left", "top-right", "bottom-left", "bottom-right"),
        default="top-left",
        help="Corner containing panel letter label",
    )
    parser.add_argument(
        "--crop-strategy",
        choices=("horizontal-strip", "vertical-strip"),
        default="horizontal-strip",
        help="Crop orientation for stripping corner label",
    )
    parser.add_argument("--crop-top-pct", type=float, default=0.0)
    parser.add_argument("--crop-bottom-pct", type=float, default=0.0)
    parser.add_argument("--crop-left-pct", type=float, default=0.0)
    parser.add_argument("--crop-right-pct", type=float, default=0.0)
    parser.add_argument("--min-panel-dim", type=int, default=32)
    parser.add_argument("--format", choices=("png", "webp"), default="png")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)
    try:
        parsed_grid = parse_grid_spec(args.grid) if args.grid else None
        report = split_panels_file(
            args.input,
            args.out_dir,
            grid=parsed_grid,
            crop_corner_pct=args.crop_corner_pct,
            corner=args.corner,
            strategy=args.crop_strategy,
            crop_top_pct=args.crop_top_pct,
            crop_bottom_pct=args.crop_bottom_pct,
            crop_left_pct=args.crop_left_pct,
            crop_right_pct=args.crop_right_pct,
            min_panel_dim=args.min_panel_dim,
            output_format=args.format,
        )
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, indent=2))
        return 1

    print(json.dumps(report, indent=2))
    return 0 if report["ok"] else 1


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
