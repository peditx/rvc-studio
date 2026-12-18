import React, {useEffect, useState} from 'react';
import {
  Activity,
  Cpu,
  Database,
  FolderTree,
  Play,
  RefreshCw,
  Square,
} from 'lucide-react';
import {
  DatasetPrepParams,
  FeatureExtractionParams,
  IndexBuildParams,
  IndexFileEntry,
  RvcSampleRate,
  RvcVersion,
  TrainingPitchMethod,
} from '../../types/rvc';
import {
  PRETRAINED_WEIGHT_OPTIONS,
  RVC_VERSIONS,
  SAMPLE_RATES,
  TRAINING_PITCH_METHODS,
} from '../../data/rvcOptions';
import {BridgeDispatchResult, rvcBackendBridge} from '../../bridges/rvcBackendBridge';
import {pickFile, pickFolder} from '../../bridges/desktopBridge';
import {
  PathInputField,
  Phase1ReadinessNote,
  SectionHeader,
  SelectField,
  SliderParameter,
  ToggleParameter,
} from '../shared/AudioControls';
import {useI18n} from '../../i18n/translations';
import {
  RVC_VERSIONS_FA,
  SAMPLE_RATES_FA,
  TRAINING_PITCH_METHODS_FA,
} from '../../i18n/catalogFa';

interface TrainingPipelineViewProps {
  onBridgeReceipt: (receipt: BridgeDispatchResult) => void;
}

type TrainingStageTab = 'dataset' | 'features' | 'train' | 'index';

export function TrainingPipelineView({onBridgeReceipt}: TrainingPipelineViewProps) {
  const {locale, tr} = useI18n();
  const [stage, setStage] = useState<TrainingStageTab>('dataset');

  const [expName, setExpName] = useState('my-voice-v2');
  const [sampleRate, setSampleRate] = useState<RvcSampleRate>('40k');
  const [version, setVersion] = useState<RvcVersion>('v2');
  const [ifF0, setIfF0] = useState(true);

  const [dataset, setDataset] = useState<
    Omit<DatasetPrepParams, 'expName' | 'sampleRate' | 'version' | 'ifF0'>
  >({
    trainsetDir: '',
    cpuProcesses: 8,
    normalizeLoudness: true,
    maxSliceSeconds: 3.7,
  });

  const [features, setFeatures] = useState<
    Omit<FeatureExtractionParams, 'expName' | 'version' | 'ifF0'>
  >({
    gpuIndices: '',
    f0Method: 'rmvpe',
    cpuThreads: 8,
    rmvpeGpuMode: false,
  });

  const [totalEpoch, setTotalEpoch] = useState(200);
  const [saveEveryEpoch, setSaveEveryEpoch] = useState(25);
  const [batchSize, setBatchSize] = useState(8);
  const [speakerId, setSpeakerId] = useState(0);
  const [cacheDataInGpu, setCacheDataInGpu] = useState(false);
  const [saveOnlyLatest, setSaveOnlyLatest] = useState(true);
  const [saveEveryWeights, setSaveEveryWeights] = useState(true);
  const [gpus, setGpus] = useState('');
  const [pretrainedGPath, setPretrainedGPath] = useState(
    PRETRAINED_WEIGHT_OPTIONS.v2['40k'].f0.G
  );
  const [pretrainedDPath, setPretrainedDPath] = useState(
    PRETRAINED_WEIGHT_OPTIONS.v2['40k'].f0.D
  );

  const [indexAlgorithm, setIndexAlgorithm] = useState<'IndexIVFFlat' | 'IndexFlatL2'>(
    'IndexIVFFlat'
  );
  const [customFeatureDir, setCustomFeatureDir] = useState('');
  const [indices, setIndices] = useState<IndexFileEntry[]>([]);

  useEffect(() => {
    const f0Key = ifF0 ? 'f0' : 'noF0';
    const pair = PRETRAINED_WEIGHT_OPTIONS[version][sampleRate][f0Key];
    setPretrainedGPath(pair.G);
    setPretrainedDPath(pair.D);
  }, [version, sampleRate, ifF0]);

  const featureDir = customFeatureDir || `logs/${expName || 'unnamed'}/${
    version === 'v2' ? '3_feature768' : '3_feature256'
  }`;

  const handleProcessData = async () => {
    const res = await rvcBackendBridge.preprocessDataset({
      expName,
      sampleRate,
      version,
      ifF0,
      ...dataset,
    });
    onBridgeReceipt(res);
  };

  const handleExtractFeatures = async () => {
    const res = await rvcBackendBridge.extractFeatures({
      expName,
      version,
      ifF0,
      ...features,
    });
    onBridgeReceipt(res);
  };

  const handleStartTraining = async () => {
    const res = await rvcBackendBridge.startTraining({
      expName,
      sampleRate,
      version,
      ifF0,
      speakerId,
      totalEpoch,
      saveEveryEpoch,
      batchSize,
      cacheDataInGpu,
      saveOnlyLatest,
      saveEveryWeights,
      pretrainedGPath,
      pretrainedDPath,
      gpus,
    });
    onBridgeReceipt(res);
  };

  const handleStopTraining = async () => {
    const res = await rvcBackendBridge.stopTraining(expName);
    onBridgeReceipt(res);
  };

  const handleScanIndices = async (notify = true) => {
    const res = await rvcBackendBridge.refreshModelInventory();
    const payload = res.payloadPreview as {indices?: IndexFileEntry[]} | undefined;
    if (res.accepted && payload) setIndices(payload.indices ?? []);
    if (notify) onBridgeReceipt(res);
  };

  const handleBuildIndex = async () => {
    const payload: IndexBuildParams = {
      expName,
      version,
      featureDir,
      indexAlgorithm,
    };
    const res = await rvcBackendBridge.buildFeatureIndex(payload);
    if (res.accepted) await handleScanIndices(false);
    onBridgeReceipt(res);
  };

  const stageTabs: Array<{
    id: TrainingStageTab;
    label: string;
    icon: React.ComponentType<{className?: string}>;
  }> = [
    {id: 'dataset', label: tr('01. Dataset Preparation', '۰۱. آماده‌سازی دیتاست'), icon: Database},
    {id: 'features', label: tr('02. Feature & Pitch Extraction', '۰۲. استخراج ویژگی و گام'), icon: Cpu},
    {id: 'train', label: tr('03. Model Training', '۰۳. آموزش مدل'), icon: Activity},
    {id: 'index', label: tr('04. Index Creation', '۰۴. ساخت ایندکس'), icon: FolderTree},
  ];

  return (
    <div className="space-y-6">
      <SectionHeader
        title={tr('Training & Index Pipeline', 'پایپ‌لاین آموزش و ایندکس')}
        subtitle={tr(
          'Prepare sliced voice datasets, extract HuBERT embeddings and F0 contours, train RVC v1/v2 VITS models, and build Faiss retrieval indices.',
          'برش و نرمال‌سازی دیتاست صوتی، استخراج بردارهای HuBERT و منحنی گام F0، آموزش مدل‌های RVC v1/v2 و ساخت ایندکس Faiss.'
        )}
      />

      <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-end">
          <div className="space-y-1.5">
            <label
              htmlFor="exp-name"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
            >
              {tr('Experiment Name (logs/<name>)', 'نام پروژه آزمایش (logs/<name>)')}
            </label>
            <input
              id="exp-name"
              dir="ltr"
              type="text"
              value={expName}
              onChange={(e) => setExpName(e.target.value)}
              placeholder="speaker-model-v2"
              className="w-full h-9 px-3 font-mono text-xs rounded-md bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429] text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-500 dark:focus:border-zinc-400"
            />
          </div>

          <SelectField
            id="exp-sr"
            label={tr('Target Sample Rate', 'نرخ نمونه‌برداری هدف')}
            value={sampleRate}
            options={SAMPLE_RATES.map((r) => ({
              value: r.value,
              label: locale === 'fa' ? SAMPLE_RATES_FA[r.value] ?? r.label : r.label,
            }))}
            onChange={(v) => setSampleRate(v as RvcSampleRate)}
          />

          <SelectField
            id="exp-version"
            label={tr('Model Architecture', 'معماری مدل')}
            value={version}
            options={RVC_VERSIONS.map((ver) => ({
              value: ver.value,
              label: locale === 'fa' ? RVC_VERSIONS_FA[ver.value] ?? ver.label : ver.label,
            }))}
            onChange={(v) => setVersion(v as RvcVersion)}
          />

          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
              {tr('Pitch Guidance (if_f0)', 'هدایت گام صدا (if_f0)')}
            </span>
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-md bg-zinc-100 dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429]">
              <button
                type="button"
                onClick={() => setIfF0(true)}
                className={`h-7 rounded text-xs font-medium transition-colors ${
                  ifF0
                    ? 'bg-white dark:bg-[#1E1E24] text-zinc-900 dark:text-zinc-100'
                    : 'text-zinc-600 dark:text-zinc-400'
                }`}
              >
                {tr('True (Pitch)', 'فعال (با گام)')}
              </button>
              <button
                type="button"
                onClick={() => setIfF0(false)}
                className={`h-7 rounded text-xs font-medium transition-colors ${
                  !ifF0
                    ? 'bg-white dark:bg-[#1E1E24] text-zinc-900 dark:text-zinc-100'
                    : 'text-zinc-600 dark:text-zinc-400'
                }`}
              >
                {tr('False (No F0)', 'غیرفعال (بدون گام)')}
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {stageTabs.map((tab) => {
          const Icon = tab.icon;
          const active = stage === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStage(tab.id)}
              className={`h-9 px-4 inline-flex items-center gap-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 font-semibold'
                  : 'bg-white dark:bg-[#111114] border border-zinc-200 dark:border-[#242429] text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {stage === 'dataset' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          <div className="xl:col-span-7 studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-5">
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
              {tr('Step 1 — Audio Slicing & Resampling', 'گام اول — برش قطعات صوتی و نمونه‌برداری')}
            </h2>

            <PathInputField
              id="ds-trainset-dir"
              label={tr('Training Audio Folder Path', 'پوشه فایل‌های صوتی آموزش')}
              value={dataset.trainsetDir}
              placeholder="/path/to/clean_speaker_dataset"
              hint={tr(
                'Folder containing clean, dry mono/stereo recordings of the target voice (10–30 min recommended).',
                'پوشه حاوی ضبط‌های خشک و بدون اکو از صدای گوینده هدف (۱۰ تا ۳۰ دقیقه صوت تمیز پیشنهاد می‌شود).'
              )}
              onChange={(v) => setDataset((d) => ({...d, trainsetDir: v}))}
              onBrowseRequest={async () => {
                const path = await pickFolder();
                if (path) setDataset((d) => ({...d, trainsetDir: path}));
              }}
            />

            <SliderParameter
              id="ds-cpu-proc"
              label={tr('CPU Preprocessing Threads (np)', 'تعداد پردازش‌های موازی CPU (np)')}
              value={dataset.cpuProcesses}
              min={1}
              max={32}
              step={1}
              defaultValue={8}
              hint={tr(
                'Parallel worker processes used by preprocess_trainset.py for slicing and resampling.',
                'تعداد رشته‌های پردازشی موازی برای برش و تغییر نرخ نمونه‌برداری در اسکریپت پیش‌پردازش.'
              )}
              onChange={(v) => setDataset((d) => ({...d, cpuProcesses: v}))}
            />

            <SliderParameter
              id="ds-slice-len"
              label={tr('Target Slice Window', 'پنجره زمانی برش صوت')}
              value={dataset.maxSliceSeconds}
              min={1.5}
              max={6.0}
              step={0.1}
              defaultValue={3.7}
              formatValue={(v) => `${v.toFixed(1)} s`}
              hint={tr(
                'Standard RVC slicing targets ~3.7s chunks aligned on silence boundaries.',
                'برش استاندارد RVC قطعات حدود ۳.۷ ثانیه‌ای را در مرز سکوت جدا می‌کند.'
              )}
              onChange={(v) => setDataset((d) => ({...d, maxSliceSeconds: v}))}
            />

          </div>

          <div className="xl:col-span-5 studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-4">
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
              {tr('Preprocessing Output Targets', 'مسیرهای خروجی پیش‌پردازش')}
            </h2>
            <div className="space-y-2 text-xs">
              <div className="flex justify-between gap-4 py-1.5 border-b border-zinc-100 dark:border-[#1E1E24]">
                <span className="text-zinc-500 dark:text-zinc-400">
                  {tr('Ground Truth Wavs', 'فایل‌های مرجع (GT)')}
                </span>
                <code dir="ltr" className="font-mono text-zinc-800 dark:text-zinc-200">
                  logs/{expName || 'unnamed'}/0_gt_wavs/
                </code>
              </div>
              <div className="flex justify-between gap-4 py-1.5 border-b border-zinc-100 dark:border-[#1E1E24]">
                <span className="text-zinc-500 dark:text-zinc-400">
                  {tr('16k HuBERT Input Wavs', 'ورودی ۱۶ کیلوهرتز HuBERT')}
                </span>
                <code dir="ltr" className="font-mono text-zinc-800 dark:text-zinc-200">
                  logs/{expName || 'unnamed'}/1_16k_wavs/
                </code>
              </div>
              <div className="flex justify-between gap-4 py-1.5">
                <span className="text-zinc-500 dark:text-zinc-400">
                  {tr('Target Sample Rate', 'نرخ نمونه‌برداری هدف')}
                </span>
                <span dir="ltr" className="font-mono text-zinc-800 dark:text-zinc-200">{sampleRate}</span>
              </div>
            </div>

            <button
              type="button"
              onClick={handleProcessData}
              className="w-full h-10 px-4 inline-flex items-center justify-center gap-2 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-xs font-semibold transition-colors"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{tr('Process Dataset', 'پردازش دیتاست')}</span>
            </button>

            <Phase1ReadinessNote
              message={tr(
                'Dataset slicing and resampling execute in Phase 2 via preprocess_trainset.py.',
                'برش و نمونه‌برداری دیتاست در فاز ۲ از طریق preprocess_trainset.py اجرا می‌شود.'
              )}
            />
          </div>
        </div>
      )}

      {stage === 'features' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          <div className="xl:col-span-7 studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-5">
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
              {tr('Step 2 — F0 Pitch & HuBERT Feature Extraction', 'گام دوم — استخراج گام F0 و ویژگی‌های HuBERT')}
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="fe-gpus"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  {tr('GPU Indices (e.g. 0 or 0-1)', 'شماره کارت‌های گرافیک (مثلاً 0 یا 0-1)')}
                </label>
                <input
                  id="fe-gpus"
                  dir="ltr"
                  type="text"
                  value={features.gpuIndices}
                  onChange={(e) => setFeatures((f) => ({...f, gpuIndices: e.target.value}))}
                  placeholder="0"
                  className="w-full h-9 px-3 font-mono text-xs rounded-md bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429] text-zinc-900 dark:text-zinc-100"
                />
              </div>

              <SelectField
                id="fe-pitch-method"
                label={tr('Pitch Extraction Method', 'روش استخراج گام صدا')}
                value={features.f0Method}
                options={TRAINING_PITCH_METHODS.map((m) => ({
                  value: m.value,
                  label: locale === 'fa' ? TRAINING_PITCH_METHODS_FA[m.value] ?? m.label : m.label,
                }))}
                onChange={(v) =>
                  setFeatures((f) => ({...f, f0Method: v as TrainingPitchMethod}))
                }
              />
            </div>

            <SliderParameter
              id="fe-threads"
              label={tr(
                'CPU Extraction Threads (for pm / harvest / dio)',
                'تعداد رشته‌های CPU (برای pm / harvest / dio)'
              )}
              value={features.cpuThreads}
              min={1}
              max={32}
              step={1}
              defaultValue={8}
              onChange={(v) => setFeatures((f) => ({...f, cpuThreads: v}))}
            />

            <ToggleParameter
              id="fe-rmvpe-gpu"
              label={tr('GPU-Accelerated RMVPE Extraction', 'استخراج شتاب‌یافته RMVPE روی GPU')}
              description={tr(
                'Run rmvpe.pt inference on selected CUDA/MPS devices for faster F0 extraction.',
                'اجرای مدل rmvpe.pt روی کارت گرافیک CUDA/MPS برای استخراج بسیار سریع‌تر F0.'
              )}
              checked={features.rmvpeGpuMode}
              onChange={(checked) => setFeatures((f) => ({...f, rmvpeGpuMode: checked}))}
            />
          </div>

          <div className="xl:col-span-5 studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-4">
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
              {tr('Feature Output Directories', 'مسیرهای ذخیره ویژگی‌ها')}
            </h2>

            <div className="space-y-2 text-xs">
              <div className="flex justify-between gap-4 py-1.5 border-b border-zinc-100 dark:border-[#1E1E24]">
                <span className="text-zinc-500 dark:text-zinc-400">
                  {tr('Pitch Contours (2a / 2b)', 'منحنی‌های گام (2a / 2b)')}
                </span>
                <code dir="ltr" className="font-mono text-zinc-800 dark:text-zinc-200">
                  {ifF0 ? `logs/${expName}/2a_f0/` : tr('Skipped (if_f0 = False)', 'رد شده (if_f0 غیرفعال)')}
                </code>
              </div>
              <div className="flex justify-between gap-4 py-1.5 border-b border-zinc-100 dark:border-[#1E1E24]">
                <span className="text-zinc-500 dark:text-zinc-400">
                  {tr('HuBERT Embeddings', 'بردارهای HuBERT')}
                </span>
                <code dir="ltr" className="font-mono text-zinc-800 dark:text-zinc-200">{featureDir}/</code>
              </div>
              <div className="flex justify-between gap-4 py-1.5">
                <span className="text-zinc-500 dark:text-zinc-400">
                  {tr('Embedding Dimension', 'ابعاد بردار ویژگی')}
                </span>
                <span className="font-mono text-zinc-800 dark:text-zinc-200">
                  {version === 'v2' ? tr('768-dim (v2)', '۷۶۸ بعدی (v2)') : tr('256-dim (v1)', '۲۵۶ بعدی (v1)')}
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={handleExtractFeatures}
              className="w-full h-10 px-4 inline-flex items-center justify-center gap-2 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-xs font-semibold transition-colors"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{tr('Extract Features & Pitch', 'استخراج ویژگی‌ها و گام')}</span>
            </button>

            <Phase1ReadinessNote
              message={tr(
                'Requires hubert_base.pt and rmvpe.pt from System & Dependencies.',
                'نیازمند فایل‌های hubert_base.pt و rmvpe.pt از بخش سیستم و وابستگی‌ها است.'
              )}
            />
          </div>
        </div>
      )}

      {stage === 'train' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          <div className="xl:col-span-6 studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-5">
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
              {tr('Step 3 — Training Hyperparameters', 'گام سوم — ابرپارامترهای آموزش مدل')}
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <SliderParameter
                id="tr-total-epoch"
                label={tr('Total Training Epochs', 'تعداد کل ایپاک‌های آموزش')}
                value={totalEpoch}
                min={10}
                max={1000}
                step={5}
                defaultValue={200}
                onChange={setTotalEpoch}
              />

              <SliderParameter
                id="tr-save-freq"
                label={tr('Save Frequency (Epochs)', 'فاصله ذخیره چک‌پوینت (ایپاک)')}
                value={saveEveryEpoch}
                min={1}
                max={100}
                step={1}
                defaultValue={25}
                onChange={setSaveEveryEpoch}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <SliderParameter
                id="tr-batch-size"
                label={tr('Batch Size per GPU', 'اندازه دسته (Batch) به ازای GPU')}
                value={batchSize}
                min={1}
                max={64}
                step={1}
                defaultValue={8}
                onChange={setBatchSize}
              />

              <div className="space-y-1.5">
                <label
                  htmlFor="tr-speaker-id"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  {tr('Speaker ID', 'شناسه گوینده')}
                </label>
                <input
                  id="tr-speaker-id"
                  dir="ltr"
                  type="number"
                  min={0}
                  max={4}
                  value={speakerId}
                  onChange={(e) => setSpeakerId(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full h-9 px-3 font-mono text-xs rounded-md bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429] text-zinc-900 dark:text-zinc-100 tabular-nums"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="tr-gpus"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  {tr('GPU Indices', 'شماره GPUها')}
                </label>
                <input
                  id="tr-gpus"
                  dir="ltr"
                  type="text"
                  value={gpus}
                  onChange={(e) => setGpus(e.target.value)}
                  className="w-full h-9 px-3 font-mono text-xs rounded-md bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429] text-zinc-900 dark:text-zinc-100"
                />
              </div>
            </div>

            <div className="pt-2 border-t border-zinc-100 dark:border-[#1E1E24] space-y-4">
              <PathInputField
                id="tr-pre-g"
                label={tr('Pretrained Generator Path (G)', 'مسیر مدل پایه Generator (G)')}
                value={pretrainedGPath}
                placeholder="assets/pretrained_v2/f0G40k.pth"
                onChange={setPretrainedGPath}
                onBrowseRequest={async () => {
                  const path = await pickFile(['pth']);
                  if (path) setPretrainedGPath(path);
                }}
              />
              <PathInputField
                id="tr-pre-d"
                label={tr('Pretrained Discriminator Path (D)', 'مسیر مدل پایه Discriminator (D)')}
                value={pretrainedDPath}
                placeholder="assets/pretrained_v2/f0D40k.pth"
                onChange={setPretrainedDPath}
                onBrowseRequest={async () => {
                  const path = await pickFile(['pth']);
                  if (path) setPretrainedDPath(path);
                }}
              />
            </div>

            <div className="pt-2 border-t border-zinc-100 dark:border-[#1E1E24] divide-y divide-zinc-100 dark:divide-[#1E1E24]">
              <ToggleParameter
                id="tr-cache-gpu"
                label={tr('Cache Training Set in GPU VRAM', 'ذخیره دیتاست در حافظه گرافیک (VRAM)')}
                description={tr(
                  'Speeds up small datasets (<10 min) by preloading wavs to VRAM.',
                  'سرعت آموزش دیتاست‌های کوتاه (کمتر از ۱۰ دقیقه) را با بارگذاری پیش‌دستانه در VRAM افزایش می‌دهد.'
                )}
                checked={cacheDataInGpu}
                onChange={setCacheDataInGpu}
              />
              <ToggleParameter
                id="tr-save-latest"
                label={tr('Save Only Latest Checkpoint (G/D)', 'ذخیره تنها آخرین چک‌پوینت (G/D)')}
                description={tr(
                  'Overwrite previous G_xxxx.pth and D_xxxx.pth files to conserve disk space.',
                  'بازنویسی فایل‌های قبلی G_xxxx.pth و D_xxxx.pth برای صرفه‌جویی در فضای دیسک.'
                )}
                checked={saveOnlyLatest}
                onChange={setSaveOnlyLatest}
              />
              <ToggleParameter
                id="tr-save-weights"
                label={tr(
                  'Export Small Final Weights at Every Save',
                  'خروجی وزن سبک نهایی در هر ذخیره'
                )}
                description={tr(
                  'Write lightweight inference .pth files to assets/weights/ at each checkpoint interval.',
                  'تولید فایل‌های سبک .pth برای تبدیل صدا در پوشه assets/weights/ در هر دوره ذخیره.'
                )}
                checked={saveEveryWeights}
                onChange={setSaveEveryWeights}
              />
            </div>
          </div>

          <div className="xl:col-span-6 space-y-5">
            <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
                <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {tr('Training Telemetry & Loss Monitor', 'پایش لحظه‌ای و نمودار خطای آموزش')}
                </h2>
                <span dir="ltr" className="font-mono text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
                  Epoch 0 / {totalEpoch}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                {['loss_g', 'loss_d', 'loss_fm', 'loss_mel', 'loss_kl'].map((metric) => (
                  <div
                    key={metric}
                    className="p-2.5 rounded-md border border-zinc-200 dark:border-[#222228] bg-zinc-50 dark:bg-[#09090B]"
                  >
                    <div dir="ltr" className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 text-start">
                      {metric}
                    </div>
                    <div className="mt-1 font-mono text-sm font-semibold text-zinc-700 dark:text-zinc-200 tabular-nums">
                      --
                    </div>
                  </div>
                ))}
              </div>

              <div className="h-52 rounded-md border border-dashed border-zinc-200 dark:border-[#27272E] bg-zinc-50 dark:bg-[#070709] flex flex-col items-center justify-center text-center px-6">
                <Activity className="w-6 h-6 text-zinc-400 dark:text-zinc-500 mb-2" />
                <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  {tr('No active training telemetry stream', 'جریان آموزش فعالی در حال اجرا نیست')}
                </p>
                <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400 max-w-sm">
                  {tr(
                    'Generator, Discriminator, Mel, and KL divergence curves stream here from TensorBoard logs once Phase 2 training starts.',
                    'پس از اتصال آموزش در فاز ۲، نمودارهای خطای Generator، Discriminator، Mel و KL از لاگ‌های TensorBoard اینجا نمایش داده می‌شوند.'
                  )}
                </p>
              </div>

              <div className="flex items-center gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={handleStartTraining}
                  className="flex-1 h-10 px-4 inline-flex items-center justify-center gap-2 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-xs font-semibold transition-colors whitespace-nowrap"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>{tr('Train Model', 'شروع آموزش مدل')}</span>
                </button>
                <button
                  type="button"
                  onClick={handleStopTraining}
                  className="h-10 px-4 inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-[#1B1B21] whitespace-nowrap"
                >
                  <Square className="w-3.5 h-3.5" />
                  <span>{tr('Stop', 'توقف')}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {stage === 'index' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          <div className="xl:col-span-5 studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-4">
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
              {tr('Step 4 — Train Feature Index (Faiss)', 'گام چهارم — ساخت ایندکس ویژگی (Faiss)')}
            </h2>

            <PathInputField
              id="idx-feature-dir"
              label={tr('Extracted Feature Directory', 'پوشه ویژگی‌های استخراج‌شده')}
              value={featureDir}
              placeholder="logs/<experiment>/3_feature768"
              onChange={setCustomFeatureDir}
              onBrowseRequest={async () => {
                const path = await pickFolder();
                if (path) setCustomFeatureDir(path);
              }}
            />

            <SelectField
              id="idx-algo"
              label={tr('Faiss Index Algorithm', 'الگوریتم ساخت ایندکس Faiss')}
              value={indexAlgorithm}
              options={[
                {
                  value: 'IndexIVFFlat',
                  label: tr(
                    'IndexIVFFlat (Recommended · Fast K-means IVF)',
                    'IndexIVFFlat (پیشنهادی · جستجوی سریع خوشه‌ای)'
                  ),
                },
                {
                  value: 'IndexFlatL2',
                  label: tr(
                    'IndexFlatL2 (Exact Exhaustive Search)',
                    'IndexFlatL2 (جستجوی دقیق کامل)'
                  ),
                },
              ]}
              hint={tr(
                'Builds added_IVF<clusters>_Flat_nprobe_1_<exp>_v2.index inside the experiment folder.',
                'فایل added_IVF..._v2.index را درون پوشه پروژه آموزش می‌سازد.'
              )}
              onChange={(v) =>
                setIndexAlgorithm(v as 'IndexIVFFlat' | 'IndexFlatL2')
              }
            />

            <button
              type="button"
              onClick={handleBuildIndex}
              className="w-full h-10 px-4 inline-flex items-center justify-center gap-2 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-xs font-semibold transition-colors"
            >
              <FolderTree className="w-3.5 h-3.5" />
              <span>{tr('Train Feature Index', 'ساخت ایندکس ویژگی')}</span>
            </button>

            <Phase1ReadinessNote
              message={tr(
                'Index clustering requires faiss-cpu from System & Dependencies.',
                'خوشه‌بندی ایندکس نیازمند پکیج faiss-cpu از بخش سیستم و وابستگی‌ها است.'
              )}
            />
          </div>

          <div className="xl:col-span-7 studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-zinc-100 dark:border-[#1E1E24] flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {tr('Discovered .index Files', 'فایل‌های .index یافت‌شده')}
              </h2>
              <button
                type="button"
                onClick={() => void handleScanIndices()}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#DC4433] hover:underline"
              >
                <RefreshCw className="w-3 h-3" />
                <span>{tr('Scan Indices', 'اسکن ایندکس‌ها')}</span>
              </button>
            </div>

            {indices.length ? (
              <div className="divide-y divide-zinc-100 dark:divide-[#1E1E24]">
                {indices.map((index) => (
                  <div key={index.id} className="px-5 py-3 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <p className="text-xs font-medium truncate">{index.fileName}</p>
                      <p dir="ltr" className="mt-1 font-mono text-[11px] text-zinc-500 truncate">
                        {index.filePath}
                      </p>
                    </div>
                    <span className="font-mono text-[11px] text-zinc-500 whitespace-nowrap">
                      {index.version} · {index.vectorCount} · {index.sizeLabel}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-8 text-center space-y-2">
                <FolderTree className="w-6 h-6 mx-auto text-zinc-400 dark:text-zinc-500" />
                <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  {tr('No feature indices found', 'هیچ فایل ایندکسی پیدا نشد')}
                </p>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400 max-w-md mx-auto">
                  {tr(
                    'Scan logs/ and assets/indices/, or build an index after feature extraction.',
                    'پوشه‌های logs/ و assets/indices/ را اسکن کنید یا پس از استخراج ویژگی یک ایندکس بسازید.'
                  )}
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
