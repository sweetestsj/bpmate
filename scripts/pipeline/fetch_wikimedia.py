"""Wikimedia Commons open-access pathology image procurement script.

Pure API parameter construction and response parsing are separated from
network/download I/O so every license allowlist check, metadata cleaner, and
dimension filter is deterministically testable offline.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

try:
    from .common import (
        USER_AGENT,
        normalize_open_license,
        parse_caption,
        sanitize_filename,
        sanitize_slug,
        strip_html_tags,
    )
except ImportError:  # pragma: no cover - direct CLI script execution
    from common import (  # type: ignore[no-redef]
        USER_AGENT,
        normalize_open_license,
        parse_caption,
        sanitize_filename,
        sanitize_slug,
        strip_html_tags,
    )

WIKIMEDIA_API_URL = "https://commons.wikimedia.org/w/api.php"

ALLOWED_IMAGE_MIMES = frozenset(
    {
        "image/jpeg",
        "image/jpg",
        "image/png",
        "image/webp",
        "image/tiff",
    }
)

MIME_TO_EXT: dict[str, str] = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/tiff": ".tif",
}

_FORBIDDEN_USAGE_TERMS_RE = re.compile(
    r"(?:\bNC\b|[-_/ ]NC(?:\b|[-_/ ])|NON[- ]?COMMERCIAL|"
    r"\bND\b|[-_/ ]ND(?:\b|[-_/ ])|NO[- ]?DERIV(?:ATIVE)?S?|"
    r"ALL\s+RIGHTS\s+RESERVED|COPYRIGHT(?:ED)?|FAIR\s+USE|"
    r"PROPRIETARY|PERMISSION\s+REQUIRED|NO[- ]CC|RESTRICTED)",
    re.IGNORECASE,
)


def _is_http_url(value: Any) -> bool:
    if not isinstance(value, str):
        return False
    trimmed = value.strip()
    if not (trimmed.startswith("https://") or trimmed.startswith("http://")):
        return False
    return not any(ch.isspace() for ch in trimmed)


def _extract_meta_value(extmetadata: dict[str, Any], key: str) -> str:
    entry = extmetadata.get(key)
    if isinstance(entry, dict):
        return strip_html_tags(entry.get("value", ""))
    if isinstance(entry, str):
        return strip_html_tags(entry)
    return ""


def build_wikimedia_query_params(
    *,
    query: str | None = None,
    category: str | None = None,
    contributor: str | None = None,
    limit: int = 25,
) -> dict[str, str]:
    """Build MediaWiki Action API query params for open-access Commons file search."""
    clamped_limit = max(1, min(50, int(limit)))
    params: dict[str, str] = {
        "action": "query",
        "format": "json",
        "formatversion": "2",
        "prop": "imageinfo",
        "iiprop": "url|size|mime|extmetadata",
        "iiextmetadatafilter": "LicenseShortName|UsageTerms|Artist|ImageDescription|Credit|ObjectName",
    }

    clean_category = category.strip() if isinstance(category, str) else ""
    clean_query = query.strip() if isinstance(query, str) else ""
    clean_contributor = contributor.strip() if isinstance(contributor, str) else ""

    if clean_category:
        cat_title = (
            clean_category
            if clean_category.startswith("Category:")
            else f"Category:{clean_category}"
        )
        params["generator"] = "categorymembers"
        params["gcmtitle"] = cat_title
        params["gcmnamespace"] = "6"
        params["gcmtype"] = "file"
        params["gcmlimit"] = str(clamped_limit)
    elif clean_contributor:
        params["generator"] = "allimages"
        params["gaiuser"] = clean_contributor
        params["gaisort"] = "timestamp"
        params["gaidir"] = "descending"
        params["gailimit"] = str(clamped_limit)
    elif clean_query:
        params["generator"] = "search"
        params["gsrnamespace"] = "6"
        params["gsrsearch"] = clean_query
        params["gsrlimit"] = str(clamped_limit)
    else:
        raise ValueError("Provide at least one of --query, --category, or --contributor")

    return params


def _iter_pages(payload: Any) -> list[dict[str, Any]]:
    if not isinstance(payload, dict):
        return []
    query_obj = payload.get("query")
    if not isinstance(query_obj, dict):
        return []
    pages = query_obj.get("pages")
    if isinstance(pages, list):
        return [p for p in pages if isinstance(p, dict)]
    if isinstance(pages, dict):
        return [p for p in pages.values() if isinstance(p, dict)]
    return []


def parse_wikimedia_response(
    payload: Any,
    *,
    min_dim: int = 500,
    query_filter: str | None = None,
    contributor_filter: str | None = None,
) -> list[dict[str, Any]]:
    """Parse Wikimedia API JSON deterministically, filtering by open license and resolution."""
    candidates: list[dict[str, Any]] = []
    q_filter = query_filter.strip().lower() if isinstance(query_filter, str) and query_filter.strip() else None
    c_filter = (
        contributor_filter.strip().lower()
        if isinstance(contributor_filter, str) and contributor_filter.strip()
        else None
    )

    for page in _iter_pages(payload):
        if page.get("missing") is True:
            continue

        title = strip_html_tags(page.get("title", ""))
        imageinfo_list = page.get("imageinfo")
        if not isinstance(imageinfo_list, list) or not imageinfo_list:
            continue
        info = imageinfo_list[0]
        if not isinstance(info, dict):
            continue

        mime = str(info.get("mime", "")).strip().lower()
        if mime not in ALLOWED_IMAGE_MIMES:
            continue

        width = info.get("width")
        height = info.get("height")
        if (
            not isinstance(width, int)
            or not isinstance(height, int)
            or isinstance(width, bool)
            or isinstance(height, bool)
            or min(width, height) < min_dim
        ):
            continue

        image_url = info.get("url")
        source_url = info.get("descriptionurl")
        if not _is_http_url(image_url) or not _is_http_url(source_url):
            continue

        ext = info.get("extmetadata")
        if not isinstance(ext, dict):
            continue

        license_short = _extract_meta_value(ext, "LicenseShortName")
        usage_terms = _extract_meta_value(ext, "UsageTerms")

        # Fail closed if UsageTerms carries NC/ND/All-Rights-Reserved contradictions.
        if usage_terms and _FORBIDDEN_USAGE_TERMS_RE.search(usage_terms):
            if normalize_open_license(usage_terms) is None:
                continue

        normalized_license = normalize_open_license(license_short)
        if normalized_license is None and not license_short and usage_terms:
            normalized_license = normalize_open_license(usage_terms)
        if normalized_license is None:
            continue

        artist = _extract_meta_value(ext, "Artist")
        credit = _extract_meta_value(ext, "Credit")
        attribution = artist or credit or "Wikimedia Commons Contributor"
        description = _extract_meta_value(ext, "ImageDescription") or _extract_meta_value(ext, "ObjectName")

        if q_filter:
            haystack = f"{title} {description}".lower()
            if q_filter not in haystack:
                continue
        if c_filter:
            if c_filter not in attribution.lower():
                continue

        clean_title = title[5:] if title.startswith("File:") else title
        base_stem = clean_title.rsplit(".", 1)[0] if "." in clean_title else clean_title
        caption_hints = parse_caption(f"{clean_title} {description}")

        candidates.append(
            {
                "source": "wikimedia",
                "page_id": page.get("pageid"),
                "title": clean_title,
                "slug": sanitize_slug(base_stem, fallback="wikimedia-slide"),
                "image_url": image_url.strip(),
                "source_url": source_url.strip(),
                "width": width,
                "height": height,
                "mime": mime,
                "license": normalized_license,
                "attribution": attribution,
                "description": description,
                "caption_hints": caption_hints.to_dict(),
            }
        )

    return candidates


def _http_get_json(url: str, params: dict[str, str], timeout: int = 30) -> Any:
    full_url = f"{url}?{urllib.parse.urlencode(params)}"
    req = urllib.request.Request(full_url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:  # nosec B310 - HTTPS API URL
        return json.loads(resp.read().decode("utf-8"))


def _download_image(url: str, dest: Path, timeout: int = 45, max_bytes: int = 50 * 1024 * 1024) -> int:
    if not _is_http_url(url):
        raise ValueError(f"Refusing non-http(s) download URL: {url}")
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = resp.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise ValueError(f"Downloaded file exceeds {max_bytes} byte limit")
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(data)
    return len(data)


def fetch_wikimedia_candidates(
    *,
    query: str | None = None,
    category: str | None = None,
    contributor: str | None = None,
    limit: int = 25,
    min_dim: int = 500,
    download_dir: Path | str | None = None,
) -> dict[str, Any]:
    """Query Wikimedia Commons API and return normalized open-access candidate manifest."""
    params = build_wikimedia_query_params(
        query=query,
        category=category,
        contributor=contributor,
        limit=limit,
    )
    payload = _http_get_json(WIKIMEDIA_API_URL, params)
    candidates = parse_wikimedia_response(
        payload,
        min_dim=min_dim,
        query_filter=query if (contributor or category) else None,
        contributor_filter=contributor if category else None,
    )

    if download_dir is not None:
        stage_root = Path(download_dir).resolve()
        stage_root.mkdir(parents=True, exist_ok=True)
        for item in candidates:
            ext = MIME_TO_EXT.get(item["mime"], ".jpg")
            filename = sanitize_filename(item["slug"], ext=ext, fallback="wikimedia-slide")
            dest = (stage_root / filename).resolve()
            if not str(dest).startswith(str(stage_root) + "/") and dest.parent != stage_root:
                continue
            byte_len = _download_image(item["image_url"], dest)
            item["local_path"] = str(dest)
            item["downloaded_bytes"] = byte_len

    return {
        "source": "wikimedia",
        "query": query,
        "category": category,
        "contributor": contributor,
        "min_dim": min_dim,
        "count": len(candidates),
        "candidates": candidates,
    }


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Fetch open-access pathology image candidates from Wikimedia Commons."
    )
    parser.add_argument("--query", help="MediaWiki search query (namespace File:)")
    parser.add_argument("--category", help="Wikimedia Commons category name")
    parser.add_argument(
        "--contributor",
        help="Commons uploader username (e.g. Nephron, KGH, Yale Rosen, Mikael Häggström)",
    )
    parser.add_argument("--limit", type=int, default=25, help="Max API results (1..50)")
    parser.add_argument("--min-dim", type=int, default=500, help="Minimum pixel short side")
    parser.add_argument("--download", help="Optional staging directory to download images")
    parser.add_argument("--out", help="Optional JSON manifest output path")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)
    try:
        manifest = fetch_wikimedia_candidates(
            query=args.query,
            category=args.category,
            contributor=args.contributor,
            limit=args.limit,
            min_dim=args.min_dim,
            download_dir=args.download,
        )
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, indent=2))
        return 1

    output_json = json.dumps(manifest, indent=2)
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(output_json + "\n", encoding="utf-8")
    else:
        print(output_json)
    return 0


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
