import React, {useEffect, useMemo, useState} from 'react';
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
  STATUS_INDICATOR_LOCALE,
  VERIFICATION_STATUS_LOCALE,
  useI18n,
} from '../../i18n/translations';
import {DEPENDENCY_CATALOG_FA, localizeUnprobedText} from '../../i18n/catalogFa';

interface SystemDependenciesViewProps {
  activeProfile: SystemProfile;
  dependencyStatuses: import('../../types/rvc').DependencyStatusMap;
  onBridgeReceipt: (receipt: BridgeDispatchResult) => void;
  probeState?: 'idle' | 'running' | 'done' | 'failed';
  probeError?: string;
  onProbe?: () => Promise<void> | void;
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
  onBridgeReceipt,
  probeState = 'idle',
  probeError = '',
  onProbe,
}: SystemDependenciesViewProps) {
  const {locale, tr} = useI18n();
  const [selectedCategory, setSelectedCategory] = useState<'All' | DependencyCategory>('All');
  const [selectedFeature, setSelectedFeature] = useState<'All Features' | RvcFeatureTag>(
    'All Features'
  );
  const [importanceFilter, setImportanceFilter] = useState<'all' | DependencyImportance>('all');
  const [hideNotRequired, setHideNotRequired] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const evaluatedDependencies = useMemo(() => {
    const list = DEPENDENCY_CATALOG.map((item) =>
      evaluateDependencyForProfile(item, activeProfile)
    );

    // Installed/missing truth comes only from the backend dependency
    // status endpoint. The backend check is presence on disk (files or
    // package metadata), not a checksum or import test, and the label
    // says exactly that.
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
          verificationStatus: 'Checked on Disk by Backend' as const,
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
        errorDetails: real.lastError
          ? real.lastError
          : real.detail
            ? `${tr('Not installed yet', 'هنوز نصب نشده')}: ${real.detail}`
            : undefined,
      };
    });
  }, [activeProfile, dependencyStatuses, tr]);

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
    const counts = {installed: 0, missing: 0, notRequired: 0};
    for (const d of evaluatedDependencies) {
      if (d.statusIndicator === 'Installed') counts.installed++;
      else if (d.statusIndicator === 'Missing') counts.missing++;
      else if (d.statusIndicator === 'Not Required') counts.notRequired++;
    }
    return counts;
  }, [evaluatedDependencies]);

  const handleProbe = async () => {
    if (onProbe) {
      await onProbe();
      return;
    }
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
      sub: 'hubert_base · astraf0.pt · pretrained_v2',
    },
  ];

  const [installAllBusy, setInstallAllBusy] = useState(false);
  const [includeOptional, setIncludeOptional] = useState(false);
  const [includeGpu, setIncludeGpu] = useState(false);
  const [installProgress, setInstallProgress] = useState('');

  useEffect(() => {
    if (!installAllBusy) return;
    const timer = setInterval(() => {
      void (async () => {
        const res = await rvcBackendBridge.dependencyProgress();
        const payload = res.payloadPreview as {
          installAll?: {state?: string; current?: string; completed?: Array<{dependencyId: string; detail: string}>; failed?: Array<{dependencyId: string; error: string}>; optionalFailed?: Array<{dependencyId: string; error: string}>; total?: number};
          operations?: Record<string, {file?: string; percent?: number | null; detail?: string; downloadedBytes?: number; totalBytes?: number | null}>;
        } | undefined;
        const plan = payload?.installAll;
        const operation = Object.values(payload?.operations ?? {})[0];
        setInstallProgress(
          [
            plan?.current ? `${plan.current} (${(plan.completed?.length ?? 0) + 1}/${plan.total ?? '?'})` : '',
            operation?.file ?? '',
            operation?.percent != null ? `${operation.percent}%` : '',
            operation?.totalBytes ? `${Math.round((operation.downloadedBytes ?? 0) / 1048576)}/${Math.round(operation.totalBytes / 1048576)} MB` : '',
            operation?.detail ?? '',
          ].filter(Boolean).join(' · ')
        );
        if (plan && plan.state !== 'running' && plan.state !== 'cancelling') {
          setInstallAllBusy(false);
          const failures = [...(plan.failed ?? []), ...(plan.optionalFailed ?? [])]
            .map((entry) => `${entry.dependencyId}: ${entry.error}`)
            .join(' · ');
          setInstallProgress(
            plan.state === 'succeeded'
              ? tr('All required dependencies installed and verified.', 'همه‌ی وابستگی‌های لازم نصب و راستی‌آزمایی شدند.') +
                (failures ? ` ${tr('Optional failures', 'شکست‌های اختیاری')}: ${failures}` : '')
              : `${tr('Some dependencies failed; the rest were still installed. Real causes', 'بعضی وابستگی‌ها شکست خوردند؛ بقیه نصب شدند. علت واقعی')}: ${failures || plan.state}`
          );
        }
      })();
    }, 1500);
    return () => clearInterval(timer);
  }, [installAllBusy]);

  const handleInstallAll = async () => {
    const res = await rvcBackendBridge.installAllDependencies(includeOptional, includeGpu);
    onBridgeReceipt(res);
    if (res.accepted) setInstallAllBusy(true);
  };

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
            disabled={probeState === 'running'}
            className="h-9 px-4 inline-flex items-center gap-2 rounded-md bg-zinc-900 text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${probeState === 'running' ? 'animate-spin' : ''}`} />
            <span>
              {probeState === 'running'
                ? tr('Detecting hardware…', 'در حال شناسایی سخت‌افزار…')
                : tr('Refresh System Probe', 'تازه‌کردن اسکن سخت‌افزار')}
            </span>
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
                'Hardware is detected automatically when the app opens; dependency states below come from the local backend check of this machine.',
                'سخت‌افزار هنگام بازشدن برنامه خودکار شناسایی می‌شود؛ وضعیت وابستگی‌های زیر از بررسی بک‌اند محلی همین دستگاه می‌آید.'
              )}
            </p>
          </div>

        </div>
        {probeState === 'running' && (
          <p role="status" className="text-xs text-zinc-600 dark:text-zinc-300">
            {tr(
              'Detecting CPU, RAM, GPU, accelerator, Python/PyTorch, FFmpeg and pretrained weights…',
              'در حال شناسایی پردازنده، حافظه، کارت گرافیک، شتاب‌دهنده، پایتون/PyTorch، FFmpeg و وزن‌های آماده…'
            )}
          </p>
        )}
        {probeState === 'failed' && (
          <div role="alert" className="rounded-md border border-red-500/50 bg-red-50 dark:bg-[#1d0f0f] p-3 text-xs space-y-2">
            <p className="font-semibold text-red-800 dark:text-red-200">
              {tr('Hardware detection failed', 'شناسایی سخت‌افزار ناموفق بود')}
            </p>
            <p dir="ltr" className="font-mono break-words text-red-700 dark:text-red-300">
              {probeError || tr('The backend did not answer the system probe.', 'بک‌اند به اسکن سیستم پاسخ نداد.')}
            </p>
            <button
              type="button"
              onClick={handleProbe}
              className="h-8 px-3 rounded-md border border-red-500/50 text-xs font-semibold text-red-800 dark:text-red-200"
            >
              {tr('Try again', 'دوباره تلاش کن')}
            </button>
          </div>
        )}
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

      <>
          <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={installAllBusy}
              onClick={() => void handleInstallAll()}
              className="h-10 px-4 inline-flex items-center gap-2 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] disabled:opacity-50 text-white text-xs font-semibold"
            >
              <HardDriveDownload className="w-4 h-4" />
              <span>{installAllBusy ? tr('Installing…', 'در حال نصب…') : tr('Install all required', 'نصب یکجای همه‌ی لازم‌ها')}</span>
            </button>
            <label className="flex items-center gap-1.5 text-[11px]">
              <input type="checkbox" checked={includeOptional} onChange={(e) => setIncludeOptional(e.target.checked)} />
              {tr('Include optional (UVR5 weights, ONNX)', 'شامل اختیاری‌ها (وزن‌های UVR5 و ONNX)')}
            </label>
            <label className="flex items-center gap-1.5 text-[11px]">
              <input type="checkbox" checked={includeGpu} onChange={(e) => setIncludeGpu(e.target.checked)} />
              {tr('Include NVIDIA CUDA wheel', 'شامل چرخ CUDA انویدیا')}
            </label>
            {installAllBusy && (
              <button
                type="button"
                onClick={() => void rvcBackendBridge.cancelInstallAll().then(onBridgeReceipt)}
                className="h-10 px-4 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold"
              >
                {tr('Cancel installation', 'لغو نصب')}
              </button>
            )}
          </div>
          <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
            {tr(
              'Installs every required pack in order with live progress; already-verified packs are skipped and nothing optional or GPU-specific is forced. File downloads come only from allowlisted hosts (huggingface.co and its CDN, github.com, raw.githubusercontent.com, GitHub release hosts); Python packages come from PyPI / the PyTorch index.',
              'همه‌ی بسته‌های لازم را به‌ترتیب با پیشرفت زنده نصب می‌کند؛ بسته‌های راستی‌آزمایی‌شده رد می‌شوند و هیچ بسته‌ی اختیاری یا GPU اجباری نیست. دانلود فایل فقط از میزبان‌های مجاز است (huggingface.co و CDN آن، github.com، raw.githubusercontent.com و میزبان‌های ریلیز GitHub)؛ بسته‌های پایتون از PyPI و ایندکس PyTorch می‌آیند.'
            )}
          </p>
          {installProgress && <p dir="ltr" className="text-[11px] font-mono text-zinc-600 dark:text-zinc-300">{installProgress}</p>}
        </div>

        {!activeProfile.isProbed && probeState !== 'failed' && (
        <Phase1ReadinessNote
            message={
              probeState === 'running'
                ? tr(
                    'Detecting this machine automatically…',
                    'این دستگاه به‌صورت خودکار در حال شناسایی است…'
                  )
                : tr(
                    'Hardware detection starts automatically; if it does not finish, use Refresh System Probe above. Dependency buttons call the local backend; unsupported runtime changes return an explicit error.',
                    'شناسایی سخت‌افزار خودکار شروع می‌شود؛ اگر تمام نشد، از «تازه‌کردن اسکن سخت‌افزار» در بالا استفاده کنید. دکمه‌های وابستگی Backend محلی را فراخوانی می‌کنند و تغییرات پشتیبانی‌نشده خطای صریح می‌دهند.'
                  )
            }
          />
        )}
      </>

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
                anyOperationActive={evaluatedDependencies.some(
                  (other) =>
                    other.lifecycleState === 'downloading' || other.lifecycleState === 'installing'
                )}
                isExpanded={isExpanded}
                onToggleExpand={() => toggleExpand(dep.item.id)}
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
  anyOperationActive: boolean;
  isExpanded: boolean;
  onToggleExpand: () => void;
  onBridgeReceipt: (receipt: BridgeDispatchResult) => void;
}

function DependencyRowCard({
  dep,
  anyOperationActive,
  isExpanded,
  onToggleExpand,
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
  // Download/install requests are synchronous and can run for minutes.
  // Until the next backend status poll flips this row to "installing",
  // the local busy flag is what stops a second click from hitting the
  // backend's 409 "already running" and showing it as an error.
  const [busy, setBusy] = useState(false);
  const isActive =
    busy || dep.lifecycleState === 'downloading' || dep.lifecycleState === 'installing';
  // Dependency operations run one at a time in the backend (parallel pip
  // installs corrupt each other); while another row is busy this row's
  // buttons stay visible but disabled instead of producing a 409 error.
  const blockedByOther = anyOperationActive && !isActive;
  const installOptions = () => {
    const paths = manualWheelPath.split(/[;,\n]/).map((v) => v.trim()).filter(Boolean);
    const options: {localWheelPaths?: string[]; indexUrl?: string} = {};
    if (paths.length) options.localWheelPaths = paths;
    if (manualIndexUrl.trim()) options.indexUrl = manualIndexUrl.trim();
    return Object.keys(options).length ? options : undefined;
  };

  const runBusy = async (action: () => Promise<BridgeDispatchResult>) => {
    if (busy) return;
    setBusy(true);
    try {
      onBridgeReceipt(await action());
    } finally {
      setBusy(false);
    }
  };

  const handleDownload = () =>
    runBusy(() =>
      rvcBackendBridge.downloadDependency(item.id, item.downloadSourceUrl, item.destinationPath)
    );

  const handleInstall = () => runBusy(() => rvcBackendBridge.installDependency(item.id, installOptions()));

  const handleUpdateOrRepair = () =>
    runBusy(() => rvcBackendBridge.updateOrRepairDependency(item.id, installOptions()));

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
            <StatusBadge
              status={dep.statusIndicator}
              lifecycleState={busy ? 'installing' : dep.lifecycleState}
            />

            {!isActive &&
              (dep.lifecycleState === 'not_installed' ||
                dep.lifecycleState === 'ready_to_install') &&
              dep.statusIndicator !== 'Not Required' && (
                <>
                  <button
                    type="button"
                    onClick={handleDownload}
                    disabled={blockedByOther}
                    className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] bg-zinc-50 dark:bg-[#16161B] text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-[#1E1E24] transition-colors whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{tr('Download', 'دانلود')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleInstall}
                    disabled={blockedByOther}
                    className="h-8 px-3.5 inline-flex items-center gap-1.5 rounded-md bg-zinc-900 text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white text-xs font-semibold transition-colors whitespace-nowrap"
                  >
                    <HardDriveDownload className="w-3.5 h-3.5" />
                    <span>{tr('Install', 'نصب')}</span>
                  </button>
                </>
              )}

            {isActive && (
              <button
                type="button"
                onClick={handleCancel}
                className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-red-500/35 bg-red-500/10 text-xs font-medium text-red-700 dark:text-red-300 hover:bg-red-500/15 transition-colors whitespace-nowrap"
              >
                <XCircle className="w-3.5 h-3.5" />
                <span>{tr('Cancel', 'لغو')}</span>
              </button>
            )}

            {!isActive && dep.lifecycleState === 'installed' && (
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
                  disabled={blockedByOther}
                  className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] bg-zinc-50 dark:bg-[#16161B] text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-[#1E1E24] transition-colors whitespace-nowrap"
                >
                  <Wrench className="w-3.5 h-3.5" />
                  <span>{tr('Repair', 'تعمیر')}</span>
                </button>
              </>
            )}

            {!isActive && dep.lifecycleState === 'update_available' && (
              <button
                type="button"
                onClick={handleUpdateOrRepair}
                disabled={blockedByOther}
                className="h-8 px-3.5 disabled:opacity-50 inline-flex items-center gap-1.5 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-xs font-semibold transition-colors whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{tr('Update', 'بروزرسانی')}</span>
              </button>
            )}

            {!isActive && dep.lifecycleState === 'failed' && (
              <>
                <button
                  type="button"
                  onClick={handleInstall}
                  disabled={blockedByOther}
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

            {!isActive && dep.lifecycleState === 'compatibility_error' && (
              <button
                type="button"
                onClick={handleUpdateOrRepair}
                disabled={blockedByOther}
                className="h-8 px-3.5 disabled:opacity-50 inline-flex items-center gap-1.5 rounded-md border border-red-500/40 bg-red-500/10 text-xs font-medium text-red-700 dark:text-red-300 hover:bg-red-500/15 transition-colors whitespace-nowrap"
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
