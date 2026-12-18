import React, {useState} from 'react';
import {Scissors} from 'lucide-react';
import {AudioOutputFormat, Uvr5Params} from '../../types/rvc';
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
}

export function AudioSeparationView({onBridgeReceipt}: AudioSeparationViewProps) {
  const {locale, tr} = useI18n();
  const [params, setParams] = useState<Uvr5Params>({
    inputDir: '',
    inputFiles: [],
    modelName: 'vocals-bs-roformer-368',
    vocalsOutputDir: 'opt',
    instrumentalOutputDir: 'opt',
    aggressiveness: 10,
    outputFormat: 'wav',
  });

  const handleSeparate = async () => {
    const res = await rvcBackendBridge.runUvr5Separation(params);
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
            <span>{tr('Run Stem Separation', 'اجرای جداسازی صوت')}</span>
          </button>
        }
      />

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
              value={params.inputFiles.join('\n')}
              onChange={(e) =>
                setParams((p) => ({
                  ...p,
                  inputFiles: e.target.value
                    .split('\n')
                    .map((l) => l.trim())
                    .filter(Boolean),
                }))
              }
              placeholder="/path/to/song_mix.wav"
              className="w-full p-3 font-mono text-xs rounded-md bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429] text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-600 focus:outline-none focus:border-zinc-500 dark:focus:border-zinc-400"
            />
            <button
              type="button"
              onClick={async () => {
                const path = await pickFile(['wav', 'flac', 'mp3', 'm4a', 'ogg', 'opus', 'aac']);
                if (path) setParams((p) => ({...p, inputFiles: [...p.inputFiles, path]}));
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
              'VR-DeEcho and onnx_dereverb models are typically run as a second pass after vocal isolation.',
              'مدل‌های VR-DeEcho و onnx_dereverb معمولاً در مرحله دوم و پس از جداسازی وکال اجرا می‌شوند.'
            )}
            onChange={(v) => setParams((p) => ({...p, modelName: v}))}
          />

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
              'Uses the local PyMSS engine. Download the selected model weights before running.',
              'از موتور محلی PyMSS استفاده می‌کند؛ پیش از اجرا وزن‌های مدل انتخابی را دانلود کنید.'
            )}
          />
        </div>
      </div>
    </div>
  );
}
