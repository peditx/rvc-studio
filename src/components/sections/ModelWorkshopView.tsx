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
import {pickFile, pickFiles, pickFolder, pickSaveFile} from '../../bridges/desktopBridge';
import {
  PathInputField,
  Phase1ReadinessNote,
  SectionHeader,
  SelectField,
  StudioRotaryKnob,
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
  const [hfFiles, setHfFiles] = useState<Array<{path: string; sizeLabel: string}>>([]);
  const [selectedHfFiles, setSelectedHfFiles] = useState<string[]>([]);
  const [downloadProgress, setDownloadProgress] = useState('');
  const [mergeCheck, setMergeCheck] = useState('');
  const [infoEdit, setInfoEdit] = useState('');
  const [renameName, setRenameName] = useState('');
  const [importPath, setImportPath] = useState('');
  const [importIndexPath, setImportIndexPath] = useState('');
  const [importName, setImportName] = useState('');
  const [inspectInfo, setInspectInfo] = useState('');
  const [models, setModels] = useState<ModelInventoryEntry[]>([]);
  const [checkpoints, setCheckpoints] = useState<CheckpointEntry[]>([]);
  const [mergeParams, setMergeParams] = useState<ModelMergeParams>({
    modelAPath: '',
    modelBPath: '',
    alpha: 0.5,
    saveName: 'merged_voice_v2',
    sampleRate: '40k',
    version: 'v2',
    info: '',
  });

  const [extractParams, setExtractParams] = useState<ModelExtractParams>({
    checkpointPath: '',
    saveName: 'extracted_speaker',
    sampleRate: '40k',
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


  const isHfRepo = !downloadSource.trim().startsWith('https://');

  const handleListHfFiles = async () => {
    const res = await rvcBackendBridge.hfModelFiles(downloadSource.trim());
    onBridgeReceipt(res);
    const payload = res.payloadPreview as {files?: Array<{path: string; sizeLabel: string}>} | undefined;
    if (res.accepted && payload?.files) {
      setHfFiles(payload.files);
      setSelectedHfFiles(payload.files.map((file) => file.path));
    }
  };

  const handleDownloadModel = async () => {
    if (!downloadSource.trim() || !downloadName.trim() || downloading) return;
    setDownloading(true);
    setDownloadProgress('');
    try {
      const res = await rvcBackendBridge.downloadVoiceModel(
        downloadSource.trim(),
        downloadName.trim(),
        isHfRepo && hfFiles.length ? selectedHfFiles : []
      );
      onBridgeReceipt(res);
      if (!res.accepted) return;
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        const status = await rvcBackendBridge.modelDownloadStatus();
        const payload = status.payloadPreview as {
          state?: string;
          error?: string;
          progress?: {operations?: Record<string, {file?: string; percent?: number | null; downloadedBytes?: number; totalBytes?: number | null}>};
        } | undefined;
        const operations = Object.values(payload?.progress?.operations ?? {});
        const current = operations[0];
        if (current) {
          setDownloadProgress(
            `${current.file ?? ''}${current.percent != null ? ` — ${current.percent}%` : ''}` +
            (current.totalBytes ? ` (${Math.round((current.downloadedBytes ?? 0) / 1048576)}/${Math.round(current.totalBytes / 1048576)} MB)` : '')
          );
        }
        if (payload?.state === 'succeeded') {
          setDownloadProgress(tr('Download complete; model recognised below.', 'دانلود تمام شد؛ مدل پایین شناسایی شد.'));
          await handleScan(false);
          break;
        }
        if (payload?.state === 'failed' || payload?.state === 'cancelled') {
          setDownloadProgress(payload.error || payload.state);
          break;
        }
      }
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
              {isHfRepo && downloadSource.trim() && (
                <button
                  type="button"
                  onClick={() => void handleListHfFiles()}
                  className="h-9 px-4 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold"
                >
                  {tr('List repo files', 'فهرست فایل‌های ریپو')}
                </button>
              )}
              <button
                type="button"
                disabled={downloading || !downloadSource.trim() || !downloadName.trim()}
                onClick={() => void handleDownloadModel()}
                className="h-9 px-4 rounded-md bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold disabled:opacity-40"
              >
                {downloading ? tr('Downloading…', 'در حال دانلود…') : tr('Download model', 'دانلود مدل')}
              </button>
              {downloading && (
                <button
                  type="button"
                  onClick={() => void rvcBackendBridge.cancelModelDownload().then(onBridgeReceipt)}
                  className="h-9 px-4 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold"
                >
                  {tr('Cancel download', 'لغو دانلود')}
                </button>
              )}
            </div>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {tr(
                'Downloads are accepted only from allowlisted hosts: huggingface.co (and its CDN subdomains), github.com, raw.githubusercontent.com and GitHub release asset hosts. Other links are refused by the backend.',
                'دانلود فقط از میزبان‌های مجاز پذیرفته می‌شود: huggingface.co و زیردامنه‌های CDN آن، github.com، raw.githubusercontent.com و میزبان‌های فایل ریلیز GitHub. لینک‌های دیگر توسط بک‌اند رد می‌شوند.'
              )}
            </p>
            {hfFiles.length > 0 && (
              <div className="space-y-1">
                <p className="text-[11px] font-medium">
                  {tr('Choose which files to download:', 'انتخاب کنید کدام فایل‌ها دانلود شوند:')}
                </p>
                {hfFiles.map((file) => (
                  <label key={file.path} className="flex items-center gap-2 text-[11px]">
                    <input
                      type="checkbox"
                      checked={selectedHfFiles.includes(file.path)}
                      onChange={(e) =>
                        setSelectedHfFiles((current) =>
                          e.target.checked
                            ? [...current, file.path]
                            : current.filter((item) => item !== file.path)
                        )
                      }
                    />
                    <span dir="ltr" className="font-mono">{file.path}</span>
                    <span className="text-zinc-500">{file.sizeLabel}</span>
                  </label>
                ))}
              </div>
            )}
            {downloadProgress && (
              <p dir="ltr" className="text-[11px] font-mono text-zinc-600 dark:text-zinc-300">{downloadProgress}</p>
            )}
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
                  <div
                    key={model.id}
                    className="w-full px-5 py-3 flex items-center justify-between gap-4 text-start hover:bg-zinc-50 dark:hover:bg-[#17171C]"
                  >
                    <button type="button" onClick={() => { setInspectPath(model.filePath); setInfoEdit(model.note ?? ''); }} className="min-w-0 text-start flex-1">
                    <span className="min-w-0">
                      <span className="block text-xs font-medium truncate">{model.name}</span>
                      <span dir="ltr" className="block mt-1 font-mono text-[11px] text-zinc-500 truncate">
                        {model.filePath}
                      </span>
                    </span>
                    </button>
                    <span className="font-mono text-[11px] text-zinc-500 whitespace-nowrap">
                      {model.version} · {model.sampleRate} · {model.sizeLabel}
                      {model.speakerInfo?.length
                        ? ` · ${model.speakerInfo.map((sp) => `${sp.id}:${sp.name}`).join(', ')}`
                        : ''}
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        if (!window.confirm(tr(`Delete model file ${model.fileName}? Its .index stays.`, `فایل مدل ${model.fileName} حذف شود؟ فایل .index آن می‌ماند.`))) return;
                        const res = await rvcBackendBridge.deleteModel(model.filePath);
                        onBridgeReceipt(res);
                        if (res.accepted) await handleScan(false);
                      }}
                      className="text-[11px] font-medium text-red-500 whitespace-nowrap"
                    >
                      {tr('Delete', 'حذف')}
                    </button>
                  </div>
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
            <div className="flex flex-wrap items-end gap-2 pt-2 border-t border-zinc-100 dark:border-[#1E1E24]">
              <label className="flex-1 min-w-56 space-y-1">
                <span className="text-[11px] font-medium">{tr('Embedded info note', 'یادداشت متادیتای داخل مدل')}</span>
                <input value={infoEdit} onChange={(e) => setInfoEdit(e.target.value)}
                  className="w-full h-9 px-3 rounded-md border border-zinc-200 dark:border-[#26262D] bg-transparent text-xs" />
              </label>
              <button type="button" disabled={!inspectPath}
                onClick={async () => {
                  const res = await rvcBackendBridge.updateModelInfo(inspectPath, infoEdit);
                  onBridgeReceipt(res);
                  if (res.accepted) await handleScan(false);
                }}
                className="h-9 px-4 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold disabled:opacity-40">
                {tr('Save info', 'ذخیره‌ی یادداشت')}
              </button>
              <label className="w-44 space-y-1">
                <span className="text-[11px] font-medium">{tr('New file name', 'نام تازه‌ی فایل')}</span>
                <input dir="ltr" value={renameName} onChange={(e) => setRenameName(e.target.value)}
                  className="w-full h-9 px-3 rounded-md border border-zinc-200 dark:border-[#26262D] bg-transparent text-xs font-mono" />
              </label>
              <button type="button" disabled={!inspectPath || !renameName.trim()}
                onClick={async () => {
                  const res = await rvcBackendBridge.renameModel(inspectPath, renameName.trim());
                  onBridgeReceipt(res);
                  if (res.accepted) await handleScan(false);
                }}
                className="h-9 px-4 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold disabled:opacity-40">
                {tr('Rename', 'تغییر نام')}
              </button>
            </div>
            <div className="flex flex-wrap items-end gap-2 pt-2 border-t border-zinc-100 dark:border-[#1E1E24]">
              <div className="flex-1 min-w-56">
                <PathInputField id="import-model" label={tr('Import local model (.pth)', 'واردکردن مدل محلی (.pth)')}
                  value={importPath} placeholder="/path/to/model.pth" onChange={setImportPath}
                  onBrowseRequest={async () => { const path = await pickFile(['pth']); if (path) setImportPath(path); }} />
              </div>
              <div className="flex-1 min-w-48">
                <PathInputField id="import-index" label={tr('Its .index (optional)', 'فایل .index آن (اختیاری)')}
                  value={importIndexPath} placeholder="/path/to/added.index" onChange={setImportIndexPath}
                  onBrowseRequest={async () => { const path = await pickFile(['index']); if (path) setImportIndexPath(path); }} />
              </div>
              <label className="w-40 space-y-1">
                <span className="text-[11px] font-medium">{tr('Folder name', 'نام پوشه')}</span>
                <input dir="ltr" value={importName} onChange={(e) => setImportName(e.target.value)}
                  className="w-full h-9 px-3 rounded-md border border-zinc-200 dark:border-[#26262D] bg-transparent text-xs font-mono" />
              </label>
              <button type="button" disabled={!importPath}
                onClick={async () => {
                  const res = await rvcBackendBridge.importModel(importPath, importName.trim(), importIndexPath);
                  onBridgeReceipt(res);
                  if (res.accepted) await handleScan(false);
                }}
                className="h-9 px-4 rounded-md bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold disabled:opacity-40">
                {tr('Import model', 'وارد کردن مدل')}
              </button>
            </div>

            <div className="pt-2 border-t border-zinc-100 dark:border-[#1E1E24] space-y-2">
              <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                {tr('Use existing RVC assets', 'استفاده از assets موجود RVC')}
              </p>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                {tr(
                  'Already have the official RVC package? Select its assets folder (or the pretrained / pretrained_v2 folder, or pretrained .pth files such as D32k.pth and f0G40k.pth). All 24 pretrained weights, HuBERT, voice models, indices and PyMSS weights are recognised and used in place — nothing is copied or downloaded again.',
                  'پکیج رسمی RVC را داری؟ پوشه‌ی assets آن را انتخاب کن (یا پوشه‌ی pretrained / pretrained_v2، یا فایل‌های .pth وزن آماده مثل D32k.pth و f0G40k.pth). هر ۲۴ وزن آماده، HuBERT، مدل‌های صدا، ایندکس‌ها و وزن‌های PyMSS درجا شناخته و استفاده می‌شوند؛ چیزی کپی یا دوباره دانلود نمی‌شود.'
                )}
              </p>
              <div className="flex flex-wrap gap-2">
                <button type="button"
                  onClick={async () => {
                    const path = await pickFolder();
                    if (!path) return;
                    const res = await rvcBackendBridge.registerAssets([path]);
                    onBridgeReceipt(res);
                    if (res.accepted) await handleScan(false);
                  }}
                  className="h-9 px-4 rounded-md bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold">
                  {tr('Select assets folder', 'انتخاب پوشه‌ی assets')}
                </button>
                <button type="button"
                  onClick={async () => {
                    const paths = await pickFiles(['pth']);
                    if (!paths.length) return;
                    const res = await rvcBackendBridge.registerAssets(paths);
                    onBridgeReceipt(res);
                    if (res.accepted) await handleScan(false);
                  }}
                  className="h-9 px-4 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold">
                  {tr('Select pretrained .pth files', 'انتخاب فایل‌های .pth وزن آماده')}
                </button>
              </div>
            </div>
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
                    const {generatorFile: checkpointPath, sampleRate, version} = checkpoint;
                    setExtractParams((p) => ({
                      ...p,
                      checkpointPath,
                      sampleRate,
                      version,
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

            <Phase1ReadinessNote
              message={tr(
                'Pitch guidance (F0) is detected from the source weights automatically; both models must share the same structure.',
                'هدایت گام (F0) به‌صورت خودکار از وزن‌های مبدأ تشخیص داده می‌شود؛ هر دو مدل باید ساختار یکسانی داشته باشند.'
              )}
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
              disabled={!mergeParams.modelAPath || !mergeParams.modelBPath}
              onClick={async () => {
                const res = await rvcBackendBridge.mergeCheck(mergeParams.modelAPath, mergeParams.modelBPath);
                setMergeCheck(res.summary);
                onBridgeReceipt(res);
              }}
              className="w-full h-10 px-4 inline-flex items-center justify-center gap-2 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold disabled:opacity-40"
            >
              <Search className="w-3.5 h-3.5" />
              <span>{tr('Check A/B compatibility first', 'اول سازگاری A/B را بررسی کن')}</span>
            </button>
            {mergeCheck && <p className="text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-300">{mergeCheck}</p>}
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

            <Phase1ReadinessNote
              message={tr(
                'Pitch guidance (F0) is detected from the checkpoint weights automatically; nothing to set here.',
                'هدایت گام (F0) به‌صورت خودکار از وزن‌های چک‌پوینت تشخیص داده می‌شود؛ اینجا چیزی برای تنظیم نیست.'
              )}
            />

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
                'The generator (net_g.infer) is traced into a graph with a dynamic time axis and verified with the ONNX checker; requires the pytorch-core and onnx-export dependencies (System & Dependencies). The graph consumes features, features_length, pitch, pitchf and speaker_id (no-f0 models export without the pitch inputs).',
                'موتور مولد (net_g.infer) با محور زمان پویا به گراف تبدیل و با ONNX checker راستی‌آزمایی می‌شود؛ وابستگی‌های pytorch-core و onnx-export از بخش سیستم و وابستگی‌ها لازم‌اند. گراف ورودی‌های features، features_length، pitch، pitchf و speaker_id می‌گیرد (مدل‌های بدون f0 بدون ورودی‌های گام خروجی گرفته می‌شوند).'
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
