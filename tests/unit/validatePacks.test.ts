import { describe, expect, it } from 'vitest';
import {
  hasDiagnosisSpoiler,
  parseImageDimensions,
  parseJpegDimensions,
  parsePngDimensions,
  parseWebpDimensions,
  resolveSafeLocalSlidePath,
} from '../../scripts/validate-packs';

function makePngHeader(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(29);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(buf.buffer);
  view.setUint32(8, 13, false); // IHDR length
  buf.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR"
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  buf[24] = 8; // bit depth
  buf[25] = 2; // RGB
  return buf;
}

function makeJpegHeader(width: number, height: number, sofMarker = 0xc0): Uint8Array {
  return new Uint8Array([
    0xff,
    0xd8, // SOI
    0xff,
    0xe0,
    0x00,
    0x04,
    0x00,
    0x00, // dummy APP0
    0xff,
    0xff,
    sofMarker,
    0x00,
    0x0b, // length = 11
    0x08, // precision
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x03,
    0x01,
    0x22,
    0x00,
    0xff,
    0xd9, // EOI
  ]);
}

function makeWebpVp8Header(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(30);
  buf.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  const view = new DataView(buf.buffer);
  view.setUint32(4, 22, true);
  buf.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  buf.set([0x56, 0x50, 0x38, 0x20], 12); // "VP8 "
  view.setUint32(16, 10, true);
  buf[20] = 0x10; // keyframe bit 0 == 0
  buf[23] = 0x9d;
  buf[24] = 0x01;
  buf[25] = 0x2a;
  view.setUint16(26, width & 0x3fff, true);
  view.setUint16(28, height & 0x3fff, true);
  return buf;
}

function makeWebpVp8lHeader(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(25);
  buf.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  const view = new DataView(buf.buffer);
  view.setUint32(4, 17, true);
  buf.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  buf.set([0x56, 0x50, 0x38, 0x4c], 12); // "VP8L"
  view.setUint32(16, 5, true);
  buf[20] = 0x2f;
  const bits = (((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14)) >>> 0;
  view.setUint32(21, bits, true);
  return buf;
}

function makeWebpVp8xHeader(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(30);
  buf.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  const view = new DataView(buf.buffer);
  view.setUint32(4, 22, true);
  buf.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  buf.set([0x56, 0x50, 0x38, 0x58], 12); // "VP8X"
  view.setUint32(16, 10, true);
  buf[20] = 0x20;
  const wMinus1 = width - 1;
  const hMinus1 = height - 1;
  buf[24] = wMinus1 & 0xff;
  buf[25] = (wMinus1 >> 8) & 0xff;
  buf[26] = (wMinus1 >> 16) & 0xff;
  buf[27] = hMinus1 & 0xff;
  buf[28] = (hMinus1 >> 8) & 0xff;
  buf[29] = (hMinus1 >> 16) & 0xff;
  return buf;
}

describe('Tier 1 pure image header parsers', () => {
  it('parses PNG IHDR dimensions accurately', () => {
    const png = makePngHeader(1600, 1200);
    expect(parsePngDimensions(png)).toEqual({ width: 1600, height: 1200 });
    expect(parseImageDimensions(png)).toEqual({
      format: 'png',
      width: 1600,
      height: 1200,
    });
  });

  it('parses JPEG baseline (SOF0) and progressive (SOF2) dimensions accurately', () => {
    const jpgBaseline = makeJpegHeader(1024, 768, 0xc0);
    expect(parseJpegDimensions(jpgBaseline)).toEqual({ width: 1024, height: 768 });
    expect(parseImageDimensions(jpgBaseline)).toEqual({
      format: 'jpeg',
      width: 1024,
      height: 768,
    });

    const jpgProgressive = makeJpegHeader(1400, 900, 0xc2);
    expect(parseJpegDimensions(jpgProgressive)).toEqual({ width: 1400, height: 900 });
  });

  it('parses WebP VP8, VP8L, and VP8X dimensions accurately', () => {
    expect(parseImageDimensions(makeWebpVp8Header(1600, 1200))).toEqual({
      format: 'webp',
      width: 1600,
      height: 1200,
    });
    expect(parseImageDimensions(makeWebpVp8lHeader(801, 603))).toEqual({
      format: 'webp',
      width: 801,
      height: 603,
    });
    expect(parseImageDimensions(makeWebpVp8xHeader(1200, 900))).toEqual({
      format: 'webp',
      width: 1200,
      height: 900,
    });
  });

  it('fails closed without throwing on corrupted, truncated, or zero-dimension buffers', () => {
    const badBuffers: Uint8Array[] = [
      new Uint8Array(0),
      new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      new Uint8Array([0x52, 0x49, 0x46, 0x46, 0xff, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]),
      new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x02]),
      new Uint8Array([0xff, 0xd8, 0x00, 0x00]),
      makePngHeader(0, 500),
      makePngHeader(800, 600).slice(0, 24),
      makePngHeader(800, 600).slice(0, 28),
      makeJpegHeader(500, 0, 0xc0),
      makeWebpVp8Header(100, 100).slice(0, 22),
      makeWebpVp8lHeader(500, 500).slice(0, 18),
      new TextEncoder().encode('not-an-image'),
    ];

    for (const buf of badBuffers) {
      expect(parseImageDimensions(buf)).toBeNull();
      expect(parseWebpDimensions(buf)).toBeNull();
      expect(parsePngDimensions(buf)).toBeNull();
      expect(parseJpegDimensions(buf)).toBeNull();
    }

    // Invalid PNG IHDR length != 13 fails closed
    const badIhdrPng = makePngHeader(800, 600);
    new DataView(badIhdrPng.buffer).setUint32(8, 12, false);
    expect(parsePngDimensions(badIhdrPng)).toBeNull();

    // Corrupt VP8 start code
    const badVp8 = makeWebpVp8Header(600, 500);
    badVp8[23] = 0x00;
    expect(parseWebpDimensions(badVp8)).toBeNull();

    // Corrupt VP8L signature byte
    const badVp8l = makeWebpVp8lHeader(600, 500);
    badVp8l[20] = 0x00;
    expect(parseWebpDimensions(badVp8l)).toBeNull();
  });
});

describe('Tier 1 spoiler & safe slide path guards', () => {
  it('detects diagnosis spoilers case-insensitively without false positives on unrelated terms', () => {
    expect(
      hasDiagnosisSpoiler(
        '46-year-old woman with biopsy showing Sclerosing Adenosis and calcifications.',
        'Sclerosing adenosis',
      ),
    ).toBe(true);
    expect(
      hasDiagnosisSpoiler(
        'Incidental   lobular   carcinoma   in   situ on core biopsy.',
        'Lobular carcinoma in situ',
      ),
    ).toBe(true);
    expect(
      hasDiagnosisSpoiler(
        'Screen-detected architectural distortion in upper outer quadrant.',
        'Sclerosing adenosis',
      ),
    ).toBe(false);

    // Short diagnosis acronym boundary safety
    expect(hasDiagnosisSpoiler('Biopsy with florid LCIS involvement.', 'LCIS')).toBe(true);
    expect(hasDiagnosisSpoiler('Other finding with nuclear atypia.', 'ER')).toBe(false);

    // Hyphenated, punctuated, curly-apostrophe, and parenthetical diagnosis spoiler variants
    expect(
      hasDiagnosisSpoiler('45yo with sclerosing-adenosis on core.', 'Sclerosing adenosis'),
    ).toBe(true);
    expect(
      hasDiagnosisSpoiler('45yo with sclerosing, adenosis on core.', 'Sclerosing adenosis'),
    ).toBe(true);
    expect(
      hasDiagnosisSpoiler('45yo with Paget’s disease of nipple.', "Paget's disease"),
    ).toBe(true);
    expect(
      hasDiagnosisSpoiler('45yo with ductal carcinoma in situ.', 'Ductal carcinoma in-situ'),
    ).toBe(true);
    expect(
      hasDiagnosisSpoiler(
        '45yo with invasive lobular carcinoma.',
        'Invasive lobular carcinoma (ILC)',
      ),
    ).toBe(true);
    expect(
      hasDiagnosisSpoiler('45yo with mucinous adenocarcinoma.', 'Carcinoma'),
    ).toBe(false);
  });

  it('resolves valid /slides/... paths while rejecting path traversal and non-slide assets', () => {
    const ok1 = resolveSafeLocalSlidePath('/srv/public', '/slides/mimics-01-low.webp');
    expect(ok1.ok).toBe(true);
    if (ok1.ok) {
      expect(ok1.filePath).toBe('/srv/public/slides/mimics-01-low.webp');
    }

    const ok2 = resolveSafeLocalSlidePath('/srv/public', './slides/sub/case.webp?v=1');
    expect(ok2.ok).toBe(true);

    const badPaths = [
      '',
      '/icons/icon-192.png',
      '/packs/mimics.json',
      '/slides/../../etc/passwd',
      '/slides/%2e%2e/secret.webp',
      '/slides/%2fetc/passwd',
      '/slides/%5cfoo.webp',
      '/slides/..\\foo.webp',
      '/slides/\0evil.webp',
      '//evil.com/slides/a.webp',
      '/slides/%ZZ.webp',
      '/slides/',
    ];

    for (const bad of badPaths) {
      const res = resolveSafeLocalSlidePath('/srv/public', bad);
      expect(res.ok).toBe(false);
    }
  });
});
