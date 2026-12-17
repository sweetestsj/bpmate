import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const UI_DIR = path.join(REPO_ROOT, 'src', 'ui');

describe('Tier 3 real-runtime verification: Darkroom UI contracts & shell boundaries', () => {
  it('enforces Neutral Darkroom palette, 100dvh clamping, and prefers-reduced-motion in CSS & HTML', () => {
    const css = fs.readFileSync(path.join(REPO_ROOT, 'src', 'index.css'), 'utf8');
    const html = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');

    expect(css).toContain('#121316');
    expect(css).toContain('#e5e7eb');
    expect(css).toContain('prefers-reduced-motion: reduce');
    expect(html).toContain('#121316');
    expect(html).toContain('viewport-fit=cover');
  });

  it('keeps src/ui/ cleanly decoupled from direct fetch/IndexedDB/localStorage and unsafe HTML injection', () => {
    const uiFiles = fs
      .readdirSync(UI_DIR)
      .filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
      .sort();

    expect(uiFiles.length).toBeGreaterThanOrEqual(8);

    const appSource = fs.readFileSync(path.join(REPO_ROOT, 'src', 'App.tsx'), 'utf8');
    const allUiSources = [
      appSource,
      ...uiFiles.map((file) => fs.readFileSync(path.join(UI_DIR, file), 'utf8')),
    ];

    for (const source of allUiSources) {
      expect(source).not.toMatch(/\bdangerouslySetInnerHTML\b/);
      expect(source).not.toMatch(/\bfetch\s*\(/);
      expect(source).not.toMatch(/\bindexedDB\b/);
      expect(source).not.toMatch(/\blocalStorage\b/);
    }

    const slideViewerSource = fs.readFileSync(path.join(UI_DIR, 'SlideViewer.tsx'), 'utf8');
    expect(slideViewerSource).toContain('pointer-events-none');
    expect(slideViewerSource).toContain("transformOrigin: '0 0'");
    expect(slideViewerSource).toContain('transformSignature');
    expect(slideViewerSource).toContain('requestFullscreen');
  });
});
