import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  CATEGORIES,
  createGenerationGuard,
  filterCasesByDifficulty,
  getCategoryProgressSummary,
  type CategoryId,
  type CategoryPack,
  type DifficultyFilter,
  type ProgressState,
} from '../core';
import type {
  CachedCategoryStatus,
  ImportBackupMode,
  ImportBackupResult,
  OfflineCacheProgress,
  PackLoader,
} from '../storage';
import { DIFFICULTY_OPTIONS, getOutcomeLabel } from './slideUtils';

export interface CategoryMapModalProps {
  isOpen: boolean;
  activeCategory: CategoryId;
  activeCaseId: string | null;
  difficultyFilter: DifficultyFilter;
  progressState: ProgressState;
  currentPack: CategoryPack | null;
  packLoader: PackLoader;
  onClose: () => void;
  onSelectDifficulty: (filter: DifficultyFilter) => void;
  onSelectCategory: (category: CategoryId) => void;
  onSelectCase: (category: CategoryId, caseId: string) => void;
  onExportBackup: () => string;
  onImportBackup: (rawJson: string, mode: ImportBackupMode) => Promise<ImportBackupResult>;
}

export function CategoryMapModal({
  isOpen,
  activeCategory,
  activeCaseId,
  difficultyFilter,
  progressState,
  currentPack,
  packLoader,
  onClose,
  onSelectDifficulty,
  onSelectCategory,
  onSelectCase,
  onExportBackup,
  onImportBackup,
}: CategoryMapModalProps) {
  const [cacheStatuses, setCacheStatuses] = useState<
    Partial<Record<CategoryId, CachedCategoryStatus>>
  >({});
  const [downloadingCategory, setDownloadingCategory] = useState<CategoryId | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<OfflineCacheProgress | null>(null);
  const [downloadErrors, setDownloadErrors] = useState<Partial<Record<CategoryId, string>>>(
    {},
  );
  const [expandedCategory, setExpandedCategory] = useState<CategoryId | null>(activeCategory);

  const [importMode, setImportMode] = useState<ImportBackupMode>('merge');
  const [backupJsonInput, setBackupJsonInput] = useState('');
  const [exportedPreview, setExportedPreview] = useState<string | null>(null);
  const [backupMessage, setBackupMessage] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);
  const [importing, setImporting] = useState(false);

  const statusGuardRef = useRef(createGenerationGuard());
  const mountedRef = useRef(true);
  const downloadAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    const guard = statusGuardRef.current;
    return () => {
      mountedRef.current = false;
      guard.invalidate();
      downloadAbortRef.current?.abort();
      downloadAbortRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const gen = statusGuardRef.current.next();
    let cancelled = false;

    void Promise.all(
      CATEGORIES.map(async (cat) => ({
        id: cat.id,
        status: await packLoader.getCachedCategoryStatus(cat.id),
      })),
    ).then((results) => {
      if (cancelled || !mountedRef.current || !statusGuardRef.current.isCurrent(gen)) {
        return;
      }
      const nextMap: Partial<Record<CategoryId, CachedCategoryStatus>> = {};
      for (const item of results) {
        nextMap[item.id] = item.status;
      }
      setCacheStatuses(nextMap);
    });

    return () => {
      cancelled = true;
    };
  }, [isOpen, packLoader]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  const handleDownloadOffline = async (category: CategoryId) => {
    downloadAbortRef.current?.abort();
    const controller = new AbortController();
    downloadAbortRef.current = controller;

    setDownloadingCategory(category);
    setDownloadProgress(null);
    setDownloadErrors((prev) => ({ ...prev, [category]: undefined }));

    const result = await packLoader.cacheCategoryPackOffline(
      category,
      (progress) => {
        if (!mountedRef.current || controller.signal.aborted) return;
        setDownloadProgress(progress);
      },
      { signal: controller.signal },
    );

    if (!mountedRef.current || controller.signal.aborted) {
      return;
    }

    setDownloadingCategory((prev) => (prev === category ? null : prev));
    setDownloadProgress(null);

    if (!result.ok) {
      setDownloadErrors((prev) => ({
        ...prev,
        [category]: result.errors[0] ?? 'Offline download failed',
      }));
    }

    const latestStatus = await packLoader.getCachedCategoryStatus(category);
    if (mountedRef.current) {
      setCacheStatuses((prev) => ({ ...prev, [category]: latestStatus }));
    }
  };

  const handleExport = () => {
    const json = onExportBackup();
    setExportedPreview(json);
    setBackupMessage({
      kind: 'success',
      text: 'Progress backup JSON exported.',
    });

    try {
      if (
        typeof Blob === 'function' &&
        typeof URL !== 'undefined' &&
        typeof URL.createObjectURL === 'function'
      ) {
        const blob = new Blob([json], { type: 'application/json' });
        const objectUrl = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = objectUrl;
        anchor.download = 'bpmate-progress-backup.json';
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        URL.revokeObjectURL(objectUrl);
      }
    } catch {
      // Download trigger is optional in headless environments; preview remains available
    }
  };

  const runImport = async (rawJson: string) => {
    setImporting(true);
    setBackupMessage(null);
    try {
      const result = await onImportBackup(rawJson, importMode);
      if (!mountedRef.current) return;
      if (!result.ok) {
        setBackupMessage({
          kind: 'error',
          text: result.errors.join('; ') || 'Invalid backup JSON payload.',
        });
        return;
      }
      const importedCount = Object.keys(result.state.cases).length;
      setBackupMessage({
        kind: 'success',
        text: `Imported backup (${importMode} mode) with ${importedCount} tracked case${importedCount === 1 ? '' : 's'}.`,
      });
      setBackupJsonInput('');
    } finally {
      if (mountedRef.current) {
        setImporting(false);
      }
    }
  };

  const handleFileImport = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      await runImport(text);
    } catch {
      if (mountedRef.current) {
        setBackupMessage({
          kind: 'error',
          text: 'Could not read selected backup file.',
        });
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-xs sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Category Map"
        data-testid="category-map-modal"
        className="flex max-h-[90dvh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[#2A2D34] bg-[#1A1C20] text-[#E5E7EB] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[#2A2D34] px-4 py-3">
          <div>
            <h2 className="text-base font-semibold tracking-tight">
              Category Map &amp; Offline Packs
            </h2>
            <p className="text-xs text-[#9CA3AF]">
              Browse all 6 breast pathology sign-out categories, download offline packs, or
              back up progress.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Category Map"
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-[#2A2D34] bg-[#121316] text-sm font-semibold text-[#9CA3AF] hover:border-[#4B5563] hover:text-[#E5E7EB]"
          >
            ×
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto p-4">
          {/* Difficulty Filter */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#2A2D34] bg-[#121316] p-3">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#9CA3AF]">
              Active Difficulty Filter
            </span>
            <div role="group" aria-label="Modal difficulty filter" className="flex gap-1">
              {DIFFICULTY_OPTIONS.map((opt) => {
                const active = difficultyFilter === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onSelectDifficulty(opt.value)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                      active
                        ? 'bg-[#E5E7EB] text-[#121316]'
                        : 'border border-[#2A2D34] bg-[#1A1C20] text-[#9CA3AF] hover:text-[#E5E7EB]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 6 Categories */}
          <div className="space-y-2.5">
            {CATEGORIES.map((cat) => {
              const isCurrent = cat.id === activeCategory;
              const knownPack =
                currentPack?.category === cat.id
                  ? currentPack
                  : packLoader.getCachedPack(cat.id);
              const summary = knownPack
                ? getCategoryProgressSummary(knownPack.cases, progressState.cases)
                : null;
              const cachedStatus = cacheStatuses[cat.id];
              const isDownloading = downloadingCategory === cat.id;
              const downloadError = downloadErrors[cat.id];
              const isExpanded = expandedCategory === cat.id;
              const visibleCases = knownPack
                ? filterCasesByDifficulty(knownPack.cases, difficultyFilter)
                : [];

              return (
                <div
                  key={cat.id}
                  data-testid={`category-card-${cat.id}`}
                  className={`rounded-lg border p-3 transition-colors ${
                    isCurrent
                      ? 'border-[#6B7280] bg-[#16181D]'
                      : 'border-[#2A2D34] bg-[#121316]'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-[#E5E7EB]">
                          {cat.label}
                        </h3>
                        {isCurrent && (
                          <span className="rounded bg-[#E5E7EB] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#121316]">
                            Active
                          </span>
                        )}
                        {cachedStatus?.cached && (
                          <span
                            data-testid={`offline-badge-${cat.id}`}
                            className="rounded border border-[#2A2D34] bg-[#1A1C20] px-1.5 py-0.5 text-[10px] font-medium text-[#E5E7EB]"
                          >
                            Cached Offline ({cachedStatus.cachedSlides}/
                            {cachedStatus.totalSlides} slides)
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-[#9CA3AF]">{cat.description}</p>
                      <div className="flex flex-wrap items-center gap-3 pt-0.5 text-[11px] text-[#9CA3AF]">
                        {summary ? (
                          <span>
                            {summary.seen}/{summary.total} seen ({summary.percentComplete}%) ·{' '}
                            {summary.reviewAgain + summary.neededHints} in review
                          </span>
                        ) : (
                          <span>Select category to load cases</span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onSelectCategory(cat.id)}
                        className="rounded-md bg-[#E5E7EB] px-2.5 py-1.5 text-xs font-semibold text-[#121316] hover:bg-white"
                      >
                        {isCurrent ? 'Viewing' : 'Open Category'}
                      </button>

                      <button
                        type="button"
                        disabled={isDownloading}
                        onClick={() => void handleDownloadOffline(cat.id)}
                        aria-label={`Cache ${cat.label} offline`}
                        className="rounded-md border border-[#2A2D34] bg-[#1A1C20] px-2.5 py-1.5 text-xs font-medium text-[#E5E7EB] hover:border-[#4B5563] disabled:opacity-50"
                      >
                        {isDownloading && downloadProgress
                          ? `Caching ${downloadProgress.cachedCount}/${downloadProgress.totalCount}`
                          : isDownloading
                            ? 'Caching…'
                            : cachedStatus?.cached
                              ? 'Refresh Offline'
                              : 'Save Offline'}
                      </button>

                      {knownPack && knownPack.cases.length > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedCategory((prev) => (prev === cat.id ? null : cat.id))
                          }
                          aria-expanded={isExpanded}
                          className="rounded-md border border-[#2A2D34] bg-[#1A1C20] px-2 py-1.5 text-xs font-medium text-[#9CA3AF] hover:text-[#E5E7EB]"
                        >
                          {isExpanded ? 'Hide Cases' : `Cases (${visibleCases.length})`}
                        </button>
                      )}
                    </div>
                  </div>

                  {downloadError && (
                    <p role="alert" className="mt-2 text-xs text-red-400">
                      {downloadError}
                    </p>
                  )}

                  {isExpanded && knownPack && (
                    <div className="mt-3 border-t border-[#2A2D34] pt-2.5">
                      {visibleCases.length === 0 ? (
                        <p className="text-xs text-[#9CA3AF]">
                          No cases match the active difficulty filter in this category.
                        </p>
                      ) : (
                        <ul className="max-h-44 space-y-1 overflow-y-auto pr-1">
                          {visibleCases.map((item, idx) => {
                            const status =
                              progressState.cases[item.id]?.status ?? 'unseen';
                            const isCaseActive = item.id === activeCaseId;
                            return (
                              <li key={item.id}>
                                <button
                                  type="button"
                                  onClick={() => onSelectCase(cat.id, item.id)}
                                  className={`flex w-full items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-left text-xs transition-colors ${
                                    isCaseActive
                                      ? 'border-[#6B7280] bg-[#22252B] text-[#E5E7EB]'
                                      : 'border-[#2A2D34] bg-[#1A1C20] text-[#E5E7EB] hover:border-[#4B5563]'
                                  }`}
                                >
                                  <span className="min-w-0 truncate">
                                    <span className="mr-1.5 font-semibold tabular-nums text-[#9CA3AF]">
                                      #{String(idx + 1).padStart(2, '0')}
                                    </span>
                                    {item.clinicalStem}
                                  </span>
                                  <span className="shrink-0 text-[11px] text-[#9CA3AF]">
                                    {item.difficulty === 'core' ? 'Core' : 'Consult'} ·{' '}
                                    {getOutcomeLabel(status)}
                                  </span>
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* JSON Backup Export / Import */}
          <section
            aria-label="Progress backup"
            className="space-y-3 rounded-lg border border-[#2A2D34] bg-[#121316] p-3.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[#E5E7EB]">
                  Progress Backup (JSON)
                </h3>
                <p className="text-xs text-[#9CA3AF]">
                  Export or restore your fellowship study progress across devices.
                </p>
              </div>
              <button
                type="button"
                onClick={handleExport}
                className="rounded-md border border-[#3B404A] bg-[#22252B] px-3 py-1.5 text-xs font-semibold text-[#E5E7EB] hover:bg-[#2C3038]"
              >
                Export JSON Backup
              </button>
            </div>

            {exportedPreview !== null && (
              <div className="space-y-1">
                <label
                  htmlFor="exported-backup-preview"
                  className="block text-[11px] font-medium text-[#9CA3AF]"
                >
                  Exported Backup JSON
                </label>
                <textarea
                  id="exported-backup-preview"
                  readOnly
                  rows={3}
                  value={exportedPreview}
                  className="w-full rounded-md border border-[#2A2D34] bg-[#1A1C20] p-2 font-mono text-[11px] text-[#E5E7EB]"
                />
              </div>
            )}

            <div className="space-y-2 border-t border-[#2A2D34] pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-[#E5E7EB]">
                  Restore from JSON
                </span>
                <div role="group" aria-label="Import backup mode" className="flex gap-1">
                  <button
                    type="button"
                    aria-pressed={importMode === 'merge'}
                    onClick={() => setImportMode('merge')}
                    className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                      importMode === 'merge'
                        ? 'bg-[#E5E7EB] text-[#121316]'
                        : 'border border-[#2A2D34] bg-[#1A1C20] text-[#9CA3AF]'
                    }`}
                  >
                    Merge
                  </button>
                  <button
                    type="button"
                    aria-pressed={importMode === 'replace'}
                    onClick={() => setImportMode('replace')}
                    className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                      importMode === 'replace'
                        ? 'bg-[#E5E7EB] text-[#121316]'
                        : 'border border-[#2A2D34] bg-[#1A1C20] text-[#9CA3AF]'
                    }`}
                  >
                    Replace
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex cursor-pointer items-center rounded-md border border-[#2A2D34] bg-[#1A1C20] px-2.5 py-1.5 text-xs font-medium text-[#E5E7EB] hover:border-[#4B5563]">
                  <span>Choose JSON File</span>
                  <input
                    type="file"
                    accept=".json,application/json"
                    aria-label="Import backup JSON file"
                    onChange={(e) => void handleFileImport(e)}
                    className="sr-only"
                  />
                </label>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row">
                <textarea
                  aria-label="Paste backup JSON"
                  placeholder="Or paste exported BPMate backup JSON here…"
                  rows={2}
                  value={backupJsonInput}
                  onChange={(e) => setBackupJsonInput(e.target.value)}
                  className="flex-1 rounded-md border border-[#2A2D34] bg-[#1A1C20] p-2 font-mono text-xs text-[#E5E7EB] placeholder:text-[#6B7280]"
                />
                <button
                  type="button"
                  disabled={importing || backupJsonInput.trim().length === 0}
                  onClick={() => void runImport(backupJsonInput)}
                  className="shrink-0 rounded-md bg-[#E5E7EB] px-3 py-2 text-xs font-semibold text-[#121316] hover:bg-white disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {importing ? 'Importing…' : 'Import Backup'}
                </button>
              </div>

              {backupMessage && (
                <div
                  role={backupMessage.kind === 'error' ? 'alert' : 'status'}
                  data-testid="backup-feedback"
                  className={`rounded-md border px-3 py-2 text-xs ${
                    backupMessage.kind === 'error'
                      ? 'border-red-500/40 bg-red-950/30 text-red-300'
                      : 'border-[#3B404A] bg-[#1A1C20] text-[#E5E7EB]'
                  }`}
                >
                  {backupMessage.text}
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
