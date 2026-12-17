import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CATEGORY_IDS,
  validateCategoryPack,
  type CategoryId,
} from '../src/core';

export type SupportedImageFormat = 'webp' | 'jpeg' | 'png';

export interface ImageDimensions {
  width: number;
  height: number;
}

export interface ParsedImageInfo extends ImageDimensions {
  format: SupportedImageFormat;
}

export interface SafeLocalSlideResolution {
  ok: true;
  filePath: string;
  relativePath: string;
}

export interface SafeLocalSlideFailure {
  ok: false;
  error: string;
}

export type LocalSlidePathResult = SafeLocalSlideResolution | SafeLocalSlideFailure;

export interface ValidatePacksOptions {
  publicDir?: string;
  packsDir?: string;
  minDim?: number;
  dimensionTolerance?: number;
  requireAll?: boolean;
}

export interface ValidatePacksReport {
  ok: boolean;
  packsDir: string;
  publicDir: string;
  packsChecked: number;
  casesChecked: number;
  slidesChecked: number;
  missingCategories: CategoryId[];
  errors: string[];
  warnings: string[];
}

export const DEFAULT_MIN_SLIDE_DIM = 500;
export const DEFAULT_DIMENSION_TOLERANCE = 2;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  if (start < 0 || len < 0 || start + len > bytes.length) {
    return '';
  }
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += String.fromCharCode(bytes[start + i]!);
  }
  return out;
}

function readUInt16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8);
}

function readUInt32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>>
    0
  );
}

function readUInt32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  );
}

export function parsePngDimensions(bytes: Uint8Array): ImageDimensions | null {
  try {
    if (!(bytes instanceof Uint8Array) || bytes.length < 29) {
      return null;
    }
    for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
      if (bytes[i] !== PNG_SIGNATURE[i]) {
        return null;
      }
    }
    const ihdrLength = readUInt32BE(bytes, 8);
    if (ihdrLength !== 13 || readAscii(bytes, 12, 4) !== 'IHDR') {
      return null;
    }
    if (bytes.length < 16 + ihdrLength) {
      return null;
    }
    const width = readUInt32BE(bytes, 16);
    const height = readUInt32BE(bytes, 20);
    if (width <= 0 || height <= 0) {
      return null;
    }
    return { width, height };
  } catch {
    return null;
  }
}

export function parseWebpDimensions(bytes: Uint8Array): ImageDimensions | null {
  try {
    if (!(bytes instanceof Uint8Array) || bytes.length < 20) {
      return null;
    }
    if (readAscii(bytes, 0, 4) !== 'RIFF' || readAscii(bytes, 8, 4) !== 'WEBP') {
      return null;
    }
    const riffSize = readUInt32LE(bytes, 4);
    if (riffSize < 4 || riffSize + 8 > bytes.length) {
      return null;
    }

    const chunkFourCc = readAscii(bytes, 12, 4);
    const chunkSize = readUInt32LE(bytes, 16);

    if (chunkFourCc === 'VP8 ') {
      if (bytes.length < 30 || chunkSize < 10 || 20 + chunkSize > bytes.length) {
        return null;
      }
      // Bit 0 of frame tag is 0 for keyframe; bytes 23..25 hold VP8 start code 0x9D 0x01 0x2A.
      if (
        (bytes[20]! & 0x01) !== 0 ||
        bytes[23] !== 0x9d ||
        bytes[24] !== 0x01 ||
        bytes[25] !== 0x2a
      ) {
        return null;
      }
      const width = readUInt16LE(bytes, 26) & 0x3fff;
      const height = readUInt16LE(bytes, 28) & 0x3fff;
      if (width <= 0 || height <= 0) {
        return null;
      }
      return { width, height };
    }

    if (chunkFourCc === 'VP8L') {
      if (bytes.length < 25 || chunkSize < 5 || 20 + chunkSize > bytes.length) {
        return null;
      }
      if (bytes[20] !== 0x2f) {
        return null;
      }
      const bits = readUInt32LE(bytes, 21);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >>> 14) & 0x3fff) + 1;
      if (width <= 0 || height <= 0) {
        return null;
      }
      return { width, height };
    }

    if (chunkFourCc === 'VP8X') {
      if (bytes.length < 30 || chunkSize < 10 || 20 + chunkSize > bytes.length) {
        return null;
      }
      const width = (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)) + 1;
      const height = (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)) + 1;
      if (width <= 0 || height <= 0) {
        return null;
      }
      return { width, height };
    }

    return null;
  } catch {
    return null;
  }
}

export function parseJpegDimensions(bytes: Uint8Array): ImageDimensions | null {
  try {
    if (!(bytes instanceof Uint8Array) || bytes.length < 4) {
      return null;
    }
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) {
      return null;
    }

    let offset = 2;
    while (offset < bytes.length) {
      if (bytes[offset] !== 0xff) {
        return null;
      }
      while (offset < bytes.length && bytes[offset] === 0xff) {
        offset += 1;
      }
      if (offset >= bytes.length) {
        return null;
      }
      const marker = bytes[offset]!;
      offset += 1;

      if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue;
      }
      if (marker === 0xd9 || marker === 0xda) {
        break;
      }

      if (offset + 2 > bytes.length) {
        return null;
      }
      const segmentLength = (bytes[offset]! << 8) | bytes[offset + 1]!;
      if (segmentLength < 2 || offset + segmentLength > bytes.length) {
        return null;
      }

      const isSofMarker =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);

      if (isSofMarker) {
        if (segmentLength < 7) {
          return null;
        }
        const height = (bytes[offset + 3]! << 8) | bytes[offset + 4]!;
        const width = (bytes[offset + 5]! << 8) | bytes[offset + 6]!;
        if (width <= 0 || height <= 0) {
          return null;
        }
        return { width, height };
      }

      offset += segmentLength;
    }

    return null;
  } catch {
    return null;
  }
}

export function parseImageDimensions(bytes: Uint8Array): ParsedImageInfo | null {
  const webp = parseWebpDimensions(bytes);
  if (webp) {
    return { format: 'webp', ...webp };
  }
  const png = parsePngDimensions(bytes);
  if (png) {
    return { format: 'png', ...png };
  }
  const jpeg = parseJpegDimensions(bytes);
  if (jpeg) {
    return { format: 'jpeg', ...jpeg };
  }
  return null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeSpoilerText(value: string): string {
  return value
    .replace(/['’‘`]/g, "'")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function matchesNormalizedPhrase(normStem: string, normPhrase: string): boolean {
  if (!normStem || !normPhrase) {
    return false;
  }
  const escaped = escapeRegExp(normPhrase);
  const prefix = /^[a-z0-9]/.test(normPhrase) ? '(?<![a-z0-9])' : '';
  if (normPhrase.length <= 5) {
    const suffix = /[a-z0-9]$/.test(normPhrase) ? '(?![a-z0-9])' : '';
    return new RegExp(`${prefix}${escaped}${suffix}`, 'i').test(normStem);
  }
  return new RegExp(`${prefix}${escaped}`, 'i').test(normStem);
}

export function hasDiagnosisSpoiler(clinicalStem: string, diagnosis: string): boolean {
  if (typeof clinicalStem !== 'string' || typeof diagnosis !== 'string') {
    return false;
  }
  const normStem = normalizeSpoilerText(clinicalStem);
  if (!normStem) {
    return false;
  }

  const baseDiagnosis = diagnosis.replace(/\s*\([^)]*\)\s*$/g, '').trim();
  const rawCandidates = baseDiagnosis && baseDiagnosis !== diagnosis.trim()
    ? [diagnosis, baseDiagnosis]
    : [diagnosis];

  for (const candidate of rawCandidates) {
    const normDiag = normalizeSpoilerText(candidate);
    if (normDiag && matchesNormalizedPhrase(normStem, normDiag)) {
      return true;
    }
    // Also catch missing-apostrophe variants (e.g. "Paget's" vs "Pagets")
    const noAposStem = normalizeSpoilerText(clinicalStem.replace(/['’‘`]/g, ''));
    const noAposDiag = normalizeSpoilerText(candidate.replace(/['’‘`]/g, ''));
    if (noAposDiag && matchesNormalizedPhrase(noAposStem, noAposDiag)) {
      return true;
    }
  }

  return false;
}

export function resolveSafeLocalSlidePath(
  publicDir: string,
  slideUrl: string,
): LocalSlidePathResult {
  if (typeof slideUrl !== 'string' || slideUrl.trim().length === 0) {
    return { ok: false, error: 'Slide URL must be a non-empty string' };
  }

  const trimmed = slideUrl.trim();
  if (trimmed.includes('\0') || trimmed.includes('\\')) {
    return { ok: false, error: `Unsafe characters in slide URL "${slideUrl}"` };
  }

  const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? '';
  let decoded: string;
  try {
    decoded = decodeURIComponent(withoutQuery);
  } catch {
    return { ok: false, error: `Malformed percent-encoding in slide URL "${slideUrl}"` };
  }

  if (decoded.includes('\0') || decoded.includes('\\') || decoded.includes('..')) {
    return { ok: false, error: `Path traversal rejected in slide URL "${slideUrl}"` };
  }

  const normalizedSlashes = decoded.startsWith('./')
    ? decoded.slice(2)
    : decoded.replace(/^\/+/, '');

  if (decoded.startsWith('//') || !normalizedSlashes.startsWith('slides/')) {
    return {
      ok: false,
      error: `Local slide asset "${slideUrl}" must live under /slides/`,
    };
  }

  const segments = normalizedSlashes.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return { ok: false, error: `Invalid path segment in slide URL "${slideUrl}"` };
  }

  const resolvedPublic = path.resolve(publicDir);
  const resolvedSlides = path.resolve(resolvedPublic, 'slides');
  const candidate = path.resolve(resolvedPublic, normalizedSlashes);

  if (!candidate.startsWith(`${resolvedSlides}${path.sep}`)) {
    return {
      ok: false,
      error: `Resolved slide path escapes public/slides: "${slideUrl}"`,
    };
  }

  return {
    ok: true,
    filePath: candidate,
    relativePath: normalizedSlashes,
  };
}

function getExpectedFormatFromPath(filePath: string): SupportedImageFormat | null {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.webp') return 'webp';
  if (ext === '.png') return 'png';
  if (ext === '.jpg' || ext === '.jpeg') return 'jpeg';
  return null;
}

export function validatePacksDirectory(
  options: ValidatePacksOptions = {},
): ValidatePacksReport {
  const publicDir = path.resolve(options.publicDir ?? path.resolve(process.cwd(), 'public'));
  const packsDir = path.resolve(options.packsDir ?? path.join(publicDir, 'packs'));
  const minDim =
    typeof options.minDim === 'number' && Number.isFinite(options.minDim) && options.minDim > 0
      ? options.minDim
      : DEFAULT_MIN_SLIDE_DIM;
  const tolerance =
    typeof options.dimensionTolerance === 'number' &&
    Number.isFinite(options.dimensionTolerance) &&
    options.dimensionTolerance >= 0
      ? options.dimensionTolerance
      : DEFAULT_DIMENSION_TOLERANCE;
  const requireAll = Boolean(options.requireAll);

  const errors: string[] = [];
  const warnings: string[] = [];
  const seenCategories = new Set<CategoryId>();
  const globalCaseIds = new Set<string>();
  let packsChecked = 0;
  let casesChecked = 0;
  let slidesChecked = 0;

  let packFiles: string[] = [];
  if (fs.existsSync(packsDir)) {
    const stat = fs.statSync(packsDir);
    if (!stat.isDirectory()) {
      errors.push(`Packs path is not a directory: ${packsDir}`);
    } else {
      packFiles = fs
        .readdirSync(packsDir)
        .filter((name) => name.toLowerCase().endsWith('.json'))
        .sort();
    }
  }

  let resolvedPublicRealRoot: string | null = null;
  if (fs.existsSync(publicDir)) {
    try {
      resolvedPublicRealRoot = fs.realpathSync(publicDir);
    } catch {
      resolvedPublicRealRoot = null;
    }
  }

  let resolvedSlidesRealRoot: string | null = null;
  let slidesRootEscapesPublic = false;
  const slidesRoot = path.resolve(publicDir, 'slides');
  if (fs.existsSync(slidesRoot)) {
    try {
      resolvedSlidesRealRoot = fs.realpathSync(slidesRoot);
      if (
        resolvedPublicRealRoot !== null &&
        !resolvedSlidesRealRoot.startsWith(`${resolvedPublicRealRoot}${path.sep}`)
      ) {
        slidesRootEscapesPublic = true;
        errors.push(
          `slides directory "${slidesRoot}" resolves outside public directory "${resolvedPublicRealRoot}"`,
        );
      }
    } catch {
      resolvedSlidesRealRoot = null;
    }
  }

  for (const filename of packFiles) {
    const filePath = path.join(packsDir, filename);
    packsChecked += 1;

    let rawText: string;
    try {
      rawText = fs.readFileSync(filePath, 'utf8');
    } catch (err) {
      errors.push(`${filename}: failed to read file (${err instanceof Error ? err.message : 'IO error'})`);
      continue;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch (err) {
      errors.push(`${filename}: invalid JSON (${err instanceof Error ? err.message : 'parse error'})`);
      continue;
    }

    const validated = validateCategoryPack(parsedJson);
    if (!validated.ok) {
      for (const schemaErr of validated.errors) {
        errors.push(`${filename}: ${schemaErr}`);
      }
      continue;
    }

    const pack = validated.value;
    const expectedFilename = `${pack.category}.json`;
    if (filename !== expectedFilename) {
      errors.push(
        `${filename}: pack filename must match pack.category ("${expectedFilename}")`,
      );
    }
    if (seenCategories.has(pack.category)) {
      errors.push(`${filename}: duplicate pack for category "${pack.category}"`);
    } else {
      seenCategories.add(pack.category);
    }

    for (const pathologyCase of pack.cases) {
      casesChecked += 1;

      if (globalCaseIds.has(pathologyCase.id)) {
        errors.push(
          `${filename} [${pathologyCase.id}]: duplicate case ID across packs`,
        );
      } else {
        globalCaseIds.add(pathologyCase.id);
      }

      if (hasDiagnosisSpoiler(pathologyCase.clinicalStem, pathologyCase.diagnosis)) {
        errors.push(
          `${filename} [${pathologyCase.id}]: clinicalStem leaks exact diagnosis "${pathologyCase.diagnosis}"`,
        );
      }

      const allSlides: Array<{
        kind: 'he' | 'ihc';
        index: number;
        url: string;
        width: number;
        height: number;
      }> = [
        ...pathologyCase.heSlides.map((s, index) => ({
          kind: 'he' as const,
          index,
          url: s.url,
          width: s.width,
          height: s.height,
        })),
        ...pathologyCase.ihcSlides.map((s, index) => ({
          kind: 'ihc' as const,
          index,
          url: s.url,
          width: s.width,
          height: s.height,
        })),
      ];

      for (const slide of allSlides) {
        slidesChecked += 1;
        const slideTag = `${filename} [${pathologyCase.id}] ${slide.kind}Slides[${slide.index}]`;

        if (Math.min(slide.width, slide.height) < minDim) {
          errors.push(
            `${slideTag}: metadata dimensions ${slide.width}x${slide.height} below minimum ${minDim}px short side`,
          );
        }

        if (/^https?:\/\//i.test(slide.url)) {
          warnings.push(`${slideTag}: remote slide URL "${slide.url}" cannot be locally binary-verified`);
          continue;
        }

        const resolved = resolveSafeLocalSlidePath(publicDir, slide.url);
        if (!resolved.ok) {
          errors.push(`${slideTag}: ${resolved.error}`);
          continue;
        }

        let stat: fs.Stats;
        try {
          stat = fs.statSync(resolved.filePath);
        } catch {
          errors.push(`${slideTag}: missing local slide asset "${slide.url}" (expected ${resolved.filePath})`);
          continue;
        }

        if (!stat.isFile()) {
          errors.push(`${slideTag}: local slide path is not a regular file "${slide.url}"`);
          continue;
        }

        if (slidesRootEscapesPublic) {
          errors.push(`${slideTag}: symlinked public/slides directory escapes public root for "${slide.url}"`);
          continue;
        }

        if (resolvedSlidesRealRoot !== null) {
          try {
            const realAssetPath = fs.realpathSync(resolved.filePath);
            if (
              !realAssetPath.startsWith(`${resolvedSlidesRealRoot}${path.sep}`) ||
              (resolvedPublicRealRoot !== null &&
                !realAssetPath.startsWith(`${resolvedPublicRealRoot}${path.sep}`))
            ) {
              errors.push(`${slideTag}: symlink escapes public/slides directory "${slide.url}"`);
              continue;
            }
          } catch {
            errors.push(`${slideTag}: unable to resolve realpath for "${slide.url}"`);
            continue;
          }
        }

        let bytes: Buffer;
        try {
          bytes = fs.readFileSync(resolved.filePath);
        } catch {
          errors.push(`${slideTag}: failed reading slide file "${slide.url}"`);
          continue;
        }

        const imageInfo = parseImageDimensions(bytes);
        if (!imageInfo) {
          errors.push(`${slideTag}: corrupted or unsupported image file "${slide.url}"`);
          continue;
        }

        const expectedFmt = getExpectedFormatFromPath(resolved.filePath);
        if (expectedFmt && imageInfo.format !== expectedFmt) {
          errors.push(
            `${slideTag}: image format "${imageInfo.format}" does not match file extension "${path.extname(resolved.filePath)}"`,
          );
        }

        if (Math.min(imageInfo.width, imageInfo.height) < minDim) {
          errors.push(
            `${slideTag}: actual image dimensions ${imageInfo.width}x${imageInfo.height} below minimum ${minDim}px short side`,
          );
        }

        if (
          Math.abs(imageInfo.width - slide.width) > tolerance ||
          Math.abs(imageInfo.height - slide.height) > tolerance
        ) {
          errors.push(
            `${slideTag}: dimension mismatch metadata ${slide.width}x${slide.height} vs actual ${imageInfo.width}x${imageInfo.height} (tolerance ±${tolerance}px)`,
          );
        }
      }
    }
  }

  const missingCategories = CATEGORY_IDS.filter((cat) => !seenCategories.has(cat));
  if (requireAll && missingCategories.length > 0) {
    errors.push(
      `Missing required category pack(s): ${missingCategories.map((c) => `${c}.json`).join(', ')}`,
    );
  }

  return {
    ok: errors.length === 0,
    packsDir,
    publicDir,
    packsChecked,
    casesChecked,
    slidesChecked,
    missingCategories,
    errors,
    warnings,
  };
}

function parseCliArgs(argv: string[]): ValidatePacksOptions & { json: boolean } {
  const opts: ValidatePacksOptions & { json: boolean } = { json: false };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--require-all') {
      opts.requireAll = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--public-dir' && argv[i + 1]) {
      opts.publicDir = argv[++i];
    } else if (arg === '--packs-dir' && argv[i + 1]) {
      opts.packsDir = argv[++i];
    } else if (arg === '--min-dim' && argv[i + 1]) {
      const parsed = Number(argv[++i]);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`Invalid --min-dim value`);
      }
      opts.minDim = parsed;
    } else if (arg === '--tolerance' && argv[i + 1]) {
      const parsed = Number(argv[++i]);
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw new Error(`Invalid --tolerance value`);
      }
      opts.dimensionTolerance = parsed;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: tsx scripts/validate-packs.ts [--public-dir dir] [--packs-dir dir] [--min-dim 500] [--tolerance 2] [--require-all] [--json]',
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }

  return opts;
}

export function runCli(argv: string[] = process.argv.slice(2)): number {
  let cliOpts: ValidatePacksOptions & { json: boolean };
  try {
    cliOpts = parseCliArgs(argv);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }

  const report = validatePacksDirectory(cliOpts);

  if (cliOpts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `[validate-packs] Checked ${report.packsChecked} pack(s), ${report.casesChecked} case(s), ${report.slidesChecked} slide(s).`,
    );
    if (report.packsChecked === 0 && !cliOpts.requireAll) {
      console.log(
        '[validate-packs] No pack JSON files present yet (pass --require-all to enforce all 6 category packs).',
      );
    }
    for (const warning of report.warnings) {
      console.warn(`[validate-packs] WARN: ${warning}`);
    }
    for (const error of report.errors) {
      console.error(`[validate-packs] FAIL: ${error}`);
    }
    if (report.ok) {
      console.log('[validate-packs] PASS');
    }
  }

  return report.ok ? 0 : 1;
}

function isMainExecution(): boolean {
  try {
    const entry = process.argv[1];
    if (!entry) return false;
    return fs.realpathSync(path.resolve(entry)) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainExecution()) {
  process.exitCode = runCli();
}
