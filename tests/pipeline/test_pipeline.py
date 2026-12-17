"""Deterministic tests for scripts/pipeline modules (zero network calls)."""

from __future__ import annotations

import io
import json
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from scripts.pipeline.common import (
    is_allowed_open_license,
    normalize_open_license,
    parse_caption,
    sanitize_filename,
    sanitize_slug,
    strip_html_tags,
)
from scripts.pipeline.fetch_pmc import (
    build_pmc_esearch_query,
    extract_safe_pmc_images_from_tar,
    normalize_pmcid,
    parse_esearch_response,
    parse_oa_fcgi_response,
    parse_pmc_cloud_metadata,
    parse_pmc_jats_xml,
    s3_url_to_https,
)
from scripts.pipeline.fetch_wikimedia import (
    build_wikimedia_query_params,
    parse_wikimedia_response,
)
from scripts.pipeline.optimize_slide import (
    compute_sharpness_score,
    optimize_slide_file,
    optimize_slide_image,
)
from scripts.pipeline.split_panels import (
    crop_corner_label,
    crop_panel_borders,
    detect_gutters,
    parse_grid_spec,
    split_image_panels,
    split_panels_file,
)


def _draw_synthetic_histology(
    width: int,
    height: int,
    *,
    bg: tuple[int, int, int] = (242, 232, 238),
    cell_color: tuple[int, int, int] = (112, 46, 134),
) -> Image.Image:
    img = Image.new("RGB", (width, height), bg)
    draw = ImageDraw.Draw(img)
    for y in range(28, height - 28, 26):
        for x in range(28, width - 28, 26):
            draw.ellipse(
                (x - 6, y - 6, x + 6, y + 6),
                fill=cell_color,
                outline=(62, 22, 86),
            )
            draw.ellipse((x - 2, y - 2, x + 2, y + 2), fill=(46, 14, 68))
    return img


def _make_2x2_composite(
    panel_size: int = 600,
    gutter: int = 20,
    gutter_color: tuple[int, int, int] = (255, 255, 255),
    corner_strip_px: int = 44,
) -> Image.Image:
    total = panel_size * 2 + gutter
    canvas = Image.new("RGB", (total, total), gutter_color)

    palettes = [
        ((244, 234, 240), (118, 48, 140), "A"),
        ((240, 236, 242), (104, 52, 128), "B"),
        ((246, 242, 238), (138, 86, 46), "C"),  # IHC DAB brown panel
        ((245, 240, 235), (148, 92, 42), "D"),
    ]

    coords = [
        (0, 0),
        (panel_size + gutter, 0),
        (0, panel_size + gutter),
        (panel_size + gutter, panel_size + gutter),
    ]

    for (ox, oy), (bg, fg, _letter) in zip(coords, palettes):
        panel = _draw_synthetic_histology(panel_size, panel_size, bg=bg, cell_color=fg)
        draw = ImageDraw.Draw(panel)
        # Draw a solid corner label block in the top-left corner strip
        draw.rectangle((0, 0, 56, corner_strip_px - 4), fill=(15, 15, 15))
        draw.rectangle((14, 8, 36, corner_strip_px - 12), fill=(255, 255, 255))
        canvas.paste(panel, (ox, oy))

    return canvas


class TestCommonHelpers(unittest.TestCase):
    def test_license_allowlist_accepts_open_and_rejects_restricted(self) -> None:
        allowed_cases = [
            ("CC0", "CC0"),
            ("CC0 1.0 Universal", "CC0 1.0"),
            ("CC BY 4.0", "CC-BY 4.0"),
            ("CC-BY-3.0", "CC-BY 3.0"),
            ("CC BY-SA 4.0", "CC-BY-SA 4.0"),
            ("CC-BY-SA-3.0,2.5,2.0,1.0", "CC-BY-SA 3.0"),
            ("https://creativecommons.org/licenses/by/4.0/", "CC-BY 4.0"),
            ("https://creativecommons.org/licenses/by-sa/4.0/", "CC-BY-SA 4.0"),
            ("https://creativecommons.org/publicdomain/zero/1.0/", "CC0 1.0"),
            ("Creative Commons Attribution 4.0 International", "CC-BY 4.0"),
            ("Creative Commons Attribution 4.0 (unrestricted use)", "CC-BY 4.0"),
            ("Public domain", "Public Domain"),
            ("PD-self", "PD-self"),
        ]
        for raw, expected in allowed_cases:
            self.assertEqual(normalize_open_license(raw), expected)
            self.assertTrue(is_allowed_open_license(raw))

        rejected_cases = [
            "CC-BY-NC",
            "CC-BY-NC4.0",
            "CC-BY-ND4.0",
            "CC-BY-SA-3.0-NC4.0",
            "CC0-1.0-NC4.0",
            "CC BY-NC-SA 4.0",
            "CC-BY-ND 4.0",
            "CC-BY 4.0 (No commercial use)",
            "CC-BY 4.0; commercial use prohibited",
            "CC-BY 4.0 All-Rights-Reserved",
            "CC-BY-XYZ 4.0",
            "CC-BY 5.0",
            "Public Domain Mark 2.0",
            "https://creativecommons.org/licenses/by-nc/4.0/",
            "https://creativecommons.org/licenses/by-nc-nd/4.0/",
            "Creative Commons Attribution-NonCommercial 4.0",
            "All Rights Reserved",
            "Copyright Elsevier",
            "Fair Use",
            "NO-CC",
            "PDF",
            "PD-unknown",
            "",
            "   ",
            None,
            123,
            {},
            [],
        ]
        for bad in rejected_cases:
            self.assertIsNone(normalize_open_license(bad))
            self.assertFalse(is_allowed_open_license(bad))

    def test_strip_html_and_sanitize_slug(self) -> None:
        html_raw = '<p>Sclerosing <i>adenosis</i> &amp; p63<script>alert(1)</script><br/>20&times; view</p>'
        self.assertEqual(strip_html_tags(html_raw), "Sclerosing adenosis & p63 20× view")
        self.assertEqual(strip_html_tags(None), "")

        self.assertEqual(
            sanitize_slug("File:Invasive_lobular (E-cadherin) 20x!.jpg"),
            "file-invasive-lobular-e-cadherin-20x-jpg",
        )
        self.assertEqual(sanitize_slug("../../etc/passwd"), "etc-passwd")
        self.assertEqual(sanitize_slug("__proto__", fallback="safe-case"), "safe-case")
        self.assertEqual(sanitize_slug("...", fallback="safe-case"), "safe-case")
        self.assertEqual(
            sanitize_filename("Sclerosing Adenosis 4x", ext="webp"),
            "sclerosing-adenosis-4x.webp",
        )

    def test_caption_parser_magnification_and_ihc_stains(self) -> None:
        c_low = parse_caption("Radial scar low-power scanning view (2x, H&E).")
        self.assertEqual(c_low.power, "low")
        self.assertEqual(c_low.magnification_label, "2x")
        self.assertFalse(c_low.is_ihc_likely)

        c_4x = parse_caption("4× magnification showing lobular architecture.")
        self.assertEqual(c_4x.power, "low")
        self.assertEqual(c_4x.magnification_label, "4x")

        c_med = parse_caption("Atypical ductal hyperplasia at 10x objective.")
        self.assertEqual(c_med.power, "medium")
        self.assertEqual(c_med.magnification_label, "10x")

        c_high = parse_caption("Mitotic figures visible at 40× high power.")
        self.assertEqual(c_high.power, "high")
        self.assertEqual(c_high.magnification_label, "40x")

        c_ihc = parse_caption(
            "Immunohistochemistry at 20x: retained p63, SMMHC, and mosaic CK5/6; "
            "loss of E-cadherin and cytoplasmic p120; ER+, PR-, HER2 1+, GATA3+, CD34+, "
            "beta-catenin+, Ki-67 15%."
        )
        self.assertEqual(c_ihc.power, "high")
        self.assertEqual(c_ihc.magnification_label, "20x")
        self.assertTrue(c_ihc.is_ihc_likely)
        for expected_stain in (
            "p63",
            "SMMHC",
            "CK5/6",
            "E-cadherin",
            "p120",
            "ER",
            "PR",
            "HER2",
            "GATA3",
            "CD34",
            "beta-catenin",
            "Ki-67",
        ):
            self.assertIn(expected_stain, c_ihc.ihc_stains)

        # Guard against substring false positives for ER / PR
        c_no_false = parse_caption("Cancer border with marked cellular proliferation present (20x).")
        self.assertEqual(c_no_false.ihc_stains, [])
        self.assertFalse(c_no_false.is_ihc_likely)

        # Multi-panel caption hints
        c_multi = parse_caption(
            "(A) Low power 4x H&E. (B) High power 20x H&E. (C) p63 stain. (D) SMMHC stain."
        )
        self.assertEqual(c_multi.panel_hints["A"]["power"], "low")
        self.assertEqual(c_multi.panel_hints["B"]["power"], "high")
        self.assertIn("p63", c_multi.panel_hints["C"]["ihc_stains"])
        self.assertIn("SMMHC", c_multi.panel_hints["D"]["ihc_stains"])


class TestSplitPanels(unittest.TestCase):
    def test_detect_gutters_and_split_2x2_composite_and_strip_corner_labels(self) -> None:
        composite = _make_2x2_composite(panel_size=600, gutter=20, corner_strip_px=44)
        detected = detect_gutters(composite)
        self.assertEqual(detected.horizontal_gutters, [(600, 620)])
        self.assertEqual(detected.vertical_gutters, [(600, 620)])

        # Auto-detect split + 8% top strip crop removes corner A/B/C/D black boxes completely
        panels = split_image_panels(composite, crop_corner_pct=0.08)
        self.assertEqual(len(panels), 4)
        self.assertEqual([p.label for p in panels], ["A", "B", "C", "D"])
        for panel in panels:
            self.assertEqual(panel.width, 600)
            self.assertEqual(panel.height, 552)  # 600 - round(600 * 0.08) = 552
            # Verify top-left pixel is light histology background, NOT the dark corner label box
            r, g, b = panel.image.getpixel((10, 5))
            self.assertGreater(r, 200)
            self.assertGreater(g, 200)
            self.assertGreater(b, 200)

        # Explicit 2x2 grid split matches gutter locations
        grid_panels = split_image_panels(composite, grid=(2, 2))
        self.assertEqual(len(grid_panels), 4)
        self.assertTrue(all(p.width == 600 and p.height == 600 for p in grid_panels))

    def test_dark_gutter_2x3_split_and_border_helpers(self) -> None:
        # 2 rows x 3 cols with 12px black gutters
        pw, ph, g = 300, 260, 12
        img = Image.new("RGB", (pw * 3 + g * 2, ph * 2 + g), (0, 0, 0))
        for r in range(2):
            for c in range(3):
                tile = _draw_synthetic_histology(pw, ph)
                img.paste(tile, (c * (pw + g), r * (ph + g)))

        detected = detect_gutters(img)
        self.assertEqual(detected.horizontal_gutters, [(260, 272)])
        self.assertEqual(detected.vertical_gutters, [(300, 312), (612, 624)])

        panels = split_image_panels(img)
        self.assertEqual(len(panels), 6)
        self.assertEqual([p.label for p in panels], ["A", "B", "C", "D", "E", "F"])

        cropped = crop_panel_borders(panels[0].image, top_pct=0.1, bottom_pct=0.1)
        self.assertEqual(cropped.size, (300, 208))

        corner_trimmed = crop_corner_label(panels[0].image, corner_pct=0.1, corner="bottom-right")
        self.assertEqual(corner_trimmed.size, (300, 234))

        with self.assertRaises(ValueError):
            parse_grid_spec("0x2")
        with self.assertRaises(ValueError):
            parse_grid_spec("invalid")

    def test_split_panels_file_cli_writes_outputs(self) -> None:
        composite = _make_2x2_composite(panel_size=560, gutter=16, corner_strip_px=36)
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            src = tmp_path / "composite.png"
            out_dir = tmp_path / "panels"
            composite.save(src, format="PNG")

            report = split_panels_file(src, out_dir, grid=(2, 2), crop_corner_pct=0.08)
            self.assertTrue(report["ok"])
            self.assertEqual(report["panel_count"], 4)
            for item in report["panels"]:
                self.assertTrue(Path(item["path"]).is_file())

    def test_split_panels_file_handles_cmyk_jpeg_to_png_and_webp(self) -> None:
        composite = _make_2x2_composite(panel_size=540, gutter=16).convert("CMYK")
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            cmyk_jpg = tmp_path / "cmyk_composite.jpg"
            png_dir = tmp_path / "out_png"
            webp_dir = tmp_path / "out_webp"
            composite.save(cmyk_jpg, format="JPEG", quality=95)

            png_report = split_panels_file(
                cmyk_jpg, png_dir, grid=(2, 2), output_format="png"
            )
            self.assertTrue(png_report["ok"])
            self.assertEqual(png_report["panel_count"], 4)
            for item in png_report["panels"]:
                with Image.open(item["path"]) as saved:
                    self.assertEqual(saved.format, "PNG")
                    self.assertEqual(saved.mode, "RGB")

            webp_report = split_panels_file(
                cmyk_jpg, webp_dir, grid=(2, 2), output_format="webp"
            )
            self.assertTrue(webp_report["ok"])
            self.assertEqual(webp_report["panel_count"], 4)
            for item in webp_report["panels"]:
                with Image.open(item["path"]) as saved:
                    self.assertEqual(saved.format, "WEBP")


class TestOptimizeSlide(unittest.TestCase):
    def test_sharpness_and_optimization_pipeline(self) -> None:
        sharp_img = _draw_synthetic_histology(2400, 1800)
        blurry_img = sharp_img.filter(ImageFilter.GaussianBlur(radius=4.0))
        flat_img = Image.new("RGB", (800, 600), (240, 240, 240))
        small_img = _draw_synthetic_histology(400, 400)

        sharp_score = compute_sharpness_score(sharp_img)
        blur_score = compute_sharpness_score(blurry_img)
        flat_score = compute_sharpness_score(flat_img)
        self.assertGreater(sharp_score, 100.0)
        self.assertLess(blur_score, 10.0)
        self.assertEqual(flat_score, 0.0)

        # Reject blurry
        webp_blur, res_blur = optimize_slide_image(blurry_img)
        self.assertIsNone(webp_blur)
        self.assertFalse(res_blur.ok)
        self.assertTrue(any("sharpness" in e.lower() for e in res_blur.errors))

        # Reject low-res
        webp_small, res_small = optimize_slide_image(small_img)
        self.assertIsNone(webp_small)
        self.assertFalse(res_small.ok)
        self.assertTrue(any("minimum short side" in e.lower() for e in res_small.errors))

        # Resize down 2400x1800 -> 1600x1200, strip EXIF, write WebP
        exif = sharp_img.getexif()
        exif[0x010E] = "Sensitive Camera Note"
        sharp_img.info["exif"] = exif.tobytes()

        with tempfile.TemporaryDirectory() as tmp:
            in_path = Path(tmp) / "input.jpg"
            out_path = Path(tmp) / "out.webp"
            sharp_img.save(in_path, format="JPEG", exif=exif.tobytes(), quality=95)

            res = optimize_slide_file(in_path, out_path)
            self.assertTrue(res.ok)
            self.assertEqual(res.width, 1600)
            self.assertEqual(res.height, 1200)
            self.assertGreater(res.bytes, 1000)
            self.assertEqual(len(res.sha256), 64)
            self.assertTrue(out_path.is_file())

            with Image.open(out_path) as out_img:
                self.assertEqual(out_img.format, "WEBP")
                self.assertEqual(out_img.size, (1600, 1200))
                self.assertEqual(len(out_img.getexif()), 0)


class TestWikimediaParser(unittest.TestCase):
    def test_build_query_params_and_parse_response_fail_closed(self) -> None:
        p_search = build_wikimedia_query_params(query="sclerosing adenosis", limit=15)
        self.assertEqual(p_search["generator"], "search")
        self.assertEqual(p_search["gsrnamespace"], "6")

        p_contrib = build_wikimedia_query_params(contributor="Nephron", limit=20)
        self.assertEqual(p_contrib["generator"], "allimages")
        self.assertEqual(p_contrib["gaiuser"], "Nephron")

        p_cat = build_wikimedia_query_params(category="Histopathology of breast")
        self.assertEqual(p_cat["generator"], "categorymembers")
        self.assertEqual(p_cat["gcmtitle"], "Category:Histopathology of breast")

        mock_api_response = {
            "query": {
                "pages": [
                    {
                        "pageid": 101,
                        "title": "File:Sclerosing_adenosis_high_mag.jpg",
                        "imageinfo": [
                            {
                                "url": "https://upload.wikimedia.org/wikipedia/commons/a/ab/Sclerosing.jpg",
                                "descriptionurl": "https://commons.wikimedia.org/wiki/File:Sclerosing_adenosis_high_mag.jpg",
                                "width": 2048,
                                "height": 1536,
                                "mime": "image/jpeg",
                                "extmetadata": {
                                    "LicenseShortName": {"value": "CC BY-SA 3.0"},
                                    "UsageTerms": {
                                        "value": "Free to share and adapt under attribution"
                                    },
                                    "Artist": {"value": '<a href="#">Nephron</a>'},
                                    "ImageDescription": {
                                        "value": "<p>Sclerosing adenosis with p63 at <b>20x</b>.</p>"
                                    },
                                },
                            }
                        ],
                    },
                    {
                        "pageid": 102,
                        "title": "File:NonCommercial_bad.jpg",
                        "imageinfo": [
                            {
                                "url": "https://upload.wikimedia.org/nc.jpg",
                                "descriptionurl": "https://commons.wikimedia.org/wiki/File:NC.jpg",
                                "width": 1600,
                                "height": 1200,
                                "mime": "image/jpeg",
                                "extmetadata": {
                                    "LicenseShortName": {"value": "CC BY-NC 4.0"},
                                    "Artist": {"value": "Author"},
                                },
                            }
                        ],
                    },
                    {
                        "pageid": 103,
                        "title": "File:TooSmall.png",
                        "imageinfo": [
                            {
                                "url": "https://upload.wikimedia.org/small.png",
                                "descriptionurl": "https://commons.wikimedia.org/wiki/File:Small.png",
                                "width": 400,
                                "height": 600,
                                "mime": "image/png",
                                "extmetadata": {
                                    "LicenseShortName": {"value": "CC0"},
                                    "Artist": {"value": "Author"},
                                },
                            }
                        ],
                    },
                    {
                        "pageid": 104,
                        "title": "File:ContradictoryUsageTerms.jpg",
                        "imageinfo": [
                            {
                                "url": "https://upload.wikimedia.org/contra.jpg",
                                "descriptionurl": "https://commons.wikimedia.org/wiki/File:Contra.jpg",
                                "width": 1200,
                                "height": 900,
                                "mime": "image/jpeg",
                                "extmetadata": {
                                    "LicenseShortName": {"value": "CC BY 4.0"},
                                    "UsageTerms": {"value": "Non-Commercial All Rights Reserved"},
                                },
                            }
                        ],
                    },
                ]
            }
        }

        parsed = parse_wikimedia_response(mock_api_response, min_dim=500)
        self.assertEqual(len(parsed), 1)
        item = parsed[0]
        self.assertEqual(item["license"], "CC-BY-SA 3.0")
        self.assertEqual(item["attribution"], "Nephron")
        self.assertEqual(item["caption_hints"]["power"], "high")
        self.assertIn("p63", item["caption_hints"]["ihc_stains"])

        # Malformed payloads never throw
        self.assertEqual(parse_wikimedia_response(None), [])
        self.assertEqual(parse_wikimedia_response({"query": {"pages": "bad"}}), [])


class TestPmcParser(unittest.TestCase):
    def test_pmc_esearch_oa_fcgi_and_jats_xml_fail_closed(self) -> None:
        self.assertEqual(normalize_pmcid("123456"), "PMC123456")
        self.assertEqual(normalize_pmcid("pmc9988"), "PMC9988")
        self.assertIsNone(normalize_pmcid("bad-id"))

        self.assertIn("open access[filter]", build_pmc_esearch_query("phyllodes tumor breast"))

        json_esearch = json.dumps({"esearchresult": {"idlist": ["1234567", "PMC7654321"]}})
        self.assertEqual(parse_esearch_response(json_esearch), ["PMC1234567", "PMC7654321"])

        oa_xml = """<?xml version="1.0"?>
        <OA>
          <records>
            <record id="PMC1234567" license="CC BY" retracted="no">
              <link format="tgz" href="ftp://ftp.ncbi.nlm.nih.gov/pub/pmc/oa_package/aa/bb/PMC1234567.tar.gz"/>
            </record>
            <record id="PMC9999999" license="CC BY-NC" retracted="no">
              <link format="tgz" href="ftp://ftp.ncbi.nlm.nih.gov/pub/pmc/oa_package/cc/dd/PMC9999999.tar.gz"/>
            </record>
            <record id="PMC8888888" license="CC0" retracted="yes">
              <link format="tgz" href="ftp://ftp.ncbi.nlm.nih.gov/pub/pmc/oa_package/ee/ff/PMC8888888.tar.gz"/>
            </record>
          </records>
        </OA>"""
        oa_pkgs = parse_oa_fcgi_response(oa_xml)
        self.assertIn("PMC1234567", oa_pkgs)
        self.assertFalse(oa_pkgs["PMC1234567"]["retracted"])
        self.assertNotIn("PMC9999999", oa_pkgs)
        self.assertIn("PMC8888888", oa_pkgs)
        self.assertTrue(oa_pkgs["PMC8888888"]["retracted"])
        self.assertEqual(oa_pkgs["PMC8888888"]["tgz_url"], "")
        self.assertTrue(oa_pkgs["PMC1234567"]["tgz_url"].startswith("https://ftp.ncbi.nlm.nih.gov/"))

        jats_xml = """<?xml version="1.0"?>
        <!DOCTYPE article PUBLIC "-//NLM//DTD JATS (Z39.96) Journal Archiving and Interchange DTD v1.3 20210610//EN" "JATS-archivearticle1-3.dtd">
        <pmc-articleset>
          <article xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:ali="http://www.niso.org/schemas/ali/1.0/">
            <front>
              <journal-meta>
                <journal-title-group><journal-title>Diagn Pathol</journal-title></journal-title-group>
              </journal-meta>
              <article-meta>
                <article-id pub-id-type="pmcid">PMC1234567</article-id>
                <article-id pub-id-type="pmid">38000001</article-id>
                <article-id pub-id-type="doi">10.1186/s13000-024-0001</article-id>
                <title-group><article-title>Encapsulated papillary carcinoma pitfalls</article-title></title-group>
                <contrib-group>
                  <contrib contrib-type="author"><name><surname>Smith</surname><given-names>Jane</given-names></name></contrib>
                  <contrib contrib-type="author"><name><surname>Doe</surname><given-names>John</given-names></name></contrib>
                </contrib-group>
                <pub-date><year>2024</year></pub-date>
                <permissions>
                  <license license-type="open-access">
                    <ali:license_ref>https://creativecommons.org/licenses/by/4.0/</ali:license_ref>
                  </license>
                </permissions>
              </article-meta>
            </front>
            <body>
              <fig id="Fig1">
                <label>Fig. 1</label>
                <caption><p>(A) Papillary fronds at 4x H&amp;E. (B) Loss of p63 and SMMHC at 20x.</p></caption>
                <graphic xlink:href="13000_2024_Fig1_HTML.jpg"/>
              </fig>
            </body>
          </article>
          <article xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:ali="http://www.niso.org/schemas/ali/1.0/">
            <front>
              <article-meta>
                <article-id pub-id-type="pmcid">PMC9999999</article-id>
                <title-group><article-title>Restricted NC article</article-title></title-group>
                <permissions>
                  <license license-type="open-access">
                    <ali:license_ref>https://creativecommons.org/licenses/by-nc/4.0/</ali:license_ref>
                  </license>
                </permissions>
              </article-meta>
            </front>
            <body>
              <fig id="Fig1">
                <label>Fig. 1</label>
                <caption><p>Should be rejected due to NC license.</p></caption>
                <graphic xlink:href="nc_fig.jpg"/>
              </fig>
            </body>
          </article>
          <article xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:ali="http://www.niso.org/schemas/ali/1.0/">
            <front>
              <article-meta>
                <article-id pub-id-type="pmcid">PMC8888888</article-id>
                <title-group><article-title>Retracted OA article claiming CC-BY</article-title></title-group>
                <permissions>
                  <license license-type="open-access">
                    <ali:license_ref>https://creativecommons.org/licenses/by/4.0/</ali:license_ref>
                  </license>
                </permissions>
              </article-meta>
            </front>
            <body>
              <fig id="Fig1">
                <label>Fig. 1</label>
                <caption><p>Should be rejected because oa.fcgi marks PMCID retracted.</p></caption>
                <graphic xlink:href="retracted_fig.jpg"/>
              </fig>
            </body>
          </article>
        </pmc-articleset>"""

        candidates = parse_pmc_jats_xml(jats_xml, oa_packages=oa_pkgs)
        self.assertEqual(len(candidates), 1)
        c = candidates[0]
        self.assertEqual(c["pmcid"], "PMC1234567")
        self.assertEqual(c["pmid"], "38000001")
        self.assertEqual(c["license"], "CC-BY 4.0")
        self.assertEqual(c["fig_id"], "Fig1")
        self.assertEqual(c["graphic_href"], "13000_2024_Fig1_HTML.jpg")
        self.assertEqual(c["caption_hints"]["power"], "low")
        self.assertIn("p63", c["caption_hints"]["ihc_stains"])
        self.assertIn("SMMHC", c["caption_hints"]["ihc_stains"])
        self.assertTrue(c["oa_package_url"].endswith("PMC1234567.tar.gz"))

        # JATS <license-p> with "(unrestricted use)" and no <ali:license_ref> is accepted cleanly
        unrestricted_jats = """<?xml version="1.0"?>
        <article xmlns:xlink="http://www.w3.org/1999/xlink">
          <front>
            <article-meta>
              <article-id pub-id-type="pmcid">PMC7777777</article-id>
              <title-group><article-title>Unrestricted CC-BY prose license</article-title></title-group>
              <permissions>
                <license license-type="open-access">
                  <license-p>Creative Commons Attribution 4.0 (unrestricted use)</license-p>
                </license>
              </permissions>
            </article-meta>
          </front>
          <body>
            <fig id="Fig1">
              <label>Fig. 1</label>
              <caption><p>Phyllodes tumor 10x.</p></caption>
              <graphic xlink:href="phyllodes.jpg"/>
            </fig>
          </body>
        </article>"""
        unrestricted_cands = parse_pmc_jats_xml(unrestricted_jats)
        self.assertEqual(len(unrestricted_cands), 1)
        self.assertEqual(unrestricted_cands[0]["license"], "CC-BY 4.0")

        # XXE / entity declaration and malformed XML fail closed
        xxe_xml = '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe "evil">]><article>&xxe;</article>'
        self.assertEqual(parse_pmc_jats_xml(xxe_xml), [])
        self.assertEqual(parse_pmc_jats_xml("<article><broken>"), [])
        self.assertEqual(parse_pmc_jats_xml(None), [])

    def test_pmc_cloud_s3_metadata_and_media_resolution(self) -> None:
        self.assertEqual(
            s3_url_to_https("s3://pmc-oa-opendata/PMC10009416.1/fig1.webp?md5=abc"),
            "https://pmc-oa-opendata.s3.amazonaws.com/PMC10009416.1/fig1.webp",
        )
        self.assertIsNone(s3_url_to_https("s3://other-bucket/PMC1/fig1.webp"))
        self.assertIsNone(s3_url_to_https("s3://pmc-oa-opendata/../../secret"))
        self.assertIsNone(s3_url_to_https(None))

        cc_by_json = json.dumps(
            {
                "pmcid": "PMC1234567",
                "is_pmc_openaccess": True,
                "is_retracted": False,
                "license_code": "CC BY",
                "citation": "Diagn Pathol. 2024",
                "media_urls": [
                    "s3://pmc-oa-opendata/PMC1234567.1/fig1.webp?md5=123",
                    "s3://pmc-oa-opendata/PMC1234567.1/supp.pdf?md5=456",
                ],
            }
        )
        parsed = parse_pmc_cloud_metadata(cc_by_json)
        self.assertIsNotNone(parsed)
        assert parsed is not None
        self.assertEqual(parsed["license"], "CC-BY")
        self.assertFalse(parsed["retracted"])
        self.assertEqual(
            parsed["media_by_name"]["fig1"],
            "https://pmc-oa-opendata.s3.amazonaws.com/PMC1234567.1/fig1.webp",
        )
        self.assertNotIn("supp.pdf", parsed["media_by_name"])

        # NC / ND / TDM / retracted / non-OA fail closed
        for bad_lic in ("CC BY-NC", "CC BY-NC-ND", "TDM", "All Rights Reserved"):
            bad_json = json.dumps(
                {
                    "pmcid": "PMC9999999",
                    "is_pmc_openaccess": True,
                    "is_retracted": False,
                    "license_code": bad_lic,
                    "media_urls": [],
                }
            )
            self.assertIsNone(parse_pmc_cloud_metadata(bad_json))

        non_oa_json = json.dumps(
            {
                "pmcid": "PMC9999998",
                "is_pmc_openaccess": False,
                "is_retracted": False,
                "license_code": "CC BY",
                "media_urls": [],
            }
        )
        self.assertIsNone(parse_pmc_cloud_metadata(non_oa_json))

        retracted_json = json.dumps(
            {
                "pmcid": "PMC8888888",
                "is_pmc_openaccess": True,
                "is_retracted": True,
                "license_code": "CC BY",
                "media_urls": ["s3://pmc-oa-opendata/PMC8888888.1/fig1.webp"],
            }
        )
        retracted_parsed = parse_pmc_cloud_metadata(retracted_json)
        self.assertIsNotNone(retracted_parsed)
        assert retracted_parsed is not None
        self.assertTrue(retracted_parsed["retracted"])
        self.assertEqual(retracted_parsed["media_by_name"], {})

        # Resolve image_url in parse_pmc_jats_xml via media_by_name stem match (.jpg -> .webp)
        jats = """<?xml version="1.0"?>
        <article xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:ali="http://www.niso.org/schemas/ali/1.0/">
          <front>
            <article-meta>
              <article-id pub-id-type="pmcid">PMC1234567</article-id>
              <title-group><article-title>Cloud OA test</article-title></title-group>
              <permissions>
                <license license-type="open-access">
                  <ali:license_ref>https://creativecommons.org/licenses/by/4.0/</ali:license_ref>
                </license>
              </permissions>
            </article-meta>
          </front>
          <body>
            <fig id="F1">
              <label>Fig. 1</label>
              <caption><p>Tubular carcinoma 20x.</p></caption>
              <graphic xlink:href="fig1.jpg"/>
            </fig>
          </body>
        </article>"""
        cands = parse_pmc_jats_xml(jats, oa_packages={"PMC1234567": parsed})
        self.assertEqual(len(cands), 1)
        self.assertEqual(
            cands[0]["image_url"],
            "https://pmc-oa-opendata.s3.amazonaws.com/PMC1234567.1/fig1.webp",
        )

        # Springer/BMC CC-BY 4.0 JATS with standard third-party copyright holder disclaimer passes
        springer_jats = """<?xml version="1.0"?>
        <article xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:ali="http://www.niso.org/schemas/ali/1.0/">
          <front>
            <article-meta>
              <article-id pub-id-type="pmcid">PMC12857095</article-id>
              <title-group><article-title>HER2-low breast carcinoma</article-title></title-group>
              <permissions>
                <license>
                  <ali:license_ref>https://creativecommons.org/licenses/by/4.0/</ali:license_ref>
                  <license-p>Open Access This article is licensed under a Creative Commons Attribution 4.0 International License. If material is not included in the article’s Creative Commons licence and your intended use is not permitted by statutory regulation or exceeds the permitted use, you will need to obtain permission directly from the copyright holder.</license-p>
                </license>
              </permissions>
            </article-meta>
          </front>
          <body>
            <fig id="Fig1"><label>Fig. 1</label><caption><p>HER2 1+ IHC.</p></caption><graphic xlink:href="fig1.jpg"/></fig>
          </body>
        </article>"""
        self.assertEqual(len(parse_pmc_jats_xml(springer_jats)), 1)

        # Direct copyright / non-commercial restriction inside license-p still fails closed
        bad_springer = springer_jats.replace(
            "Creative Commons Attribution 4.0 International License.",
            "All rights reserved; commercial reuse prohibited.",
        )
        self.assertEqual(parse_pmc_jats_xml(bad_springer), [])

        # Adversarial bypass: restricted terms embedded inside the third-party disclaimer MUST fail closed
        injected_nc = springer_jats.replace(
            "If material is not included in the article’s Creative Commons licence and your intended use is not permitted by statutory regulation or exceeds the permitted use, you will need to obtain permission directly from the copyright holder.",
            "If material is not included in the article's Creative Commons licence, CC-BY-NC non-commercial use only, obtain permission directly from the copyright holder.",
        )
        self.assertEqual(parse_pmc_jats_xml(injected_nc), [])

        injected_all_rights = springer_jats.replace(
            "If material is not included in the article’s Creative Commons licence and your intended use is not permitted by statutory regulation or exceeds the permitted use, you will need to obtain permission directly from the copyright holder.",
            "If material is not included in the article's Creative Commons licence (for example, CC-BY-NC or All Rights Reserved third-party figures), obtain permission directly from the copyright holder.",
        )
        self.assertEqual(parse_pmc_jats_xml(injected_all_rights), [])

        # Restrictive figure-level caption fails closed even on an open-access article
        restricted_fig = springer_jats.replace(
            "HER2 1+ IHC.",
            "HER2 1+ IHC. Reproduced with permission; All Rights Reserved.",
        )
        self.assertEqual(parse_pmc_jats_xml(restricted_fig), [])

    def test_extract_safe_pmc_images_blocks_traversal_and_symlinks(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            tar_path = tmp_path / "pkg.tar.gz"
            dest_dir = tmp_path / "out"

            with tarfile.open(tar_path, "w:gz") as tf:
                # Safe image
                good_bytes = b"\x89PNG\r\n\x1a\n" + b"0" * 64
                info1 = tarfile.TarInfo("PMC123/fig1.png")
                info1.size = len(good_bytes)
                tf.addfile(info1, io.BytesIO(good_bytes))

                # Path traversal member
                bad_bytes = b"evil"
                info2 = tarfile.TarInfo("../../evil.png")
                info2.size = len(bad_bytes)
                tf.addfile(info2, io.BytesIO(bad_bytes))

                # Symlink member
                info3 = tarfile.TarInfo("PMC123/link.png")
                info3.type = tarfile.SYMTYPE
                info3.linkname = "/etc/passwd"
                tf.addfile(info3)

            extracted = extract_safe_pmc_images_from_tar(tar_path, dest_dir)
            self.assertIn("fig1.png", extracted)
            self.assertFalse((tmp_path / "evil.png").exists())
            self.assertFalse((dest_dir / "link.png").exists())


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
