// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import { IDBFactory } from 'fake-indexeddb';
import { Profiler } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/App';
import {
  parseProgressBackup,
  type CategoryId,
  type CategoryPack,
} from '../../src/core';
import {
  PACK_CACHE_NAME,
  createPackLoader,
  createProgressStore,
  type BroadcastChannelLike,
  type BroadcastMessageEventLike,
  type CacheLike,
  type CacheStorageLike,
  type FetchLike,
  type FetchResponseLike,
} from '../../src/storage';

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createInProcessBroadcastHub() {
  const channelsByName = new Map<string, Set<InProcessChannel>>();

  class InProcessChannel implements BroadcastChannelLike {
    readonly name: string;
    onmessage: ((event: BroadcastMessageEventLike) => void) | null = null;
    private readonly listeners = new Set<(event: BroadcastMessageEventLike) => void>();
    closed = false;

    constructor(name: string) {
      this.name = name;
      let group = channelsByName.get(name);
      if (!group) {
        group = new Set();
        channelsByName.set(name, group);
      }
      group.add(this);
    }

    addEventListener(
      type: 'message',
      listener: (event: BroadcastMessageEventLike) => void,
    ): void {
      if (type === 'message') {
        this.listeners.add(listener);
      }
    }

    removeEventListener(
      type: 'message',
      listener: (event: BroadcastMessageEventLike) => void,
    ): void {
      if (type === 'message') {
        this.listeners.delete(listener);
      }
    }

    postMessage(message: unknown): void {
      if (this.closed) return;
      const group = channelsByName.get(this.name);
      if (!group) return;
      const cloned = structuredClone(message);
      for (const peer of [...group]) {
        if (peer.closed) continue;
        const event: BroadcastMessageEventLike = { data: cloned };
        peer.onmessage?.(event);
        for (const listener of [...peer.listeners]) {
          listener(event);
        }
      }
    }

    close(): void {
      this.closed = true;
      channelsByName.get(this.name)?.delete(this);
      this.listeners.clear();
      this.onmessage = null;
    }
  }

  return {
    createChannel: (name: string): BroadcastChannelLike => new InProcessChannel(name),
  };
}

function createInMemoryCacheStorage(): CacheStorageLike {
  const stores = new Map<string, Map<string, Response>>();
  return {
    async open(cacheName: string): Promise<CacheLike> {
      let entries = stores.get(cacheName);
      if (!entries) {
        entries = new Map<string, Response>();
        stores.set(cacheName, entries);
      }
      return {
        async match(request: string): Promise<FetchResponseLike | undefined> {
          const hit = entries.get(request);
          return hit ? hit.clone() : undefined;
        },
        async put(request: string, response: Response): Promise<void> {
          entries.set(request, response.clone());
        },
      };
    },
  };
}

function makeRichPack(category: CategoryId): CategoryPack {
  const prefix = category === 'papillary' ? 'pap' : category;
  return {
    schemaVersion: 1,
    category,
    title: `Pack ${category}`,
    updatedAt: '2026-12-17T00:00:00Z',
    cases: [
      {
        id: `${prefix}-01`,
        category,
        difficulty: 'core',
        order: 1,
        clinicalStem: `62-year-old woman with bloody nipple discharge and subareolar mass (${prefix}-01).`,
        heSlides: [
          {
            power: 'high',
            magnificationLabel: '40×',
            url: `/slides/${prefix}-01-high.webp`,
            width: 1600,
            height: 1200,
            attribution: 'Open Breast Atlas Contributor',
            license: 'CC-BY 4.0',
            sourceUrl: 'https://commons.wikimedia.org/wiki/File:Case01_High.jpg',
          },
          {
            power: 'low',
            url: `/slides/${prefix}-01-low.webp`,
            width: 1600,
            height: 1200,
            attribution: 'Open Breast Atlas Contributor',
            license: 'CC0',
            sourceUrl: 'https://commons.wikimedia.org/wiki/File:Case01_Low.jpg',
          },
          {
            power: 'medium',
            url: `/slides/${prefix}-01-med.webp`,
            width: 1600,
            height: 1200,
            attribution: 'Open Breast Atlas Contributor',
            license: 'CC-BY-SA 4.0',
            sourceUrl: 'https://commons.wikimedia.org/wiki/File:Case01_Med.jpg',
          },
        ],
        ihcSlides: [
          {
            stain: 'p63',
            url: `/slides/${prefix}-01-p63.webp`,
            width: 1200,
            height: 900,
            interpretation: 'Continuous nuclear myoepithelial rim along fibrovascular cores.',
            attribution: 'Open Breast Atlas IHC',
            license: 'CC-BY 4.0',
            sourceUrl: 'https://commons.wikimedia.org/wiki/File:Case01_p63.jpg',
          },
          {
            stain: 'SMMHC',
            url: `/slides/${prefix}-01-smmhc.webp`,
            width: 1200,
            height: 900,
            interpretation: 'Strong cytoplasmic myoepithelial staining around dilated duct.',
            attribution: 'Open Breast Atlas IHC',
            license: 'CC0',
            sourceUrl: 'https://commons.wikimedia.org/wiki/File:Case01_SMMHC.jpg',
          },
        ],
        clues: {
          architecture: 'Arborizing fibrovascular cores within a dilated large duct.',
          cytology: 'Dual epithelial-myoepithelial layer without nuclear pleomorphism.',
        },
        diagnosis: `Intraductal papilloma (${prefix}-01)`,
        differentials: [
          {
            entity: 'Encapsulated papillary carcinoma',
            distinguishingFeatures: 'Lacks myoepithelial cells along fibrovascular fronds and periphery.',
          },
        ],
        criteria: ['Intact myoepithelial rim on p63/SMMHC', 'Bland dual-cell lining'],
        signOutPearl: 'Always evaluate periphery and core myoepithelium before excluding EPC.',
        references: [
          {
            citation: 'WHO Classification of Breast Tumours, 5th Ed.',
            url: 'https://tumourclassification.iarc.who.int/',
          },
        ],
      },
      {
        id: `${prefix}-02`,
        category,
        difficulty: 'consult',
        order: 2,
        clinicalStem: `55-year-old woman with circumscribed retroareolar cystic nodule (${prefix}-02).`,
        heSlides: [
          {
            power: 'low',
            url: `/slides/${prefix}-02-low.webp`,
            width: 1400,
            height: 1000,
            attribution: 'Pathology Open Archive',
            license: 'Public Domain',
            sourceUrl: 'https://commons.wikimedia.org/wiki/File:Case02_Low.jpg',
          },
        ],
        ihcSlides: [
          {
            stain: 'CK5/6',
            url: `/slides/${prefix}-02-ck56.webp`,
            width: 1200,
            height: 900,
            interpretation: 'Complete absence of mosaic CK5/6 expression across fronds.',
            attribution: 'Pathology Open Archive',
            license: 'CC-BY 4.0',
            sourceUrl: 'https://commons.wikimedia.org/wiki/File:Case02_CK56.jpg',
          },
        ],
        clues: {
          architecture: 'Thick fibrous capsule surrounding delicate branching papillae.',
          cytology: 'Monomorphic atypical epithelial proliferation lacking myoepithelium.',
        },
        diagnosis: `Encapsulated papillary carcinoma (${prefix}-02)`,
        differentials: [
          {
            entity: 'Benign intraductal papilloma',
            distinguishingFeatures: 'Retains continuous myoepithelium and mosaic CK5/6.',
          },
        ],
        criteria: ['Absent myoepithelial cells inside and at capsule periphery'],
        signOutPearl: 'Stage encapsulated papillary carcinoma without invasion as pTis.',
        references: [{ citation: 'WHO 5th Ed. Encapsulated Papillary Carcinoma' }],
      },
    ],
  };
}

function createPackFetch(packs: Partial<Record<CategoryId, CategoryPack>>): FetchLike {
  return async (url) => {
    for (const [category, pack] of Object.entries(packs) as Array<
      [CategoryId, CategoryPack | undefined]
    >) {
      if (pack && url === `/packs/${category}.json`) {
        return new Response(JSON.stringify(pack), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }
    if (url.startsWith('/slides/')) {
      return new Response('fake-webp-bytes', { status: 200 });
    }
    return new Response('Not Found', { status: 404 });
  };
}

describe('Tier 2 integration: Neutral Darkroom UI & End-to-End Wiring', () => {
  afterEach(() => {
    cleanup();
  });

  it('prevents startup flash by holding persisted difficulty and category behind store.isHydrated()', async () => {
    const idb = new IDBFactory();

    // Seed persisted user settings ('consult' + 'papillary') in IndexedDB before app boots
    const seedStore = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: null,
    });
    await seedStore.hydrate();
    await seedStore.updateSettings({
      difficultyFilter: 'consult',
      activeCategory: 'papillary',
    });
    seedStore.dispose();

    // Wrap IDBFactory.open so hydration stays paused until deferred opens
    const gate = createDeferred<void>();
    const gatedIdb = {
      open(name: string, version?: number) {
        const realReq = idb.open(name, version);
        const proxy: Record<string, unknown> = {
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
          onblocked: null,
        };
        realReq.onupgradeneeded = (ev) => {
          (proxy.onupgradeneeded as ((e: Event) => void) | null)?.(ev);
        };
        realReq.onsuccess = (ev) => {
          proxy.result = realReq.result;
          void gate.promise.then(() => {
            (proxy.onsuccess as ((e: Event) => void) | null)?.(ev);
          });
        };
        realReq.onerror = (ev) => {
          proxy.error = realReq.error;
          void gate.promise.then(() => {
            (proxy.onerror as ((e: Event) => void) | null)?.(ev);
          });
        };
        return proxy as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;

    const appStore = createProgressStore({
      indexedDB: gatedIdb,
      createBroadcastChannel: null,
    });
    const loader = createPackLoader({
      fetch: createPackFetch({
        papillary: makeRichPack('papillary'),
        mimics: makeRichPack('mimics'),
      }),
      caches: createInMemoryCacheStorage(),
      baseUrl: '/',
    });

    render(<App progressStore={appStore} packLoader={loader} baseUrl="/" />);

    // While hydrate() is pending, neutral darkroom skeleton is shown and defaults NEVER flash
    expect(screen.getByTestId('darkroom-startup-skeleton')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'All' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Mimics/i)).not.toBeInTheDocument();

    // Resolve IDB hydration
    gate.resolve();

    await waitFor(() => {
      expect(screen.queryByTestId('darkroom-startup-skeleton')).not.toBeInTheDocument();
    });

    // Persisted difficulty & category appear immediately on first hydrated paint (never 'All' or 'Mimics')
    expect(screen.getByRole('button', { name: 'Consult & Rare' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(screen.getByTestId('header-category-counter')).toHaveTextContent(/Papillary/);

    await waitFor(() => {
      expect(screen.getByTestId('header-category-counter')).toHaveTextContent(
        'Papillary · 01/01',
      );
    });
    expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent('pap-02');

    appStore.dispose();
    loader.dispose();
  });

  it('enforces strict hidden-IHC and hidden-diagnosis DOM invariants across Steps 0..4', async () => {
    const idb = new IDBFactory();
    const store = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: null,
    });
    await store.hydrate();
    await store.updateSettings({ activeCategory: 'papillary', difficultyFilter: 'all' });

    const loader = createPackLoader({
      fetch: createPackFetch({ papillary: makeRichPack('papillary') }),
      caches: createInMemoryCacheStorage(),
      baseUrl: '/',
    });

    const { container } = render(
      <App progressStore={store} packLoader={loader} baseUrl="/" />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent('pap-01');
    });

    // Step 0 (Slide Only): clues, IHC stains/URLs/interpretations, and diagnosis MUST be absent
    expect(screen.getByTestId('ladder-step-badge')).toHaveTextContent('Step 0/4');
    expect(container.innerHTML).not.toContain('p63');
    expect(container.innerHTML).not.toContain('SMMHC');
    expect(container.innerHTML).not.toContain('/slides/pap-01-p63.webp');
    expect(container.innerHTML).not.toContain('/slides/pap-01-smmhc.webp');
    expect(container.innerHTML).not.toContain('Continuous nuclear myoepithelial rim');
    expect(container.innerHTML).not.toContain('Intraductal papilloma');
    expect(container.innerHTML).not.toContain('Encapsulated papillary carcinoma');
    expect(container.innerHTML).not.toContain('Arborizing fibrovascular cores');

    // Step 1 (Architectural Clue): architecture visible, IHC & diagnosis still completely absent
    fireEvent.click(screen.getByRole('button', { name: /Architectural Clue/i }));
    expect(screen.getByTestId('ladder-step-badge')).toHaveTextContent('Step 1/4');
    expect(screen.getByTestId('ladder-architecture-clue')).toHaveTextContent(
      'Arborizing fibrovascular cores',
    );
    expect(container.innerHTML).not.toContain('p63');
    expect(container.innerHTML).not.toContain('/slides/pap-01-p63.webp');
    expect(container.innerHTML).not.toContain('Intraductal papilloma');

    // Step 2 (Cytologic Clue): cytology visible, IHC & diagnosis still completely absent
    fireEvent.click(screen.getByRole('button', { name: /Cytologic Clue/i }));
    expect(screen.getByTestId('ladder-step-badge')).toHaveTextContent('Step 2/4');
    expect(screen.getByTestId('ladder-cytology-clue')).toHaveTextContent(
      'Dual epithelial-myoepithelial layer',
    );
    expect(container.innerHTML).not.toContain('p63');
    expect(container.innerHTML).not.toContain('SMMHC');
    expect(container.innerHTML).not.toContain('/slides/pap-01-p63.webp');
    expect(container.innerHTML).not.toContain('Intraductal papilloma');

    // Step 3 (Order IHC): stain tabs & first IHC slide image URL appear; diagnosis still absent
    fireEvent.click(screen.getByRole('button', { name: /Order IHC/i }));
    expect(screen.getByTestId('ladder-step-badge')).toHaveTextContent('Step 3/4');
    expect(screen.getByRole('tab', { name: 'p63' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'SMMHC' })).toBeInTheDocument();

    const ihcImg = screen.getByRole('img') as HTMLImageElement;
    expect(ihcImg.getAttribute('src')).toBe('/slides/pap-01-p63.webp');
    expect(screen.getByTestId('active-slide-badge')).toHaveTextContent('IHC · p63');

    // Switch IHC stain tab to SMMHC
    fireEvent.click(screen.getByRole('tab', { name: 'SMMHC' }));
    expect((screen.getByRole('img') as HTMLImageElement).getAttribute('src')).toBe(
      '/slides/pap-01-smmhc.webp',
    );
    expect(screen.getByTestId('active-slide-badge')).toHaveTextContent('IHC · SMMHC');

    // Interpretation is hidden until toggled or Step 4; diagnosis still absent
    expect(container.innerHTML).not.toContain('Strong cytoplasmic myoepithelial staining');
    expect(container.innerHTML).not.toContain('Intraductal papilloma');
    expect(container.innerHTML).not.toContain('WHO Classification');

    // Optional Step 3 stain interpretation toggle
    fireEvent.click(
      screen.getByRole('button', { name: /Reveal SMMHC interpretation/i }),
    );
    expect(screen.getByTestId('ihc-interpretation-text')).toHaveTextContent(
      'Strong cytoplasmic myoepithelial staining',
    );

    // Return back to H&E from IHC viewer
    fireEvent.click(screen.getByRole('button', { name: /Back to H&E/i }));
    expect((screen.getByRole('img') as HTMLImageElement).getAttribute('src')).toBe(
      '/slides/pap-01-low.webp',
    );

    // Step 4 (Sign-Out Diagnosis & Pearls): diagnosis, differentials, WHO criteria, pearl, citation link appear
    fireEvent.click(screen.getByRole('button', { name: /Sign-Out Diagnosis/i }));
    expect(screen.getByTestId('ladder-step-badge')).toHaveTextContent('Step 4/4');
    expect(screen.getByTestId('final-diagnosis-text')).toHaveTextContent(
      'Intraductal papilloma (pap-01)',
    );
    expect(screen.getByText(/Encapsulated papillary carcinoma:/i)).toBeInTheDocument();
    expect(screen.getByText('Intact myoepithelial rim on p63/SMMHC')).toBeInTheDocument();
    expect(
      screen.getByText(/Always evaluate periphery and core myoepithelium/i),
    ).toBeInTheDocument();

    const citationLink = screen.getByRole('link', {
      name: /WHO Classification of Breast Tumours/i,
    });
    expect(citationLink).toHaveAttribute(
      'href',
      'https://tumourclassification.iarc.who.int/',
    );
    expect(citationLink).toHaveAttribute('rel', 'noopener noreferrer');

    store.dispose();
    loader.dispose();
  });

  it('supports simplified bottom bar Prev / Review flag toggle / Next, resets ladder/viewport, and populates manual Review Queue', async () => {
    const idb = new IDBFactory();
    const store = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: null,
      now: () => 1700000000000,
    });
    await store.hydrate();
    await store.updateSettings({ activeCategory: 'papillary', difficultyFilter: 'all' });

    const loader = createPackLoader({
      fetch: createPackFetch({ papillary: makeRichPack('papillary') }),
      caches: createInMemoryCacheStorage(),
      baseUrl: '/',
    });

    render(<App progressStore={store} packLoader={loader} baseUrl="/" />);

    await waitFor(() => {
      expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent('pap-01');
    });

    const bottomBar = screen.getByRole('contentinfo');
    const prevBtn = within(bottomBar).getByRole('button', { name: 'Previous case' });
    const reviewBtn = within(bottomBar).getByRole('button', { name: 'Flag for review' });
    const nextBtn = within(bottomBar).getByRole('button', { name: 'Next case' });

    // Unseen case has no noisy badge yet
    expect(screen.queryByTestId('case-outcome-badge')).not.toBeInTheDocument();
    expect(reviewBtn).toHaveAttribute('aria-pressed', 'false');
    expect(reviewBtn).toHaveTextContent('Review');

    // Unlock Step 3 on case 1, zoom in, then toggle Review ON -> stays on case 1 and updates queue live
    fireEvent.click(screen.getByRole('button', { name: /Order IHC/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(screen.getByTestId('zoom-indicator')).toHaveTextContent('1.5×');

    fireEvent.click(reviewBtn);

    await waitFor(() => {
      expect(store.getState().cases['pap-01']).toEqual({
        caseId: 'pap-01',
        status: 'review-again',
        maxLadderStep: 3,
        usedIhc: true,
        updatedAt: 1700000000000,
      });
    });
    expect(screen.getByTestId('header-category-counter')).toHaveTextContent(
      'Papillary · 01/02',
    );
    expect(reviewBtn).toHaveAttribute('aria-pressed', 'true');
    expect(reviewBtn).toHaveTextContent('Flagged');
    expect(screen.getByTestId('case-outcome-badge')).toHaveTextContent('Flagged');
    expect(screen.getByTestId('review-queue-badge')).toHaveTextContent('1');

    // Toggle Review OFF -> unflags cleanly without advancing away from case 1
    fireEvent.click(reviewBtn);
    await waitFor(() => {
      expect(store.getState().cases['pap-01']?.status).toBe('nailed-it');
    });
    expect(reviewBtn).toHaveAttribute('aria-pressed', 'false');
    expect(reviewBtn).toHaveTextContent('Review');
    expect(screen.getByTestId('case-outcome-badge')).toHaveTextContent('Reviewed');
    expect(screen.getByTestId('review-queue-badge')).toHaveTextContent('0');

    // Flag case 1 again, then tap Next › -> preserves 'review-again', resets ladder & zoom, advances to 02/02
    fireEvent.click(reviewBtn);
    await waitFor(() => {
      expect(store.getState().cases['pap-01']?.status).toBe('review-again');
    });
    fireEvent.click(nextBtn);

    expect(screen.getByTestId('header-category-counter')).toHaveTextContent(
      'Papillary · 02/02',
    );
    expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent('pap-02');
    expect(screen.getByTestId('ladder-step-badge')).toHaveTextContent('Step 0/4');
    expect(screen.getByTestId('zoom-indicator')).toHaveTextContent('1.0×');
    expect(store.getState().cases['pap-01']?.status).toBe('review-again');
    expect(screen.getByTestId('review-queue-badge')).toHaveTextContent('1');

    // Tap Next › on unseen case 2 -> records 'nailed-it' and wraps to 01/02
    fireEvent.click(nextBtn);
    await waitFor(() => {
      expect(store.getState().cases['pap-02']?.status).toBe('nailed-it');
    });
    expect(screen.getByTestId('header-category-counter')).toHaveTextContent(
      'Papillary · 01/02',
    );

    // Tap ‹ Prev -> returns smoothly to 02/02 with 'Reviewed' badge
    fireEvent.click(prevBtn);
    expect(screen.getByTestId('header-category-counter')).toHaveTextContent(
      'Papillary · 02/02',
    );
    expect(screen.getByTestId('case-outcome-badge')).toHaveTextContent('Reviewed');

    // Open manual Review Queue modal -> shows pap-01 and lets user jump directly
    fireEvent.click(screen.getByRole('button', { name: /Review Queue/i }));
    const modal = screen.getByTestId('review-queue-modal');
    const queuedButtons = within(modal).getAllByRole('button', { name: /Jump to case/i });
    expect(queuedButtons).toHaveLength(1);
    expect(queuedButtons[0]).toHaveTextContent('pap-01');

    fireEvent.click(queuedButtons[0]!);
    expect(screen.queryByTestId('review-queue-modal')).not.toBeInTheDocument();
    expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent('pap-01');
    expect(reviewBtn).toHaveAttribute('aria-pressed', 'true');

    // Legacy 'needed-hints' status shows as Flagged and unflagging removes it from Review Queue
    await store.recordOutcome({
      caseId: 'pap-02',
      status: 'needed-hints',
      maxLadderStep: 2,
      usedIhc: false,
    });
    fireEvent.click(prevBtn);
    await waitFor(() => {
      expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent('pap-02');
    });
    expect(screen.getByTestId('case-outcome-badge')).toHaveTextContent('Flagged');
    expect(reviewBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('review-queue-badge')).toHaveTextContent('2');

    fireEvent.click(reviewBtn);
    await waitFor(() => {
      expect(store.getState().cases['pap-02']?.status).toBe('nailed-it');
    });
    expect(screen.getByTestId('review-queue-badge')).toHaveTextContent('1');

    store.dispose();
    loader.dispose();
  });

  it('supports multi-power slide switching, idempotent DOM transform updates, non-blocking HUD, fullscreen, and spoiler-free attribution', async () => {
    const idb = new IDBFactory();
    const store = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: null,
    });
    await store.hydrate();
    await store.updateSettings({ activeCategory: 'papillary', difficultyFilter: 'all' });

    const loader = createPackLoader({
      fetch: createPackFetch({ papillary: makeRichPack('papillary') }),
      caches: createInMemoryCacheStorage(),
      baseUrl: '/',
    });

    render(<App progressStore={store} packLoader={loader} baseUrl="/" />);

    await waitFor(() => {
      expect(screen.getByTestId('slide-transform-layer')).toBeInTheDocument();
    });

    // Non-blocking overlay container keeps pointer-events: none
    expect(screen.getByTestId('slide-hud-overlay')).toHaveClass('pointer-events-none');

    // Power tabs are sorted Low -> Medium -> High regardless of pack input order
    const powerTabs = screen.getAllByRole('tab');
    expect(powerTabs.map((t) => t.textContent)).toEqual([
      'Low 2×–4×',
      'Medium 10×',
      'High 40×',
    ]);
    expect((screen.getByRole('img') as HTMLImageElement).getAttribute('src')).toBe(
      '/slides/pap-01-low.webp',
    );

    // Click Medium tab -> loads medium slide; keyboard ArrowRight -> High; ArrowLeft -> Medium
    fireEvent.click(screen.getByRole('tab', { name: 'Medium 10×' }));
    expect((screen.getByRole('img') as HTMLImageElement).getAttribute('src')).toBe(
      '/slides/pap-01-med.webp',
    );
    fireEvent.keyDown(screen.getByTestId('slide-viewer-root'), { key: 'ArrowRight' });
    expect((screen.getByRole('img') as HTMLImageElement).getAttribute('src')).toBe(
      '/slides/pap-01-high.webp',
    );
    fireEvent.keyDown(screen.getByTestId('slide-viewer-root'), { key: 'ArrowLeft' });
    expect((screen.getByRole('img') as HTMLImageElement).getAttribute('src')).toBe(
      '/slides/pap-01-med.webp',
    );

    // Spy on DOM style.transform writes on the slide stage element
    const stageEl = screen.getByTestId('slide-transform-layer');
    let transformWrites = 0;
    let currentTransformValue = stageEl.style.transform;
    Object.defineProperty(stageEl.style, 'transform', {
      configurable: true,
      get() {
        return currentTransformValue;
      },
      set(val: string) {
        transformWrites += 1;
        currentTransformValue = val;
      },
    });

    // Redundant Reset or Zoom Out at 1.0x must emit ZERO DOM style writes
    fireEvent.click(screen.getByRole('button', { name: 'Reset zoom' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    expect(transformWrites).toBe(0);

    // Advancing ladder or opening attribution must emit ZERO DOM style writes
    fireEvent.click(screen.getByRole('button', { name: /Architectural Clue/i }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Slide attribution and license' }),
    );
    expect(transformWrites).toBe(0);

    // Attribution popover shows attribution/license/sourceUrl without diagnosis spoiler
    const popover = screen.getByTestId('attribution-popover');
    expect(popover).toHaveTextContent('Open Breast Atlas Contributor');
    expect(popover).toHaveTextContent('CC-BY-SA 4.0');
    expect(popover).not.toHaveTextContent('Intraductal papilloma');
    const sourceLink = within(popover).getByRole('link', {
      name: /Open original image source/i,
    });
    expect(sourceLink).toHaveAttribute('rel', 'noopener noreferrer');

    // Zoom in once -> emits exactly 1 DOM style write and updates badge to 1.5x
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(transformWrites).toBe(1);
    expect(screen.getByTestId('zoom-indicator')).toHaveTextContent('1.5×');

    // Zoom to max (6.0x) then click Zoom In again -> extra click emits 0 redundant writes
    for (let i = 0; i < 6; i += 1) {
      fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    }
    expect(screen.getByTestId('zoom-indicator')).toHaveTextContent('6.0×');
    const writesAtMax = transformWrites;
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(transformWrites).toBe(writesAtMax);

    // Fullscreen toggle activates CSS fallback fullscreen cleanly
    const viewerRoot = screen.getByTestId('slide-viewer-root');
    expect(viewerRoot).toHaveAttribute('data-fullscreen', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'Enter fullscreen' }));
    expect(viewerRoot).toHaveAttribute('data-fullscreen', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Exit fullscreen' }));
    expect(viewerRoot).toHaveAttribute('data-fullscreen', 'false');

    // Image failure shows clean graceful fallback
    fireEvent.error(screen.getByRole('img'));
    expect(screen.getByTestId('slide-image-error-state')).toBeInTheDocument();

    store.dispose();
    loader.dispose();
  });

  it('guards rapid category switches with gen++ and handles offline caching + JSON backup export/import fail-closed', async () => {
    const idb = new IDBFactory();
    const store = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: null,
      now: () => 1700000005000,
    });
    await store.hydrate();

    const mimicsPack = makeRichPack('mimics');
    const slowPapillaryDeferred = createDeferred<Response>();
    const invasivePack = makeRichPack('invasive-special');

    const cacheStorage = createInMemoryCacheStorage();

    const raceFetch: FetchLike = async (url) => {
      if (url === '/packs/mimics.json') {
        return new Response(JSON.stringify(mimicsPack), { status: 200 });
      }
      if (url === '/packs/papillary.json') {
        // Deliberately ignore AbortSignal to verify gen++ still rejects late resolution
        return slowPapillaryDeferred.promise;
      }
      if (url === '/packs/invasive-special.json') {
        return new Response(JSON.stringify(invasivePack), { status: 200 });
      }
      if (url.startsWith('/slides/')) {
        return new Response('slide-bytes', { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    };

    const loader = createPackLoader({
      fetch: raceFetch,
      caches: cacheStorage,
      baseUrl: '/',
    });

    render(<App progressStore={store} packLoader={loader} baseUrl="/" />);

    await waitFor(() => {
      expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent('mimics-01');
    });

    // Advance via bottom Next button so unseen case is recorded for export/import
    fireEvent.click(
      within(screen.getByRole('contentinfo')).getByRole('button', { name: 'Next case' }),
    );
    await waitFor(() => {
      expect(store.getState().cases['mimics-01']?.status).toBe('nailed-it');
    });

    // Open Category Map -> switch to papillary (slow), then immediately open Category Map -> switch to invasive-special (fast)
    fireEvent.click(screen.getByRole('button', { name: 'Category Map' }));
    const papCard = screen.getByTestId('category-card-papillary');
    fireEvent.click(within(papCard).getByRole('button', { name: 'Open Category' }));

    fireEvent.click(screen.getByRole('button', { name: 'Category Map' }));
    const invCard = screen.getByTestId('category-card-invasive-special');
    fireEvent.click(within(invCard).getByRole('button', { name: 'Open Category' }));

    await waitFor(() => {
      expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent(
        'invasive-special-01',
      );
    });

    // Now resolve the stale papillary fetch late -> UI MUST remain on invasive-special!
    slowPapillaryDeferred.resolve(
      new Response(JSON.stringify(makeRichPack('papillary')), { status: 200 }),
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(screen.getByTestId('header-category-counter')).toHaveTextContent(
      'Invasive/Special · 01/02',
    );
    expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent(
      'invasive-special-01',
    );

    // Open Category Map: offline download + JSON export/import validation
    fireEvent.click(screen.getByRole('button', { name: 'Category Map' }));
    const modal = screen.getByTestId('category-map-modal');

    // Offline cache download for Mimics
    fireEvent.click(
      within(modal).getByRole('button', { name: /Cache Benign Mimics of Malignancy offline/i }),
    );
    await waitFor(() => {
      expect(screen.getByTestId('offline-badge-mimics')).toBeInTheDocument();
    });
    const cache = await cacheStorage.open(PACK_CACHE_NAME);
    expect(await cache.match('/packs/mimics.json')).toBeDefined();

    // Export JSON Backup
    fireEvent.click(within(modal).getByRole('button', { name: 'Export JSON Backup' }));
    const exportedTextarea = within(modal).getByLabelText(
      'Exported Backup JSON',
    ) as HTMLTextAreaElement;
    const parsedExport = parseProgressBackup(exportedTextarea.value);
    expect(parsedExport.ok).toBe(true);

    // Malformed JSON import fails closed with visible error message
    const pasteBox = within(modal).getByLabelText('Paste backup JSON');
    fireEvent.change(pasteBox, { target: { value: '{bad json' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Import Backup' }));
    await waitFor(() => {
      expect(screen.getByTestId('backup-feedback')).toHaveAttribute('role', 'alert');
    });
    expect(screen.getByTestId('backup-feedback')).toHaveTextContent(/Invalid JSON/i);

    // Prototype-pollution JSON fails closed
    fireEvent.change(pasteBox, {
      target: {
        value: '{"schemaVersion":1,"cases":{"__proto__":{"caseId":"__proto__"}},"settings":{"difficultyFilter":"all","activeCategory":"mimics"}}',
      },
    });
    fireEvent.click(within(modal).getByRole('button', { name: 'Import Backup' }));
    await waitFor(() => {
      expect(screen.getByTestId('backup-feedback')).toHaveAttribute('role', 'alert');
    });

    // Valid exported JSON import succeeds
    fireEvent.change(pasteBox, { target: { value: exportedTextarea.value } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Import Backup' }));
    await waitFor(() => {
      expect(screen.getByTestId('backup-feedback')).toHaveAttribute('role', 'status');
    });
    expect(screen.getByTestId('backup-feedback')).toHaveTextContent(/Imported backup/i);

    store.dispose();
    loader.dispose();
  });

  it('syncs live cross-tab updates and renders clean retryable empty state when pack is missing', async () => {
    const idb = new IDBFactory();
    const hub = createInProcessBroadcastHub();

    const tab1Store = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: (name) => hub.createChannel(name),
      now: () => 1700000010000,
    });
    const tab2Store = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: (name) => hub.createChannel(name),
      now: () => 1700000020000,
    });

    await tab1Store.hydrate();
    await tab2Store.hydrate();

    let allowPackLoad = false;
    const mimicsPack = makeRichPack('mimics');
    const loader = createPackLoader({
      fetch: async (url) => {
        if (allowPackLoad && url === '/packs/mimics.json') {
          return new Response(JSON.stringify(mimicsPack), { status: 200 });
        }
        return new Response('Not Found', { status: 404 });
      },
      caches: createInMemoryCacheStorage(),
      baseUrl: '/',
    });

    render(<App progressStore={tab1Store} packLoader={loader} baseUrl="/" />);

    // Clean empty/offline state when /packs/mimics.json is not on disk yet (HTTP 404)
    await waitFor(() => {
      expect(screen.getByTestId('slide-empty-pack-state')).toBeInTheDocument();
    });

    // Retry once pack becomes available
    allowPackLoad = true;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent('mimics-01');
    });

    // Tab 2 records an outcome -> Tab 1 UI updates live via BroadcastChannel
    await tab2Store.recordOutcome({
      caseId: 'mimics-01',
      status: 'review-again',
      maxLadderStep: 1,
      usedIhc: false,
    });

    await waitFor(() => {
      expect(screen.getByTestId('review-queue-badge')).toHaveTextContent('1');
    });
    expect(screen.getByTestId('case-outcome-badge')).toHaveTextContent('Flagged');

    tab1Store.dispose();
    tab2Store.dispose();
    loader.dispose();
  });

  it('supports wheel zoom, double-click toggle, two-finger pinch, pan, 1x swipe, difficulty filter, and Category Map case jump', async () => {
    const idb = new IDBFactory();
    const store = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: null,
    });
    await store.hydrate();
    await store.updateSettings({ activeCategory: 'papillary', difficultyFilter: 'all' });

    const papPack = makeRichPack('papillary');
    const coreOnlyPack = makeRichPack('mimics');
    coreOnlyPack.cases = coreOnlyPack.cases.filter((c) => c.difficulty === 'core');

    const loader = createPackLoader({
      fetch: createPackFetch({
        papillary: papPack,
        mimics: coreOnlyPack,
      }),
      caches: createInMemoryCacheStorage(),
      baseUrl: '/',
    });

    render(<App progressStore={store} packLoader={loader} baseUrl="/" />);

    await waitFor(() => {
      expect(screen.getByRole('img')).toBeInTheDocument();
    });

    const viewport = screen.getByTestId('slide-viewport');

    // 1x horizontal swipe left switches Low -> Medium power
    expect((screen.getByRole('img') as HTMLImageElement).getAttribute('src')).toBe(
      '/slides/pap-01-low.webp',
    );
    fireEvent.pointerDown(viewport, {
      pointerId: 1,
      pointerType: 'touch',
      clientX: 300,
      clientY: 200,
    });
    fireEvent.pointerMove(viewport, {
      pointerId: 1,
      pointerType: 'touch',
      clientX: 180,
      clientY: 205,
    });
    fireEvent.pointerUp(viewport, {
      pointerId: 1,
      pointerType: 'touch',
      clientX: 180,
      clientY: 205,
    });
    expect((screen.getByRole('img') as HTMLImageElement).getAttribute('src')).toBe(
      '/slides/pap-01-med.webp',
    );

    // Wheel zoom in & double-click reset
    fireEvent.wheel(viewport, { deltaY: -120, clientX: 200, clientY: 150 });
    expect(screen.getByTestId('zoom-indicator')).toHaveTextContent('1.2×');
    fireEvent.doubleClick(viewport, { clientX: 200, clientY: 150 });
    expect(screen.getByTestId('zoom-indicator')).toHaveTextContent('1.0×');

    // Double-click from 1.0x zooms to 2.5x, then single-finger pan updates translation
    fireEvent.doubleClick(viewport, { clientX: 200, clientY: 150 });
    expect(screen.getByTestId('zoom-indicator')).toHaveTextContent('2.5×');
    const stageEl = screen.getByTestId('slide-transform-layer');
    const beforePanTransform = stageEl.style.transform;

    fireEvent.pointerDown(viewport, {
      pointerId: 2,
      pointerType: 'touch',
      clientX: 200,
      clientY: 150,
    });
    fireEvent.pointerMove(viewport, {
      pointerId: 2,
      pointerType: 'touch',
      clientX: 240,
      clientY: 170,
    });
    fireEvent.pointerUp(viewport, {
      pointerId: 2,
      pointerType: 'touch',
      clientX: 240,
      clientY: 170,
    });
    expect(stageEl.style.transform).not.toBe(beforePanTransform);

    // Reset back to 1.0x, then two-finger pinch outward zooms in
    fireEvent.click(screen.getByRole('button', { name: 'Reset zoom' }));
    expect(screen.getByTestId('zoom-indicator')).toHaveTextContent('1.0×');

    fireEvent.pointerDown(viewport, {
      pointerId: 10,
      pointerType: 'touch',
      clientX: 150,
      clientY: 150,
    });
    fireEvent.pointerDown(viewport, {
      pointerId: 11,
      pointerType: 'touch',
      clientX: 250,
      clientY: 150,
    });
    fireEvent.pointerMove(viewport, {
      pointerId: 11,
      pointerType: 'touch',
      clientX: 350,
      clientY: 150,
    });
    fireEvent.pointerUp(viewport, { pointerId: 10, pointerType: 'touch' });
    fireEvent.pointerUp(viewport, { pointerId: 11, pointerType: 'touch' });
    expect(screen.getByTestId('zoom-indicator')).not.toHaveTextContent('1.0×');

    // Difficulty filter switches between Core Sign-Out and Consult & Rare cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Core Sign-Out' }));
    await waitFor(() => {
      expect(screen.getByTestId('header-category-counter')).toHaveTextContent(
        'Papillary · 01/01',
      );
    });
    expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent('pap-01');

    // Category Map case list allows jumping directly to case #02 (auto-widening filter if needed)
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    fireEvent.click(screen.getByRole('button', { name: 'Category Map' }));
    const modal = screen.getByTestId('category-map-modal');
    fireEvent.click(within(modal).getByRole('button', { name: /pap-02/i }));
    expect(screen.queryByTestId('category-map-modal')).not.toBeInTheDocument();
    expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent('pap-02');

    // Switching to core-only category while Consult & Rare is active renders empty-filter recovery
    fireEvent.click(screen.getByRole('button', { name: 'Category Map' }));
    fireEvent.click(
      within(screen.getByTestId('category-card-mimics')).getByRole('button', {
        name: 'Open Category',
      }),
    );
    await waitFor(() => {
      expect(screen.getByTestId('header-category-counter')).toHaveTextContent(
        /Mimics/,
      );
    });
    fireEvent.click(screen.getByRole('button', { name: 'Consult & Rare' }));
    await waitFor(() => {
      expect(screen.getByTestId('slide-empty-filter-state')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Show All Cases' }));
    await waitFor(() => {
      expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent('mimics-01');
    });

    store.dispose();
    loader.dispose();
  });

  it('resets zoom badge and cursor cleanly across Low -> Med -> Low, Low -> IHC -> H&E, and image error retry (QA bug #1)', async () => {
    const idb = new IDBFactory();
    const store = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: null,
    });
    await store.hydrate();
    await store.updateSettings({ activeCategory: 'papillary', difficultyFilter: 'all' });

    const loader = createPackLoader({
      fetch: createPackFetch({ papillary: makeRichPack('papillary') }),
      caches: createInMemoryCacheStorage(),
      baseUrl: '/',
    });

    render(<App progressStore={store} packLoader={loader} baseUrl="/" />);

    await waitFor(() => {
      expect(screen.getByRole('img')).toBeInTheDocument();
    });

    // 1) Low (zoomed) -> Medium -> Low must reset zoom badge to 1.0x and cursor-zoom-in
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(screen.getByTestId('zoom-indicator')).toHaveTextContent('2.3×');
    expect(screen.getByTestId('slide-viewport')).toHaveClass('cursor-grab');

    fireEvent.click(screen.getByRole('tab', { name: 'Medium 10×' }));
    expect(screen.getByTestId('zoom-indicator')).toHaveTextContent('1.0×');
    expect(screen.getByTestId('slide-viewport')).toHaveClass('cursor-zoom-in');

    fireEvent.click(screen.getByRole('tab', { name: 'Low 2×–4×' }));
    expect(screen.getByTestId('zoom-indicator')).toHaveTextContent('1.0×');
    expect(screen.getByTestId('slide-viewport')).toHaveClass('cursor-zoom-in');
    expect(screen.getByTestId('slide-transform-layer').style.transform).toMatch(
      /^translate3d\(0px, 0px, 0(?:px)?\) scale\(1\)$/,
    );

    // 2) Low (zoomed) -> Order IHC -> Back to H&E must reset zoom badge to 1.0x
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(screen.getByTestId('zoom-indicator')).toHaveTextContent('1.5×');

    fireEvent.click(screen.getByRole('button', { name: /Order IHC/i }));
    expect(screen.getByTestId('active-slide-badge')).toHaveTextContent('IHC · p63');
    expect(screen.getByTestId('zoom-indicator')).toHaveTextContent('1.0×');

    fireEvent.click(screen.getByRole('button', { name: /Back to H&E/i }));
    expect(screen.getByTestId('zoom-indicator')).toHaveTextContent('1.0×');
    expect(screen.getByTestId('slide-viewport')).toHaveClass('cursor-zoom-in');

    // 3) Image Error disables zoom controls and Retry Image resets cleanly to 1.0x
    fireEvent.error(screen.getByRole('img'));
    expect(screen.getByTestId('slide-image-error-state')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Zoom in' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Zoom out' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reset zoom' })).toBeDisabled();
    expect(screen.getByTestId('zoom-indicator')).toHaveTextContent('1.0×');

    fireEvent.click(screen.getByRole('button', { name: 'Retry Image' }));
    expect(screen.getByRole('img')).toBeInTheDocument();
    expect(screen.getByTestId('zoom-indicator')).toHaveTextContent('1.0×');
    expect(screen.getByRole('button', { name: 'Zoom in' })).toBeEnabled();

    store.dispose();
    loader.dispose();
  });

  it('exits CSS fullscreen on window Escape even after closing Attribution popover via × drops focus to body (QA bug #2)', async () => {
    const idb = new IDBFactory();
    const store = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: null,
    });
    await store.hydrate();
    await store.updateSettings({ activeCategory: 'papillary', difficultyFilter: 'all' });

    const loader = createPackLoader({
      fetch: createPackFetch({ papillary: makeRichPack('papillary') }),
      caches: createInMemoryCacheStorage(),
      baseUrl: '/',
    });

    render(<App progressStore={store} packLoader={loader} baseUrl="/" />);

    await waitFor(() => {
      expect(screen.getByRole('img')).toBeInTheDocument();
    });

    const viewerRoot = screen.getByTestId('slide-viewer-root');
    fireEvent.click(screen.getByRole('button', { name: 'Enter fullscreen' }));
    expect(viewerRoot).toHaveAttribute('data-fullscreen', 'true');

    // Open attribution popover, then close via × (unmounts focused button -> focus moves to document.body)
    fireEvent.click(
      screen.getByRole('button', { name: 'Slide attribution and license' }),
    );
    expect(screen.getByTestId('attribution-popover')).toBeInTheDocument();

    const closeAttrBtn = screen.getByRole('button', { name: 'Close attribution' });
    closeAttrBtn.focus();
    fireEvent.click(closeAttrBtn);
    expect(screen.queryByTestId('attribution-popover')).not.toBeInTheDocument();

    // Pressing Escape on window/body must exit CSS fullscreen cleanly
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(viewerRoot).toHaveAttribute('data-fullscreen', 'false');

    // Pressing Escape when both CSS fullscreen & attribution are open closes attribution first, then fullscreen
    fireEvent.click(screen.getByRole('button', { name: 'Enter fullscreen' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Slide attribution and license' }),
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('attribution-popover')).not.toBeInTheDocument();
    expect(viewerRoot).toHaveAttribute('data-fullscreen', 'true');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(viewerRoot).toHaveAttribute('data-fullscreen', 'false');

    store.dispose();
    loader.dispose();
  });

  it('never flashes slide-empty-pack-state on Render 1 or uncached category switch and performs 1 single initial fetch with 0 aborts (QA bugs #3 & #4)', async () => {
    const idb = new IDBFactory();
    const store = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: null,
    });
    await store.hydrate();
    await store.updateSettings({ activeCategory: 'papillary', difficultyFilter: 'all' });

    const papDeferred = createDeferred<Response>();
    const invDeferred = createDeferred<Response>();
    const fetchedUrls: string[] = [];
    let abortedCount = 0;

    const spyFetch: FetchLike = async (url, init) => {
      fetchedUrls.push(url);
      init?.signal?.addEventListener('abort', () => {
        abortedCount += 1;
      });
      if (url === '/packs/papillary.json') {
        return papDeferred.promise;
      }
      if (url === '/packs/invasive-special.json') {
        return invDeferred.promise;
      }
      return new Response('Not Found', { status: 404 });
    };

    const loader = createPackLoader({
      fetch: spyFetch,
      caches: createInMemoryCacheStorage(),
      baseUrl: '/',
    });

    const commitObservedEmptyPackState: boolean[] = [];

    render(
      <Profiler
        id="app-render-probe"
        onRender={() => {
          commitObservedEmptyPackState.push(
            document.querySelector('[data-testid="slide-empty-pack-state"]') !== null,
          );
        }}
      >
        <App progressStore={store} packLoader={loader} baseUrl="/" />
      </Profiler>,
    );

    // Commit 1 and all pending commits must show loading state, NEVER slide-empty-pack-state
    expect(screen.getByTestId('slide-loading-state')).toBeInTheDocument();
    expect(commitObservedEmptyPackState).not.toContain(true);

    papDeferred.resolve(
      new Response(JSON.stringify(makeRichPack('papillary')), { status: 200 }),
    );

    await waitFor(() => {
      expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent('pap-01');
    });

    // Already-hydrated store mount must fire exactly 1 initial pack fetch with 0 aborts
    expect(fetchedUrls).toEqual(['/packs/papillary.json']);
    expect(abortedCount).toBe(0);
    expect(commitObservedEmptyPackState).not.toContain(true);

    // Uncached category switch must also show loading state, NEVER flash slide-empty-pack-state
    fireEvent.click(screen.getByRole('button', { name: 'Category Map' }));
    fireEvent.click(
      within(screen.getByTestId('category-card-invasive-special')).getByRole(
        'button',
        { name: 'Open Category' },
      ),
    );

    expect(screen.getByTestId('slide-loading-state')).toBeInTheDocument();
    expect(commitObservedEmptyPackState).not.toContain(true);

    invDeferred.resolve(
      new Response(JSON.stringify(makeRichPack('invasive-special')), { status: 200 }),
    );

    await waitFor(() => {
      expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent(
        'invasive-special-01',
      );
    });
    expect(commitObservedEmptyPackState).not.toContain(true);

    store.dispose();
    loader.dispose();
  });

  it('resets ladder/H&E across empty-filter round-trip and clears retry forceRefresh after success (QA minor edges)', async () => {
    const idb = new IDBFactory();
    const store = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: null,
    });
    await store.hydrate();

    const coreOnlyMimics = makeRichPack('mimics');
    coreOnlyMimics.cases = coreOnlyMimics.cases.filter((c) => c.difficulty === 'core');
    const papPack = makeRichPack('papillary');

    let allowMimics = false;
    let mimicsFetchCount = 0;

    const loader = createPackLoader({
      fetch: async (url) => {
        if (url === '/packs/mimics.json') {
          mimicsFetchCount += 1;
          if (!allowMimics) {
            return new Response('Not Found', { status: 404 });
          }
          return new Response(JSON.stringify(coreOnlyMimics), { status: 200 });
        }
        if (url === '/packs/papillary.json') {
          return new Response(JSON.stringify(papPack), { status: 200 });
        }
        return new Response('Not Found', { status: 404 });
      },
      caches: createInMemoryCacheStorage(),
      baseUrl: '/',
    });

    render(<App progressStore={store} packLoader={loader} baseUrl="/" />);

    // Initial 404 -> Retry -> succeeds
    await waitFor(() => {
      expect(screen.getByTestId('slide-empty-pack-state')).toBeInTheDocument();
    });
    expect(mimicsFetchCount).toBe(1);

    allowMimics = true;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent('mimics-01');
    });
    expect(mimicsFetchCount).toBe(2);

    // Switch to papillary, then back to mimics -> must use memory cache (no sticky forceRefresh)
    fireEvent.click(screen.getByRole('button', { name: 'Category Map' }));
    fireEvent.click(
      within(screen.getByTestId('category-card-papillary')).getByRole('button', {
        name: 'Open Category',
      }),
    );
    await waitFor(() => {
      expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent('pap-01');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Category Map' }));
    fireEvent.click(
      within(screen.getByTestId('category-card-mimics')).getByRole('button', {
        name: 'Open Category',
      }),
    );
    await waitFor(() => {
      expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent('mimics-01');
    });
    expect(mimicsFetchCount).toBe(2);

    // Empty-filter round-trip: advance to Step 4 viewing IHC -> Consult & Rare (0 cases) -> Show All Cases -> resets to Step 0 + H&E
    fireEvent.click(screen.getByRole('button', { name: /Order IHC/i }));
    expect(screen.getByTestId('active-slide-badge')).toHaveTextContent('IHC · p63');
    fireEvent.click(screen.getByRole('button', { name: /Sign-Out Diagnosis/i }));
    expect(screen.getByTestId('ladder-step-badge')).toHaveTextContent('Step 4/4');

    fireEvent.click(screen.getByRole('button', { name: 'Consult & Rare' }));
    await waitFor(() => {
      expect(screen.getByTestId('slide-empty-filter-state')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Show All Cases' }));
    await waitFor(() => {
      expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent('mimics-01');
    });
    expect(screen.getByTestId('ladder-step-badge')).toHaveTextContent('Step 0/4');
    expect(screen.getByTestId('active-slide-badge')).toHaveTextContent('H&E · Low');

    store.dispose();
    loader.dispose();
  });

  it('loads real populated public/packs/*.json into App UI and enforces hidden-IHC and spoiler-free invariants', async () => {
    const repoRoot = path.resolve(import.meta.dirname, '..', '..');
    const packsDir = path.join(repoRoot, 'public', 'packs');

    const idb = new IDBFactory();
    const store = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: null,
    });
    await store.hydrate();
    await store.updateSettings({ activeCategory: 'mimics', difficultyFilter: 'all' });

    const loader = createPackLoader({
      fetch: async (url) => {
        const match = /^\/packs\/([^/?#]+\.json)$/.exec(url);
        if (match?.[1]) {
          const packPath = path.join(packsDir, match[1]);
          if (fs.existsSync(packPath)) {
            return new Response(fs.readFileSync(packPath, 'utf8'), { status: 200 });
          }
        }
        return new Response('Not Found', { status: 404 });
      },
      caches: createInMemoryCacheStorage(),
      baseUrl: '/',
    });

    render(<App progressStore={store} packLoader={loader} baseUrl="/" />);

    // Real mimics-001 (Sclerosing adenosis) renders H&E at Step 0 with diagnosis omitted
    await waitFor(() => {
      expect(screen.getByTestId('header-category-counter')).toHaveTextContent(
        'Mimics · 01/07',
      );
    });
    expect(screen.queryByText(/Sclerosing adenosis/i)).not.toBeInTheDocument();
    expect(screen.getByRole('img').getAttribute('src')).toBe(
      '/slides/mimics/mimics-001/he-low.webp',
    );

    // Jump to mimics-003 (Tubular adenoma with p63 + SMMHC) via Category Map
    fireEvent.click(screen.getByRole('button', { name: 'Category Map' }));
    const modal = screen.getByTestId('category-map-modal');
    fireEvent.click(within(modal).getByRole('button', { name: /34-year-old woman/i }));
    await waitFor(() => {
      expect(screen.getByTestId('header-category-counter')).toHaveTextContent(
        'Mimics · 03/07',
      );
    });

    // Hidden-IHC invariant: p63 & SMMHC must not be in DOM before Step 3
    expect(screen.queryByText('SMMHC')).not.toBeInTheDocument();
    expect(screen.queryByText(/Tubular adenoma/i)).not.toBeInTheDocument();

    // Spoiler-free attribution popover at Step 0
    fireEvent.click(screen.getByRole('button', { name: 'Slide attribution and license' }));
    const attrPopover = screen.getByTestId('attribution-popover');
    expect(attrPopover).toHaveTextContent('Ed Uthman');
    expect(attrPopover).toHaveTextContent('CC-BY 2.0');
    expect(attrPopover).not.toHaveTextContent(/Tubular adenoma/i);

    // Unlock Step 3 (Order IHC) -> reveals p63 & SMMHC slides
    fireEvent.click(screen.getByRole('button', { name: /Order IHC/i }));
    expect(screen.getByTestId('active-slide-badge')).toHaveTextContent('IHC · p63');
    fireEvent.click(screen.getByRole('tab', { name: 'SMMHC' }));
    expect(screen.getByTestId('active-slide-badge')).toHaveTextContent('IHC · SMMHC');
    expect(screen.getByRole('img').getAttribute('src')).toBe(
      '/slides/mimics/mimics-003/he-ihc-smmhc.webp',
    );

    // Unlock Step 4 -> reveals diagnosis
    fireEvent.click(screen.getByRole('button', { name: /Sign-Out Diagnosis/i }));
    expect(screen.getByTestId('ladder-diagnosis-panel')).toHaveTextContent(
      'Tubular adenoma of the breast',
    );

    // Switch to biomarkers-other and verify Consult & Rare filtering works on real pack
    fireEvent.click(screen.getByRole('button', { name: 'Category Map' }));
    fireEvent.click(
      within(screen.getByTestId('category-card-biomarkers-other')).getByRole('button', {
        name: 'Open Category',
      }),
    );
    await waitFor(() => {
      expect(screen.getByTestId('header-category-counter')).toHaveTextContent(
        'Biomarkers/Other · 01/08',
      );
    });
    fireEvent.click(screen.getByRole('button', { name: 'Consult & Rare' }));
    await waitFor(() => {
      expect(screen.getByTestId('header-category-counter')).toHaveTextContent(
        'Biomarkers/Other · 01/05',
      );
    });

    store.dispose();
    loader.dispose();
  });

  it('supports zoomed touch panning across 1-finger drag, 2-finger pinch+pan, 2->1 transition, lostpointercapture, and stale pointer recovery (Issue #21)', async () => {
    const parseTransform = (raw: string): { x: number; y: number; scale: number } => {
      const match = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px,\s*0(?:px)?\)\s*scale\(([-\d.]+)\)/.exec(
        raw,
      );
      expect(match, `Expected translate3d/scale transform, got "${raw}"`).not.toBeNull();
      return {
        x: Number(match![1]),
        y: Number(match![2]),
        scale: Number(match![3]),
      };
    };

    const dispatchLostPointerCapture = (el: HTMLElement, pointerId: number) => {
      const event = new Event('lostpointercapture', { bubbles: true });
      Object.defineProperty(event, 'pointerId', { value: pointerId });
      Object.defineProperty(event, 'pointerType', { value: 'touch' });
      fireEvent(el, event);
    };

    const idb = new IDBFactory();
    const store = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: null,
    });
    await store.hydrate();
    await store.updateSettings({ activeCategory: 'papillary', difficultyFilter: 'all' });

    const loader = createPackLoader({
      fetch: createPackFetch({ papillary: makeRichPack('papillary') }),
      caches: createInMemoryCacheStorage(),
      baseUrl: '/',
    });

    render(<App progressStore={store} packLoader={loader} baseUrl="/" />);

    await waitFor(() => {
      expect(screen.getByRole('img')).toBeInTheDocument();
    });

    const viewport = screen.getByTestId('slide-viewport');
    const stageEl = screen.getByTestId('slide-transform-layer');
    expect(viewport).toHaveStyle({ touchAction: 'none' });
    expect(stageEl).toHaveClass('pointer-events-none');
    expect(screen.getByRole('img')).toHaveClass('pointer-events-none');

    // 1) Zoom in via + -> Drag to pan hint visible & non-blocking; 1-finger touch drag translates x and y smoothly
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(screen.getByTestId('zoom-indicator')).toHaveTextContent('2.3×');
    const hint = screen.getByTestId('zoom-pan-hint');
    expect(hint).toHaveTextContent('Drag to pan');
    expect(hint).toHaveClass('pointer-events-none');

    const start1 = parseTransform(stageEl.style.transform);
    fireEvent.pointerDown(viewport, {
      pointerId: 1,
      pointerType: 'touch',
      isPrimary: true,
      clientX: 200,
      clientY: 160,
    });
    fireEvent.pointerMove(viewport, {
      pointerId: 1,
      pointerType: 'touch',
      clientX: 245,
      clientY: 195,
    });
    fireEvent.pointerUp(viewport, {
      pointerId: 1,
      pointerType: 'touch',
      clientX: 245,
      clientY: 195,
    });
    const afterPan1 = parseTransform(stageEl.style.transform);
    expect(afterPan1.x - start1.x).toBeCloseTo(45, 1);
    expect(afterPan1.y - start1.y).toBeCloseTo(35, 1);

    // 2) Reset, then 2-finger pinch with midpoint shift updates BOTH scale AND pan
    fireEvent.click(screen.getByRole('button', { name: 'Reset zoom' }));
    expect(screen.getByTestId('zoom-indicator')).toHaveTextContent('1.0×');

    fireEvent.pointerDown(viewport, {
      pointerId: 10,
      pointerType: 'touch',
      isPrimary: true,
      clientX: 150,
      clientY: 150,
    });
    fireEvent.pointerDown(viewport, {
      pointerId: 11,
      pointerType: 'touch',
      isPrimary: false,
      clientX: 250,
      clientY: 150,
    });
    // Midpoint moves from (200, 150) -> (240, 180) (+40, +30) while distance doubles 100 -> 200
    // Step pointer 10 outward first so intermediate distance (sqrt(13000) ~= 114.02) stays above MIN_SCALE floor
    fireEvent.pointerMove(viewport, {
      pointerId: 10,
      pointerType: 'touch',
      clientX: 140,
      clientY: 180,
    });
    fireEvent.pointerMove(viewport, {
      pointerId: 11,
      pointerType: 'touch',
      clientX: 340,
      clientY: 180,
    });
    const afterPinchPan = parseTransform(stageEl.style.transform);
    expect(afterPinchPan.scale).toBeCloseTo(2.0, 2);
    expect(afterPinchPan.x).toBeLessThan(0);
    expect(afterPinchPan.y).toBeLessThan(0);

    // Pure 2-finger pan (both fingers shift by -20, -15 with fixed distance=200)
    fireEvent.pointerMove(viewport, {
      pointerId: 10,
      pointerType: 'touch',
      clientX: 120,
      clientY: 165,
    });
    fireEvent.pointerMove(viewport, {
      pointerId: 11,
      pointerType: 'touch',
      clientX: 320,
      clientY: 165,
    });
    const afterTwoFingerPan = parseTransform(stageEl.style.transform);
    expect(afterTwoFingerPan.scale).toBeCloseTo(2.0, 2);
    expect(afterTwoFingerPan.x - afterPinchPan.x).toBeCloseTo(-20, 1);
    expect(afterTwoFingerPan.y - afterPinchPan.y).toBeCloseTo(-15, 1);

    // 3) Smooth 2 -> 1 finger transition + stale trailing lostpointercapture for lifted pointer 10
    fireEvent.pointerUp(viewport, {
      pointerId: 10,
      pointerType: 'touch',
      clientX: 120,
      clientY: 165,
    });
    dispatchLostPointerCapture(viewport, 10);

    // Continue dragging with remaining finger (pointer 11) -> pans smoothly
    fireEvent.pointerMove(viewport, {
      pointerId: 11,
      pointerType: 'touch',
      clientX: 350,
      clientY: 190,
    });
    const afterTransitionPan = parseTransform(stageEl.style.transform);
    expect(afterTransitionPan.x - afterTwoFingerPan.x).toBeCloseTo(30, 1);
    expect(afterTransitionPan.y - afterTwoFingerPan.y).toBeCloseTo(25, 1);

    fireEvent.pointerUp(viewport, {
      pointerId: 11,
      pointerType: 'touch',
      clientX: 350,
      clientY: 190,
    });

    // 4) lostpointercapture interrupt (no pointerup) must NOT permanently disable single-finger pan
    fireEvent.pointerDown(viewport, {
      pointerId: 20,
      pointerType: 'touch',
      isPrimary: true,
      clientX: 200,
      clientY: 150,
    });
    dispatchLostPointerCapture(viewport, 20);

    const beforeAfterLost = parseTransform(stageEl.style.transform);
    fireEvent.pointerDown(viewport, {
      pointerId: 21,
      pointerType: 'touch',
      isPrimary: false,
      clientX: 220,
      clientY: 160,
    });
    fireEvent.pointerMove(viewport, {
      pointerId: 21,
      pointerType: 'touch',
      clientX: 180,
      clientY: 135,
    });
    fireEvent.pointerUp(viewport, {
      pointerId: 21,
      pointerType: 'touch',
      clientX: 180,
      clientY: 135,
    });
    const afterRecoveredPan = parseTransform(stageEl.style.transform);
    expect(afterRecoveredPan.x - beforeAfterLost.x).toBeCloseTo(-40, 1);
    expect(afterRecoveredPan.y - beforeAfterLost.y).toBeCloseTo(-25, 1);

    // 5) Stale dead pointer (no pointerup/lostpointercapture) is pruned when a new primary touch arrives
    fireEvent.pointerDown(viewport, {
      pointerId: 30,
      pointerType: 'touch',
      isPrimary: true,
      clientX: 100,
      clientY: 100,
    });
    const beforePrunePan = parseTransform(stageEl.style.transform);
    fireEvent.pointerDown(viewport, {
      pointerId: 31,
      pointerType: 'touch',
      isPrimary: true,
      clientX: 200,
      clientY: 160,
    });
    fireEvent.pointerMove(viewport, {
      pointerId: 31,
      pointerType: 'touch',
      clientX: 225,
      clientY: 180,
    });
    fireEvent.pointerUp(viewport, {
      pointerId: 31,
      pointerType: 'touch',
      clientX: 225,
      clientY: 180,
    });
    const afterPrunePan = parseTransform(stageEl.style.transform);
    expect(afterPrunePan.x - beforePrunePan.x).toBeCloseTo(25, 1);
    expect(afterPrunePan.y - beforePrunePan.y).toBeCloseTo(20, 1);

    // 6) window blur clears any orphaned active pointer cleanly
    fireEvent.pointerDown(viewport, {
      pointerId: 40,
      pointerType: 'touch',
      isPrimary: true,
      clientX: 150,
      clientY: 150,
    });
    fireEvent.blur(window);
    const beforeBlurPan = parseTransform(stageEl.style.transform);
    fireEvent.pointerDown(viewport, {
      pointerId: 41,
      pointerType: 'touch',
      isPrimary: false,
      clientX: 200,
      clientY: 160,
    });
    fireEvent.pointerMove(viewport, {
      pointerId: 41,
      pointerType: 'touch',
      clientX: 215,
      clientY: 170,
    });
    fireEvent.pointerUp(viewport, {
      pointerId: 41,
      pointerType: 'touch',
      clientX: 215,
      clientY: 170,
    });
    const afterBlurPan = parseTransform(stageEl.style.transform);
    expect(afterBlurPan.x - beforeBlurPan.x).toBeCloseTo(15, 1);
    expect(afterBlurPan.y - beforeBlurPan.y).toBeCloseTo(10, 1);

    store.dispose();
    loader.dispose();
  });

  it('auto-expands Sign-Out Ladder on Steps 1/2/4, preserves collapsed state on Step 3 with IHC slides, stays collapsible, and preserves hidden-IHC invariants (Issue #21)', async () => {
    const idb = new IDBFactory();
    const store = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: null,
    });
    await store.hydrate();
    await store.updateSettings({ activeCategory: 'papillary', difficultyFilter: 'all' });

    const pack = makeRichPack('papillary');
    // Second case has no IHC slides to verify Step 3 auto-expands when displaying H&E-only text
    pack.cases[1]!.ihcSlides = [];

    const loader = createPackLoader({
      fetch: createPackFetch({ papillary: pack }),
      caches: createInMemoryCacheStorage(),
      baseUrl: '/',
    });

    const { container } = render(
      <App progressStore={store} packLoader={loader} baseUrl="/" />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent('pap-01');
    });

    const viewerRoot = screen.getByTestId('slide-viewer-root');

    // Starts collapsed so slide gets adaptive mobile height h-[44dvh]
    expect(screen.getByRole('button', { name: 'Expand Panel' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(viewerRoot).toHaveClass('h-[44dvh]');
    expect(container.innerHTML).not.toContain('p63');
    expect(container.innerHTML).not.toContain('Intraductal papilloma');

    // Step 1 via Reveal Next Step -> auto-expands ladder (viewer shifts to h-[28dvh])
    fireEvent.click(screen.getByRole('button', { name: 'Reveal Next Step' }));
    expect(screen.getByTestId('ladder-step-badge')).toHaveTextContent('Step 1/4');
    expect(screen.getByRole('button', { name: 'Collapse Panel' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(viewerRoot).toHaveClass('h-[28dvh]');
    expect(container.innerHTML).not.toContain('p63');
    expect(container.innerHTML).not.toContain('Intraductal papilloma');

    // Manual Collapse Panel works
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Panel' }));
    expect(screen.getByRole('button', { name: 'Expand Panel' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(viewerRoot).toHaveClass('h-[44dvh]');

    // Step 2 via Reveal Next Step -> auto-expands again; IHC & diagnosis still absent
    fireEvent.click(screen.getByRole('button', { name: 'Reveal Next Step' }));
    expect(screen.getByTestId('ladder-step-badge')).toHaveTextContent('Step 2/4');
    expect(screen.getByRole('button', { name: 'Collapse Panel' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(container.innerHTML).not.toContain('p63');
    expect(container.innerHTML).not.toContain('Intraductal papilloma');

    // Collapse manually, then unlock Step 3 on case WITH ihcSlides -> stays collapsed so IHC slide stays prominent
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Panel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reveal Next Step' }));
    expect(screen.getByTestId('ladder-step-badge')).toHaveTextContent('Step 3/4');
    expect(screen.getByRole('button', { name: 'Expand Panel' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(viewerRoot).toHaveClass('h-[44dvh]');
    expect(screen.getByTestId('active-slide-badge')).toHaveTextContent('IHC · p63');
    expect(screen.getByRole('tab', { name: 'p63' })).toBeInTheDocument();
    expect(container.innerHTML).not.toContain('Intraductal papilloma');

    // Step 4 via Reveal Next Step -> auto-expands so diagnosis & pearls are immediately readable
    fireEvent.click(screen.getByRole('button', { name: 'Reveal Next Step' }));
    expect(screen.getByTestId('ladder-step-badge')).toHaveTextContent('Step 4/4');
    expect(screen.getByRole('button', { name: 'Collapse Panel' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(viewerRoot).toHaveClass('h-[28dvh]');
    expect(screen.getByTestId('final-diagnosis-text')).toHaveTextContent(
      'Intraductal papilloma (pap-01)',
    );

    // Still collapsible after Step 4
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Panel' }));
    expect(screen.getByRole('button', { name: 'Expand Panel' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );

    // Navigate to case 2 (no ihcSlides) -> unlocking Step 3 directly auto-expands so text note is readable
    fireEvent.click(
      within(screen.getByRole('banner')).getByRole('button', { name: 'Next case' }),
    );
    await waitFor(() => {
      expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent('pap-02');
    });
    expect(screen.getByRole('button', { name: 'Expand Panel' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    fireEvent.click(screen.getByRole('button', { name: /Order IHC/i }));
    expect(screen.getByTestId('ladder-step-badge')).toHaveTextContent('Step 3/4');
    expect(screen.getByRole('button', { name: 'Collapse Panel' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(container.innerHTML).not.toContain('Encapsulated papillary carcinoma');

    store.dispose();
    loader.dispose();
  });

  it('locks pinch+pan focal anchor on prevMid, shares isViewportZoomed at 1.008, and clears stale pinch refs below 4px (QA #2, #3, #4)', async () => {
    const parseTransform = (raw: string): { x: number; y: number; scale: number } => {
      const match = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px,\s*0(?:px)?\)\s*scale\(([-\d.]+)\)/.exec(
        raw,
      );
      expect(match, `Expected translate3d/scale transform, got "${raw}"`).not.toBeNull();
      return {
        x: Number(match![1]),
        y: Number(match![2]),
        scale: Number(match![3]),
      };
    };

    const idb = new IDBFactory();
    const store = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: null,
    });
    await store.hydrate();
    await store.updateSettings({ activeCategory: 'papillary', difficultyFilter: 'all' });

    const loader = createPackLoader({
      fetch: createPackFetch({ papillary: makeRichPack('papillary') }),
      caches: createInMemoryCacheStorage(),
      baseUrl: '/',
    });

    render(<App progressStore={store} packLoader={loader} baseUrl="/" />);

    await waitFor(() => {
      expect(screen.getByRole('img')).toBeInTheDocument();
    });

    const viewport = screen.getByTestId('slide-viewport');
    const stageEl = screen.getByTestId('slide-transform-layer');

    // QA #2: Exact 2-finger pinch+pan focal-point anchor lock (0.00px drift, pivoting on prevMid)
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    const t0 = parseTransform(stageEl.style.transform);
    expect(t0.scale).toBeCloseTo(2.25, 3);

    fireEvent.pointerDown(viewport, {
      pointerId: 1,
      pointerType: 'touch',
      isPrimary: true,
      clientX: 100,
      clientY: 150,
    });
    fireEvent.pointerDown(viewport, {
      pointerId: 2,
      pointerType: 'touch',
      isPrimary: false,
      clientX: 160,
      clientY: 150,
    });
    // prevMid = (130, 150), dist = 60 -> world anchor under prevMid
    const anchorX = (130 - t0.x) / t0.scale;
    const anchorY = (150 - t0.y) / t0.scale;

    // Move pointer 2 to (220, 150): newMid = (160, 150), midDx = +30, dist = 120 (ratio = 2.0)
    fireEvent.pointerMove(viewport, {
      pointerId: 2,
      pointerType: 'touch',
      clientX: 220,
      clientY: 150,
    });
    const t1 = parseTransform(stageEl.style.transform);
    expect(t1.scale).toBeCloseTo(4.5, 3);
    // Anchor under prevMid must sit strictly at newMid (160, 150) — zero drift!
    expect(anchorX * t1.scale + t1.x).toBeCloseTo(160, 1);
    expect(anchorY * t1.scale + t1.y).toBeCloseTo(150, 1);

    fireEvent.pointerUp(viewport, { pointerId: 1, pointerType: 'touch' });
    fireEvent.pointerUp(viewport, { pointerId: 2, pointerType: 'touch' });

    // QA #4: Pinch distance dipping < 4px clears stale pinch refs (no jump on reopen)
    fireEvent.click(screen.getByRole('button', { name: 'Reset zoom' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    const beforeTinyPinch = parseTransform(stageEl.style.transform);
    expect(beforeTinyPinch.scale).toBeCloseTo(1.5, 3);

    fireEvent.pointerDown(viewport, {
      pointerId: 10,
      pointerType: 'touch',
      isPrimary: true,
      clientX: 160,
      clientY: 150,
    });
    fireEvent.pointerDown(viewport, {
      pointerId: 11,
      pointerType: 'touch',
      isPrimary: false,
      clientX: 240,
      clientY: 150,
    });
    // Pinch together to 2px (< 4px), slide both 60px right while < 4px, then reopen to 80px
    fireEvent.pointerMove(viewport, {
      pointerId: 10,
      pointerType: 'touch',
      clientX: 199,
      clientY: 150,
    });
    fireEvent.pointerMove(viewport, {
      pointerId: 11,
      pointerType: 'touch',
      clientX: 201,
      clientY: 150,
    });
    const atTinyDist = parseTransform(stageEl.style.transform);
    fireEvent.pointerMove(viewport, {
      pointerId: 10,
      pointerType: 'touch',
      clientX: 259,
      clientY: 150,
    });
    fireEvent.pointerMove(viewport, {
      pointerId: 11,
      pointerType: 'touch',
      clientX: 261,
      clientY: 150,
    });
    fireEvent.pointerMove(viewport, {
      pointerId: 10,
      pointerType: 'touch',
      clientX: 220,
      clientY: 150,
    });
    const afterReopen = parseTransform(stageEl.style.transform);
    // Reopening from < 4px must re-baseline without jumping scale or pan
    expect(afterReopen.scale).toBeCloseTo(atTinyDist.scale, 3);
    expect(afterReopen.x).toBeCloseTo(atTinyDist.x, 1);
    expect(afterReopen.y).toBeCloseTo(atTinyDist.y, 1);

    // 3 -> 2 finger lift where remaining 2 pointers are < 4px apart clears stale refs too
    fireEvent.pointerDown(viewport, {
      pointerId: 12,
      pointerType: 'touch',
      isPrimary: false,
      clientX: 300,
      clientY: 150,
    });
    fireEvent.pointerMove(viewport, {
      pointerId: 10,
      pointerType: 'touch',
      clientX: 260,
      clientY: 150,
    });
    fireEvent.pointerUp(viewport, { pointerId: 12, pointerType: 'touch' });
    // Remaining pointers (10 at 260, 11 at 261) are 1px apart (< 4px); reopen must not jump
    const beforeReopen32 = parseTransform(stageEl.style.transform);
    fireEvent.pointerMove(viewport, {
      pointerId: 10,
      pointerType: 'touch',
      clientX: 180,
      clientY: 150,
    });
    const afterReopen32 = parseTransform(stageEl.style.transform);
    expect(afterReopen32.scale).toBeCloseTo(beforeReopen32.scale, 3);
    expect(afterReopen32.x).toBeCloseTo(beforeReopen32.x, 1);
    expect(afterReopen32.y).toBeCloseTo(beforeReopen32.y, 1);

    fireEvent.pointerUp(viewport, { pointerId: 10, pointerType: 'touch' });
    fireEvent.pointerUp(viewport, { pointerId: 11, pointerType: 'touch' });

    // QA #3: Unified zoomed threshold at scale = 1.008 (in (1.001, 1.01])
    fireEvent.click(screen.getByRole('button', { name: 'Reset zoom' }));
    fireEvent.pointerDown(viewport, {
      pointerId: 20,
      pointerType: 'touch',
      isPrimary: true,
      clientX: 200,
      clientY: 150,
    });
    fireEvent.pointerDown(viewport, {
      pointerId: 21,
      pointerType: 'touch',
      isPrimary: false,
      clientX: 300,
      clientY: 150,
    });
    fireEvent.pointerMove(viewport, {
      pointerId: 21,
      pointerType: 'touch',
      clientX: 300.8,
      clientY: 150,
    });
    fireEvent.pointerUp(viewport, { pointerId: 20, pointerType: 'touch' });
    fireEvent.pointerUp(viewport, { pointerId: 21, pointerType: 'touch' });

    expect(parseTransform(stageEl.style.transform).scale).toBeCloseTo(1.008, 3);
    expect(screen.queryByTestId('zoom-pan-hint')).not.toBeInTheDocument();
    expect(viewport).toHaveClass('cursor-zoom-in');
    expect(viewport).not.toHaveClass('cursor-grab');

    // Double-click at 1.008 zooms IN to 2.5x (agrees with hint, cursor, and isViewportZoomed)
    fireEvent.doubleClick(viewport, { clientX: 200, clientY: 150 });
    expect(parseTransform(stageEl.style.transform).scale).toBeCloseTo(2.5, 2);

    // Repeat at 1.008 and verify 1x horizontal swipe still switches Low -> Medium
    fireEvent.click(screen.getByRole('button', { name: 'Reset zoom' }));
    fireEvent.pointerDown(viewport, {
      pointerId: 22,
      pointerType: 'touch',
      isPrimary: true,
      clientX: 200,
      clientY: 150,
    });
    fireEvent.pointerDown(viewport, {
      pointerId: 23,
      pointerType: 'touch',
      isPrimary: false,
      clientX: 300,
      clientY: 150,
    });
    fireEvent.pointerMove(viewport, {
      pointerId: 23,
      pointerType: 'touch',
      clientX: 300.8,
      clientY: 150,
    });
    fireEvent.pointerUp(viewport, { pointerId: 22, pointerType: 'touch' });
    fireEvent.pointerUp(viewport, { pointerId: 23, pointerType: 'touch' });

    expect((screen.getByRole('img') as HTMLImageElement).getAttribute('src')).toBe(
      '/slides/pap-01-low.webp',
    );
    fireEvent.pointerDown(viewport, {
      pointerId: 24,
      pointerType: 'touch',
      isPrimary: true,
      clientX: 300,
      clientY: 150,
    });
    fireEvent.pointerMove(viewport, {
      pointerId: 24,
      pointerType: 'touch',
      clientX: 180,
      clientY: 150,
    });
    fireEvent.pointerUp(viewport, {
      pointerId: 24,
      pointerType: 'touch',
      clientX: 180,
      clientY: 150,
    });
    expect((screen.getByRole('img') as HTMLImageElement).getAttribute('src')).toBe(
      '/slides/pap-01-med.webp',
    );

    store.dispose();
    loader.dispose();
  });

  it('scrolls Step 4 (not Step 3) into view on direct 0->4 and sequential 3->4 unlocks (QA #1)', async () => {
    const scrolledTargets: HTMLElement[] = [];
    const origScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function scrollIntoViewSpy(this: Element) {
      if (this instanceof HTMLElement) {
        scrolledTargets.push(this);
      }
    };

    try {
      const idb = new IDBFactory();
      const store = createProgressStore({
        indexedDB: idb,
        createBroadcastChannel: null,
      });
      await store.hydrate();
      await store.updateSettings({ activeCategory: 'papillary', difficultyFilter: 'all' });

      const loader = createPackLoader({
        fetch: createPackFetch({ papillary: makeRichPack('papillary') }),
        caches: createInMemoryCacheStorage(),
        baseUrl: '/',
      });

      render(<App progressStore={store} packLoader={loader} baseUrl="/" />);

      await waitFor(() => {
        expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent('pap-01');
      });

      // Direct 0 -> 4 jump on a case WITH ihcSlides: must scroll Step 4, NEVER Step 3
      scrolledTargets.length = 0;
      fireEvent.click(screen.getByRole('button', { name: /Sign-Out Diagnosis/i }));
      expect(scrolledTargets).toHaveLength(1);
      expect(scrolledTargets[0]).toContainElement(
        screen.getByTestId('ladder-diagnosis-panel'),
      );
      expect(scrolledTargets[0]).not.toContainElement(
        screen.getByTestId('ladder-ihc-panel'),
      );

      // Navigate to case 2 (also has ihcSlides): sequential 0 -> 3 scrolls Step 3, then 3 -> 4 scrolls Step 4
      fireEvent.click(
        within(screen.getByRole('banner')).getByRole('button', { name: 'Next case' }),
      );
      await waitFor(() => {
        expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent('pap-02');
      });

      scrolledTargets.length = 0;
      fireEvent.click(screen.getByRole('button', { name: /Order IHC/i }));
      expect(scrolledTargets).toHaveLength(1);
      expect(scrolledTargets[0]).toContainElement(
        screen.getByTestId('ladder-ihc-panel'),
      );

      scrolledTargets.length = 0;
      fireEvent.click(screen.getByRole('button', { name: /Sign-Out Diagnosis/i }));
      expect(scrolledTargets).toHaveLength(1);
      expect(scrolledTargets[0]).toContainElement(
        screen.getByTestId('ladder-diagnosis-panel'),
      );

      store.dispose();
      loader.dispose();
    } finally {
      if (origScrollIntoView) {
        Element.prototype.scrollIntoView = origScrollIntoView;
      } else {
        delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
      }
    }
  });

  it('renders full clinical stem without line-clamp truncation and disables Prev/Next when only 1 case matches (Issue #23)', async () => {
    const idb = new IDBFactory();
    const store = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: null,
    });
    await store.hydrate();
    await store.updateSettings({ activeCategory: 'papillary', difficultyFilter: 'core' });

    const pack = makeRichPack('papillary');
    pack.cases[0]!.clinicalStem =
      '62-year-old woman presenting with spontaneous unilateral bloody nipple discharge, palpable retroareolar nodularity, and circumlinear calcifications on diagnostic mammography without skin thickening or axillary lymphadenopathy.';

    const loader = createPackLoader({
      fetch: createPackFetch({ papillary: pack }),
      caches: createInMemoryCacheStorage(),
      baseUrl: '/',
    });

    render(<App progressStore={store} packLoader={loader} baseUrl="/" />);

    await waitFor(() => {
      expect(screen.getByTestId('clinical-stem-text')).toHaveTextContent(
        'axillary lymphadenopathy.',
      );
    });

    const stemEl = screen.getByTestId('clinical-stem-text');
    expect(stemEl.className).not.toMatch(/\bline-clamp-/);
    expect(stemEl).toHaveTextContent(pack.cases[0]!.clinicalStem);

    const bottomBar = screen.getByRole('contentinfo');
    expect(
      within(bottomBar).getByRole('button', { name: 'Previous case' }),
    ).toBeDisabled();
    expect(within(bottomBar).getByRole('button', { name: 'Next case' })).toBeDisabled();
    expect(
      within(bottomBar).getByRole('button', { name: 'Flag for review' }),
    ).toBeEnabled();

    store.dispose();
    loader.dispose();
  });

  it('handles native TouchEvents with preventDefault, 1-finger zoomed pan, prevMid-anchored pinch+pan, 2->1 & 3->2 transitions, swipe, double-tap, and zero PointerEvent double-handling (Issue #23)', async () => {
    const parseTransform = (raw: string): { x: number; y: number; scale: number } => {
      const match =
        /translate3d\(([-\d.]+)px,\s*([-\d.]+)px,\s*0(?:px)?\)\s*scale\(([-\d.]+)\)/.exec(
          raw,
        );
      expect(match, `Expected translate3d/scale transform, got "${raw}"`).not.toBeNull();
      return {
        x: Number(match![1]),
        y: Number(match![2]),
        scale: Number(match![3]),
      };
    };

    const dispatchTouch = (
      el: HTMLElement,
      type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
      touches: Array<{ id: number; x: number; y: number }>,
      changedTouches: Array<{ id: number; x: number; y: number }> = touches,
      timeStamp?: number,
    ): Event => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      const toTouchLike = (t: { id: number; x: number; y: number }) => ({
        identifier: t.id,
        clientX: t.x,
        clientY: t.y,
        pageX: t.x,
        pageY: t.y,
        screenX: t.x,
        screenY: t.y,
        target: el,
      });
      Object.defineProperty(event, 'touches', { value: touches.map(toTouchLike) });
      Object.defineProperty(event, 'targetTouches', { value: touches.map(toTouchLike) });
      Object.defineProperty(event, 'changedTouches', {
        value: changedTouches.map(toTouchLike),
      });
      if (timeStamp !== undefined) {
        Object.defineProperty(event, 'timeStamp', { value: timeStamp });
      }
      act(() => {
        el.dispatchEvent(event);
      });
      return event;
    };

    const idb = new IDBFactory();
    const store = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: null,
    });
    await store.hydrate();
    await store.updateSettings({ activeCategory: 'papillary', difficultyFilter: 'all' });

    const loader = createPackLoader({
      fetch: createPackFetch({ papillary: makeRichPack('papillary') }),
      caches: createInMemoryCacheStorage(),
      baseUrl: '/',
    });

    render(<App progressStore={store} packLoader={loader} baseUrl="/" />);

    await waitFor(() => {
      expect(screen.getByRole('img')).toBeInTheDocument();
    });

    const viewport = screen.getByTestId('slide-viewport');
    const stageEl = screen.getByTestId('slide-transform-layer');

    // 1) 1x horizontal swipe switches Low -> Medium power
    expect((screen.getByRole('img') as HTMLImageElement).getAttribute('src')).toBe(
      '/slides/pap-01-low.webp',
    );
    dispatchTouch(viewport, 'touchstart', [{ id: 1, x: 300, y: 150 }]);
    const swipeMove = dispatchTouch(viewport, 'touchmove', [{ id: 1, x: 180, y: 155 }]);
    expect(swipeMove.defaultPrevented).toBe(true);
    dispatchTouch(viewport, 'touchend', [], [{ id: 1, x: 180, y: 155 }]);
    expect((screen.getByRole('img') as HTMLImageElement).getAttribute('src')).toBe(
      '/slides/pap-01-med.webp',
    );

    // 2) Double-tap zooms in to 2.5x
    dispatchTouch(viewport, 'touchstart', [{ id: 2, x: 200, y: 150 }], undefined, 1000);
    dispatchTouch(viewport, 'touchend', [], [{ id: 2, x: 200, y: 150 }], 1040);
    dispatchTouch(viewport, 'touchstart', [{ id: 3, x: 202, y: 151 }], undefined, 1180);
    const dtEnd = dispatchTouch(viewport, 'touchend', [], [{ id: 3, x: 202, y: 151 }], 1220);
    expect(dtEnd.defaultPrevented).toBe(true);
    expect(parseTransform(stageEl.style.transform).scale).toBeCloseTo(2.5, 2);

    // 3) 1-finger zoomed drag calls preventDefault and pans smoothly; simultaneous synthetic PointerEvents do NOT double-pan
    const beforePan = parseTransform(stageEl.style.transform);
    fireEvent.pointerDown(viewport, {
      pointerId: 9,
      pointerType: 'touch',
      isPrimary: true,
      clientX: 200,
      clientY: 160,
    });
    dispatchTouch(viewport, 'touchstart', [{ id: 4, x: 200, y: 160 }]);
    fireEvent.pointerMove(viewport, {
      pointerId: 9,
      pointerType: 'touch',
      clientX: 240,
      clientY: 190,
    });
    const panMove = dispatchTouch(viewport, 'touchmove', [{ id: 4, x: 240, y: 190 }]);
    expect(panMove.defaultPrevented).toBe(true);
    fireEvent.pointerUp(viewport, {
      pointerId: 9,
      pointerType: 'touch',
      clientX: 240,
      clientY: 190,
    });
    dispatchTouch(viewport, 'touchend', [], [{ id: 4, x: 240, y: 190 }]);

    const afterPan = parseTransform(stageEl.style.transform);
    expect(afterPan.x - beforePan.x).toBeCloseTo(40, 1);
    expect(afterPan.y - beforePan.y).toBeCloseTo(30, 1);

    // 4) 2-finger pinch+pan anchored on prevMid (zero focal drift) + multi-touch touchstart calls preventDefault
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    const t0 = parseTransform(stageEl.style.transform);
    dispatchTouch(viewport, 'touchstart', [{ id: 10, x: 100, y: 150 }]);
    const secondDown = dispatchTouch(
      viewport,
      'touchstart',
      [
        { id: 10, x: 100, y: 150 },
        { id: 11, x: 160, y: 150 },
      ],
      [{ id: 11, x: 160, y: 150 }],
    );
    expect(secondDown.defaultPrevented).toBe(true);

    // prevMid = (130, 150), dist = 60 -> anchor in world coordinates
    const anchorX = (130 - t0.x) / t0.scale;
    const anchorY = (150 - t0.y) / t0.scale;

    const pinchMove = dispatchTouch(viewport, 'touchmove', [
      { id: 10, x: 100, y: 150 },
      { id: 11, x: 220, y: 150 },
    ]);
    expect(pinchMove.defaultPrevented).toBe(true);
    const t1 = parseTransform(stageEl.style.transform);
    expect(t1.scale).toBeCloseTo(t0.scale * 2, 2);
    expect(anchorX * t1.scale + t1.x).toBeCloseTo(160, 1);
    expect(anchorY * t1.scale + t1.y).toBeCloseTo(150, 1);

    // 5) Smooth 2 -> 1 finger transition: lift finger 10, continue panning with finger 11 without jump
    dispatchTouch(
      viewport,
      'touchend',
      [{ id: 11, x: 220, y: 150 }],
      [{ id: 10, x: 100, y: 150 }],
    );
    dispatchTouch(viewport, 'touchmove', [{ id: 11, x: 250, y: 185 }]);
    const afterTransition = parseTransform(stageEl.style.transform);
    expect(afterTransition.x - t1.x).toBeCloseTo(30, 1);
    expect(afterTransition.y - t1.y).toBeCloseTo(35, 1);

    // 6) 3 -> 2 finger transition resets pinch refs cleanly (no jump on lift to 2)
    dispatchTouch(
      viewport,
      'touchstart',
      [
        { id: 11, x: 250, y: 185 },
        { id: 12, x: 310, y: 185 },
        { id: 13, x: 360, y: 200 },
      ],
      [
        { id: 12, x: 310, y: 185 },
        { id: 13, x: 360, y: 200 },
      ],
    );
    const before32 = parseTransform(stageEl.style.transform);
    dispatchTouch(
      viewport,
      'touchend',
      [
        { id: 11, x: 250, y: 185 },
        { id: 12, x: 310, y: 185 },
      ],
      [{ id: 13, x: 360, y: 200 }],
    );
    const after32 = parseTransform(stageEl.style.transform);
    expect(after32.scale).toBeCloseTo(before32.scale, 3);
    expect(after32.x).toBeCloseTo(before32.x, 1);
    expect(after32.y).toBeCloseTo(before32.y, 1);

    // Cancel clears state cleanly
    dispatchTouch(viewport, 'touchcancel', [], [
      { id: 11, x: 250, y: 185 },
      { id: 12, x: 310, y: 185 },
    ]);

    store.dispose();
    loader.dispose();
  });
});
