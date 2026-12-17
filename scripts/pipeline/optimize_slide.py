"""Slide image quality verification and WebP optimization pipeline.

Enforces minimum pixel dimensions and deterministic edge-variance sharpness
checks before resizing down cleanly (LANCZOS), stripping EXIF/XMP/ICC metadata,
and writing optimized WebP output with structured JSON reporting.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from PIL import Image, ImageFilter, ImageOps, ImageStat


@dataclass(frozen=True)
class OptimizeSlideResult:
    """Structured metadata returned by slide optimization."""

    ok: bool
    width: int
    height: int
    bytes: int
    sharpness: float
    sha256: str
    original_width: int
    original_height: int
    output_path: str | None = None
    errors: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def compute_sharpness_score(image: Image.Image) -> float:
    """Compute deterministic edge-variance sharpness using pure Pillow FIND_EDGES."""
    if image is None:
        return 0.0
    width, height = image.size
    if width <= 0 or height <= 0:
        return 0.0
    gray = image.convert("L")
    edges = gray.filter(ImageFilter.FIND_EDGES)
    # Crop the 1px image boundary so filter border artifacts never inflate flat images.
    if width > 4 and height > 4:
        edges = edges.crop((1, 1, width - 1, height - 1))
    variance = ImageStat.Stat(edges).var[0]
    return float(variance)


def to_clean_rgb(image: Image.Image) -> Image.Image:
    """Apply EXIF orientation safely, flatten alpha onto white, and strip all metadata."""
    transposed = ImageOps.exif_transpose(image)
    if transposed.mode in ("RGBA", "LA", "PA") or (
        transposed.mode == "P" and "transparency" in transposed.info
    ):
        rgba = transposed.convert("RGBA")
        canvas = Image.new("RGB", rgba.size, (255, 255, 255))
        canvas.paste(rgba, mask=rgba.getchannel("A"))
        rgb = canvas
    elif transposed.mode != "RGB":
        rgb = transposed.convert("RGB")
    else:
        rgb = transposed

    # Rebuild from raw RGB bytes so zero EXIF/ICC/comment metadata carries over.
    return Image.frombytes("RGB", rgb.size, rgb.tobytes())


def optimize_slide_image(
    image: Image.Image,
    *,
    min_dim: int = 500,
    max_dim: int = 1600,
    min_sharpness: float = 20.0,
    quality: int = 84,
    method: int = 6,
) -> tuple[bytes | None, OptimizeSlideResult]:
    """Validate resolution/sharpness, resize down if >max_dim, and encode clean WebP."""
    if min_dim < 1:
        raise ValueError("min_dim must be >= 1")
    if max_dim < min_dim:
        raise ValueError("max_dim must be >= min_dim")
    if not (1 <= quality <= 100):
        raise ValueError("quality must be between 1 and 100")

    if image is None or image.size[0] <= 0 or image.size[1] <= 0:
        return None, OptimizeSlideResult(
            ok=False,
            width=0,
            height=0,
            bytes=0,
            sharpness=0.0,
            sha256="",
            original_width=0,
            original_height=0,
            errors=["Invalid or empty image"],
        )

    clean = to_clean_rgb(image)
    orig_w, orig_h = clean.size
    sharpness = compute_sharpness_score(clean)
    rounded_sharpness = round(sharpness, 2)

    errors: list[str] = []
    if min(orig_w, orig_h) < min_dim:
        errors.append(
            f"Image resolution {orig_w}x{orig_h} below minimum short side {min_dim}px"
        )
    if sharpness < min_sharpness:
        errors.append(
            f"Image sharpness {rounded_sharpness:.2f} below threshold {min_sharpness:.2f}"
        )

    if errors:
        return None, OptimizeSlideResult(
            ok=False,
            width=orig_w,
            height=orig_h,
            bytes=0,
            sharpness=rounded_sharpness,
            sha256="",
            original_width=orig_w,
            original_height=orig_h,
            errors=errors,
        )

    target_w, target_h = orig_w, orig_h
    if max(orig_w, orig_h) > max_dim:
        scale = max_dim / float(max(orig_w, orig_h))
        target_w = max(1, round(orig_w * scale))
        target_h = max(1, round(orig_h * scale))
        clean = clean.resize((target_w, target_h), Image.Resampling.LANCZOS)

    if min(target_w, target_h) < min_dim:
        return None, OptimizeSlideResult(
            ok=False,
            width=target_w,
            height=target_h,
            bytes=0,
            sharpness=rounded_sharpness,
            sha256="",
            original_width=orig_w,
            original_height=orig_h,
            errors=[
                f"Resized dimensions {target_w}x{target_h} fall below min_dim {min_dim}px"
            ],
        )

    buf = io.BytesIO()
    clean.save(buf, format="WEBP", quality=quality, method=method, exif=b"")
    webp_bytes = buf.getvalue()
    sha256 = hashlib.sha256(webp_bytes).hexdigest()

    return webp_bytes, OptimizeSlideResult(
        ok=True,
        width=target_w,
        height=target_h,
        bytes=len(webp_bytes),
        sharpness=rounded_sharpness,
        sha256=sha256,
        original_width=orig_w,
        original_height=orig_h,
        errors=[],
    )


def optimize_slide_file(
    input_path: Path | str,
    output_path: Path | str,
    *,
    min_dim: int = 500,
    max_dim: int = 1600,
    min_sharpness: float = 20.0,
    quality: int = 84,
    method: int = 6,
) -> OptimizeSlideResult:
    """Load an image file, validate/optimize it, and write WebP only when checks pass."""
    in_path = Path(input_path)
    out_path = Path(output_path)

    try:
        with Image.open(in_path) as img:
            img.load()
            webp_bytes, result = optimize_slide_image(
                img,
                min_dim=min_dim,
                max_dim=max_dim,
                min_sharpness=min_sharpness,
                quality=quality,
                method=method,
            )
    except Exception as exc:
        return OptimizeSlideResult(
            ok=False,
            width=0,
            height=0,
            bytes=0,
            sharpness=0.0,
            sha256="",
            original_width=0,
            original_height=0,
            errors=[f"Failed to read image {in_path}: {exc}"],
        )

    if not result.ok or webp_bytes is None:
        return result

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(webp_bytes)

    return OptimizeSlideResult(
        ok=True,
        width=result.width,
        height=result.height,
        bytes=result.bytes,
        sharpness=result.sharpness,
        sha256=result.sha256,
        original_width=result.original_width,
        original_height=result.original_height,
        output_path=str(out_path),
        errors=[],
    )


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Verify resolution & sharpness and convert slide image to metadata-stripped WebP."
    )
    parser.add_argument("input", help="Input slide image path")
    parser.add_argument("output", help="Output .webp path")
    parser.add_argument("--min-dim", type=int, default=500, help="Minimum short side px (default: 500)")
    parser.add_argument("--max-dim", type=int, default=1600, help="Maximum long side px (default: 1600)")
    parser.add_argument(
        "--min-sharpness",
        type=float,
        default=20.0,
        help="Minimum edge-variance sharpness threshold (default: 20.0)",
    )
    parser.add_argument("--quality", type=int, default=84, help="WebP quality 1..100 (default: 84)")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)
    try:
        result = optimize_slide_file(
            args.input,
            args.output,
            min_dim=args.min_dim,
            max_dim=args.max_dim,
            min_sharpness=args.min_sharpness,
            quality=args.quality,
        )
    except Exception as exc:
        print(json.dumps({"ok": False, "errors": [str(exc)]}, indent=2))
        return 1

    print(json.dumps(result.to_dict(), indent=2))
    return 0 if result.ok else 1


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
