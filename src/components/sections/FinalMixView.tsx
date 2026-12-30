import React, {useEffect, useRef, useState} from 'react';
import {Music, Play, Square} from 'lucide-react';
import {FinalMixParams, MixOutputFormat} from '../../types/rvc';
import {audioObjectUrl, BridgeDispatchResult, rvcBackendBridge} from '../../bridges/rvcBackendBridge';
import {pickFile, pickFolder} from '../../bridges/desktopBridge';
import {
  PathInputField,
  Phase1ReadinessNote,
  SectionHeader,
  SliderParameter,
  StudioSegmentedControl,
  ToggleParameter,
} from '../shared/AudioControls';
import {TaskStatus, useTask} from '../shared/TaskStatus';
import {useI18n} from '../../i18n/translations';

interface FinalMixViewProps {
  initialVocalPath?: string;
  initialInstrumentalPath?: string;
  handoffNonce?: number;
  onBridgeReceipt: (receipt: BridgeDispatchResult) => void;
}

const AUDIO_EXTENSIONS = ['wav', 'flac', 'mp3', 'm4a', 'ogg', 'opus', 'aac', 'wma', 'webm'];

export function FinalMixView({
  initialVocalPath,
  initialInstrumentalPath,
  handoffNonce,
  onBridgeReceipt,
}: FinalMixViewProps) {
  const {locale, tr} = useI18n();
  const [params, setParams] = useState<FinalMixParams>({
    vocalPath: '',
    instrumentalPath: '',
    outputDir: '',
    outputName: '',
    vocalGainDb: 0,
    instrumentalGainDb: 0,
    outputFormat: 'wav',
    preventClipping: true,
  });
  const [outputPath, setOutputPath] = useState('');
  const mixTask = useTask('mix.final');
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);

  // Arriving from separation/conversion prefills the stems so the user
  // never retypes a path the app already knows.
  useEffect(() => {
    if (!handoffNonce) return;
    setParams((current) => ({
      ...current,
      vocalPath: initialVocalPath || current.vocalPath,
      instrumentalPath: initialInstrumentalPath || current.instrumentalPath,
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoffNonce]);

  useEffect(() => {
    const result = mixTask?.result as {outputPath?: string} | undefined;
    if (mixTask?.state === 'succeeded' && result?.outputPath) {
      setOutputPath(result.outputPath);
    }
  }, [mixTask?.state, mixTask?.result]);

  const stopPlayback = () => {
    audioRef.current?.pause();
    audioRef.current = null;
    if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
    audioUrlRef.current = null;
  };

  useEffect(() => stopPlayback, []);

  const playPreview = async (path: string, labelEn: string, labelFa: string) => {
    stopPlayback();
    if (!path) return;
    try {
      const url = await audioObjectUrl(path);
      const audio = new Audio(url);
      audioRef.current = audio;
      audioUrlRef.current = url;
      await audio.play();
    } catch (error) {
      onBridgeReceipt({
        accepted: false,
        implementedInPhase: 1,
        actionId: 'mix.preview',
        endpointContract: `Final Mix Preview (${locale === 'fa' ? labelFa : labelEn})`,
        summary: error instanceof Error ? error.message : String(error),
        timestampIso: new Date().toISOString(),
      });
    }
  };

  const isRunning = mixTask?.state === 'running';
  const canMix = Boolean(params.vocalPath.trim() && params.instrumentalPath.trim()) && !isRunning;

  const handleMix = async () => {
    setOutputPath('');
    const res = await rvcBackendBridge.runFinalMix(params);
    onBridgeReceipt(res);
  };

  const handleCancel = async () => {
    const res = await rvcBackendBridge.cancelFinalMix();
    onBridgeReceipt(res);
  };

  const previewButton = (path: string, labelEn: string, labelFa: string) => (
    <div className="flex items-center gap-2">
      <button
        type="button"
        disabled={!path}
        onClick={() => void playPreview(path, labelEn, labelFa)}
        className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] text-[11px] font-semibold disabled:opacity-40"
      >
        <Play className="w-3 h-3" />
        <span>{tr(`Play ${labelEn}`, `پخش ${labelFa}`)}</span>
      </button>
      <button
        type="button"
        onClick={stopPlayback}
        aria-label={tr('Stop preview', 'توقف پیش‌نمایش')}
        className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] text-[11px] font-semibold"
      >
        <Square className="w-3 h-3" />
        <span>{tr('Stop', 'توقف')}</span>
      </button>
    </div>
  );

  return (
    <div className="space-y-6">
      <SectionHeader
        title={tr('Final Mix', 'میکس نهایی آهنگ')}
        subtitle={tr(
          'Lay the converted cloned vocal over the instrumental stem and export the finished song — no DAW needed. Stems sent from Audio Separation and Voice Conversion arrive here prefilled.',
          'وکال تبدیل‌شده با صدای کلون‌شده را روی موزیک بدون وکال بنشانید و آهنگ نهایی را خروجی بگیرید — بدون نیاز به DAW. فایل‌های ارسالی از جداسازی و تبدیل صدا خودکار اینجا پر می‌شوند.'
        )}
        actions={
          <div className="flex items-center gap-2">
            {isRunning && (
              <button
                type="button"
                onClick={() => void handleCancel()}
                className="h-9 px-4 inline-flex items-center gap-2 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold whitespace-nowrap"
              >
                <Square className="w-3.5 h-3.5" />
                <span>{tr('Cancel mix', 'لغو میکس')}</span>
              </button>
            )}
            <button
              type="button"
              disabled={!canMix}
              onClick={() => void handleMix()}
              className="h-9 px-4 inline-flex items-center gap-2 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap"
            >
              <Music className="w-3.5 h-3.5" />
              <span>{isRunning ? tr('Mixing…', 'در حال میکس…') : tr('Build Final Song', 'ساخت آهنگ نهایی')}</span>
            </button>
          </div>
        }
      />

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7 studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-5">
          <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
            {tr('Stems', 'فایل‌های وکال و موزیک')}
          </h2>

          <div className="space-y-2">
            <PathInputField
              id="mix-vocal"
              label={tr('Converted Vocal (your cloned voice)', 'وکال تبدیل‌شده (صدای کلون‌شده‌ی شما)')}
              value={params.vocalPath}
              placeholder={tr('Send it from Voice Conversion, or pick the file', 'از تبدیل صدا ارسال کنید یا فایل را انتخاب کنید')}
              onChange={(v) => setParams((p) => ({...p, vocalPath: v}))}
              onBrowseRequest={async () => {
                const path = await pickFile(AUDIO_EXTENSIONS);
                if (path) setParams((p) => ({...p, vocalPath: path}));
              }}
            />
            {previewButton(params.vocalPath, 'vocal', 'وکال')}
          </div>

          <div className="space-y-2">
            <PathInputField
              id="mix-instrumental"
              label={tr('Instrumental (music without vocals)', 'موزیک بدون وکال')}
              value={params.instrumentalPath}
              placeholder={tr('Send it from Audio Separation, or pick the file', 'از جداسازی صدا ارسال کنید یا فایل را انتخاب کنید')}
              onChange={(v) => setParams((p) => ({...p, instrumentalPath: v}))}
              onBrowseRequest={async () => {
                const path = await pickFile(AUDIO_EXTENSIONS);
                if (path) setParams((p) => ({...p, instrumentalPath: path}));
              }}
            />
            {previewButton(params.instrumentalPath, 'instrumental', 'موزیک')}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-zinc-100 dark:border-[#1E1E24]">
            <PathInputField
              id="mix-output-dir"
              label={tr('Output Folder (empty = app outputs)', 'پوشه‌ی خروجی (خالی = خروجی‌های برنامه)')}
              value={params.outputDir}
              placeholder={tr('Choose where the final song is saved', 'محل ذخیره‌ی آهنگ نهایی را انتخاب کنید')}
              onChange={(v) => setParams((p) => ({...p, outputDir: v}))}
              onBrowseRequest={async () => {
                const path = await pickFolder();
                if (path) setParams((p) => ({...p, outputDir: path}));
              }}
            />
            <div className="space-y-1.5">
              <label htmlFor="mix-output-name" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                {tr('Song Name (empty = automatic)', 'نام آهنگ (خالی = خودکار)')}
              </label>
              <input
                id="mix-output-name"
                type="text"
                value={params.outputName}
                onChange={(e) => setParams((p) => ({...p, outputName: e.target.value}))}
                placeholder={tr('e.g. my-cover', 'مثلاً آهنگ-من')}
                className="w-full h-9 px-3 text-xs rounded-md bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429] text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-600 focus:outline-none focus:border-zinc-500 dark:focus:border-zinc-400 transition-colors"
              />
            </div>
          </div>
        </div>

        <div className="xl:col-span-5 studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-5">
          <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
            {tr('Mix Console', 'کنسول میکس')}
          </h2>

          <SliderParameter
            id="mix-vocal-gain"
            label={tr('Vocal Loudness', 'بلندی وکال')}
            value={params.vocalGainDb}
            min={-24}
            max={12}
            step={0.5}
            defaultValue={0}
            formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`}
            hint={tr('Real decibel offset applied to the vocal stem.', 'تغییر واقعی بلندی وکال بر حسب دسی‌بل.')}
            onChange={(v) => setParams((p) => ({...p, vocalGainDb: v}))}
          />
          <SliderParameter
            id="mix-instrumental-gain"
            label={tr('Music Loudness', 'بلندی موزیک')}
            value={params.instrumentalGainDb}
            min={-24}
            max={12}
            step={0.5}
            defaultValue={0}
            formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`}
            hint={tr('Real decibel offset applied to the instrumental stem.', 'تغییر واقعی بلندی موزیک بر حسب دسی‌بل.')}
            onChange={(v) => setParams((p) => ({...p, instrumentalGainDb: v}))}
          />

          <ToggleParameter
            id="mix-limiter"
            label={tr('Prevent Clipping (limiter)', 'جلوگیری از کلیپینگ (لیمیتر)')}
            description={tr(
              'A gentle limiter caps peaks at 0.95 so the summed stems do not distort.',
              'لیمیتر ملایم سقف صدا را روی ۰٫۹۵ نگه می‌دارد تا جمع دو فایل دیستورت نشود.'
            )}
            checked={params.preventClipping}
            onChange={(checked) => setParams((p) => ({...p, preventClipping: checked}))}
          />
          {!params.preventClipping && (
            <p className="text-[11px] leading-relaxed text-amber-600 dark:text-amber-400">
              {tr(
                'Limiter is off: loud stems can clip and distort in the final song.',
                'لیمیتر خاموش است: فایل‌های بلند ممکن است در آهنگ نهایی کلیپ و دیستورت شوند.'
              )}
            </p>
          )}

          <StudioSegmentedControl
            label={tr('Export Format', 'فرمت خروجی')}
            value={params.outputFormat}
            options={(['wav', 'mp3', 'flac'] as MixOutputFormat[]).map((fmt) => ({
              value: fmt,
              label: fmt.toUpperCase(),
            }))}
            onChange={(v) => setParams((p) => ({...p, outputFormat: v as MixOutputFormat}))}
          />

          <Phase1ReadinessNote
            message={tr(
              'Runs on the app FFmpeg: both stems are aligned to 48 kHz stereo, gains are applied, and the output lasts as long as the longer stem. Existing files are never overwritten.',
              'با FFmpeg خود برنامه اجرا می‌شود: هر دو فایل به ۴۸ کیلوهرتز استریو هم‌تراز می‌شوند، بلندی‌ها اعمال می‌شود و طول خروجی برابر فایل طولانی‌تر است. فایل موجود هرگز بازنویسی نمی‌شود.'
            )}
          />
        </div>
      </div>

      <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-3">
        <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          {tr('Final Song', 'آهنگ نهایی')}
        </h2>
        <TaskStatus task={mixTask} />
        {outputPath && (
          <div className="space-y-2">
            <p dir="ltr" className="font-mono text-[11px] text-emerald-600 dark:text-emerald-400 break-all">
              {outputPath}
            </p>
            {previewButton(outputPath, 'final song', 'آهنگ نهایی')}
          </div>
        )}
      </div>
    </div>
  );
}
