import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CATEGORIES,
  advanceLadder,
  buildReviewQueue,
  createGenerationGuard,
  createInitialProgressState,
  filterCasesByDifficulty,
  getNextCaseIndex,
  isIhcVisible,
  resetLadder,
  unlockToStep,
  type CaseOutcome,
  type CategoryId,
  type CategoryMeta,
  type CategoryPack,
  type DifficultyFilter,
  type LadderState,
  type LadderStep,
  type PathologyCase,
  type ProgressState,
} from './core';
import {
  createPackLoader,
  createProgressStore,
  type ImportBackupMode,
  type ImportBackupResult,
  type PackLoader,
  type PackLoaderSnapshot,
  type ProgressStore,
} from './storage';
import {
  CategoryMapModal,
  ClinicalStemBar,
  DIFFICULTY_OPTIONS,
  HeaderBar,
  OutcomeBar,
  ReviewQueueModal,
  SignOutLadder,
  SlideViewer,
  resolveCaseIdForSelection,
  sortHeSlidesByPower,
} from './ui';

export interface AppProps {
  progressStore?: ProgressStore;
  packLoader?: PackLoader;
  baseUrl?: string;
}

interface ActiveServices {
  store: ProgressStore;
  loader: PackLoader;
}

interface CaseUiState {
  caseId: string;
  ladder: LadderState;
  heIndex: number;
  slideMode: 'he' | 'ihc';
  ihcIndex: number;
  ladderExpanded: boolean;
}

const CATEGORY_META_BY_ID = new Map<CategoryId, CategoryMeta>(
  CATEGORIES.map((meta) => [meta.id, meta]),
);

function createDefaultCaseUiState(caseId = ''): CaseUiState {
  return {
    caseId,
    ladder: resetLadder(),
    heIndex: 0,
    slideMode: 'he',
    ihcIndex: 0,
    ladderExpanded: false,
  };
}

function areSnapshotsEqual(a: PackLoaderSnapshot, b: PackLoaderSnapshot): boolean {
  return (
    a.activeCategory === b.activeCategory &&
    a.currentPack === b.currentPack &&
    a.loading === b.loading &&
    a.error === b.error
  );
}

export function App({ progressStore, packLoader, baseUrl }: AppProps) {
  const [services, setServices] = useState<ActiveServices | null>(() => {
    if (progressStore && packLoader) {
      return { store: progressStore, loader: packLoader };
    }
    return null;
  });

  const [storeView, setStoreView] = useState<{
    hydrated: boolean;
    state: ProgressState;
  }>(() => ({
    hydrated: progressStore ? progressStore.isHydrated() : false,
    state: progressStore ? progressStore.getState() : createInitialProgressState(),
  }));

  const [packSnapshot, setPackSnapshot] = useState<PackLoaderSnapshot>(() =>
    packLoader
      ? packLoader.getSnapshot()
      : {
          activeCategory: null,
          currentPack: null,
          loading: false,
          error: null,
        },
  );

  const [settledFailure, setSettledFailure] = useState<{
    category: CategoryId;
    error: string;
  } | null>(null);
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);
  const [caseResetNonce, setCaseResetNonce] = useState(0);
  const [caseUiState, setCaseUiState] = useState<CaseUiState>(() =>
    createDefaultCaseUiState(),
  );
  const [reloadTick, setReloadTick] = useState(0);
  const [retryingCategory, setRetryingCategory] = useState<CategoryId | null>(null);

  const [categoryMapOpen, setCategoryMapOpen] = useState(false);
  const [reviewQueueOpen, setReviewQueueOpen] = useState(false);

  const packRequestGuardRef = useRef(createGenerationGuard());
  const pendingForceRefreshCategoryRef = useRef<CategoryId | null>(null);
  const pendingCaseTargetRef = useRef<{
    category: CategoryId;
    caseId: string;
  } | null>(null);
  const activeCategoryRef = useRef<CategoryId>(storeView.state.settings.activeCategory);
  const activeCaseRef = useRef<PathologyCase | null>(null);

  useEffect(() => {
    activeCategoryRef.current = storeView.state.settings.activeCategory;
  }, [storeView.state.settings.activeCategory]);

  // Mount services, hydrate IndexedDB store before revealing persisted UI, and subscribe to live updates
  useEffect(() => {
    let cancelled = false;
    const ownsStore = !progressStore;
    const ownsLoader = !packLoader;

    const store = progressStore ?? createProgressStore();
    const loader = packLoader ?? createPackLoader({ baseUrl });

    const unsubscribeStore = store.subscribe((nextState, isHydrated) => {
      if (cancelled) return;
      setStoreView((prev) => {
        const currentCase = activeCaseRef.current;
        if (
          currentCase &&
          (nextState.settings.activeCategory !== prev.state.settings.activeCategory ||
            (nextState.settings.difficultyFilter !== prev.state.settings.difficultyFilter &&
              nextState.settings.difficultyFilter !== 'all' &&
              currentCase.difficulty !== nextState.settings.difficultyFilter))
        ) {
          setCaseUiState(createDefaultCaseUiState());
          setCaseResetNonce((n) => n + 1);
        }
        if (prev.hydrated === isHydrated && prev.state === nextState) {
          return prev;
        }
        return { hydrated: isHydrated, state: nextState };
      });
    });

    const unsubscribeLoader = loader.subscribe((nextSnapshot) => {
      if (cancelled) return;
      setPackSnapshot((prev) =>
        areSnapshotsEqual(prev, nextSnapshot) ? prev : nextSnapshot,
      );
    });

    const syncServicesAndHydrate = async () => {
      if (!store.isHydrated()) {
        const hydratedState = await store.hydrate();
        if (cancelled) return;
        setServices((prev) =>
          prev && prev.store === store && prev.loader === loader
            ? prev
            : { store, loader },
        );
        const nowHydrated = store.isHydrated();
        setStoreView((prev) =>
          prev.hydrated === nowHydrated && prev.state === hydratedState
            ? prev
            : { hydrated: nowHydrated, state: hydratedState },
        );
        const nextSnap = loader.getSnapshot();
        setPackSnapshot((prev) =>
          areSnapshotsEqual(prev, nextSnap) ? prev : nextSnap,
        );
        return;
      }

      if (cancelled) return;
      setServices((prev) =>
        prev && prev.store === store && prev.loader === loader
          ? prev
          : { store, loader },
      );
      const currentState = store.getState();
      setStoreView((prev) =>
        prev.hydrated && prev.state === currentState
          ? prev
          : { hydrated: true, state: currentState },
      );
      const nextSnap = loader.getSnapshot();
      setPackSnapshot((prev) =>
        areSnapshotsEqual(prev, nextSnap) ? prev : nextSnap,
      );
    };

    void syncServicesAndHydrate();

    return () => {
      cancelled = true;
      unsubscribeStore();
      unsubscribeLoader();
      if (ownsStore) {
        store.dispose();
      }
      if (ownsLoader) {
        loader.dispose();
      }
    };
  }, [progressStore, packLoader, baseUrl]);

  const activeCategory = storeView.state.settings.activeCategory;
  const difficultyFilter = storeView.state.settings.difficultyFilter;

  // Load active category pack after hydration with gen++ race protection
  useEffect(() => {
    if (!storeView.hydrated || !services) {
      return;
    }

    let cancelled = false;
    const guard = packRequestGuardRef.current;
    const gen = guard.next();
    const forceRefresh = pendingForceRefreshCategoryRef.current === activeCategory;

    void services.loader
      .loadCategoryPack(activeCategory, { forceRefresh })
      .then((result) => {
        if (pendingForceRefreshCategoryRef.current === activeCategory) {
          pendingForceRefreshCategoryRef.current = null;
        }
        if (cancelled || !guard.isCurrent(gen)) {
          return;
        }

        setRetryingCategory((prev) => (prev === activeCategory ? null : prev));

        if (!result.ok) {
          if (!result.stale) {
            setSettledFailure({
              category: activeCategory,
              error: result.errors[0] ?? `Failed to load "${activeCategory}" pack`,
            });
          }
          return;
        }

        setSettledFailure((prev) => (prev === null ? null : null));

        if (!result.stale && activeCategoryRef.current === result.pack.category) {
          const pending = pendingCaseTargetRef.current;
          if (pending && pending.category === result.pack.category) {
            pendingCaseTargetRef.current = null;
            setSelectedCaseId(pending.caseId);
            setCaseUiState(createDefaultCaseUiState(pending.caseId));
            setCaseResetNonce((n) => n + 1);
          }
        }
      });

    return () => {
      cancelled = true;
      guard.invalidate();
    };
  }, [storeView.hydrated, services, activeCategory, reloadTick]);

  const activeCategoryMeta =
    CATEGORY_META_BY_ID.get(activeCategory) ?? CATEGORIES[0]!;

  const currentPack: CategoryPack | null = useMemo(() => {
    if (packSnapshot.currentPack?.category === activeCategory) {
      return packSnapshot.currentPack;
    }
    return services?.loader.getCachedPack(activeCategory) ?? null;
  }, [activeCategory, packSnapshot.currentPack, services]);

  const filteredCases = useMemo(
    () =>
      currentPack
        ? filterCasesByDifficulty(currentPack.cases, difficultyFilter)
        : [],
    [currentPack, difficultyFilter],
  );

  const resolvedCaseId = useMemo(
    () => resolveCaseIdForSelection(filteredCases, selectedCaseId),
    [filteredCases, selectedCaseId],
  );

  const activeCaseIndex = useMemo(
    () =>
      resolvedCaseId
        ? filteredCases.findIndex((item) => item.id === resolvedCaseId)
        : -1,
    [filteredCases, resolvedCaseId],
  );

  const activeCase: PathologyCase | null =
    activeCaseIndex >= 0 ? (filteredCases[activeCaseIndex] ?? null) : null;

  useEffect(() => {
    activeCaseRef.current = activeCase;
  }, [activeCase]);

  const sortedHeSlides = useMemo(
    () => (activeCase ? sortHeSlidesByPower(activeCase.heSlides) : []),
    [activeCase],
  );

  const effectiveUi: CaseUiState = useMemo(() => {
    if (!activeCase) {
      return createDefaultCaseUiState();
    }
    if (caseUiState.caseId === activeCase.id) {
      return caseUiState;
    }
    return createDefaultCaseUiState(activeCase.id);
  }, [activeCase, caseUiState]);

  const allKnownCases = useMemo(() => {
    const byId = new Map<string, PathologyCase>();
    if (currentPack) {
      for (const item of currentPack.cases) {
        byId.set(item.id, item);
      }
    }
    if (services) {
      for (const meta of CATEGORIES) {
        const cached = services.loader.getCachedPack(meta.id);
        if (cached) {
          for (const item of cached.cases) {
            if (!byId.has(item.id)) {
              byId.set(item.id, item);
            }
          }
        }
      }
    }
    return [...byId.values()];
  }, [currentPack, services]);

  const reviewQueueCases = useMemo(
    () => buildReviewQueue(allKnownCases, storeView.state.cases),
    [allKnownCases, storeView.state.cases],
  );

  const handleSelectDifficulty = useCallback(
    (nextFilter: DifficultyFilter) => {
      if (!services) return;
      const nextFiltered = currentPack
        ? filterCasesByDifficulty(currentPack.cases, nextFilter)
        : [];
      const currentStillVisible =
        activeCase !== null && nextFiltered.some((item) => item.id === activeCase.id);
      if (!currentStillVisible) {
        const nextId = nextFiltered[0]?.id ?? null;
        setSelectedCaseId(nextId);
        setCaseUiState(createDefaultCaseUiState(nextId ?? ''));
        setCaseResetNonce((n) => n + 1);
      }
      void services.store.updateSettings({ difficultyFilter: nextFilter });
    },
    [activeCase, currentPack, services],
  );

  const handleSelectCategory = useCallback(
    (nextCategory: CategoryId) => {
      if (!services) return;
      pendingCaseTargetRef.current = null;
      pendingForceRefreshCategoryRef.current = null;
      if (nextCategory === activeCategory) {
        setCategoryMapOpen(false);
        return;
      }
      setSettledFailure(null);
      setRetryingCategory(null);
      setSelectedCaseId(null);
      setCaseUiState(createDefaultCaseUiState());
      setCaseResetNonce((n) => n + 1);
      setCategoryMapOpen(false);
      void services.store.updateSettings({ activeCategory: nextCategory });
    },
    [activeCategory, services],
  );

  const handleJumpToCase = useCallback(
    (targetCategory: CategoryId, targetCaseId: string) => {
      if (!services) return;

      const targetPack =
        currentPack?.category === targetCategory
          ? currentPack
          : services.loader.getCachedPack(targetCategory);
      const targetCase = targetPack?.cases.find((c) => c.id === targetCaseId);

      // If the user explicitly jumps to a case excluded by the current difficulty filter,
      // widen difficultyFilter to 'all' so the selected case actually opens.
      const needsFilterWiden =
        targetCase !== undefined &&
        difficultyFilter !== 'all' &&
        targetCase.difficulty !== difficultyFilter;

      setCategoryMapOpen(false);
      setReviewQueueOpen(false);

      if (targetCategory === activeCategory && currentPack) {
        pendingCaseTargetRef.current = null;
        setSelectedCaseId(targetCaseId);
        setCaseUiState(createDefaultCaseUiState(targetCaseId));
        setCaseResetNonce((n) => n + 1);
        if (needsFilterWiden) {
          void services.store.updateSettings({ difficultyFilter: 'all' });
        }
        return;
      }

      pendingCaseTargetRef.current = {
        category: targetCategory,
        caseId: targetCaseId,
      };
      pendingForceRefreshCategoryRef.current = null;
      setSettledFailure(null);
      setRetryingCategory(null);
      setSelectedCaseId(targetCaseId);
      setCaseUiState(createDefaultCaseUiState(targetCaseId));
      setCaseResetNonce((n) => n + 1);
      void services.store.updateSettings({
        activeCategory: targetCategory,
        ...(needsFilterWiden ? { difficultyFilter: 'all' } : {}),
      });
    },
    [activeCategory, currentPack, difficultyFilter, services],
  );

  const handleNavigateCase = useCallback(
    (direction: 'next' | 'prev') => {
      if (filteredCases.length <= 1) return;
      const nextIdx = getNextCaseIndex(activeCaseIndex, filteredCases.length, direction);
      const nextCase = filteredCases[nextIdx];
      if (!nextCase) return;
      setSelectedCaseId(nextCase.id);
      setCaseUiState(createDefaultCaseUiState(nextCase.id));
      setCaseResetNonce((n) => n + 1);
    },
    [activeCaseIndex, filteredCases],
  );

  const handleAdvanceStep = useCallback(() => {
    if (!activeCase) return;
    const nextLadder = advanceLadder(effectiveUi.ladder);
    const unlockedIhcNow =
      !isIhcVisible(effectiveUi.ladder) &&
      isIhcVisible(nextLadder) &&
      activeCase.ihcSlides.length > 0;
    const stepChanged = nextLadder.step !== effectiveUi.ladder.step;
    const nextLadderExpanded = !stepChanged
      ? effectiveUi.ladderExpanded
      : unlockedIhcNow && nextLadder.step === 3
        ? effectiveUi.ladderExpanded
        : true;
    setCaseUiState({
      ...effectiveUi,
      caseId: activeCase.id,
      ladder: nextLadder,
      slideMode: unlockedIhcNow ? 'ihc' : effectiveUi.slideMode,
      ihcIndex: unlockedIhcNow ? 0 : effectiveUi.ihcIndex,
      ladderExpanded: nextLadderExpanded,
    });
  }, [activeCase, effectiveUi]);

  const handleUnlockStep = useCallback(
    (targetStep: LadderStep) => {
      if (!activeCase) return;
      const nextLadder = unlockToStep(effectiveUi.ladder, targetStep);
      const unlockedIhcNow =
        !isIhcVisible(effectiveUi.ladder) &&
        isIhcVisible(nextLadder) &&
        activeCase.ihcSlides.length > 0;
      const stepChanged = nextLadder.step !== effectiveUi.ladder.step;
      const nextLadderExpanded = !stepChanged
        ? effectiveUi.ladderExpanded
        : unlockedIhcNow && nextLadder.step === 3
          ? effectiveUi.ladderExpanded
          : true;
      setCaseUiState({
        ...effectiveUi,
        caseId: activeCase.id,
        ladder: nextLadder,
        slideMode: unlockedIhcNow ? 'ihc' : effectiveUi.slideMode,
        ihcIndex: unlockedIhcNow ? 0 : effectiveUi.ihcIndex,
        ladderExpanded: nextLadderExpanded,
      });
    },
    [activeCase, effectiveUi],
  );

  const handleSelectHeIndex = useCallback(
    (index: number) => {
      if (!activeCase) return;
      setCaseUiState({
        ...effectiveUi,
        caseId: activeCase.id,
        heIndex: index,
        slideMode: 'he',
      });
    },
    [activeCase, effectiveUi],
  );

  const handleSelectIhcStain = useCallback(
    (index: number) => {
      if (!activeCase || !isIhcVisible(effectiveUi.ladder)) return;
      setCaseUiState({
        ...effectiveUi,
        caseId: activeCase.id,
        ihcIndex: index,
        slideMode: 'ihc',
      });
    },
    [activeCase, effectiveUi],
  );

  const handleReturnToHe = useCallback(() => {
    if (!activeCase) return;
    setCaseUiState({
      ...effectiveUi,
      caseId: activeCase.id,
      slideMode: 'he',
    });
  }, [activeCase, effectiveUi]);

  const handleToggleLadderExpanded = useCallback(() => {
    if (!activeCase) return;
    setCaseUiState({
      ...effectiveUi,
      caseId: activeCase.id,
      ladderExpanded: !effectiveUi.ladderExpanded,
    });
  }, [activeCase, effectiveUi]);

  const handleToggleReviewFlag = useCallback(() => {
    if (!services || !activeCase) return;
    const existing = Object.prototype.hasOwnProperty.call(
      storeView.state.cases,
      activeCase.id,
    )
      ? storeView.state.cases[activeCase.id]
      : undefined;
    const existingStatus: CaseOutcome = existing?.status ?? 'unseen';
    const currentlyFlagged =
      existingStatus === 'review-again' || existingStatus === 'needed-hints';
    const nextStatus: CaseOutcome = currentlyFlagged ? 'nailed-it' : 'review-again';

    void services.store.recordOutcome({
      caseId: activeCase.id,
      status: nextStatus,
      maxLadderStep: Math.max(
        existing?.maxLadderStep ?? 0,
        effectiveUi.ladder.maxStepReached,
      ),
      usedIhc: Boolean(existing?.usedIhc) || isIhcVisible(effectiveUi.ladder),
    });
  }, [activeCase, effectiveUi.ladder, services, storeView.state.cases]);

  const handleNextCaseAndTrack = useCallback(() => {
    if (!services || !activeCase) return;
    const existingStatus: CaseOutcome = Object.prototype.hasOwnProperty.call(
      storeView.state.cases,
      activeCase.id,
    )
      ? (storeView.state.cases[activeCase.id]?.status ?? 'unseen')
      : 'unseen';
    if (existingStatus === 'unseen') {
      void services.store.recordOutcome({
        caseId: activeCase.id,
        status: 'nailed-it',
        maxLadderStep: effectiveUi.ladder.maxStepReached,
        usedIhc: isIhcVisible(effectiveUi.ladder),
      });
    }
    handleNavigateCase('next');
  }, [activeCase, effectiveUi.ladder, handleNavigateCase, services, storeView.state.cases]);

  const handleRetryPack = useCallback(() => {
    pendingForceRefreshCategoryRef.current = activeCategory;
    setSettledFailure(null);
    setRetryingCategory(activeCategory);
    setReloadTick((n) => n + 1);
  }, [activeCategory]);

  const handleExportBackup = useCallback((): string => {
    if (!services) return '{}';
    return services.store.exportBackupJson();
  }, [services]);

  const handleImportBackup = useCallback(
    async (rawJson: string, mode: ImportBackupMode): Promise<ImportBackupResult> => {
      if (!services) {
        return { ok: false, errors: ['Storage is not ready yet.'] };
      }
      return services.store.importBackupJson(rawJson, { mode });
    },
    [services],
  );

  // Anti-flash startup gate: hold persisted UI behind store.isHydrated()
  if (!storeView.hydrated || !services) {
    return (
      <main
        data-testid="darkroom-startup-skeleton"
        aria-busy="true"
        aria-label="Loading BPMate workspace"
        className="flex h-dvh max-h-dvh w-full flex-col overflow-hidden bg-[#121316] text-[#E5E7EB]"
      >
        <div className="h-12 shrink-0 border-b border-[#2A2D34] bg-[#1A1C20]" />
        <div className="h-9 shrink-0 border-b border-[#2A2D34] bg-[#121316]" />
        <div className="flex h-[44dvh] min-h-[200px] max-h-[58dvh] shrink-0 items-center justify-center border-b border-[#2A2D34] bg-[#121316] sm:h-[54dvh] md:h-[60dvh]">
          <div className="h-8 w-8 animate-pulse rounded-full border border-[#2A2D34] bg-[#1A1C20]" />
        </div>
        <div className="flex-1 bg-[#121316]" />
        <div className="h-14 shrink-0 border-t border-[#2A2D34] bg-[#1A1C20]" />
      </main>
    );
  }

  const ihcVisible = activeCase !== null && isIhcVisible(effectiveUi.ladder);
  const activeIhcSlide = ihcVisible
    ? (activeCase.ihcSlides[effectiveUi.ihcIndex] ?? activeCase.ihcSlides[0] ?? null)
    : null;

  const isRetryingActive = retryingCategory === activeCategory;
  const snapshotErrorForActive =
    !currentPack &&
    !isRetryingActive &&
    packSnapshot.activeCategory === activeCategory &&
    !packSnapshot.loading &&
    packSnapshot.error !== null
      ? packSnapshot.error
      : null;
  const settledErrorForActive =
    !currentPack && !isRetryingActive && settledFailure?.category === activeCategory
      ? settledFailure.error
      : null;
  const activePackError = snapshotErrorForActive ?? settledErrorForActive;

  // Never flash slide-empty-pack-state on Render 1 before loadCategoryPack settles for activeCategory
  const isLoadingActiveCategory = !currentPack && activePackError === null;

  const emptyReason: 'no-pack' | 'empty-filter' | null =
    currentPack === null
      ? activePackError !== null
        ? 'no-pack'
        : null
      : currentPack.cases.length === 0
        ? 'no-pack'
        : filteredCases.length === 0
          ? 'empty-filter'
          : null;

  const difficultyLabel =
    DIFFICULTY_OPTIONS.find((d) => d.value === difficultyFilter)?.label ?? 'All';

  const currentOutcome: CaseOutcome = activeCase
    ? (Object.prototype.hasOwnProperty.call(storeView.state.cases, activeCase.id)
        ? (storeView.state.cases[activeCase.id]?.status ?? 'unseen')
        : 'unseen')
    : 'unseen';
  const isCurrentCaseFlagged =
    currentOutcome === 'review-again' || currentOutcome === 'needed-hints';

  return (
    <div className="flex h-dvh max-h-dvh w-full flex-col overflow-hidden bg-[#121316] text-[#E5E7EB]">
      <HeaderBar
        categoryMeta={activeCategoryMeta}
        activeCaseIndex={activeCaseIndex}
        totalFilteredCases={filteredCases.length}
        difficultyFilter={difficultyFilter}
        reviewQueueCount={reviewQueueCases.length}
        onSelectDifficulty={handleSelectDifficulty}
        onPrevCase={() => handleNavigateCase('prev')}
        onNextCase={() => handleNavigateCase('next')}
        onOpenCategoryMap={() => setCategoryMapOpen(true)}
        onOpenReviewQueue={() => setReviewQueueOpen(true)}
      />

      <ClinicalStemBar
        clinicalStem={activeCase?.clinicalStem ?? null}
        difficulty={activeCase?.difficulty ?? null}
        caseStatus={currentOutcome}
      />

      <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <SlideViewer
          key={`${activeCase?.id ?? 'no-case'}:${caseResetNonce}`}
          heSlides={sortedHeSlides}
          activeHeIndex={effectiveUi.heIndex}
          onSelectHeIndex={handleSelectHeIndex}
          activeSlideMode={effectiveUi.slideMode}
          activeIhcSlide={activeIhcSlide}
          onReturnToHe={handleReturnToHe}
          baseUrl={baseUrl}
          loadingPack={isLoadingActiveCategory}
          packError={activePackError}
          emptyReason={emptyReason}
          categoryLabel={activeCategoryMeta.label}
          difficultyLabel={difficultyLabel}
          onRetryPack={handleRetryPack}
          onShowAllDifficulty={() => handleSelectDifficulty('all')}
          onOpenCategoryMap={() => setCategoryMapOpen(true)}
          ladderExpanded={effectiveUi.ladderExpanded}
        />

        <SignOutLadder
          key={`ladder:${activeCase?.id ?? 'no-case'}:${caseResetNonce}`}
          activeCase={activeCase}
          ladder={effectiveUi.ladder}
          activeSlideMode={effectiveUi.slideMode}
          activeIhcIndex={effectiveUi.ihcIndex}
          expanded={effectiveUi.ladderExpanded}
          onToggleExpanded={handleToggleLadderExpanded}
          onAdvanceStep={handleAdvanceStep}
          onUnlockStep={handleUnlockStep}
          onSelectIhcStain={handleSelectIhcStain}
          onReturnToHe={handleReturnToHe}
        />
      </main>

      <OutcomeBar
        disabled={!activeCase}
        canNavigate={filteredCases.length > 1}
        isFlagged={isCurrentCaseFlagged}
        onPrevCase={() => handleNavigateCase('prev')}
        onToggleReviewFlag={handleToggleReviewFlag}
        onNextCaseAndTrack={handleNextCaseAndTrack}
      />

      <CategoryMapModal
        isOpen={categoryMapOpen}
        activeCategory={activeCategory}
        activeCaseId={activeCase?.id ?? null}
        difficultyFilter={difficultyFilter}
        progressState={storeView.state}
        currentPack={currentPack}
        packLoader={services.loader}
        onClose={() => setCategoryMapOpen(false)}
        onSelectDifficulty={handleSelectDifficulty}
        onSelectCategory={handleSelectCategory}
        onSelectCase={handleJumpToCase}
        onExportBackup={handleExportBackup}
        onImportBackup={handleImportBackup}
      />

      <ReviewQueueModal
        isOpen={reviewQueueOpen}
        queuedCases={reviewQueueCases}
        progressState={storeView.state}
        activeCategory={activeCategory}
        onClose={() => setReviewQueueOpen(false)}
        onSelectCase={handleJumpToCase}
      />
    </div>
  );
}

export default App;
