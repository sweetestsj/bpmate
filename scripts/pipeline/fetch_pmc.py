"""PubMed Central Open Access (E-utilities + JATS XML + oa.fcgi) fetcher.

All XML/JSON parsing, JATS license verification, citation extraction, and
figure caption analysis are implemented as pure deterministic helpers with zero
network or filesystem I/O inside parsing logic.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tarfile
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

try:
    from .common import (
        USER_AGENT,
        has_forbidden_license_terms,
        normalize_open_license,
        parse_caption,
        sanitize_filename,
        sanitize_slug,
        strip_html_tags,
    )
except ImportError:  # pragma: no cover - direct CLI script execution
    from common import (  # type: ignore[no-redef]
        USER_AGENT,
        has_forbidden_license_terms,
        normalize_open_license,
        parse_caption,
        sanitize_filename,
        sanitize_slug,
        strip_html_tags,
    )

EUTILS_ESEARCH_URL = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi"
EUTILS_EFETCH_URL = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi"
PMC_OA_FCGI_URL = "https://www.ncbi.nlm.nih.gov/pmc/utils/oa/oa.fcgi"
PMC_CLOUD_METADATA_BASE_URL = "https://pmc-oa-opendata.s3.amazonaws.com/metadata"
PMC_CLOUD_HTTPS_BASE_URL = "https://pmc-oa-opendata.s3.amazonaws.com"

_XLINK_HREF = "{http://www.w3.org/1999/xlink}href"
_ALI_LICENSE_REF = "{http://www.niso.org/schemas/ali/1.0/}license_ref"
_ENTITY_DECL_RE = re.compile(r"<!ENTITY\b", re.IGNORECASE)
_INLINE_DTD_RE = re.compile(r"<!DOCTYPE\b[^>]*\[", re.IGNORECASE | re.DOTALL)
_PMCID_RE = re.compile(r"^(?:PMC)?(\d+)$", re.IGNORECASE)

ALLOWED_TAR_IMAGE_EXTS = frozenset({".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff"})


def normalize_pmcid(raw: Any) -> str | None:
    """Normalize numeric or PMC-prefixed IDs into canonical 'PMC<digits>'."""
    if not isinstance(raw, (str, int)) or isinstance(raw, bool):
        return None
    text = str(raw).strip()
    match = _PMCID_RE.match(text)
    if not match:
        return None
    return f"PMC{match.group(1)}"


def build_pmc_esearch_query(query: str) -> str:
    """Ensure E-utilities esearch query is scoped to PMC Open Access subset."""
    clean = query.strip()
    if not clean:
        raise ValueError("Search query must be non-empty")
    if "open access[filter]" in clean.lower():
        return clean
    return f"({clean}) AND open access[filter]"


def _safe_parse_xml(xml_text: Any) -> ET.Element | None:
    """Parse XML safely while blocking entity declarations and inline DTD subsets."""
    if not isinstance(xml_text, str):
        return None
    stripped = xml_text.strip()
    if not stripped:
        return None
    if _ENTITY_DECL_RE.search(stripped) or _INLINE_DTD_RE.search(stripped):
        return None
    try:
        return ET.fromstring(stripped)
    except ET.ParseError:
        return None


def _itertext_clean(elem: ET.Element | None) -> str:
    if elem is None:
        return ""
    raw = "".join(elem.itertext())
    return re.sub(r"\s+", " ", raw).strip()


def _normalize_oa_href(href: str) -> str:
    clean = href.strip()
    if clean.startswith("ftp://ftp.ncbi.nlm.nih.gov/"):
        return "https://" + clean[len("ftp://"):]
    return clean


def parse_esearch_response(payload_text: Any) -> list[str]:
    """Parse E-utilities esearch JSON or XML response into normalized PMCIDs."""
    if not isinstance(payload_text, str) or not payload_text.strip():
        return []
    text = payload_text.strip()

    ids: list[str] = []
    seen: set[str] = set()

    if text.startswith("{"):
        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            return []
        if not isinstance(data, dict):
            return []
        result = data.get("esearchresult")
        if not isinstance(result, dict):
            return []
        raw_list = result.get("idlist")
        if not isinstance(raw_list, list):
            return []
        for raw_id in raw_list:
            norm = normalize_pmcid(raw_id)
            if norm and norm not in seen:
                seen.add(norm)
                ids.append(norm)
        return ids

    root = _safe_parse_xml(text)
    if root is None:
        return []
    for id_elem in root.findall(".//IdList/Id"):
        norm = normalize_pmcid(_itertext_clean(id_elem))
        if norm and norm not in seen:
            seen.add(norm)
            ids.append(norm)
    return ids


def parse_oa_fcgi_response(xml_text: Any) -> dict[str, dict[str, Any]]:
    """Parse PMC oa.fcgi XML into PMCID-keyed open-access package metadata."""
    root = _safe_parse_xml(xml_text)
    if root is None:
        return {}

    packages: dict[str, dict[str, Any]] = {}
    for record in root.findall(".//record"):
        pmcid = normalize_pmcid(record.attrib.get("id", ""))
        if not pmcid:
            continue
        is_retracted = str(record.attrib.get("retracted", "")).strip().lower() in (
            "yes",
            "true",
            "1",
        )

        raw_license = record.attrib.get("license", "").strip()
        norm_license: str | None = None
        if raw_license:
            norm_license = normalize_open_license(raw_license)
            if norm_license is None:
                # Fail closed on non-open OA records (e.g. CC BY-NC, NO-CC).
                continue

        tgz_url = ""
        pdf_url = ""
        if not is_retracted:
            for link in record.findall("link"):
                fmt = link.attrib.get("format", "").strip().lower()
                href = _normalize_oa_href(link.attrib.get("href", ""))
                if not (href.startswith("https://") or href.startswith("http://")):
                    continue
                if fmt in ("tgz", "tar.gz") and not tgz_url:
                    tgz_url = href
                elif fmt == "pdf" and not pdf_url:
                    pdf_url = href

        packages[pmcid] = {
            "pmcid": pmcid,
            "citation": record.attrib.get("citation", "").strip(),
            "license": norm_license,
            "retracted": is_retracted,
            "tgz_url": tgz_url,
            "pdf_url": pdf_url,
        }
    return packages


def s3_url_to_https(s3_url: Any) -> str | None:
    """Convert an s3://pmc-oa-opendata/... URI into a safe HTTPS URL, failing closed otherwise."""
    if not isinstance(s3_url, str):
        return None
    trimmed = s3_url.strip()
    prefix = "s3://pmc-oa-opendata/"
    if not trimmed.startswith(prefix):
        return None
    path_part = trimmed[len(prefix) :].split("?", 1)[0].split("#", 1)[0]
    if not path_part or "\\" in path_part or any(ch.isspace() for ch in path_part):
        return None
    segments = path_part.split("/")
    if any(seg in ("", ".", "..") for seg in segments):
        return None
    return f"{PMC_CLOUD_HTTPS_BASE_URL}/{path_part}"


def parse_pmc_cloud_metadata(payload_text: Any) -> dict[str, Any] | None:
    """Parse PMC Cloud AWS S3 metadata JSON fail-closed on retracted/non-OA/NC/ND licenses."""
    data: Any
    if isinstance(payload_text, dict):
        data = payload_text
    elif isinstance(payload_text, str) and payload_text.strip():
        try:
            data = json.loads(payload_text)
        except json.JSONDecodeError:
            return None
    else:
        return None

    if not isinstance(data, dict):
        return None

    pmcid = normalize_pmcid(data.get("pmcid", ""))
    if not pmcid:
        return None

    if data.get("is_pmc_openaccess") is not True:
        return None

    is_retracted = data.get("is_retracted") is True
    raw_license = str(data.get("license_code", "") or "").strip()
    norm_license = normalize_open_license(raw_license)
    if norm_license is None:
        return None

    media_by_name: dict[str, str] = {}
    if not is_retracted:
        raw_media = data.get("media_urls")
        if isinstance(raw_media, list):
            for entry in raw_media:
                https_url = s3_url_to_https(entry)
                if not https_url:
                    continue
                base_name = Path(https_url).name
                ext = Path(base_name).suffix.lower()
                if ext not in ALLOWED_TAR_IMAGE_EXTS:
                    continue
                media_by_name[base_name] = https_url
                media_by_name.setdefault(Path(base_name).stem, https_url)

    return {
        "pmcid": pmcid,
        "citation": str(data.get("citation", "") or "").strip(),
        "license": norm_license,
        "retracted": is_retracted,
        "tgz_url": "",
        "pdf_url": s3_url_to_https(data.get("pdf_url")) or "",
        "media_by_name": media_by_name,
    }


_THIRD_PARTY_CC_CLAUSE_RE = re.compile(
    r"(?:The images or other third party material in this article are included in the article[’']s "
    r"Creative Commons licen[cs]e,\s*unless indicated otherwise in a credit line to the material\.\s*)?"
    r"If material is not included in the article[’']s Creative Commons licen[cs]e and your intended use is "
    r"not permitted by statutory regulation or exceeds the permitted use,\s*you will need to obtain permission "
    r"directly from the copyright holder\.",
    re.IGNORECASE,
)


def _extract_jats_open_license(article: ET.Element) -> str | None:
    """Extract and strictly verify an allowed open-access license from JATS XML."""
    license_elems = article.findall(".//front/article-meta/permissions/license")
    if not license_elems:
        return None

    candidate_strings: list[str] = []
    for lic in license_elems:
        lic_type = lic.attrib.get("license-type", "").strip()
        if lic_type:
            candidate_strings.append(lic_type)
        # Check ali:license_ref or any child with local name license_ref
        for node in lic.iter():
            local_name = node.tag.rsplit("}", 1)[-1]
            if local_name in ("license_ref", "ext-link"):
                href = node.attrib.get(_XLINK_HREF) or node.attrib.get("href") or ""
                if href.strip():
                    candidate_strings.append(href.strip())
                txt = _itertext_clean(node)
                if txt:
                    candidate_strings.append(txt)
        lic_p_text = _itertext_clean(lic)
        if lic_p_text:
            sanitized_lic_p = _THIRD_PARTY_CC_CLAUSE_RE.sub("", lic_p_text).strip()
            if sanitized_lic_p:
                candidate_strings.append(sanitized_lic_p)

    # First verify no license statement imposes NC/ND/All Rights Reserved.
    for text in candidate_strings:
        if has_forbidden_license_terms(text):
            return None

    for text in candidate_strings:
        normalized = normalize_open_license(text)
        if normalized is not None:
            return normalized

    return None


def _extract_article_authors(article: ET.Element) -> list[str]:
    authors: list[str] = []
    for contrib in article.findall(".//front/article-meta/contrib-group/contrib"):
        if contrib.attrib.get("contrib-type", "author") != "author":
            continue
        surname = _itertext_clean(contrib.find("./name/surname"))
        given = _itertext_clean(contrib.find("./name/given-names"))
        collab = _itertext_clean(contrib.find("./collab"))
        if surname:
            authors.append(f"{surname} {given}".strip())
        elif collab:
            authors.append(collab)
    return authors


def _extract_pub_year(article: ET.Element) -> str:
    for pub_date in article.findall(".//front/article-meta/pub-date"):
        year = _itertext_clean(pub_date.find("year"))
        if year:
            return year
    return ""


def _local_tag(elem: ET.Element) -> str:
    return elem.tag.rsplit("}", 1)[-1]


def parse_pmc_jats_xml(
    xml_text: Any,
    *,
    oa_packages: dict[str, dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Parse PMC JATS XML deterministically and emit verified open-access figure candidates."""
    root = _safe_parse_xml(xml_text)
    if root is None:
        return []

    articles: list[ET.Element] = []
    if _local_tag(root) == "article":
        articles.append(root)
    else:
        articles.extend(el for el in root.iter() if _local_tag(el) == "article")

    candidates: list[dict[str, Any]] = []
    seen_keys: set[tuple[str, str, str]] = set()

    for article in articles:
        pmcid = ""
        pmid = ""
        doi = ""
        for aid in article.findall(".//front/article-meta/article-id"):
            pub_type = aid.attrib.get("pub-id-type", "").strip().lower()
            val = _itertext_clean(aid)
            if pub_type in ("pmcid", "pmc") and not pmcid:
                pmcid = normalize_pmcid(val) or ""
            elif pub_type == "pmid" and not pmid:
                pmid = val
            elif pub_type == "doi" and not doi:
                doi = val

        if not pmcid:
            continue

        # Fail closed on non-CC-BY/CC0/Public-Domain articles!
        jats_license = _extract_jats_open_license(article)
        if jats_license is None:
            continue

        oa_meta = oa_packages.get(pmcid) if oa_packages else None
        if oa_meta is not None:
            if oa_meta.get("retracted") is True:
                continue
            if oa_meta.get("license") is not None:
                # Verify oa.fcgi agrees with an allowed license too
                if normalize_open_license(oa_meta["license"]) is None:
                    continue

        article_title = _itertext_clean(
            article.find(".//front/article-meta/title-group/article-title")
        )
        journal = _itertext_clean(
            article.find(".//front/journal-meta/journal-title-group/journal-title")
        ) or _itertext_clean(article.find(".//front/journal-meta/journal-id"))
        pub_year = _extract_pub_year(article)
        authors = _extract_article_authors(article)

        author_display = (
            f"{authors[0]} et al."
            if len(authors) > 1
            else (authors[0] if authors else "PMC Open Access Author")
        )
        citation_parts = [p for p in [author_display, article_title, journal, pub_year, pmcid] if p]
        citation = ". ".join(citation_parts)
        attribution = ", ".join(p for p in [author_display, journal or pmcid, pub_year] if p)
        source_url = f"https://pmc.ncbi.nlm.nih.gov/articles/{pmcid}/"
        oa_package_url = oa_meta.get("tgz_url", "") if oa_meta else ""
        media_by_name = oa_meta.get("media_by_name", {}) if oa_meta else {}

        for fig in article.iter():
            if _local_tag(fig) != "fig":
                continue
            fig_id = fig.attrib.get("id", "").strip()
            fig_label = _itertext_clean(fig.find("label"))
            caption = strip_html_tags(_itertext_clean(fig.find("caption")))
            if has_forbidden_license_terms(caption):
                continue
            caption_hints = parse_caption(caption)

            for graphic in fig.iter():
                if _local_tag(graphic) != "graphic":
                    continue
                href = (
                    graphic.attrib.get(_XLINK_HREF)
                    or graphic.attrib.get("href")
                    or ""
                ).strip()
                if not href:
                    continue

                dedup_key = (pmcid, fig_id or fig_label, href)
                if dedup_key in seen_keys:
                    continue
                seen_keys.add(dedup_key)

                image_url = (
                    href
                    if (href.startswith("https://") or href.startswith("http://"))
                    else None
                )
                if image_url is None and isinstance(media_by_name, dict):
                    href_name = Path(href).name
                    href_stem = Path(href).stem
                    resolved_media = media_by_name.get(href_name) or media_by_name.get(href_stem)
                    if isinstance(resolved_media, str) and resolved_media.startswith("https://"):
                        image_url = resolved_media
                slug = sanitize_slug(
                    f"{pmcid}-{fig_id or fig_label or 'fig'}-{Path(href).stem}",
                    fallback=pmcid.lower(),
                )

                candidates.append(
                    {
                        "source": "pmc",
                        "pmcid": pmcid,
                        "pmid": pmid or None,
                        "doi": doi or None,
                        "article_title": article_title,
                        "journal": journal,
                        "pub_year": pub_year or None,
                        "citation": citation,
                        "license": jats_license,
                        "attribution": attribution,
                        "source_url": source_url,
                        "fig_id": fig_id or None,
                        "fig_label": fig_label or None,
                        "caption": caption,
                        "graphic_href": href,
                        "image_url": image_url,
                        "oa_package_url": oa_package_url or None,
                        "slug": slug,
                        "caption_hints": caption_hints.to_dict(),
                    }
                )

    return candidates


def extract_safe_pmc_images_from_tar(
    tar_path: Path | str,
    dest_dir: Path | str,
    *,
    allowed_names: set[str] | None = None,
    max_file_bytes: int = 50 * 1024 * 1024,
) -> dict[str, str]:
    """Safely extract figure image files from a PMC OA .tar.gz package without path traversal."""
    out_root = Path(dest_dir).resolve()
    out_root.mkdir(parents=True, exist_ok=True)
    extracted: dict[str, str] = {}

    with tarfile.open(tar_path, "r:gz") as tf:
        for member in tf.getmembers():
            if not member.isfile() or member.issym() or member.islnk():
                continue
            if member.size <= 0 or member.size > max_file_bytes:
                continue
            raw_name = member.name
            if raw_name.startswith("/") or "\\" in raw_name or ".." in Path(raw_name).parts:
                continue
            base_name = Path(raw_name).name
            stem = Path(base_name).stem
            ext = Path(base_name).suffix.lower()
            if ext not in ALLOWED_TAR_IMAGE_EXTS:
                continue
            if allowed_names is not None and (
                base_name not in allowed_names and stem not in allowed_names
            ):
                continue

            safe_name = f"{sanitize_slug(stem, fallback='pmc-fig')}{ext}"
            target = (out_root / safe_name).resolve()
            if target.parent != out_root:
                continue
            file_obj = tf.extractfile(member)
            if file_obj is None:
                continue
            with file_obj:
                data = file_obj.read(max_file_bytes + 1)
            if len(data) > max_file_bytes:
                continue
            target.write_bytes(data)
            extracted[base_name] = str(target)
            extracted[stem] = str(target)

    return extracted


def _http_get_text(url: str, params: dict[str, str] | None = None, timeout: int = 30) -> str:
    full_url = f"{url}?{urllib.parse.urlencode(params)}" if params else url
    req = urllib.request.Request(full_url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def _download_binary(
    url: str,
    dest: Path,
    *,
    timeout: int = 45,
    max_bytes: int = 50 * 1024 * 1024,
) -> int:
    if not (url.startswith("https://") or url.startswith("http://")):
        raise ValueError(f"Refusing non-http(s) download URL: {url}")
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = resp.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise ValueError(f"Downloaded file exceeds {max_bytes} byte limit")
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(data)
    return len(data)


def _fetch_cloud_metadata(pmcid: str) -> tuple[bool, dict[str, Any] | None]:
    """Fetch pmc-oa-opendata S3 metadata JSON. Returns (found_json, parsed_or_None)."""
    for ver in (1, 2):
        meta_url = f"{PMC_CLOUD_METADATA_BASE_URL}/{pmcid}.{ver}.json"
        try:
            text = _http_get_text(meta_url, timeout=20)
            return True, parse_pmc_cloud_metadata(text)
        except urllib.error.HTTPError as err:
            if err.code in (403, 404):
                continue
            raise
    return False, None


def fetch_pmc_candidates(
    *,
    query: str | None = None,
    pmcids: list[str] | None = None,
    limit: int = 10,
    api_key: str | None = None,
    download_dir: Path | str | None = None,
) -> dict[str, Any]:
    """Search/fetch PMC Open Access articles and emit verified figure candidates."""
    clamped_limit = max(1, min(50, int(limit)))
    resolved_api_key = api_key or os.environ.get("NCBI_API_KEY") or None

    target_ids: list[str] = []
    if pmcids:
        for raw in pmcids:
            norm = normalize_pmcid(raw)
            if norm and norm not in target_ids:
                target_ids.append(norm)
    elif query and query.strip():
        esearch_params: dict[str, str] = {
            "db": "pmc",
            "term": build_pmc_esearch_query(query),
            "retmax": str(clamped_limit),
            "retmode": "json",
        }
        if resolved_api_key:
            esearch_params["api_key"] = resolved_api_key
        esearch_text = _http_get_text(EUTILS_ESEARCH_URL, esearch_params)
        target_ids = parse_esearch_response(esearch_text)
    else:
        raise ValueError("Provide either --query or --pmcids")

    if not target_ids:
        return {"source": "pmc", "query": query, "pmcids": [], "count": 0, "candidates": []}

    oa_packages: dict[str, dict[str, Any]] = {}
    verified_ids: list[str] = []
    for pmcid in target_ids:
        found_cloud, cloud_meta = _fetch_cloud_metadata(pmcid)
        if found_cloud:
            if cloud_meta is None or cloud_meta.get("retracted") is True:
                # Explicitly rejected by PMC Cloud license/retraction check.
                continue
            oa_packages[pmcid] = cloud_meta
            verified_ids.append(pmcid)
            continue

        # Fallback to legacy oa.fcgi only if cloud metadata was not found; tolerate 404/410 retirement.
        try:
            oa_xml = _http_get_text(PMC_OA_FCGI_URL, {"id": pmcid})
            parsed_legacy = parse_oa_fcgi_response(oa_xml)
            oa_packages.update(parsed_legacy)
        except urllib.error.HTTPError as err:
            if err.code not in (404, 410):
                raise
        verified_ids.append(pmcid)

    if not verified_ids:
        return {
            "source": "pmc",
            "query": query,
            "pmcids": target_ids,
            "count": 0,
            "candidates": [],
        }

    numeric_ids = ",".join(pmcid.removeprefix("PMC") for pmcid in verified_ids)
    efetch_params: dict[str, str] = {
        "db": "pmc",
        "id": numeric_ids,
        "retmode": "xml",
    }
    if resolved_api_key:
        efetch_params["api_key"] = resolved_api_key
    jats_xml = _http_get_text(EUTILS_EFETCH_URL, efetch_params, timeout=45)
    candidates = parse_pmc_jats_xml(jats_xml, oa_packages=oa_packages)

    if download_dir is not None and candidates:
        stage_root = Path(download_dir).resolve()
        stage_root.mkdir(parents=True, exist_ok=True)
        by_pmcid: dict[str, list[dict[str, Any]]] = {}
        for item in candidates:
            by_pmcid.setdefault(item["pmcid"], []).append(item)

        for pmcid, items in by_pmcid.items():
            pkg_dir = (stage_root / pmcid.lower()).resolve()
            pkg_dir.mkdir(parents=True, exist_ok=True)

            # Prefer direct HTTPS media downloads from PMC Cloud when resolved.
            for it in items:
                img_url = it.get("image_url")
                if not isinstance(img_url, str) or not img_url.startswith("https://"):
                    continue
                ext = Path(img_url.split("?", 1)[0]).suffix.lower()
                if ext not in ALLOWED_TAR_IMAGE_EXTS:
                    ext = ".jpg"
                fname = sanitize_filename(it["slug"], ext=ext, fallback="pmc-fig")
                dest = (pkg_dir / fname).resolve()
                if dest.parent != pkg_dir:
                    continue
                byte_len = _download_binary(img_url, dest)
                it["local_path"] = str(dest)
                it["downloaded_bytes"] = byte_len

            pkg_url = items[0].get("oa_package_url")
            if pkg_url and any("local_path" not in it for it in items):
                tar_dest = stage_root / f"{pmcid.lower()}.tar.gz"
                max_tar_bytes = 100 * 1024 * 1024
                _download_binary(pkg_url, tar_dest, timeout=60, max_bytes=max_tar_bytes)
                wanted = {
                    Path(it["graphic_href"]).name
                    for it in items
                    if it.get("graphic_href")
                } | {
                    Path(it["graphic_href"]).stem
                    for it in items
                    if it.get("graphic_href")
                }
                extracted = extract_safe_pmc_images_from_tar(
                    tar_dest, pkg_dir, allowed_names=wanted
                )
                for it in items:
                    if "local_path" in it:
                        continue
                    href = it.get("graphic_href") or ""
                    local = extracted.get(Path(href).name) or extracted.get(Path(href).stem)
                    if local:
                        it["local_path"] = local

    return {
        "source": "pmc",
        "query": query,
        "pmcids": target_ids,
        "count": len(candidates),
        "candidates": candidates,
    }


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Fetch open-access pathology figure candidates from PMC Open Access."
    )
    parser.add_argument("--query", help="PMC search query (automatically adds open access[filter])")
    parser.add_argument("--pmcids", nargs="+", help="Explicit PMCIDs (e.g. PMC1234567)")
    parser.add_argument("--limit", type=int, default=10, help="Max PMCIDs to fetch (1..50)")
    parser.add_argument("--api-key", help="Optional NCBI E-utilities API key")
    parser.add_argument("--download", help="Optional staging directory to extract OA packages")
    parser.add_argument("--out", help="Optional JSON manifest output path")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)
    try:
        manifest = fetch_pmc_candidates(
            query=args.query,
            pmcids=args.pmcids,
            limit=args.limit,
            api_key=args.api_key,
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
