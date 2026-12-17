"""Pure, deterministic helper functions for open-access pipeline curation.

Zero network or filesystem I/O lives in this module so every sanitizer,
license allowlist check, HTML stripper, and caption parser executes
deterministically in <1 ms.
"""

from __future__ import annotations

import html
import re
import unicodedata
from dataclasses import asdict, dataclass, field
from typing import Any, Literal

SlidePower = Literal["low", "medium", "high"]

USER_AGENT = "BPMatePipeline/1.0 (https://github.com/sweetestsj/bpmate)"

ALLOWED_OPEN_LICENSES: tuple[str, ...] = (
    "CC0",
    "CC-BY",
    "CC-BY-SA",
    "Public Domain",
)

# Exact parity with OPEN_LICENSE_PATTERNS in src/core/schema.ts
_CORE_SCHEMA_LICENSE_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"^CC0(?:[- ](?:1\.0|UNIVERSAL))*$"),
    re.compile(
        r"^CC[- ]BY(?:[- ](?:1\.0|2\.0|2\.5|3\.0|4\.0)(?: (?:INTERNATIONAL|UNPORTED|GENERIC|US))?)?$"
    ),
    re.compile(
        r"^CC[- ]BY[- ]SA(?:[- ](?:1\.0|2\.0|2\.5|3\.0|4\.0)(?: (?:INTERNATIONAL|UNPORTED|GENERIC|US))?)?$"
    ),
    re.compile(r"^PUBLIC DOMAIN(?: (?:MARK|DEDICATION)(?: 1\.0)?)?$"),
    re.compile(r"^PD(?:[- ](?:OLD|US|SELF|AUTHOR|EXPIRED|1\.0))?$"),
)

_FORBIDDEN_LICENSE_RE = re.compile(
    r"(?:(?:^|[^A-Z])(?:NC|ND)(?=$|[^A-Z])|"
    r"NON[- ]?COMMERCIAL|NO[- ]?COMMERCIAL|"
    r"COMMERCIAL\s+USE\s+PROHIBITED|PROHIBITED\s+COMMERCIAL|"
    r"NO[- ]?DERIV(?:ATIVE)?S?|"
    r"ALL[\s-]+RIGHTS[\s-]+RESERVED|"
    r"COPYRIGHT(?:ED)?|FAIR[\s-]+USE|"
    r"PROPRIETARY|PERMISSION[\s-]+REQUIRED|"
    r"NO[- ]CC|\bRESTRICTED\b)",
    re.IGNORECASE,
)

_CC_URL_RE = re.compile(
    r"https?://creativecommons\.org/"
    r"(?:(licenses)/(by|by-sa)/(\d+\.\d+)|"
    r"(publicdomain)/(zero|mark)/(\d+\.\d+))",
    re.IGNORECASE,
)

_CC_SHORT_RE = re.compile(
    r"^CC(?:"
    r"(?P<zero>0)(?:[- ](?P<zver>1\.0))?(?:[- ]UNIVERSAL)?"
    r"|"
    r"[- ]BY(?P<sa>[- ]SA)?(?:[- ](?P<ver>1\.0|2\.0|2\.5|3\.0|4\.0)"
    r"(?:\s*,\s*(?:1\.0|2\.0|2\.5|3\.0|4\.0))*)?"
    r"(?:[- ](?:INTERNATIONAL|UNPORTED|GENERIC|US))?"
    r")"
    r"(?: LICENSE)?(?:\s*\(UNRESTRICTED(?:\s+USE)?\))?$"
)

_CC_VERBOSE_RE = re.compile(
    r"^(?:THIS\s+(?:IS\s+AN?\s+)?OPEN[- ]ACCESS\s+ARTICLE\s+)?"
    r"(?:DISTRIBUTED\s+UNDER\s+(?:THE\s+TERMS\s+OF\s+)?(?:A|THE)\s+)?"
    r"CREATIVE\s+COMMONS\s+"
    r"(?:"
    r"(?P<zero>CC0|ZERO|PUBLIC\s+DOMAIN\s+DEDICATION)(?:[- ]+(?P<zver>1\.0))?(?:\s+UNIVERSAL)?"
    r"|"
    r"ATTRIBUTION(?P<sa>\s*[- ]\s*SHARE\s*[- ]?\s*ALIKE)?"
    r"(?:\s+(?P<ver>1\.0|2\.0|2\.5|3\.0|4\.0))?"
    r"(?:\s+(?:INTERNATIONAL|UNPORTED|GENERIC|US))?"
    r")"
    r"(?:\s+LICENSE)?"
    r"(?:\s*\(UNRESTRICTED(?:\s+USE)?\)|[.,]?\s+WHICH\s+PERMITS\s+UNRESTRICTED\s+USE.*)?$"
)

_PD_FULL_RE = re.compile(
    r"^PUBLIC DOMAIN(?: (?P<kind>MARK|DEDICATION)(?: (?P<ver>1\.0))?)?(?:\s*\(UNRESTRICTED(?:\s+USE)?\))?$"
)

_SCRIPT_STYLE_RE = re.compile(
    r"<(script|style)\b[^>]*>.*?</\1>",
    re.IGNORECASE | re.DOTALL,
)
_BLOCK_END_RE = re.compile(
    r"</?(?:br|p|div|li|tr|td|th|h[1-6])\b[^>]*>",
    re.IGNORECASE,
)
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_WHITESPACE_RE = re.compile(r"\s+")

_RESERVED_SLUGS = frozenset(
    {
        "",
        ".",
        "..",
        "__proto__",
        "constructor",
        "prototype",
        "con",
        "prn",
        "aux",
        "nul",
    }
)

_MAG_AFTER_RE = re.compile(r"(?<![A-Za-z0-9.])(\d+(?:\.\d+)?)\s*[x×](?![A-Za-z0-9])")
_MAG_BEFORE_RE = re.compile(r"(?<![A-Za-z0-9])[x×]\s*(\d+(?:\.\d+)?)(?![A-Za-z0-9.])")

_LOW_POWER_PHRASE_RE = re.compile(
    r"\b(?:low[- ]power|low[- ]magnification|scanning\s+(?:view|magnification))\b",
    re.IGNORECASE,
)
_MED_POWER_PHRASE_RE = re.compile(
    r"\b(?:medium[- ]power|intermediate[- ]power|intermediate[- ]magnification)\b",
    re.IGNORECASE,
)
_HIGH_POWER_PHRASE_RE = re.compile(
    r"\b(?:high[- ]power|high[- ]magnification|oil\s+immersion)\b",
    re.IGNORECASE,
)

# Stain definitions: (canonical_name, regex, case_sensitive)
# Short acronyms (ER, PR, MYB, ALK, SMA, ERG) require strict case-sensitive token boundaries
# so words like "cancer", "border", "proliferation", or "normal" never false-match.
_IHC_STAIN_SPECS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("p63", re.compile(r"\bp63\b", re.IGNORECASE)),
    (
        "SMMHC",
        re.compile(
            r"\b(?:SMMHC|smooth\s+muscle\s+myosin(?:\s+heavy\s+chain)?)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "CK5/6",
        re.compile(r"\b(?:CK\s*5/6|cytokeratin\s*5/6)\b", re.IGNORECASE),
    ),
    (
        "E-cadherin",
        re.compile(r"\bE[- ]?cadherin\b", re.IGNORECASE),
    ),
    (
        "p120",
        re.compile(r"\bp120(?:[- ]?catenin)?\b", re.IGNORECASE),
    ),
    (
        "ER",
        re.compile(r"(?:\bER\b|(?i:\bestrogen\s+receptor\b))"),
    ),
    (
        "PR",
        re.compile(r"(?:\bPR\b|(?i:\bprogesterone\s+receptor\b))"),
    ),
    (
        "HER2",
        re.compile(r"\b(?:HER[- ]?2(?:/neu)?|c-?erbB-?2)\b", re.IGNORECASE),
    ),
    ("GATA3", re.compile(r"\bGATA[- ]?3\b", re.IGNORECASE)),
    ("CD34", re.compile(r"\bCD\s*34\b", re.IGNORECASE)),
    (
        "beta-catenin",
        re.compile(r"(?:\bbeta[- ]?catenin\b|β[- ]?catenin\b)", re.IGNORECASE),
    ),
    (
        "Ki-67",
        re.compile(r"\b(?:Ki[- ]?67|MIB[- ]?1)\b", re.IGNORECASE),
    ),
    (
        "SMA",
        re.compile(r"(?:\bSMA\b|(?i:\bsmooth\s+muscle\s+actin\b))"),
    ),
    ("Calponin", re.compile(r"\bcalponin\b", re.IGNORECASE)),
    ("CK14", re.compile(r"\b(?:CK\s*14|cytokeratin\s*14)\b", re.IGNORECASE)),
    ("CK7", re.compile(r"\b(?:CK\s*7|cytokeratin\s*7)\b", re.IGNORECASE)),
    ("CK20", re.compile(r"\b(?:CK\s*20|cytokeratin\s*20)\b", re.IGNORECASE)),
    ("S100", re.compile(r"\bS[- ]?100\b", re.IGNORECASE)),
    ("SOX10", re.compile(r"\bSOX[- ]?10\b", re.IGNORECASE)),
    ("CD31", re.compile(r"\bCD\s*31\b", re.IGNORECASE)),
    ("D2-40", re.compile(r"\bD2[- ]?40\b", re.IGNORECASE)),
    ("ERG", re.compile(r"\bERG\b")),
    ("TRPS1", re.compile(r"\bTRPS[- ]?1\b", re.IGNORECASE)),
    ("GCDFP-15", re.compile(r"\bGCDFP[- ]?15\b", re.IGNORECASE)),
    ("Mammaglobin", re.compile(r"\bmammaglobin\b", re.IGNORECASE)),
    ("p53", re.compile(r"\bp53\b", re.IGNORECASE)),
    ("STAT6", re.compile(r"\bSTAT[- ]?6\b", re.IGNORECASE)),
    ("MYB", re.compile(r"\bMYB\b")),
    ("Bcl-2", re.compile(r"\bBcl[- ]?2\b", re.IGNORECASE)),
    ("Synaptophysin", re.compile(r"\bsynaptophysin\b", re.IGNORECASE)),
    ("Chromogranin", re.compile(r"\bchromogranin(?:\s*A)?\b", re.IGNORECASE)),
)

_IHC_CONTEXT_RE = re.compile(
    r"\b(?:immunohistochem\w*|immunostain\w*|IHC)\b",
    re.IGNORECASE,
)

_PANEL_SPLIT_RE = re.compile(
    r"(?:^|[\s;(,])(?:panel\s+)?([A-H])(?:\s*[:.)]|\s*-\s+)",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class CaptionHints:
    """Structured metadata extracted deterministically from a figure caption."""

    clean_text: str
    power: SlidePower | None = None
    magnification_label: str | None = None
    magnifications: list[str] = field(default_factory=list)
    ihc_stains: list[str] = field(default_factory=list)
    is_ihc_likely: bool = False
    panel_hints: dict[str, dict[str, Any]] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _matches_core_schema_license(candidate: str) -> bool:
    upper = _WHITESPACE_RE.sub(" ", candidate.strip().upper())
    return any(p.match(upper) is not None for p in _CORE_SCHEMA_LICENSE_PATTERNS)


def has_forbidden_license_terms(raw: Any) -> bool:
    """Return True when raw text contains NC, ND, commercial restriction, or proprietary markers."""
    if not isinstance(raw, str):
        return False
    return _FORBIDDEN_LICENSE_RE.search(raw) is not None


def normalize_open_license(raw: Any) -> str | None:
    """Normalize an open-access license name or URL, failing closed on NC/ND/proprietary."""
    if not isinstance(raw, str):
        return None
    cleaned = strip_html_tags(raw).strip()
    if not cleaned:
        return None

    # Fail closed immediately if any non-commercial, no-derivatives, or proprietary marker exists.
    if _FORBIDDEN_LICENSE_RE.search(cleaned):
        return None

    # Handle Creative Commons URLs (common in PMC JATS <ali:license_ref>)
    url_match = _CC_URL_RE.search(cleaned)
    if url_match:
        kind = url_match.group(1) or url_match.group(4) or ""
        code = (url_match.group(2) or url_match.group(5) or "").lower()
        ver = url_match.group(3) or url_match.group(6) or ""
        if kind.lower() == "licenses":
            if code == "by":
                candidate = f"CC-BY {ver}" if ver else "CC-BY"
                return candidate if _matches_core_schema_license(candidate) else None
            if code == "by-sa":
                candidate = f"CC-BY-SA {ver}" if ver else "CC-BY-SA"
                return candidate if _matches_core_schema_license(candidate) else None
        elif kind.lower() == "publicdomain":
            if code == "zero":
                candidate = f"CC0 {ver}" if ver else "CC0"
                return candidate if _matches_core_schema_license(candidate) else None
            if code == "mark":
                candidate = (
                    f"Public Domain Mark {ver}" if ver else "Public Domain"
                )
                return candidate if _matches_core_schema_license(candidate) else None
        return None

    upper = _WHITESPACE_RE.sub(" ", cleaned.upper())

    # Strict short Creative Commons syntax (e.g. CC0, CC BY 4.0, CC-BY-SA-3.0,2.5,2.0,1.0)
    short_match = _CC_SHORT_RE.match(upper)
    if short_match:
        if short_match.group("zero"):
            zver = short_match.group("zver") or ""
            candidate = f"CC0 {zver}" if zver else "CC0"
            return candidate if _matches_core_schema_license(candidate) else None
        ver = short_match.group("ver") or ""
        prefix = "CC-BY-SA" if short_match.group("sa") else "CC-BY"
        candidate = f"{prefix} {ver}" if ver else prefix
        return candidate if _matches_core_schema_license(candidate) else None

    # Strict verbose Creative Commons syntax (rejects unknown modifiers/versions)
    verbose_match = _CC_VERBOSE_RE.match(upper)
    if verbose_match:
        if verbose_match.group("zero"):
            zver = verbose_match.group("zver") or ""
            candidate = f"CC0 {zver}" if zver else "CC0"
            return candidate if _matches_core_schema_license(candidate) else None
        ver = verbose_match.group("ver") or ""
        prefix = "CC-BY-SA" if verbose_match.group("sa") else "CC-BY"
        candidate = f"{prefix} {ver}" if ver else prefix
        return candidate if _matches_core_schema_license(candidate) else None

    # Strict Public Domain Mark / Dedication syntax (rejects unknown versions like 2.0)
    pd_full_match = _PD_FULL_RE.match(upper)
    if pd_full_match:
        kind = pd_full_match.group("kind")
        ver = pd_full_match.group("ver")
        if kind == "DEDICATION":
            candidate = "Public Domain Dedication 1.0" if ver else "Public Domain Dedication"
        elif kind == "MARK":
            candidate = "Public Domain Mark 1.0" if ver else "Public Domain Mark"
        else:
            candidate = "Public Domain"
        return candidate if _matches_core_schema_license(candidate) else None

    if upper == "PD" or upper.startswith(("PD-", "PD ")):
        # Preserve canonical PD tags like PD-self, PD-old, PD-US
        pd_norm = "PD-" + upper[3:] if len(upper) > 2 else "PD"
        if _matches_core_schema_license(pd_norm):
            if pd_norm in {"PD-SELF", "PD-OLD", "PD-AUTHOR", "PD-EXPIRED"}:
                return pd_norm[:3] + pd_norm[3:].lower()
            return pd_norm
        return None

    return None


def is_allowed_open_license(raw: Any) -> bool:
    """Return True strictly when raw resolves to an allowed open-access license."""
    return normalize_open_license(raw) is not None


def strip_html_tags(raw: Any) -> str:
    """Safely strip HTML tags/scripts/styles and decode HTML entities to plain text."""
    if not isinstance(raw, str):
        return ""
    text = _SCRIPT_STYLE_RE.sub(" ", raw)
    text = _BLOCK_END_RE.sub(" ", text)
    text = _HTML_TAG_RE.sub("", text)
    text = html.unescape(text)
    text = text.replace("\xa0", " ").replace("\u200b", "")
    return _WHITESPACE_RE.sub(" ", text).strip()


def sanitize_slug(raw: Any, fallback: str = "slide", max_len: int = 80) -> str:
    """Convert arbitrary text/filenames into a safe ASCII lowercase path slug."""
    raw_fallback = str(fallback or "slide").strip().lower()
    if raw_fallback in _RESERVED_SLUGS:
        safe_fallback = "slide"
    else:
        safe_fallback = re.sub(r"[^a-z0-9-]+", "-", raw_fallback).strip("-")
        if safe_fallback in _RESERVED_SLUGS:
            safe_fallback = "slide"

    if not isinstance(raw, str):
        return safe_fallback

    normalized = unicodedata.normalize("NFKD", raw)
    ascii_text = normalized.encode("ascii", "ignore").decode("ascii").lower()
    if ascii_text.strip() in _RESERVED_SLUGS:
        return safe_fallback

    slug = re.sub(r"[^a-z0-9]+", "-", ascii_text).strip("-")
    if max_len > 0 and len(slug) > max_len:
        slug = slug[:max_len].rstrip("-")

    if slug in _RESERVED_SLUGS:
        return safe_fallback
    return slug


def sanitize_filename(
    raw: Any,
    ext: str = ".webp",
    fallback: str = "slide",
    max_len: int = 80,
) -> str:
    """Build a safe filename with a normalized extension and zero traversal tokens."""
    clean_ext = ext if ext.startswith(".") else f".{ext}"
    clean_ext = re.sub(r"[^a-z0-9.]", "", clean_ext.lower()) or ".webp"
    if clean_ext == ".":
        clean_ext = ".webp"
    slug = sanitize_slug(raw, fallback=fallback, max_len=max_len)
    return f"{slug}{clean_ext}"


def magnification_to_power(magnification: float) -> SlidePower:
    """Map objective or total microscopy magnification value to SlidePower."""
    if magnification <= 5.0:
        return "low"
    if magnification <= 15.0:
        return "medium"
    if magnification <= 63.0:
        return "high"
    if magnification <= 125.0:
        return "medium"
    return "high"


def _format_mag_label(value: float) -> str:
    if value.is_integer():
        return f"{int(value)}x"
    return f"{value:g}x"


def _extract_magnifications(text: str) -> list[tuple[float, str]]:
    matches: list[tuple[int, float, str]] = []
    for m in _MAG_AFTER_RE.finditer(text):
        val = float(m.group(1))
        if 0.5 <= val <= 1000.0:
            matches.append((m.start(), val, _format_mag_label(val)))
    for m in _MAG_BEFORE_RE.finditer(text):
        val = float(m.group(1))
        if 0.5 <= val <= 1000.0:
            matches.append((m.start(), val, _format_mag_label(val)))
    matches.sort(key=lambda item: item[0])
    seen: set[str] = set()
    ordered: list[tuple[float, str]] = []
    for _, val, label in matches:
        if label not in seen:
            seen.add(label)
            ordered.append((val, label))
    return ordered


def _extract_ihc_stains(text: str) -> list[str]:
    found: list[tuple[int, str]] = []
    for canonical, pattern in _IHC_STAIN_SPECS:
        match = pattern.search(text)
        if match:
            found.append((match.start(), canonical))
    found.sort(key=lambda item: item[0])
    return [name for _, name in found]


def _extract_panel_hints(text: str) -> dict[str, dict[str, Any]]:
    markers = list(_PANEL_SPLIT_RE.finditer(text))
    if not markers:
        return {}
    panels: dict[str, dict[str, Any]] = {}
    for idx, marker in enumerate(markers):
        letter = marker.group(1).upper()
        start = marker.end()
        end = markers[idx + 1].start() if idx + 1 < len(markers) else len(text)
        snippet = text[start:end].strip(" ;,.")
        if not snippet:
            continue
        mags = _extract_magnifications(snippet)
        stains = _extract_ihc_stains(snippet)
        power: SlidePower | None = None
        mag_label: str | None = None
        if mags:
            power = magnification_to_power(mags[0][0])
            mag_label = mags[0][1]
        elif _LOW_POWER_PHRASE_RE.search(snippet):
            power = "low"
        elif _MED_POWER_PHRASE_RE.search(snippet):
            power = "medium"
        elif _HIGH_POWER_PHRASE_RE.search(snippet):
            power = "high"

        panels[letter] = {
            "text": snippet,
            "power": power,
            "magnification_label": mag_label,
            "ihc_stains": stains,
            "is_ihc_likely": bool(stains or _IHC_CONTEXT_RE.search(snippet)),
        }
    return panels


def parse_caption(caption: Any) -> CaptionHints:
    """Parse magnification, SlidePower, IHC stain hints, and panel cues from a caption."""
    clean_text = strip_html_tags(caption)
    if not clean_text:
        return CaptionHints(clean_text="")

    mags = _extract_magnifications(clean_text)
    power: SlidePower | None = None
    mag_label: str | None = None

    if mags:
        power = magnification_to_power(mags[0][0])
        mag_label = mags[0][1]
    elif _LOW_POWER_PHRASE_RE.search(clean_text):
        power = "low"
    elif _MED_POWER_PHRASE_RE.search(clean_text):
        power = "medium"
    elif _HIGH_POWER_PHRASE_RE.search(clean_text):
        power = "high"

    ihc_stains = _extract_ihc_stains(clean_text)
    is_ihc_likely = bool(ihc_stains or _IHC_CONTEXT_RE.search(clean_text))
    panel_hints = _extract_panel_hints(clean_text)

    return CaptionHints(
        clean_text=clean_text,
        power=power,
        magnification_label=mag_label,
        magnifications=[label for _, label in mags],
        ihc_stains=ihc_stains,
        is_ihc_likely=is_ihc_likely,
        panel_hints=panel_hints,
    )
