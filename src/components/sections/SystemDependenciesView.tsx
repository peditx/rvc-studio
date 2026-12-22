import React, {useMemo, useState} from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Download,
  ExternalLink,
  HardDriveDownload,
  Info,
  MinusCircle,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Wrench,
  XCircle,
} from 'lucide-react';
import {
  DEPENDENCY_CATALOG,
  DEPENDENCY_CATEGORIES,
  SYSTEM_PREVIEW_PROFILES,
  applyEightStateShowcase,
  evaluateDependencyForProfile,
} from '../../data/dependencyCatalog';
import {BridgeDispatchResult, rvcBackendBridge} from '../../bridges/rvcBackendBridge';
import {
  DependencyCategory,
  DependencyImportance,
  DependencyLifecycleState,
  DependencyRuntimeView,
  DependencyStatusIndicator,
  RvcFeatureTag,
  SystemProfile,
} from '../../types/rvc';
import {Phase1ReadinessNote, SectionHeader} from '../shared/AudioControls';
import {
  DEPENDENCY_CATEGORY_LOCALE,
  FEATURE_TAG_LOCALE,
  IMPORTANCE_LOCALE,
  LIFECYCLE_LOCALE,
  STATUS_INDICATOR_LOCALE,
  VERIFICATION_STATUS_LOCALE,
  useI18n,
} from '../../i18n/translations';
import {
  DEPENDENCY_CATALOG_FA,
  SYSTEM_PROFILE_LABELS_FA,
  localizeUnprobedText,
} from '../../i18n/catalogFa';

interface SystemDependenciesViewProps {
  activeProfile: SystemProfile;
  dependencyStatuses: import('../../types/rvc').DependencyStatusMap;
  onSelectProfile: (profileId: string) => void;
  onBridgeReceipt: (receipt: BridgeDispatchResult) => void;
}

const FEATURE_FILTER_OPTIONS: Array<'All Features' | RvcFeatureTag> = [
  'All Features',
  'Voice Conversion',
  'Batch Voice Conversion',
  'Real-Time Voice Conversion',
  'Audio Separation (UVR5)',
  'Dataset Preparation',
  'Feature & Pitch Extraction',
  'Model Training',
  'Index Creation',
  'Model Export & Conversion',
];

export function SystemDependenciesView({
  activeProfile,
  dependencyStatuses,
  onSelectProfile,
  onBridgeReceipt,
}: SystemDependenciesViewProps) {
  const {locale, tr} = useI18n();
  const [selectedCategory, setSelectedCategory] = useState<'All' | DependencyCategory>('All');
  const [selectedFeature, setSelectedFeature] = useState<'All Features' | RvcFeatureTag>(
    'All Features'
  );
  const [importanceFilter, setImportanceFilter] = useState<'all' | DependencyImportance>('all');
  const [hideNotRequired, setHideNotRequired] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [showcaseEightStates, setShowcaseEightStates] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [stateOverrides, setStateOverrides] = useState<Record<string, DependencyLifecycleState>>({});

  const evaluatedDependencies = useMemo(() => {
    let list = DEPENDENCY_CATALOG.map((item) => evaluateDependencyForProfile(item, activeProfile));

    if (showcaseEightStates) {
      list = applyEightStateShowcase(list, locale);
    }

    list = list.map((dep) => {
      const override = stateOverrides[dep.item.id];
      if (!override) return dep;
      return applySingleStateOverride(dep, override, locale);
    });

    // Real backend truth always wins over catalog/demo guesses: when the
    // dependency status endpoint has replied for this row, show what is
    // actually installed (or the honest failure detail).
    return list.map((dep) => {
      const real = dependencyStatuses[dep.item.id];
      if (!real) return dep;
      if (real.active) {
        return {...dep, lifecycleState: 'installing' as const, detectedVersion: real.detectedVersion, errorDetails: undefined};
      }
      if (real.verified) {
        return {
          ...dep,
          statusIndicator: 'Installed' as const,
          lifecycleState: 'installed' as const,
          detectedVersion: real.detectedVersion,
          verificationStatus: 'Verified (SHA-256 & Import OK)' as const,
          errorDetails: undefined,
        };
      }
      if (dep.statusIndicator === 'Not Required') return dep;
      return {
        ...dep,
        statusIndicator: dep.item.importance === 'optional' ? ('Optional' as const) : ('Missing' as const),
        lifecycleState: 'not_installed' as const,
        detectedVersion: 'Not installed',
        verificationStatus: 'Pending Verification' as const,
        errorDetails: real.detail ? `Verification failed: ${real.detail}` : undefined,
      };
    });
  }, [activeProfile, showcaseEightStates, stateOverrides, dependencyStatuses, locale]);

  const filteredDependencies = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return evaluatedDependencies.filter((dep) => {
      if (selectedCategory !== 'All' && dep.item.category !== selectedCategory) return false;
      if (
        selectedFeature !== 'All Features' &&
        !dep.item.dependentFeatures.includes(selectedFeature)
      ) {
        return false;
      }
      if (importanceFilter !== 'all' && dep.item.importance !== importanceFilter) return false;
      if (hideNotRequired && dep.statusIndicator === 'Not Required') return false;
      if (q) {
        const fa = DEPENDENCY_CATALOG_FA[dep.item.id];
        const hay = `${dep.item.name} ${dep.item.shortDescription} ${dep.item.whyRequired} ${dep.item.category} ${fa?.name ?? ''} ${fa?.shortDescription ?? ''} ${fa?.whyRequired ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    evaluatedDependencies,
    selectedCategory,
    selectedFeature,
    importanceFilter,
    hideNotRequired,
    searchQuery,
  ]);

  const summaryCounts = useMemo(() => {
    const counts = {
      installed: 0,
      missing: 0,
      updates: 0,
      incompatible: 0,
      notRequired: 0,
    };
    for (const d of evaluatedDependencies) {
      if (d.statusIndicator === 'Installed') counts.installed++;
      else if (d.statusIndicator === 'Missing') counts.missing++;
      else if (d.statusIndicator === 'Update Available') counts.updates++;
      else if (d.statusIndicator === 'Incompatible') counts.incompatible++;
      else if (d.statusIndicator === 'Not Required') counts.notRequired++;
    }
    return counts;
  }, [evaluatedDependencies]);

  const handleProbe = async () => {
    const res = await rvcBackendBridge.probeSystemEnvironment();
    onBridgeReceipt(res);
  };

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({...prev, [id]: !prev[id]}));
  };

  const hardwareSpecs: Array<{label: string; value: string; sub?: string}> = [
    {
      label: tr('Operating System', 'سیستم‌عامل'),
      value: localizeUnprobedText(activeProfile.osVersion, locale),
      sub: `${tr('Arch', 'معماری')}: ${activeProfile.architecture}`,
    },
    {
      label: tr('Processor & SIMD', 'پردازنده و قابلیت‌های SIMD'),
      value: localizeUnprobedText(activeProfile.cpuModel, locale),
      sub: localizeUnprobedText(activeProfile.cpuCapabilities, locale),
    },
    {
      label: tr('System Memory (RAM)', 'حافظه اصلی سیستم (RAM)'),
      value: localizeUnprobedText(activeProfile.ramTotal, locale),
      sub: tr('Host RAM pool', 'حافظه رم سیستم میزبان'),
    },
    {
      label: tr('GPU & VRAM', 'کارت گرافیک و حافظه VRAM'),
      value: localizeUnprobedText(activeProfile.gpuModel, locale),
      sub: `VRAM: ${localizeUnprobedText(activeProfile.vramTotal, locale)} · ${tr('Driver', 'درایور')}: ${localizeUnprobedText(activeProfile.gpuDriverVersion, locale)}`,
    },
    {
      label: tr('Compute Accelerator', 'شتاب‌دهنده پردازش'),
      value: localizeUnprobedText(activeProfile.acceleratorVersion, locale),
      sub: localizeUnprobedText(activeProfile.acceleratorCompatibility, locale),
    },
    {
      label: tr('Python Runtime', 'موتور اجرای پایتون'),
      value: localizeUnprobedText(activeProfile.pythonVersion, locale),
      sub: tr('Bundled CPython 3.12 runtime', 'محیط یکپارچه CPython 3.12'),
    },
    {
      label: tr('PyTorch & TorchAudio', 'نسخه PyTorch و TorchAudio'),
      value: localizeUnprobedText(activeProfile.pytorchVersion, locale),
      sub: `TorchAudio: ${localizeUnprobedText(activeProfile.torchaudioVersion, locale)}`,
    },
    {
      label: tr('FFmpeg & FFprobe', 'وضعیت FFmpeg و FFprobe'),
      value: localizeUnprobedText(activeProfile.ffmpegStatus, locale),
      sub: `FFprobe: ${localizeUnprobedText(activeProfile.ffprobeStatus, locale)}`,
    },
    {
      label: tr('Pretrained RVC Weights', 'وزن‌های پیش‌آموزش‌دیده RVC'),
      value: localizeUnprobedText(activeProfile.pretrainedWeightsStatus, locale),
      sub: 'hubert_base.pt · rmvpe.pt · pretrained_v2',
    },
  ];

  return (
    <div className="space-y-6">
      <SectionHeader
        title={tr('System & Dependencies', 'سیستم و وابستگی‌ها')}
        subtitle={tr(
          'Inspect hardware capabilities, runtime packages, pretrained RVC weights, and platform-specific acceleration compatibility.',
          'بررسی مشخصات سخت‌افزار، پکیج‌های اجرایی، وزن‌های پایه RVC و سازگاری شتاب‌دهنده‌های گرافیکی متناسب با سیستم شما.'
        )}
        actions={
          <button
            type="button"
            onClick={handleProbe}
            className="h-9 px-4 inline-flex items-center gap-2 rounded-md bg-zinc-900 text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{tr('Run System Probe', 'اسکن سخت‌افزار سیستم')}</span>
          </button>
        }
      />

      <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
              <Cpu className="w-4 h-4 text-[#DC4433] shrink-0" />
              <span>
                {tr(
                  'Local Hardware Probe & Dependency Lifecycle',
                  'بررسی سخت‌افزار محلی و وضعیت وابستگی‌ها'
                )}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              {tr(
                'Run System Probe for real local hardware data. Preview profiles only demonstrate interface states and never represent the current machine.',
                'برای داده واقعی سخت‌افزار، اسکن سیستم را اجرا کنید. پروفایل‌های پیش‌نمایش فقط برای نمایش حالت‌های رابط هستند و مشخصات دستگاه فعلی نیستند.'
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <label htmlFor="hw-preview-select" className="sr-only">
              {tr('Hardware Preview Profile', 'پروفایل پیش‌نمایش سخت‌افزار')}
            </label>
            <select
              id="hw-preview-select"
              value={activeProfile.id}
              onChange={(e) => {
                setStateOverrides({});
                onSelectProfile(e.target.value);
              }}
              className="h-9 px-3 text-xs rounded-md bg-zinc-50 dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429] text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-500"
            >
              {activeProfile.id === 'local' && (
                <option value="local">{tr('Current system (probed)', 'سیستم فعلی (بررسی‌شده)')}</option>
              )}
              {SYSTEM_PREVIEW_PROFILES.map((p) => (
                <option key={p.id} value={p.id}>
                  {locale === 'fa' ? SYSTEM_PROFILE_LABELS_FA[p.id] ?? p.label : p.label}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => {
                setStateOverrides({});
                setShowcaseEightStates((v) => !v);
              }}
              className={`h-9 px-3.5 rounded-md text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${
                showcaseEightStates
                  ? 'bg-[#DC4433]/12 border-[#DC4433]/50 text-[#DC4433]'
                  : 'bg-zinc-50 dark:bg-[#16161B] border-zinc-200 dark:border-[#26262D] text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-[#1E1E24]'
              }`}
            >
              {showcaseEightStates
                ? tr('Exit 8-State Gallery', 'خروج از گالری ۸ وضعیت')
                : tr('Preview All 8 States', 'نمایش هر ۸ وضعیت نصب')}
            </button>
          </div>
        </div>
      </div>

      <section aria-label={tr('Detected System Environment', 'محیط سخت‌افزاری سیستم')} className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
            {tr('Detected Hardware & Runtime Environment', 'مشخصات سخت‌افزار و محیط اجرا')}
          </h2>
          <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
            <span>
              {summaryCounts.installed} {tr('Installed', 'نصب‌شده')}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {summaryCounts.missing} {tr('Missing', 'نصب‌نشده')}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {summaryCounts.updates} {tr('Updates', 'بروزرسانی')}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {summaryCounts.incompatible} {tr('Incompatible', 'ناسازگار')}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {summaryCounts.notRequired} {tr('Not Required', 'غیرضروری')}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 border border-zinc-200 dark:border-[#242429] rounded-xl overflow-hidden bg-white dark:bg-[#111114]">
          {hardwareSpecs.map((spec, index) => (
            <div
              key={spec.label}
              className={`p-4 border-zinc-200 dark:border-[#1E1E24] ${
                index < hardwareSpecs.length - 1 ? 'border-b md:border-b' : ''
              } md:odd:border-e xl:border-e xl:nth-[3n]:border-e-0`}
            >
              <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-500">
                {spec.label}
              </div>
              <div dir="ltr" className="mt-1 font-mono text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate text-start">
                {spec.value}
              </div>
              {spec.sub ? (
                <div className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                  {spec.sub}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      </section>

      <section aria-label={tr('Dependency Filters', 'فیلتر وابستگی‌ها')} className="space-y-3">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            <button
              type="button"
              onClick={() => setSelectedCategory('All')}
              className={`h-8 px-3 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                selectedCategory === 'All'
                  ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 font-semibold'
                  : 'bg-white dark:bg-[#111114] border border-zinc-200 dark:border-[#242429] text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
              }`}
            >
              {tr('All Categories', 'همه دسته‌ها')}
            </button>
            {DEPENDENCY_CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                className={`h-8 px-3 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  selectedCategory === cat
                    ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 font-semibold'
                    : 'bg-white dark:bg-[#111114] border border-zinc-200 dark:border-[#242429] text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
                }`}
              >
                {DEPENDENCY_CATEGORY_LOCALE[cat][locale]}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-5 relative">
            <Search className="w-3.5 h-3.5 text-zinc-400 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={tr(
                'Search packages, pretrained weights, CUDA, FFmpeg...',
                'جستجوی پکیج‌ها، وزن‌های مدل، CUDA، FFmpeg...'
              )}
              className="w-full h-9 ps-9 pe-3 text-xs rounded-md bg-white dark:bg-[#111114] border border-zinc-200 dark:border-[#242429] text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-zinc-500"
            />
          </div>

          <div className="md:col-span-3">
            <select
              aria-label={tr('Filter by RVC Feature', 'فیلتر بر اساس قابلیت RVC')}
              value={selectedFeature}
              onChange={(e) =>
                setSelectedFeature(e.target.value as 'All Features' | RvcFeatureTag)
              }
              className="w-full h-9 px-3 text-xs rounded-md bg-white dark:bg-[#111114] border border-zinc-200 dark:border-[#242429] text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-500"
            >
              {FEATURE_FILTER_OPTIONS.map((feat) => (
                <option key={feat} value={feat}>
                  {feat === 'All Features'
                    ? tr('Filter by Feature: All', 'فیلتر قابلیت: همه')
                    : `${tr('Required for:', 'نیاز برای:')} ${FEATURE_TAG_LOCALE[feat][locale]}`}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2">
            <select
              aria-label={tr('Filter by Dependency Importance', 'فیلتر اهمیت وابستگی')}
              value={importanceFilter}
              onChange={(e) =>
                setImportanceFilter(e.target.value as 'all' | DependencyImportance)
              }
              className="w-full h-9 px-3 text-xs rounded-md bg-white dark:bg-[#111114] border border-zinc-200 dark:border-[#242429] text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-500"
            >
              <option value="all">{tr('Importance: All', 'اولویت: همه')}</option>
              <option value="required">{tr('Required Only', 'فقط ضروری‌ها')}</option>
              <option value="recommended">{tr('Recommended', 'پیشنهادی')}</option>
              <option value="hardware_specific">{tr('Hardware-Specific', 'مخصوص سخت‌افزار')}</option>
              <option value="optional">{tr('Optional', 'اختیاری')}</option>
            </select>
          </div>

          <div className="md:col-span-2 flex items-center">
            <label className="inline-flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-400 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={hideNotRequired}
                onChange={(e) => setHideNotRequired(e.target.checked)}
                className="rounded border-zinc-300 dark:border-zinc-600 accent-[#DC4433]"
              />
              <span>{tr('Hide Not Required', 'مخفی کردن غیرضروری‌ها')}</span>
            </label>
          </div>
        </div>
      </section>

      {!activeProfile.isProbed && !showcaseEightStates && (
        <Phase1ReadinessNote
          message={tr(
            'Run System Probe to inspect this machine. Dependency buttons call the local backend; unsupported runtime changes return an explicit error.',
            'برای بررسی همین دستگاه، اسکن سیستم را اجرا کنید. دکمه‌های وابستگی Backend محلی را فراخوانی می‌کنند و تغییرات پشتیبانی‌نشده خطای صریح می‌دهند.'
          )}
        />
      )}

      <section aria-label={tr('Dependency Items', 'فهرست وابستگی‌ها')} className="space-y-3">
        {filteredDependencies.length === 0 ? (
          <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-8 text-center">
            <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
              {tr('No dependencies match your current filters', 'هیچ وابستگی با فیلترهای فعلی مطابقت ندارد')}
            </p>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              {tr(
                'Clear search text or reset category and feature filters to view all RVC dependencies.',
                'عبارت جستجو را پاک کنید یا فیلترهای دسته‌بندی و قابلیت را بازنشانی کنید.'
              )}
            </p>
            <button
              type="button"
              onClick={() => {
                setSelectedCategory('All');
                setSelectedFeature('All Features');
                setImportanceFilter('all');
                setHideNotRequired(false);
                setSearchQuery('');
              }}
              className="mt-4 h-8 px-4 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-[#1B1B21]"
            >
              {tr('Reset Filters', 'بازنشانی فیلترها')}
            </button>
          </div>
        ) : (
          filteredDependencies.map((dep) => {
            const isExpanded =
              Boolean(expandedIds[dep.item.id]) ||
              dep.lifecycleState === 'failed' ||
              dep.lifecycleState === 'compatibility_error' ||
              dep.lifecycleState === 'downloading' ||
              dep.lifecycleState === 'installing';

            return (
              <DependencyRowCard
                key={dep.item.id}
                dep={dep}
                isExpanded={isExpanded}
                onToggleExpand={() => toggleExpand(dep.item.id)}
                onPreviewLifecycleChange={(nextState) =>
                  setStateOverrides((prev) => ({...prev, [dep.item.id]: nextState}))
                }
                onClearOverride={() =>
                  setStateOverrides((prev) => {
                    const copy = {...prev};
                    delete copy[dep.item.id];
                    return copy;
                  })
                }
                hasOverride={Boolean(stateOverrides[dep.item.id])}
                onBridgeReceipt={onBridgeReceipt}
              />
            );
          })
        )}
      </section>
    </div>
  );
}

interface DependencyRowCardProps {
  dep: DependencyRuntimeView;
  isExpanded: boolean;
  onToggleExpand: () => void;
  onPreviewLifecycleChange: (state: DependencyLifecycleState) => void;
  onClearOverride: () => void;
  hasOverride: boolean;
  onBridgeReceipt: (receipt: BridgeDispatchResult) => void;
}

function DependencyRowCard({
  dep,
  isExpanded,
  onToggleExpand,
  onPreviewLifecycleChange,
  onClearOverride,
  hasOverride,
  onBridgeReceipt,
}: DependencyRowCardProps) {
  const {locale, tr} = useI18n();
  const {item} = dep;
  const faItem = DEPENDENCY_CATALOG_FA[item.id];
  const displayName = locale === 'fa' && faItem ? faItem.name : item.name;
  const displayShortDesc =
    locale === 'fa' && faItem ? faItem.shortDescription : item.shortDescription;
  const displayWhyRequired =
    locale === 'fa' && faItem ? faItem.whyRequired : item.whyRequired;
  const displaySourceLabel =
    locale === 'fa' && faItem ? faItem.downloadSourceLabel : item.downloadSourceLabel;

  const [manualWheelPath, setManualWheelPath] = useState('');
  const [manualIndexUrl, setManualIndexUrl] = useState('');
  const installOptions = () => {
    const paths = manualWheelPath.split(/[;,\n]/).map((v) => v.trim()).filter(Boolean);
    const options: {localWheelPaths?: string[]; indexUrl?: string} = {};
    if (paths.length) options.localWheelPaths = paths;
    if (manualIndexUrl.trim()) options.indexUrl = manualIndexUrl.trim();
    return Object.keys(options).length ? options : undefined;
  };

  const handleDownload = async () => {
    const res = await rvcBackendBridge.downloadDependency(
      item.id,
      item.downloadSourceUrl,
      item.destinationPath
    );
    onBridgeReceipt(res);
  };

  const handleInstall = async () => {
    const res = await rvcBackendBridge.installDependency(item.id, installOptions());
    onBridgeReceipt(res);
  };

  const handleUpdateOrRepair = async () => {
    const res = await rvcBackendBridge.updateOrRepairDependency(item.id, installOptions());
    onBridgeReceipt(res);
  };

  const handleVerify = async () => {
    const res = await rvcBackendBridge.verifyDependency(item.id);
    onBridgeReceipt(res);
  };

  const handleCancel = async () => {
    const res = await rvcBackendBridge.cancelDependencyOperation(item.id);
    onBridgeReceipt(res);
  };

  return (
    <article
      className={`studio-panel rounded-xl border transition-colors bg-white dark:bg-[#111114] ${
        dep.statusIndicator === 'Not Required'
          ? 'border-zinc-200/80 dark:border-[#1E1E24] opacity-75'
          : 'border-zinc-200 dark:border-[#242429]'
      }`}
    >
      <div className="p-4 sm:p-5 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {displayName}
              </h3>
              <span aria-hidden="true" className="text-zinc-300 dark:text-zinc-700">
                ·
              </span>
              <span className="text-xs font-medium text-zinc-600 dark:text-zinc-300">
                {IMPORTANCE_LOCALE[item.importance][locale]}
              </span>
              <span aria-hidden="true" className="text-zinc-300 dark:text-zinc-700">
                ·
              </span>
              <span className="text-xs text-zinc-500 dark:text-zinc-400">
                {DEPENDENCY_CATEGORY_LOCALE[item.category][locale]}
              </span>
            </div>

            <p className="text-xs text-zinc-700 dark:text-zinc-300 leading-relaxed">
              {displayShortDesc}
            </p>

            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-zinc-500 dark:text-zinc-400">
              <span>
                {tr('Required:', 'نسخه مورد نیاز:')}{' '}
                <span dir="ltr" className="font-mono text-zinc-700 dark:text-zinc-200">
                  {item.requiredVersionRange}
                </span>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {tr('Detected:', 'نسخه شناسایی‌شده:')}{' '}
                <span dir="ltr" className="font-mono text-zinc-700 dark:text-zinc-200">
                  {localizeUnprobedText(dep.detectedVersion, locale)}
                </span>
              </span>
              <span aria-hidden="true">·</span>
              <span dir="ltr" className="font-mono tabular-nums">{item.downloadSizeLabel}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <StatusBadge status={dep.statusIndicator} lifecycleState={dep.lifecycleState} />

            {(dep.lifecycleState === 'not_installed' ||
              dep.lifecycleState === 'ready_to_install') &&
              dep.statusIndicator !== 'Not Required' && (
                <>
                  <button
                    type="button"
                    onClick={handleDownload}
                    className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] bg-zinc-50 dark:bg-[#16161B] text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-[#1E1E24] transition-colors whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{tr('Download', 'دانلود')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleInstall}
                    className="h-8 px-3.5 inline-flex items-center gap-1.5 rounded-md bg-zinc-900 text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white text-xs font-semibold transition-colors whitespace-nowrap"
                  >
                    <HardDriveDownload className="w-3.5 h-3.5" />
                    <span>{tr('Install', 'نصب')}</span>
                  </button>
                </>
              )}

            {(dep.lifecycleState === 'downloading' || dep.lifecycleState === 'installing') && (
              <button
                type="button"
                onClick={handleCancel}
                className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-red-500/35 bg-red-500/10 text-xs font-medium text-red-700 dark:text-red-300 hover:bg-red-500/15 transition-colors whitespace-nowrap"
              >
                <XCircle className="w-3.5 h-3.5" />
                <span>{tr('Cancel', 'لغو')}</span>
              </button>
            )}

            {dep.lifecycleState === 'installed' && (
              <>
                <button
                  type="button"
                  onClick={handleVerify}
                  className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] bg-zinc-50 dark:bg-[#16161B] text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-[#1E1E24] transition-colors whitespace-nowrap"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>{tr('Verify', 'بررسی سلامت')}</span>
                </button>
                <button
                  type="button"
                  onClick={handleUpdateOrRepair}
                  className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] bg-zinc-50 dark:bg-[#16161B] text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-[#1E1E24] transition-colors whitespace-nowrap"
                >
                  <Wrench className="w-3.5 h-3.5" />
                  <span>{tr('Repair', 'تعمیر')}</span>
                </button>
              </>
            )}

            {dep.lifecycleState === 'update_available' && (
              <button
                type="button"
                onClick={handleUpdateOrRepair}
                className="h-8 px-3.5 inline-flex items-center gap-1.5 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-xs font-semibold transition-colors whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{tr('Update', 'بروزرسانی')}</span>
              </button>
            )}

            {dep.lifecycleState === 'failed' && (
              <>
                <button
                  type="button"
                  onClick={handleInstall}
                  className="h-8 px-3.5 inline-flex items-center gap-1.5 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-xs font-semibold transition-colors whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>{tr('Retry Install', 'تلاش مجدد')}</span>
                </button>
                <button
                  type="button"
                  onClick={handleCancel}
                  className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-[#1B1B21] whitespace-nowrap"
                >
                  <span>{tr('Cancel', 'لغو')}</span>
                </button>
              </>
            )}

            {dep.lifecycleState === 'compatibility_error' && (
              <button
                type="button"
                onClick={handleUpdateOrRepair}
                className="h-8 px-3.5 inline-flex items-center gap-1.5 rounded-md border border-red-500/40 bg-red-500/10 text-xs font-medium text-red-700 dark:text-red-300 hover:bg-red-500/15 transition-colors whitespace-nowrap"
              >
                <Wrench className="w-3.5 h-3.5" />
                <span>{tr('Repair / Switch Build', 'تعمیر / تغییر نسخه')}</span>
              </button>
            )}

            <button
              type="button"
              onClick={onToggleExpand}
              aria-expanded={isExpanded}
              className="h-8 px-2.5 inline-flex items-center gap-1 rounded-md border border-zinc-200 dark:border-[#242429] text-xs text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-colors"
            >
              <span>{tr('Details', 'جزئیات')}</span>
              {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        {(dep.lifecycleState === 'downloading' ||
          dep.lifecycleState === 'installing' ||
          dep.lifecycleState === 'failed') && (
          <div className="pt-2 space-y-2 border-t border-zinc-100 dark:border-[#1E1E24]">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <ProgressTrack
                label={tr('Download Progress', 'پیشرفت دانلود')}
                percent={dep.downloadProgress}
                tone={dep.lifecycleState === 'failed' && dep.downloadProgress < 100 ? 'error' : 'signal'}
              />
              <ProgressTrack
                label={tr('Installation Progress', 'پیشرفت نصب')}
                percent={dep.installProgress}
                tone={dep.lifecycleState === 'failed' ? 'error' : 'emerald'}
              />
            </div>
          </div>
        )}

        {dep.errorDetails && (
          <div className="rounded-md border border-red-500/30 bg-red-500/8 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300 flex items-start gap-2.5">
            <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0" />
            <div className="space-y-0.5">
              <div className="font-semibold">
                {dep.lifecycleState === 'compatibility_error'
                  ? tr('Compatibility Error Details', 'جزئیات خطای سازگاری')
                  : tr('Installation Error Details', 'جزئیات خطای نصب')}
              </div>
              <p className="leading-relaxed opacity-95">{dep.errorDetails}</p>
            </div>
          </div>
        )}

        {isExpanded && (
          <div className="pt-3 border-t border-zinc-100 dark:border-[#1E1E24] grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-3 text-xs">
            <div className="space-y-2">
              <div>
                <span className="text-zinc-500 dark:text-zinc-400">
                  {tr('Why Required:', 'علت نیاز:')}{' '}
                </span>
                <span className="text-zinc-800 dark:text-zinc-200">{displayWhyRequired}</span>
              </div>
              <div>
                <span className="text-zinc-500 dark:text-zinc-400">
                  {tr('Used by Features:', 'مورد استفاده در بخش‌های:')}{' '}
                </span>
                <span className="text-zinc-800 dark:text-zinc-200">
                  {item.dependentFeatures
                    .map((f) => FEATURE_TAG_LOCALE[f][locale])
                    .join(' · ')}
                </span>
              </div>
              <div>
                <span className="text-zinc-500 dark:text-zinc-400">
                  {tr('System Compatibility:', 'سازگاری سیستم:')}{' '}
                </span>
                <span className="text-zinc-800 dark:text-zinc-200">
                  {localizeUnprobedText(dep.compatibilityNote, locale)}
                </span>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-zinc-500 dark:text-zinc-400">
                  {tr('Download Source:', 'منبع دانلود:')}{' '}
                </span>
                <a
                  href={item.downloadSourceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[#DC4433] hover:underline"
                >
                  <span>{displaySourceLabel}</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
              <div>
                <span className="text-zinc-500 dark:text-zinc-400">
                  {tr('Destination Path:', 'مسیر مقصد:')}{' '}
                </span>
                <code dir="ltr" className="font-mono text-[11px] text-zinc-800 dark:text-zinc-200">
                  {item.destinationPath}
                </code>
              </div>
              <div>
                <span className="text-zinc-500 dark:text-zinc-400">
                  {tr('Verification Status:', 'وضعیت تأیید سلامت:')}{' '}
                </span>
                <span className="text-zinc-800 dark:text-zinc-200">
                  {VERIFICATION_STATUS_LOCALE[dep.verificationStatus][locale]}
                </span>
              </div>

              <div className="pt-2 space-y-2 rounded-md border border-zinc-200 dark:border-[#26262D] p-2.5">
                <p className="text-[11px] font-semibold text-zinc-700 dark:text-zinc-200">
                  {tr('Install options (user controlled)', 'گزینههای نصب (تحت کنترل کاربر)')}
                </p>
                <label className="block space-y-1">
                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    {tr('Local wheel files (.whl, separated by ;)', 'فایل‌های wheel محلی (جدا شده با ؛)')}
                  </span>
                  <input
                    type="text"
                    value={manualWheelPath}
                    onChange={(e) => setManualWheelPath(e.target.value)}
                    placeholder="E:\\ai\\cuda-wheels\\torch-2.4.1+cu124...whl"
                    className="w-full h-8 px-2 text-[11px] font-mono rounded-md bg-zinc-50 dark:bg-[#09090B] border border-zinc-200 dark:border-[#26262D] text-zinc-900 dark:text-zinc-100"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    {tr('Custom pip index (empty = your pip.ini / PyTorch index)', 'ایندکس pip دلخواه (خالی = pip.ini شما / ایندکس PyTorch)')}
                  </span>
                  <input
                    type="text"
                    value={manualIndexUrl}
                    onChange={(e) => setManualIndexUrl(e.target.value)}
                    placeholder="https://mirror.example.com/simple"
                    className="w-full h-8 px-2 text-[11px] font-mono rounded-md bg-zinc-50 dark:bg-[#09090B] border border-zinc-200 dark:border-[#26262D] text-zinc-900 dark:text-zinc-100"
                  />
                </label>
                <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                  {tr(
                    'Leave empty to use your pip.ini mirror with bounded retries. Local wheels skip the network entirely.',
                    'برای استفاده از آینهٔ pip.ini با تعداد تلاش محدود، خالی بگذارید. wheel محلی کاملاً بدون شبکه نصب میشود.'
                  )}
                </p>
              </div>

              <div className="pt-1 flex flex-wrap items-center gap-2">
                <label
                  htmlFor={`preview-state-${item.id}`}
                  className="text-[11px] text-zinc-500 dark:text-zinc-400"
                >
                  {tr('Inspect UI State:', 'بررسی وضعیت بصری:')}
                </label>
                <select
                  id={`preview-state-${item.id}`}
                  value={dep.lifecycleState}
                  onChange={(e) =>
                    onPreviewLifecycleChange(e.target.value as DependencyLifecycleState)
                  }
                  className="h-7 px-2 text-[11px] rounded bg-zinc-50 dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429] text-zinc-800 dark:text-zinc-200"
                >
                  {(Object.keys(LIFECYCLE_LOCALE) as DependencyLifecycleState[]).map((st) => (
                    <option key={st} value={st}>
                      {LIFECYCLE_LOCALE[st][locale]}
                    </option>
                  ))}
                </select>
                {hasOverride && (
                  <button
                    type="button"
                    onClick={onClearOverride}
                    className="text-[11px] text-[#DC4433] hover:underline"
                  >
                    {tr('Reset', 'بازنشانی')}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </article>
  );
}

function StatusBadge({
  status,
  lifecycleState,
}: {
  status: DependencyStatusIndicator;
  lifecycleState: DependencyLifecycleState;
}) {
  const {locale, tr} = useI18n();

  if (lifecycleState === 'downloading') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#DC4433] whitespace-nowrap">
        <Download className="w-3.5 h-3.5" />
        <span>{tr('Downloading', 'در حال دانلود')}</span>
      </span>
    );
  }
  if (lifecycleState === 'installing') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#DC4433] whitespace-nowrap">
        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
        <span>{tr('Installing', 'در حال نصب')}</span>
      </span>
    );
  }
  if (lifecycleState === 'failed') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-600 dark:text-red-400 whitespace-nowrap">
        <XCircle className="w-3.5 h-3.5" />
        <span>{tr('Install Failed', 'نصب ناموفق')}</span>
      </span>
    );
  }

  switch (status) {
    case 'Installed':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>{STATUS_INDICATOR_LOCALE[status][locale]}</span>
        </span>
      );
    case 'Missing':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-600 dark:text-red-400 whitespace-nowrap">
          <AlertTriangle className="w-3.5 h-3.5" />
          <span>{STATUS_INDICATOR_LOCALE[status][locale]}</span>
        </span>
      );
    case 'Update Available':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#DC4433] whitespace-nowrap">
          <RefreshCw className="w-3.5 h-3.5" />
          <span>{STATUS_INDICATOR_LOCALE[status][locale]}</span>
        </span>
      );
    case 'Incompatible':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-600 dark:text-red-400 whitespace-nowrap">
          <ShieldAlert className="w-3.5 h-3.5" />
          <span>{STATUS_INDICATOR_LOCALE[status][locale]}</span>
        </span>
      );
    case 'Optional':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-400 whitespace-nowrap">
          <Info className="w-3.5 h-3.5" />
          <span>{STATUS_INDICATOR_LOCALE[status][locale]}</span>
        </span>
      );
    case 'Not Required':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 dark:text-zinc-600 whitespace-nowrap">
          <MinusCircle className="w-3.5 h-3.5" />
          <span>{STATUS_INDICATOR_LOCALE[status][locale]}</span>
        </span>
      );
  }
}

function ProgressTrack({
  label,
  percent,
  tone,
}: {
  label: string;
  percent: number;
  tone: 'signal' | 'emerald' | 'error';
}) {
  const barColor =
    tone === 'error'
      ? 'bg-red-500'
      : tone === 'emerald'
      ? 'bg-emerald-500'
      : 'bg-[#DC4433]';

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-zinc-600 dark:text-zinc-400">{label}</span>
        <span dir="ltr" className="font-mono text-zinc-800 dark:text-zinc-200 tabular-nums">
          {percent}%
        </span>
      </div>
      <div dir="ltr" className="h-1.5 w-full rounded-full bg-zinc-100 dark:bg-[#1E1E24] overflow-hidden">
        <div
          className={`h-full ${barColor} transition-all duration-200`}
          style={{width: `${percent}%`}}
        />
      </div>
    </div>
  );
}

function applySingleStateOverride(
  dep: DependencyRuntimeView,
  state: DependencyLifecycleState,
  locale: 'en' | 'fa'
): DependencyRuntimeView {
  const isFa = locale === 'fa';
  switch (state) {
    case 'not_installed':
      return {
        ...dep,
        lifecycleState: state,
        statusIndicator: dep.item.importance === 'optional' ? 'Optional' : 'Missing',
        downloadProgress: 0,
        installProgress: 0,
        verificationStatus: 'Awaiting Backend',
        errorDetails: undefined,
      };
    case 'ready_to_install':
      return {
        ...dep,
        lifecycleState: state,
        statusIndicator: 'Missing',
        downloadProgress: 0,
        installProgress: 0,
        verificationStatus: 'Awaiting Backend',
        detectedVersion: isFa ? 'آماده در صف نصب' : 'Ready in queue',
        errorDetails: undefined,
      };
    case 'downloading':
      return {
        ...dep,
        lifecycleState: state,
        statusIndicator: 'Missing',
        downloadProgress: 58,
        installProgress: 0,
        verificationStatus: 'Pending Verification',
        detectedVersion: isFa ? 'در حال دانلود بسته' : 'Downloading artifact',
        errorDetails: undefined,
      };
    case 'installing':
      return {
        ...dep,
        lifecycleState: state,
        statusIndicator: 'Missing',
        downloadProgress: 100,
        installProgress: 74,
        verificationStatus: 'Pending Verification',
        detectedVersion: isFa ? 'در حال نصب پکیج' : 'Installing package',
        errorDetails: undefined,
      };
    case 'installed':
      return {
        ...dep,
        lifecycleState: state,
        statusIndicator: 'Installed',
        downloadProgress: 100,
        installProgress: 100,
        verificationStatus: 'Verified (SHA-256 & Import OK)',
        detectedVersion: isFa ? 'تأیید و فعال' : 'Verified active',
        errorDetails: undefined,
      };
    case 'failed':
      return {
        ...dep,
        lifecycleState: state,
        statusIndicator: 'Missing',
        downloadProgress: 100,
        installProgress: 42,
        verificationStatus: 'Verification Failed',
        detectedVersion: isFa ? 'نصب متوقف شد' : 'Install aborted',
        errorDetails: isFa
          ? 'پیش‌نمایش خطای فاز ۱: بررسی صحت فایل یا استخراج پکیج ناموفق بود. برای آزمایش ارسال دستور، روی «تلاش مجدد» کلیک کنید.'
          : 'Simulated Phase 1 UI preview error: integrity verification or pip wheel extraction failed. Click Retry Install to test dispatch.',
      };
    case 'update_available':
      return {
        ...dep,
        lifecycleState: state,
        statusIndicator: 'Update Available',
        downloadProgress: 0,
        installProgress: 0,
        verificationStatus: 'Verified (SHA-256 & Import OK)',
        detectedVersion: isFa ? 'نصب‌شده (بروزرسانی موجود)' : 'Installed (Update available)',
        errorDetails: undefined,
      };
    case 'compatibility_error':
      return {
        ...dep,
        lifecycleState: state,
        statusIndicator: 'Incompatible',
        downloadProgress: 0,
        installProgress: 0,
        verificationStatus: 'Incompatible Build',
        detectedVersion: isFa ? 'عدم تطابق نسخه اجرا' : 'Runtime mismatch',
        errorDetails: isFa
          ? 'پیش‌نمایش خطای فاز ۱: نسخه درایور گرافیکی یا ABI با بازه نسخه مورد نیاز این پکیج سازگار نیست.'
          : 'Simulated Phase 1 UI preview error: binary ABI or GPU driver version does not satisfy required version range.',
      };
  }
}
