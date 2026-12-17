export type CategoryId =
  | 'mimics'
  | 'intraductal-lobular'
  | 'papillary'
  | 'invasive-special'
  | 'fibroepithelial-spindle'
  | 'biomarkers-other';

export interface CategoryMeta {
  id: CategoryId;
  slug: string;
  label: string;
  shortLabel: string;
  description: string;
  packPath: string;
}

export const CATEGORIES: readonly CategoryMeta[] = [
  {
    id: 'mimics',
    slug: 'mimics',
    label: 'Benign Mimics of Malignancy',
    shortLabel: 'Mimics',
    description:
      'Sclerosing adenosis, microglandular adenosis, radial scar, collagenous spherulosis, and radiation atypia.',
    packPath: '/packs/mimics.json',
  },
  {
    id: 'intraductal-lobular',
    slug: 'intraductal-lobular',
    label: 'Intraductal & Lobular Proliferations',
    shortLabel: 'Intraductal/Lobular',
    description:
      'UDH, FEA, ADH, DCIS patterns, ALH, LCIS (classic, florid, pleomorphic), and Pagetoid spread.',
    packPath: '/packs/intraductal-lobular.json',
  },
  {
    id: 'papillary',
    slug: 'papillary',
    label: 'Papillary Lesions',
    shortLabel: 'Papillary',
    description:
      'Intraductal papilloma, papilloma with atypia/DCIS, encapsulated papillary carcinoma, and solid papillary carcinoma.',
    packPath: '/packs/papillary.json',
  },
  {
    id: 'invasive-special',
    slug: 'invasive-special',
    label: 'Invasive & Special Types',
    shortLabel: 'Invasive/Special',
    description:
      'Invasive carcinoma NST, invasive lobular, tubular, mucinous, cribriform, adenoid cystic, and secretory carcinoma.',
    packPath: '/packs/invasive-special.json',
  },
  {
    id: 'fibroepithelial-spindle',
    slug: 'fibroepithelial-spindle',
    label: 'Fibroepithelial & Spindle Cell Lesions',
    shortLabel: 'Fibroepithelial/Spindle',
    description:
      'Fibroadenoma variants, benign/borderline/malignant phyllodes tumor, PASH, myofibroblastoma, and metaplastic spindle lesions.',
    packPath: '/packs/fibroepithelial-spindle.json',
  },
  {
    id: 'biomarkers-other',
    slug: 'biomarkers-other',
    label: 'Biomarkers & Other Entities',
    shortLabel: 'Biomarkers/Other',
    description:
      'ER/PR/HER2 ASCO-CAP scoring edge cases, Ki-67, triple-negative/apocrine pitfalls, and uncommon stromal or vascular lesions.',
    packPath: '/packs/biomarkers-other.json',
  },
] as const;

export const CATEGORY_IDS: readonly CategoryId[] = CATEGORIES.map((c) => c.id);
export const DEFAULT_CATEGORY_ID: CategoryId = 'mimics';

export type Difficulty = 'core' | 'consult';
export type DifficultyFilter = 'core' | 'consult' | 'all';

export type SlidePower = 'low' | 'medium' | 'high';

export interface HeSlide {
  power: SlidePower;
  magnificationLabel?: string;
  url: string;
  width: number;
  height: number;
  attribution: string;
  license: string;
  sourceUrl: string;
}

export interface IhcSlide {
  stain: string;
  url: string;
  width: number;
  height: number;
  interpretation: string;
  attribution: string;
  license: string;
  sourceUrl: string;
}

export interface Differential {
  entity: string;
  distinguishingFeatures: string;
}

export interface CaseReference {
  citation: string;
  url?: string;
}

export interface CaseClues {
  architecture: string;
  cytology: string;
}

export interface PathologyCase {
  id: string;
  category: CategoryId;
  difficulty: Difficulty;
  order: number;
  clinicalStem: string;
  heSlides: HeSlide[];
  ihcSlides: IhcSlide[];
  clues: CaseClues;
  diagnosis: string;
  differentials: Differential[];
  criteria: string[];
  signOutPearl: string;
  references: CaseReference[];
}

export interface CategoryPack {
  schemaVersion: 1;
  category: CategoryId;
  title: string;
  updatedAt: string;
  cases: PathologyCase[];
}

export type CaseOutcome = 'unseen' | 'review-again' | 'needed-hints' | 'nailed-it';

export interface CaseProgress {
  caseId: string;
  status: CaseOutcome;
  maxLadderStep: number;
  usedIhc: boolean;
  updatedAt: number;
}

export interface AppSettings {
  difficultyFilter: DifficultyFilter;
  activeCategory: CategoryId;
}

export interface ProgressState {
  schemaVersion: 1;
  cases: Record<string, CaseProgress>;
  settings: AppSettings;
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: string[] };
