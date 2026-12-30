import React, {useEffect, useState} from 'react';
import {
  FileOutput,
  GitMerge,
  Layers,
  PackageCheck,
  RefreshCw,
  Search,
} from 'lucide-react';
import {
  CheckpointEntry,
  ModelExtractParams,
  ModelInventoryEntry,
  ModelMergeParams,
  ModelOnnxExportParams,
  RvcSampleRate,
  RvcVersion,
} from '../../types/rvc';
import {RVC_VERSIONS, SAMPLE_RATES} from '../../data/rvcOptions';
import {BridgeDispatchResult, rvcBackendBridge} from '../../bridges/rvcBackendBridge';
import {pickFile, pickSaveFile} from '../../bridges/desktopBridge';
import {
  PathInputField,
  Phase1ReadinessNote,
  SectionHeader,
  SelectField,
  StudioRotaryKnob,
  ToggleParameter,
} from '../shared/AudioControls';
import {useI18n} from '../../i18n/translations';

interface ModelWorkshopViewProps {
  onBridgeReceipt: (receipt: BridgeDispatchResult) => void;
}

type WorkshopTab = 'models' | 'checkpoints' | 'merge' | 'export';

export function ModelWorkshopView({onBridgeReceipt}: ModelWorkshopViewProps) {
  const {tr} = useI18n();
  const [tab, setTab] = useState<WorkshopTab>('models');
  const [inspectPath, setInspectPath] = useState('');
  const [downloadSource, setDownloadSource] = useState('');
  const [downloadName, setDownloadName] = useState('');
  const [downloading, setDownloading] = useState(false);
  const [inspectInfo, setInspectInfo] = useState('');
  const [models, setModels] = useState<ModelInventoryEntry[]>([]);
  const [checkpoints, setCheckpoints] = useState<CheckpointEntry[]>([]);
  // True when the selected checkpoint's metadata does not say whether it was
  // trained with F0; the toggle then keeps the user's current choice and the
  // export tab says so instead of silently guessing.
  const [extractF0Unknown, setExtractF0Unknown] = useState(false);

  const [mergeParams, setMergeParams] = useState<ModelMergeParams>({
    modelAPath: '',
    modelBPath: '',
    alpha: 0.5,
    saveName: 'merged_voice_v2',
    sampleRate: '40k',
    ifF0: true,
    version: 'v2',
    info: '',
  });

  const [extractParams, setExtractParams] = useState<ModelExtractParams>({
    checkpointPath: '',
    saveName: 'extracted_speaker',
    sampleRate: '40k',
    ifF0: true,
    version: 'v2',
    info: '',
  });

  const [onnxParams, setOnnxParams] = useState<ModelOnnxExportParams>({
    sourceModelPath: '',
    outputOnnxPath: 'assets/weights/exported_model.onnx',
    sampleRate: '40k',
    opsetVersion: 17,
  });

  const handleScan = async (notify = true) => {
    const res = await rvcBackendBridge.refreshModelInventory();
    const payload = res.payloadPreview as {
      models?: ModelInventoryEntry[];
      checkpoints?: CheckpointEntry[];
    } | undefined;
    if (res.accepted && payload) {
      setModels(payload.models ?? []);
      setCheckpoints(payload.checkpoints ?? []);
    }
    if (notify) onBridgeReceipt(res);
  };


  const handleDownloadModel = async () => {
    if (!downloadSource.trim() || !downloadName.trim() || downloading) return;
    setDownloading(true);
    try {
      const res = await rvcBackendBridge.downloadVoiceModel(downloadSource.trim(), downloadName.trim());
      onBridgeReceipt(res);
      if (res.accepted) await handleScan(false);
    } finally {
      setDownloading(false);
    }
  };

  useEffect(() => {
    void handleScan(false);
  }, []);

  const tabs: Array<{
    id: WorkshopTab;
    label: string;
    icon: React.ComponentType<{className?: string}>;
  }> = [
    {id: 'models', label: tr('Model Management', 'مدیریت مدل‌ها'), icon: Layers},
    {id: 'checkpoints', label: tr('Checkpoint Management', 'مدیریت چک‌پوینت‌ها'), icon: PackageCheck},
    {id: 'merge', label: tr('Model Merging', 'ترکیب مدل‌ها'), icon: GitMerge},
    {id: 'export', label: tr('Export & Conversion', 'خروجی و تبدیل'), icon: FileOutput},
  ];

  return (
    <div className="space-y-6">
      <SectionHeader
        title={tr('Models, Checkpoints & Export', 'مدل‌ها، چک‌پوینت‌ها و خروجی')}
        subtitle={tr(
          'Manage final .pth voice weights, inspect training checkpoints, fuse compatible models, extract small weights, and export ONNX graphs.',
          'مدیریت فایل‌های وزن .pth، بررسی چک‌پوینت‌های آموزش، ترکیب دو مدل سازگار، استخراج وزن‌های سبک و خروجی گراف ONNX.'
        )}
        actions={
          <button
            type="button"
            onClick={() => void handleScan()}
            className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] bg-white dark:bg-[#131317] text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-[#1B1B21] whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{tr('Scan Weights & Logs', 'اسکن وزن‌ها و لاگ‌ها')}</span>
          </button>
        }
      />

      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {tabs.map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`h-9 px-4 inline-flex items-center gap-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 font-semibold'
                  : 'bg-white dark:bg-[#111114] border border-zinc-200 dark:border-[#242429] text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {tab === 'models' && (
        <div className="space-y-5">
          <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-3">
            <div>
              <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {tr('Download a voice model', 'دانلود مدل صدا')}
              </h2>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                {tr(
                  'Paste a direct .pth/.index/.zip link or a Hugging Face repository id (owner/name). The model downloads (resumable) into its own folder in the model root and is recognised automatically.',
                  'لینک مستقیم فایل .pth یا .index یا .zip، یا شناسه‌ی ریپوی Hugging Face به شکل owner/name را وارد کنید. مدل به‌صورت ادامه‌پذیر در پوشه‌ی خودش داخل مسیر مدل‌ها دانلود و خودکار شناسایی می‌شود.'
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex-1 min-w-64 space-y-1">
                <span className="text-[11px] font-medium">{tr('Link or Hugging Face repo', 'لینک یا ریپوی Hugging Face')}</span>
                <input
                  dir="ltr"
                  value={downloadSource}
                  onChange={(e) => setDownloadSource(e.target.value)}
                  placeholder="owner/voice-model"
                  className="w-full h-9 px-3 rounded-md border border-zinc-200 dark:border-[#26262D] bg-transparent text-xs font-mono"
                />
              </label>
              <label className="w-48 space-y-1">
                <span className="text-[11px] font-medium">{tr('Model folder name', 'نام پوشه‌ی مدل')}</span>
                <input
                  dir="ltr"
                  value={downloadName}
                  onChange={(e) => setDownloadName(e.target.value)}
                  placeholder="my-voice"
                  className="w-full h-9 px-3 rounded-md border border-zinc-200 dark:border-[#26262D] bg-transparent text-xs font-mono"
                />
              </label>
              <button
                type="button"
                disabled={downloading || !downloadSource.trim() || !downloadName.trim()}
                onClick={() => void handleDownloadModel()}
                className="h-9 px-4 rounded-md bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold disabled:opacity-40"
              >
                {downloading ? tr('Downloading…', 'در حال دانلود…') : tr('Download model', 'دانلود مدل')}
              </button>
            </div>
          </div>

          <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-zinc-100 dark:border-[#1E1E24] flex items-center justify-between">
              <div>
                <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {tr(
                    'Inference Voice Models (assets/weights/**/*.pth)',
                    'مدل‌های صدای آماده اجرا (assets/weights/**/*.pth)'
                  )}
                </h2>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  {tr(
                    'Architecture, sample rate, F0 flag, and paired .index associations',
                    'معماری، نرخ نمونه‌برداری، وضعیت هدایت گام (F0) و فایل‌های .index متصل'
                  )}
                </p>
              </div>
              <span className="font-mono text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
                {tr(`${models.length} models found`, `${models.length} مدل پیدا شد`)}
              </span>
            </div>

            {models.length ? (
              <div className="divide-y divide-zinc-100 dark:divide-[#1E1E24]">
                {models.map((model) => (
                  <button
                    type="button"
                    key={model.id}
                    onClick={() => setInspectPath(model.filePath)}
                    className="w-full px-5 py-3 flex items-center justify-between gap-4 text-start hover:bg-zinc-50 dark:hover:bg-[#17171C]"
                  >
                    <span className="min-w-0">
                      <span className="block text-xs font-medium truncate">{model.name}</span>
                      <span dir="ltr" className="block mt-1 font-mono text-[11px] text-zinc-500 truncate">
                        {model.filePath}
                      </span>
                    </span>
                    <span className="font-mono text-[11px] text-zinc-500 whitespace-nowrap">
                      {model.version} · {model.sampleRate} · {model.sizeLabel}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="p-10 text-center space-y-2.5">
                <Layers className="w-6 h-6 mx-auto text-zinc-400 dark:text-zinc-500" />
                <p className="text-xs font-medium text-zinc-800 dark:text-zinc-200">
                  {tr('No .pth models found', 'هیچ مدل .pth پیدا نشد')}
                </p>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400 max-w-md mx-auto">
                  {tr(
                    'Place inference models in assets/weights (a model folder with its .pth and .index inside works too) or select one with the native file picker below.',
                    'مدل‌های استنتاج را در assets/weights قرار دهید (پوشه‌ی مدل با فایل‌های .pth و .index داخلش هم شناسایی می‌شود) یا از انتخابگر فایل زیر استفاده کنید.'
                  )}
                </p>
              </div>
            )}
          </div>

          <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-4">
            <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {tr('View Model Information (ckpt_inspect)', 'مشاهده اطلاعات و متادیتای مدل (ckpt_inspect)')}
            </h3>
            <div className="flex flex-col sm:flex-row gap-3 items-end">
              <div className="flex-1 w-full">
                <PathInputField
                  id="inspect-model-path"
                  label={tr('Model File Path (.pth)', 'مسیر فایل مدل (.pth)')}
                  value={inspectPath}
                  placeholder="assets/weights/model.pth"
                  onChange={setInspectPath}
                  onBrowseRequest={async () => {
                    const path = await pickFile(['pth']);
                    if (path) setInspectPath(path);
                  }}
                />
              </div>
              <button
                type="button"
                onClick={async () => {
                  const res = await rvcBackendBridge.inspectModelMetadata(inspectPath);
                  const payload = res.payloadPreview as {info?: string; metadata?: string} | undefined;
                  setInspectInfo(payload?.info ?? payload?.metadata ?? (res.accepted ? res.summary : ''));
                  onBridgeReceipt(res);
                }}
                className="h-9 px-4 inline-flex items-center gap-1.5 rounded-md bg-zinc-900 text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white text-xs font-semibold whitespace-nowrap shrink-0"
              >
                <Search className="w-3.5 h-3.5" />
                <span>{tr('Inspect Metadata', 'بررسی متادیتا')}</span>
              </button>
            </div>
            {inspectInfo && (
              <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded-md bg-zinc-50 dark:bg-[#09090B] p-3 font-mono text-[11px] text-zinc-700 dark:text-zinc-300">
                {inspectInfo}
              </pre>
            )}
          </div>
        </div>
      )}

      {tab === 'checkpoints' && (
        <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-zinc-100 dark:border-[#1E1E24] flex items-center justify-between">
            <div>
              <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {tr(
                  'Training Checkpoints (logs/<exp>/G_*.pth & D_*.pth)',
                  'چک‌پوینت‌های آموزش (logs/<exp>/G_*.pth و D_*.pth)'
                )}
              </h2>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                {tr(
                  'Resume training runs, extract small inference weights, or prune intermediate checkpoints',
                  'ادامه آموزش قبلی، استخراج وزن‌های سبک یا پاک‌سازی چک‌پوینت‌های میانی'
                )}
              </p>
            </div>
            <span className="font-mono text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
              {tr(`${checkpoints.length} checkpoints`, `${checkpoints.length} چک‌پوینت`)}
            </span>
          </div>

          {checkpoints.length ? (
            <div className="divide-y divide-zinc-100 dark:divide-[#1E1E24]">
              {checkpoints.map((checkpoint) => (
                <button
                  type="button"
                  key={checkpoint.id}
                  onClick={() => {
                    const {generatorFile: checkpointPath, sampleRate, version, ifF0} = checkpoint;
                    setExtractF0Unknown(ifF0 === null);
                    setExtractParams((p) => ({
                      ...p,
                      checkpointPath,
                      sampleRate,
                      version,
                      // Unknown F0 metadata: keep the user's current toggle
                      // choice (default on) rather than inventing a value.
                      ifF0: ifF0 ?? p.ifF0,
                    }));
                    setTab('export');
                  }}
                  className="w-full px-5 py-3 flex items-center justify-between gap-4 text-start hover:bg-zinc-50 dark:hover:bg-[#17171C]"
                >
                  <span className="text-xs font-medium">{checkpoint.expName}</span>
                  <span dir="ltr" className="font-mono text-[11px] text-zinc-500 truncate">
                    {checkpoint.generatorFile} · epoch {checkpoint.epoch ?? 'unknown'} · {checkpoint.sizeLabel}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="p-10 text-center space-y-2.5">
              <PackageCheck className="w-6 h-6 mx-auto text-zinc-400 dark:text-zinc-500" />
              <p className="text-xs font-medium text-zinc-800 dark:text-zinc-200">
                {tr('No training checkpoints found', 'هیچ چک‌پوینت آموزشی پیدا نشد')}
              </p>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 max-w-md mx-auto">
                {tr(
                  'Generator checkpoints from logs/ will appear here after training.',
                  'چک‌پوینت‌های Generator پس از آموزش از پوشه logs/ اینجا نمایش داده می‌شوند.'
                )}
              </p>
            </div>
          )}
        </div>
      )}

      {tab === 'merge' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          <div className="xl:col-span-7 studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-5">
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
              {tr(
                'Model Fusion (Merge Two Compatible Models)',
                'ادغام مدل‌ها (ترکیب دو مدل صوتی سازگار)'
              )}
            </h2>

            <PathInputField
              id="merge-a"
              label={tr('Model A Path (.pth)', 'مسیر مدل اول A (.pth)')}
              value={mergeParams.modelAPath}
              placeholder="assets/weights/voice_a.pth"
              onChange={(v) => setMergeParams((m) => ({...m, modelAPath: v}))}
              onBrowseRequest={async () => {
                const path = await pickFile(['pth']);
                if (path) setMergeParams((m) => ({...m, modelAPath: path}));
              }}
            />

            <PathInputField
              id="merge-b"
              label={tr('Model B Path (.pth)', 'مسیر مدل دوم B (.pth)')}
              value={mergeParams.modelBPath}
              placeholder="assets/weights/voice_b.pth"
              onChange={(v) => setMergeParams((m) => ({...m, modelBPath: v}))}
              onBrowseRequest={async () => {
                const path = await pickFile(['pth']);
                if (path) setMergeParams((m) => ({...m, modelBPath: path}));
              }}
            />

            <div className="max-w-xs">
              <StudioRotaryKnob
                id="merge-alpha"
                label={tr('Model A / B Blend (Alpha)', 'نسبت ترکیب مدل A / B (آلفا)')}
                value={mergeParams.alpha}
                min={0}
                max={1}
                step={0.01}
                defaultValue={0.5}
                formatValue={(v) =>
                  `${Math.round(v * 100)}% A · ${Math.round((1 - v) * 100)}% B`
                }
                hint={tr(
                  'Both models must match sample rate, version, and F0 flag.',
                  'هر دو مدل باید دارای نرخ نمونه‌برداری، نسخه و وضعیت F0 یکسان باشند.'
                )}
                onChange={(v) => setMergeParams((m) => ({...m, alpha: v}))}
              />
            </div>
          </div>

          <div className="xl:col-span-5 studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-4">
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
              {tr('Merged Output Metadata', 'مشخصات مدل ترکیبی خروجی')}
            </h2>

            <div className="space-y-1.5">
              <label
                htmlFor="merge-name"
                className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
              >
                {tr('Output Model Name (without .pth)', 'نام فایل مدل خروجی (بدون پسوند .pth)')}
              </label>
              <input
                id="merge-name"
                dir="ltr"
                type="text"
                value={mergeParams.saveName}
                onChange={(e) => setMergeParams((m) => ({...m, saveName: e.target.value}))}
                className="w-full h-9 px-3 font-mono text-xs rounded-md bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429] text-zinc-900 dark:text-zinc-100"
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <SelectField
                id="merge-sr"
                label={tr('Sample Rate', 'نرخ نمونه‌برداری')}
                value={mergeParams.sampleRate}
                options={SAMPLE_RATES.map((r) => ({value: r.value, label: r.value}))}
                onChange={(v) =>
                  setMergeParams((m) => ({...m, sampleRate: v as RvcSampleRate}))
                }
              />
              <SelectField
                id="merge-ver"
                label={tr('Architecture', 'معماری')}
                value={mergeParams.version}
                options={RVC_VERSIONS.map((v) => ({value: v.value, label: v.value}))}
                onChange={(v) =>
                  setMergeParams((m) => ({...m, version: v as RvcVersion}))
                }
              />
            </div>

            <ToggleParameter
              id="merge-f0"
              label={tr('Pitch Guidance (if_f0)', 'هدایت گام (if_f0)')}
              description={tr(
                'Must match source models A and B.',
                'باید با وضعیت مدل‌های مبدأ A و B مطابقت داشته باشد.'
              )}
              checked={mergeParams.ifF0}
              onChange={(checked) => setMergeParams((m) => ({...m, ifF0: checked}))}
            />

            <div className="space-y-1.5">
              <label
                htmlFor="merge-info"
                className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
              >
                {tr('Embedded Model Info Note', 'یادداشت متادیتای داخل مدل')}
              </label>
              <input
                id="merge-info"
                type="text"
                value={mergeParams.info}
                onChange={(e) => setMergeParams((m) => ({...m, info: e.target.value}))}
                placeholder={tr('Optional author/blend notes', 'نام سازنده یا توضیحات ترکیب (اختیاری)')}
                className="w-full h-9 px-3 text-xs rounded-md bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429] text-zinc-900 dark:text-zinc-100"
              />
            </div>

            <button
              type="button"
              onClick={async () => {
                const res = await rvcBackendBridge.mergeModels(mergeParams);
                if (res.accepted) await handleScan(false);
                onBridgeReceipt(res);
              }}
              className="w-full h-10 px-4 inline-flex items-center justify-center gap-2 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-xs font-semibold transition-colors"
            >
              <GitMerge className="w-3.5 h-3.5" />
              <span>{tr('Merge Models', 'ترکیب مدل‌ها')}</span>
            </button>
          </div>
        </div>
      )}

      {tab === 'export' && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
          <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-4">
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
              {tr('Extract Small Inference Weights (.pth)', 'استخراج وزن‌های سبک استنتاج (.pth)')}
            </h2>

            <PathInputField
              id="ext-ckpt"
              label={tr('Source Generator Checkpoint (G_*.pth)', 'فایل چک‌پوینت مبدأ (G_*.pth)')}
              value={extractParams.checkpointPath}
              placeholder="logs/<experiment>/G_23333.pth"
              hint={tr(
                'Strips optimizer tensors and exports a compact ~55 MB inference .pth into assets/weights/.',
                'تانسورهای بهینه‌ساز را حذف کرده و یک فایل سبک حدود ۵۵ مگابایتی در assets/weights/ ذخیره می‌کند.'
              )}
              onChange={(v) => setExtractParams((p) => ({...p, checkpointPath: v}))}
              onBrowseRequest={async () => {
                const path = await pickFile(['pth']);
                if (path) setExtractParams((p) => ({...p, checkpointPath: path}));
              }}
            />

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <label
                  htmlFor="ext-name"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  {tr('Saved Name', 'نام ذخیره')}
                </label>
                <input
                  id="ext-name"
                  dir="ltr"
                  type="text"
                  value={extractParams.saveName}
                  onChange={(e) =>
                    setExtractParams((p) => ({...p, saveName: e.target.value}))
                  }
                  className="w-full h-9 px-3 font-mono text-xs rounded-md bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429] text-zinc-900 dark:text-zinc-100"
                />
              </div>

              <SelectField
                id="ext-sr"
                label={tr('Sample Rate', 'نرخ نمونه‌برداری')}
                value={extractParams.sampleRate}
                options={SAMPLE_RATES.map((r) => ({value: r.value, label: r.value}))}
                onChange={(v) =>
                  setExtractParams((p) => ({...p, sampleRate: v as RvcSampleRate}))
                }
              />

              <SelectField
                id="ext-ver"
                label={tr('Version', 'نسخه')}
                value={extractParams.version}
                options={RVC_VERSIONS.map((v) => ({value: v.value, label: v.value}))}
                onChange={(v) =>
                  setExtractParams((p) => ({...p, version: v as RvcVersion}))
                }
              />
            </div>

            <ToggleParameter
              id="ext-f0"
              label={tr('Pitch Guidance (if_f0)', 'هدایت گام (if_f0)')}
              description={tr(
                'Enable if checkpoint was trained with F0 pitch contours.',
                'در صورتی که چک‌پوینت با راهنمای گام F0 آموزش دیده، فعال بگذارید.'
              )}
              checked={extractParams.ifF0}
              onChange={(checked) => {
                setExtractF0Unknown(false);
                setExtractParams((p) => ({...p, ifF0: checked}));
              }}
            />
            {extractF0Unknown && (
              <p className="text-[11px] text-amber-600 dark:text-amber-400">
                {tr(
                  'This checkpoint does not record whether it was trained with F0, so your current toggle choice above is kept. Change it if the model was trained without pitch guidance.',
                  'این چک‌پوینت مشخص نمی‌کند با F0 آموزش دیده یا نه، پس انتخاب فعلی شما در بالا حفظ شد. اگر مدل بدون راهنمای گام آموزش دیده، آن را تغییر دهید.'
                )}
              </p>
            )}

            <button
              type="button"
              onClick={async () => {
                const res = await rvcBackendBridge.extractInferenceWeights(extractParams);
                if (res.accepted) await handleScan(false);
                onBridgeReceipt(res);
              }}
              className="w-full h-10 px-4 inline-flex items-center justify-center gap-2 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-xs font-semibold transition-colors"
            >
              <PackageCheck className="w-3.5 h-3.5" />
              <span>{tr('Extract Small Model', 'استخراج مدل سبک')}</span>
            </button>
          </div>

          <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-4">
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
              {tr('Export RVC Model to ONNX', 'تبدیل و خروجی مدل RVC به ONNX')}
            </h2>

            <PathInputField
              id="onnx-src"
              label={tr('Source Inference Model (.pth)', 'مدل استنتاج مبدأ (.pth)')}
              value={onnxParams.sourceModelPath}
              placeholder="assets/weights/speaker.pth"
              onChange={(v) => setOnnxParams((p) => ({...p, sourceModelPath: v}))}
              onBrowseRequest={async () => {
                const path = await pickFile(['pth']);
                if (path) setOnnxParams((p) => ({...p, sourceModelPath: path}));
              }}
            />

            <PathInputField
              id="onnx-out"
              label={tr('Destination ONNX Path (.onnx)', 'مسیر خروجی ONNX (.onnx)')}
              value={onnxParams.outputOnnxPath}
              placeholder="assets/weights/speaker.onnx"
              onChange={(v) => setOnnxParams((p) => ({...p, outputOnnxPath: v}))}
              onBrowseRequest={async () => {
                const path = await pickSaveFile('onnx');
                if (path) setOnnxParams((p) => ({...p, outputOnnxPath: path}));
              }}
            />

            <div className="grid grid-cols-2 gap-4">
              <SelectField
                id="onnx-sr"
                label={tr('Model Sample Rate', 'نرخ نمونه‌برداری مدل')}
                value={onnxParams.sampleRate}
                options={SAMPLE_RATES.map((r) => ({value: r.value, label: r.value}))}
                onChange={(v) =>
                  setOnnxParams((p) => ({...p, sampleRate: v as RvcSampleRate}))
                }
              />

              <SelectField
                id="onnx-opset"
                label={tr('ONNX Opset Version', 'نسخه ONNX Opset')}
                value={String(onnxParams.opsetVersion)}
                options={[
                  {value: '16', label: 'Opset 16'},
                  {value: '17', label: tr('Opset 17 (Recommended)', 'Opset 17 (پیشنهادی)')},
                ]}
                onChange={(v) =>
                  setOnnxParams((p) => ({...p, opsetVersion: Number(v)}))
                }
              />
            </div>

            <Phase1ReadinessNote
              message={tr(
                'The generator (net_g.infer) is traced into a graph with a dynamic time axis; requires the pytorch-core dependency. The graph consumes features, features_length, pitch, pitchf and speaker_id (no-f0 models export without the pitch inputs).',
                'موتور مولد (net_g.infer) با محور زمان پویا به گراف تبدیل می‌شود؛ وابستگی pytorch-core لازم است. گراف ورودی‌های features، features_length، pitch، pitchf و speaker_id می‌گیرد (مدل‌های بدون f0 بدون ورودی‌های گام خروجی گرفته می‌شوند).'
              )}
            />

            <button
              type="button"
              onClick={async () => {
                const res = await rvcBackendBridge.exportOnnxModel(onnxParams);
                onBridgeReceipt(res);
              }}
              className="w-full h-10 px-4 inline-flex items-center justify-center gap-2 rounded-md border border-zinc-200 dark:border-[#26262D] bg-zinc-50 dark:bg-[#16161B] text-xs font-semibold text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-[#1E1E24] transition-colors"
            >
              <FileOutput className="w-3.5 h-3.5" />
              <span>{tr('Export ONNX Graph', 'خروجی گراف ONNX')}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
