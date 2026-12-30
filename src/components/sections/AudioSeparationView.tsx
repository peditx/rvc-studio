import React, {useEffect, useState} from 'react';
import {Download, Scissors, Square} from 'lucide-react';
import {AudioOutputFormat, Uvr5ModelStatus, Uvr5Params} from '../../types/rvc';
import {OUTPUT_FORMATS, UVR5_MODELS} from '../../data/rvcOptions';
import {BridgeDispatchResult, rvcBackendBridge} from '../../bridges/rvcBackendBridge';
import {pickFile, pickFolder} from '../../bridges/desktopBridge';
import {
  PathInputField,
  Phase1ReadinessNote,
  SectionHeader,
  SelectField,
  StudioSegmentedControl,
} from '../shared/AudioControls';
import {useI18n} from '../../i18n/translations';
import {UVR5_MODELS_FA} from '../../i18n/catalogFa';

interface AudioSeparationViewProps {
  onBridgeReceipt: (receipt: BridgeDispatchResult) => void;
  onSendToMix?: (instrumentalPath: string) => void;
}

export function AudioSeparationView({onBridgeReceipt, onSendToMix}: AudioSeparationViewProps) {
  const {locale, tr} = useI18n();
  const [params, setParams] = useState<Uvr5Params>({
    inputDir: '',
    inputFiles: [],
    modelName: 'vocals-bs-roformer-368',
    vocalsOutputDir: 'opt',
    instrumentalOutputDir: 'opt',
    outputFormat: 'wav',
  });
  const [modelStatus, setModelStatus] = useState<Record<string, Uvr5ModelStatus> | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [filesText, setFilesText] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [sepProgress, setSepProgress] = useState('');
  const [sepResults, setSepResults] = useState<Array<{path: string; ok: boolean; message: string}>>([]);
  const [outputs, setOutputs] = useState<string[]>([]);
  const [pairs, setPairs] = useState<Array<{input: string; vocals: string; instrumental: string}>>([]);

  const refreshModelStatus = async () => {
    const res = await rvcBackendBridge.uvr5ModelStatus();
    if (!res.accepted) {
      onBridgeReceipt(res);
      return;
    }
    setModelStatus((res.payloadPreview as {models: Record<string, Uvr5ModelStatus>}).models);
  };

  useEffect(() => {
    void refreshModelStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleDownloadModel = async () => {
    setDownloading(true);
    const res = await rvcBackendBridge.downloadUvr5Model(params.modelName);
    onBridgeReceipt(res);
    setDownloading(false);
    if (res.accepted) void refreshModelStatus();
  };

  const selectedStatus = modelStatus?.[params.modelName];

  useEffect(() => {
    if (!isProcessing) return;
    const timer = setInterval(() => {
      void (async () => {
        const status = await rvcBackendBridge.uvr5Status();
        const payload = status.payloadPreview as {
          state?: string;
          percent?: number | null;
          detail?: string;
          outputs?: string[];
          pairs?: Array<{input: string; vocals: string; instrumental: string}>;
          results?: Array<{path: string; ok: boolean; message: string}>;
        } | undefined;
        if (!payload) return;
        setSepProgress(
          `${payload.percent != null ? `${payload.percent}%` : ''}${payload.detail ? ` · ${payload.detail}` : ''}`
        );
        if (payload.results) setSepResults(payload.results);
        if (payload.state !== 'running') {
          setIsProcessing(false);
          if (payload.outputs?.length) setOutputs(payload.outputs);
          if (payload.pairs?.length) setPairs(payload.pairs);
        }
      })();
    }, 1500);
    return () => clearInterval(timer);
  }, [isProcessing]);

  const handleSeparate = async () => {
    const inputFiles = filesText.split('\n').map((l) => l.trim()).filter(Boolean);
    setSepProgress('');
    setSepResults([]);
    setOutputs([]);
    setPairs([]);
    const res = await rvcBackendBridge.runUvr5Separation({...params, inputFiles});
    onBridgeReceipt(res);
    if (res.accepted) setIsProcessing(true);
  };

  const handleCancelSeparation = async () => {
    const res = await rvcBackendBridge.cancelUvr5Separation();
    onBridgeReceipt(res);
  };

  return (
    <div className="space-y-6">
      <SectionHeader
        title={tr('Audio Separation (UVR5)', 'جداسازی صدا و موسیقی (UVR5)')}
        subtitle={tr(
          'Isolate lead vocals, remove backing harmonies, and strip echo or room reverb prior to voice conversion or dataset preparation.',
          'ایزوله‌سازی صدای خواننده اصلی، حذف هم‌خوان‌ها و پاک‌سازی اکو یا ریورب اتاق پیش از تبدیل صدا یا آماده‌سازی دیتاست.'
        )}
        actions={
          <button
            type="button"
            onClick={handleSeparate}
            className="h-9 px-4 inline-flex items-center gap-2 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-xs font-semibold whitespace-nowrap"
          >
            <Scissors className="w-3.5 h-3.5" />
            <span>{isProcessing ? tr('Separating…', 'در حال جداسازی…') : tr('Run Stem Separation', 'اجرای جداسازی صوت')}</span>
          </button>
        }
      />

      {(isProcessing || sepProgress || sepResults.length > 0 || outputs.length > 0) && (
        <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-4 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs text-zinc-600 dark:text-zinc-300">{sepProgress || tr('Separation running…', 'جداسازی در حال اجراست…')}</p>
            {isProcessing && (
              <button type="button" onClick={() => void handleCancelSeparation()}
                className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] text-[11px] font-semibold">
                <Square className="w-3 h-3" />
                <span>{tr('Cancel separation', 'لغو جداسازی')}</span>
              </button>
            )}
          </div>
          {sepResults.map((entry) => (
            <p key={entry.path} className={`text-[11px] ${entry.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
              <span dir="ltr" className="font-mono">{entry.path}</span> — {entry.message}
            </p>
          ))}
          {outputs.map((output) => (
            <p key={output} dir="ltr" className="text-[11px] font-mono text-zinc-600 dark:text-zinc-300">{output}</p>
          ))}
          {onSendToMix && pairs.map((pair) => (
            <div key={pair.instrumental} className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => onSendToMix(pair.instrumental)}
                className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-[11px] font-semibold whitespace-nowrap"
              >
                <span>{tr('Send instrumental to Final Mix', 'ارسال موزیک بدون وکال به میکس نهایی')}</span>
              </button>
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                {tr(
                  'Convert the vocal stem with your cloned voice first, then send it to the mix too.',
                  'وکال جداشده را اول با صدای کلون‌شده تبدیل کنید، بعد آن را هم به میکس بفرستید.'
                )}
              </span>
            </div>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7 studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-4">
          <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
            {tr('Input & Stem Output Directories', 'مسیرهای فایل ورودی و خروجی استم‌ها')}
          </h2>

          <PathInputField
            id="uvr-input-dir"
            label={tr('Input Audio Folder Path', 'پوشه فایل‌های صوتی ورودی')}
            value={params.inputDir}
            placeholder="/path/to/mixed_tracks_folder"
            hint={tr(
              'Batch-processes all audio files inside the folder, or provide individual file paths below.',
              'تمام فایل‌های صوتی داخل پوشه را پردازش می‌کند، یا مسیر فایل‌های مشخص را در کادر زیر بنویسید.'
            )}
            onChange={(v) => setParams((p) => ({...p, inputDir: v}))}
            onBrowseRequest={async () => {
              const path = await pickFolder();
              if (path) setParams((p) => ({...p, inputDir: path}));
            }}
          />

          <div className="space-y-1.5">
            <label
              htmlFor="uvr-file-list"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
            >
              {tr(
                'Or Specific Audio File Paths (one per line)',
                'یا مسیر فایل‌های صوتی مشخص (در هر خط یک مسیر)'
              )}
            </label>
            <textarea
              id="uvr-file-list"
              dir="ltr"
              rows={4}
              value={filesText}
              onChange={(e) => setFilesText(e.target.value)}
              placeholder="/path/to/song_mix.wav"
              className="w-full p-3 font-mono text-xs rounded-md bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429] text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-600 focus:outline-none focus:border-zinc-500 dark:focus:border-zinc-400"
            />
            <button
              type="button"
              onClick={async () => {
                const path = await pickFile(['wav', 'flac', 'mp3', 'm4a', 'ogg', 'opus', 'aac']);
                if (path) setFilesText((text) => (text.trim() ? `${text.trimEnd()}\n${path}` : path));
              }}
              className="h-8 px-3 rounded-md border border-zinc-200 dark:border-[#242429] text-xs hover:bg-zinc-50 dark:hover:bg-[#1A1A20]"
            >
              {tr('Add audio file', 'افزودن فایل صوتی')}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-zinc-100 dark:border-[#1E1E24]">
            <PathInputField
              id="uvr-vocals-out"
              label={tr('Vocals / Primary Output Folder', 'پوشه خروجی صدای خواننده (Vocals)')}
              value={params.vocalsOutputDir}
              placeholder="opt"
              onChange={(v) => setParams((p) => ({...p, vocalsOutputDir: v}))}
              onBrowseRequest={async () => {
                const path = await pickFolder();
                if (path) setParams((p) => ({...p, vocalsOutputDir: path}));
              }}
            />
            <PathInputField
              id="uvr-inst-out"
              label={tr('Instrumentals / Non-Vocals Folder', 'پوشه خروجی موسیقی بی‌کلام')}
              value={params.instrumentalOutputDir}
              placeholder="opt"
              onChange={(v) => setParams((p) => ({...p, instrumentalOutputDir: v}))}
              onBrowseRequest={async () => {
                const path = await pickFolder();
                if (path) setParams((p) => ({...p, instrumentalOutputDir: path}));
              }}
            />
          </div>
        </div>

        <div className="xl:col-span-5 studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-5">
          <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
            {tr('UVR5 Separation Console', 'کنسول جداسازی UVR5')}
          </h2>

          <SelectField
            id="uvr-model"
            label={tr('Separation / De-Echo Model', 'مدل جداسازی / حذف اکو')}
            value={params.modelName}
            options={UVR5_MODELS.map((m) => ({
              value: m.value,
              label: locale === 'fa' ? UVR5_MODELS_FA[m.value] ?? m.label : m.label,
            }))}
            hint={tr(
              'Weights download per model from the upstream PyMSS catalog (HuggingFace · baicai1145/pymss) and are byte-verified after transfer.',
              'وزن‌ها به‌ازای هر مدل از کاتالوگ PyMSS بالادستی (HuggingFace · baicai1145/pymss) دانلود و پس از انتقال بایت‌به‌بایت راستی‌آزمایی می‌شوند.'
            )}
            onChange={(v) => setParams((p) => ({...p, modelName: v}))}
          />

          {selectedStatus ? (
            <div className="rounded-md border border-zinc-200 dark:border-[#242429] p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`text-xs font-medium ${
                    selectedStatus.ready
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-amber-600 dark:text-amber-400'
                  }`}
                >
                  {selectedStatus.ready
                    ? tr('Model weights ready', 'وزن‌های مدل آماده است')
                    : tr('Model weights missing', 'وزن‌های مدل موجود نیست')}
                </span>
                {!selectedStatus.ready && (
                  <button
                    type="button"
                    onClick={() => void handleDownloadModel()}
                    disabled={downloading}
                    className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>
                      {downloading
                        ? tr('Downloading…', 'در حال دانلود…')
                        : `${tr('Download', 'دانلود')} · ${(selectedStatus.downloadBytes / 1024 / 1024).toFixed(0)} MB`}
                    </span>
                  </button>
                )}
              </div>
              {!selectedStatus.ready && selectedStatus.missingFiles.length > 0 && (
                <p dir="ltr" className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 break-all">
                  {selectedStatus.missingFiles.join(', ')}
                </p>
              )}
            </div>
          ) : null}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
            <StudioSegmentedControl
              label={tr('Export Format', 'فرمت خروجی')}
              value={params.outputFormat}
              options={OUTPUT_FORMATS.map((fmt) => ({
                value: fmt,
                label: fmt.toUpperCase(),
              }))}
              onChange={(v) =>
                setParams((p) => ({...p, outputFormat: v as AudioOutputFormat}))
              }
            />
          </div>

          <Phase1ReadinessNote
            message={tr(
              'Runs on the local PyMSS engine. Downloads are synchronous: the window stays responsive but the receipt arrives when the transfer finishes (each model is ~0.6–0.9 GB). The full pack can also be installed from System & Dependencies.',
              'روی موتور محلی PyMSS اجرا می‌شود؛ دانلودها همگام‌اند (پنجره واکنش‌گرا می‌ماند ولی رسید هنگام پایان انتقال می‌رسد — هر مدل حدود ۰٫۶ تا ۰٫۹ گیگابایت). بسته کامل هم از بخش «سیستم و وابستگی‌ها» قابل نصب است.'
            )}
          />
        </div>
      </div>
    </div>
  );
}
