"""Open-access pathology image procurement, splitting, and optimization pipeline."""

from .common import (
    ALLOWED_OPEN_LICENSES,
    USER_AGENT,
    CaptionHints,
    has_forbidden_license_terms,
    is_allowed_open_license,
    normalize_open_license,
    parse_caption,
    sanitize_filename,
    sanitize_slug,
    strip_html_tags,
)

__all__ = [
    "ALLOWED_OPEN_LICENSES",
    "USER_AGENT",
    "CaptionHints",
    "has_forbidden_license_terms",
    "is_allowed_open_license",
    "normalize_open_license",
    "parse_caption",
    "sanitize_filename",
    "sanitize_slug",
    "strip_html_tags",
]
