import React, {useEffect, useRef, useState} from 'react';
import {Download, FolderSync, Play, RefreshCw, Sliders, Square} from 'lucide-react';
import {
  AudioOutputFormat,
  BatchConversionParams,
  ModelInventoryEntry,
  VoiceConversionParams,
} from '../../types/rvc';
import {OUTPUT_FORMATS, RESAMPLE_RATES} from '../../data/rvcOptions';
import {audioObjectUrl, BridgeDispatchResult, downloadAudioFile, fetchAudioBlob, rvcBackendBridge} from '../../bridges/rvcBackendBridge';
import {pickFile, pickFolder} from '../../bridges/desktopBridge';
import {
  PathInputField,
  Phase1ReadinessNote,
  SectionHeader,
  SelectField,
  StudioRotaryKnob,
  StudioSegmentedControl,
  ToggleParameter,
} from '../shared/AudioControls';
import {TaskStatus, useTask} from '../shared/TaskStatus';
import {AcousticParticleOrb, OrbOperationMode} from '../shared/AcousticParticleOrb';
import {useI18n} from '../../i18n/translations';
import {RESAMPLE_RATES_FA} from '../../i18n/catalogFa';

interface VoiceConversionViewProps {
  initialModelPath?: string;
  initialIndexPath?: string;
  selectionNonce?: number;
  onBridgeReceipt: (receipt: BridgeDispatchResult) => void;
  orbMode: OrbOperationMode;
  onOrbModeChange: (mode: OrbOperationMode) => void;
  theme: 'dark' | 'light';
  onSendToMix?: (vocalPath: string) => void;
}

function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds - minutes * 60;
  return `${String(minutes).padStart(2, '0')}:${rest.toFixed(2).padStart(5, '0')}`;
}

/** Real waveform + duration decoded from the actual audio file. */
function RealWaveform({title, path, emptyReason, onTransportAction}: {
  title: string;
  path: string;
  emptyReason: string;
  onTransportAction: (action: 'play' | 'stop') => void;
}) {
  const {tr} = useI18n();
  const [peaks, setPeaks] = useState<number[]>([]);
  const [duration, setDuration] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    setPeaks([]);
    setDuration(null);
    setFailed(false);
    if (!path) return;
    void (async () => {
      try {
        const buffer = await (await fetchAudioBlob(path)).arrayBuffer();
        const context = new AudioContext();
        const decoded = await context.decodeAudioData(buffer);
        await context.close();
        if (!active) return;
        const channel = decoded.getChannelData(0);
        const bars = 72;
        const step = Math.max(1, Math.floor(channel.length / bars));
        const next: number[] = [];
        for (let i = 0; i < bars; i++) {
          let peak = 0;
          for (let j = i * step; j < Math.min(channel.length, (i + 1) * step); j += 16) {
            peak = Math.max(peak, Math.abs(channel[j]));
          }
          next.push(peak);
        }
        setPeaks(next);
        setDuration(decoded.duration);
      } catch {
        if (active) setFailed(true);
      }
    })();
    return () => {
      active = false;
    };
  }, [path]);
  return (
    <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-4">
      <div className="flex items-center justify-between gap-3 mb-2.5">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">{title}</p>
          <p dir="ltr" className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 truncate text-start">
            {path || emptyReason}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span dir="ltr" className="font-mono text-[11px] text-zinc-500 tabular-nums">
            {duration != null ? formatDuration(duration) : '--:--.--'}
          </span>
          <button type="button" onClick={() => onTransportAction('play')} aria-label={tr(`Play ${title}`, `پخش ${title}`)}
            className="w-7 h-7 inline-flex items-center justify-center rounded border border-zinc-200 dark:border-[#27272D]">
            <Play className="w-3 h-3" />
          </button>
          <button type="button" onClick={() => onTransportAction('stop')} aria-label={tr(`Stop ${title}`, `توقف ${title}`)}
            className="w-7 h-7 inline-flex items-center justify-center rounded border border-zinc-200 dark:border-[#27272D]">
            <Square className="w-3 h-3" />
          </button>
        </div>
      </div>
      <div dir="ltr" className="h-24 rounded-lg border border-zinc-200 dark:border-[#1E1E24] bg-zinc-50 dark:bg-[#070709] flex items-center justify-center px-3 overflow-hidden">
        {peaks.length ? (
          <div className="flex items-center gap-[2px] w-full h-full py-2">
            {peaks.map((peak, index) => (
              <div key={index} className="flex-1 bg-[#DC4433]/80 rounded-sm"
                style={{height: `${Math.max(3, peak * 100)}%`}} />
            ))}
          </div>
        ) : (
          <p className="text-xs text-zinc-500">
            {failed
              ? tr('Waveform could not be decoded for this file', 'موج‌نمای این فایل قابل خواندن نبود')
              : path
                ? tr('Decoding waveform…', 'در حال خواندن موج‌نما…')
                : emptyReason}
          </p>
        )}
      </div>
    </div>
  );
}

export function VoiceConversionView({
  initialModelPath,
  initialIndexPath,
  selectionNonce,
  onBridgeReceipt,
  orbMode,
  onOrbModeChange,
  theme,
  onSendToMix,
}: VoiceConversionViewProps) {
  const {locale, tr} = useI18n();
  const [mode, setMode] = useState<'single' | 'batch'>('single');
  const [outputPath, setOutputPath] = useState('');
  const [isConverting, setIsConverting] = useState(false);
  const [models, setModels] = useState<ModelInventoryEntry[]>([]);
  const batchTask = useTask('inference.batch');
  const singleTask = useTask('inference.single');
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);

  const [single, setSingle] = useState<VoiceConversionParams>({
    modelPath: '',
    speakerId: 0,
    inputAudioPath: '',
    outputDir: '',
    indexPath: '',
    autoMatchIndex: true,
    f0UpKey: 0,
    indexRate: 0.75,
    resampleSr: 0,
    rmsMixRate: 0.25,
    protect: 0.33,
    outputFormat: 'wav',
  });

  const [batch, setBatch] = useState<BatchConversionParams>({
    modelPath: '',
    speakerId: 0,
    inputDir: '',
    outputDir: 'opt',
    recursive: true,
    indexPath: '',
    f0UpKey: 0,
    indexRate: 0.75,
    resampleSr: 0,
    rmsMixRate: 0.25,
    protect: 0.33,
    outputFormat: 'wav',
  });

  const resampleOptions = RESAMPLE_RATES.map((r) => ({
    value: String(r.value),
    label: locale === 'fa' ? RESAMPLE_RATES_FA[r.value] ?? r.label : r.label,
  }));

  // Arriving from training with a finished clone selects it (and its fresh
  // index) in both single and batch conversion.
  useEffect(() => {
    if (!selectionNonce || !initialModelPath) return;
    setSingle((current) => ({...current, modelPath: initialModelPath, indexPath: initialIndexPath ?? ''}));
    setBatch((current) => ({...current, modelPath: initialModelPath, indexPath: initialIndexPath ?? ''}));
    void handleRefreshModels();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectionNonce]);

  useEffect(() => () => {
    audioRef.current?.pause();
    if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
  }, []);

  const stopPlayback = () => {
    audioRef.current?.pause();
    audioRef.current = null;
    if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
    audioUrlRef.current = null;
  };

  const handleRefreshModels = async () => {
    const res = await rvcBackendBridge.refreshModelInventory();
    const payload = res.payloadPreview as {models?: ModelInventoryEntry[]} | undefined;
    if (res.accepted) {
      const found = payload?.models ?? [];
      setModels(found);
      // Auto-select the newest ready clone (model + its index) so the user
      // never has to hunt for the files training just produced.
      const ready = found.find((model) => model.associatedIndexPath) ?? found[0];
      if (ready) {
        setSingle((current) => current.modelPath ? current
          : {...current, modelPath: ready.filePath, indexPath: ready.associatedIndexPath || current.indexPath});
        setBatch((current) => current.modelPath ? current
          : {...current, modelPath: ready.filePath, indexPath: ready.associatedIndexPath || current.indexPath});
      }
    }
    onBridgeReceipt(res);
  };

  useEffect(() => {
    void handleRefreshModels();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const result = singleTask?.result as {outputPath?: string} | undefined;
    if (singleTask?.state === 'succeeded' && result?.outputPath) {
      setOutputPath(result.outputPath);
    }
    setIsConverting(singleTask?.state === 'running');
  }, [singleTask?.state, singleTask?.result]);

  const handleRunSingle = async () => {
    const res = await rvcBackendBridge.runSingleVoiceConversion(single);
    onBridgeReceipt(res);
  };

  const handleCancelSingle = async () => {
    const res = await rvcBackendBridge.cancelSingleVoiceConversion();
    onBridgeReceipt(res);
  };

  const handleRunBatch = async () => {
    const res = await rvcBackendBridge.runBatchVoiceConversion(batch);
    onBridgeReceipt(res);
  };

  const handleCancelBatch = async () => {
    const res = await rvcBackendBridge.cancelBatchVoiceConversion();
    onBridgeReceipt(res);
  };

  const handleTransportPreview = async (
    deckEn: string,
    deckFa: string,
    action: 'play' | 'stop'
  ) => {
    stopPlayback();
    if (action === 'stop') return;
    const path = deckEn === 'Source Input' ? single.inputAudioPath : outputPath;
    if (!path) return;
    try {
      const url = await audioObjectUrl(path);
      const audio = new Audio(url);
      audioRef.current = audio;
      audioUrlRef.current = url;
      await audio.play();
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      const summary = /failed to fetch|networkerror|load failed|notsupportederror|no supported source/i.test(raw)
        ? tr(
            'Playback could not start. The converted file is safe on disk; wait a few seconds and press play again, or use Download converted vocal.',
            'پخش شروع نشد. فایل تبدیل‌شده روی دیسک سالم است؛ چند ثانیه صبر کنید و دوباره پخش را بزنید، یا از دانلود وکال تبدیل‌شده استفاده کنید.',
          )
        : raw;
      onBridgeReceipt({
        accepted: false,
        implementedInPhase: 1,
        actionId: 'transport.play',
        endpointContract: `Audio Transport (${locale === 'fa' ? deckFa : deckEn})`,
        summary,
        timestampIso: new Date().toISOString(),
      });
    }
  };

  const handleDownloadOutput = async () => {
    if (!outputPath) return;
    try {
      const fileName = await downloadAudioFile(outputPath);
      onBridgeReceipt({
        accepted: true,
        implementedInPhase: 1,
        actionId: 'transport.download',
        endpointContract: 'Audio Transport (Master Output)',
        summary: tr(`Downloaded ${fileName}`, `${fileName} دانلود شد`),
        timestampIso: new Date().toISOString(),
      });
    } catch (error) {
      onBridgeReceipt({
        accepted: false,
        implementedInPhase: 1,
        actionId: 'transport.download',
        endpointContract: 'Audio Transport (Master Output)',
        summary: error instanceof Error ? error.message : String(error),
        timestampIso: new Date().toISOString(),
      });
    }
  };

  return (
    <div className="space-y-6">
      <SectionHeader
        title={tr('Voice Conversion', 'تبدیل صدا')}
        subtitle={tr(
          'Master acoustic voice conversion console with 3D spatial harmonic field, rotary DSP encoders, and Faiss timbre retrieval.',
          'کنسول اصلی تبدیل آکوستیک صدا مجهز به میدان هارمونیک سه‌بعدی، کنترلرهای چرخشی DSP و بازیابی رنگ صدا با Faiss.'
        )}
        actions={
          <div className="flex items-center gap-2">
            <div className="inline-flex p-1 rounded-md bg-zinc-200/70 dark:bg-[#0E0E11] border border-zinc-200 dark:border-[#242429]">
              <button
                type="button"
                onClick={() => setMode('single')}
                className={`h-7 px-3 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                  mode === 'single'
                    ? 'bg-white dark:bg-[#1E1E24] text-zinc-900 dark:text-zinc-100'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
                }`}
              >
                {tr('Single Inference', 'تبدیل تکی')}
              </button>
              <button
                type="button"
                onClick={() => setMode('batch')}
                className={`h-7 px-3 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                  mode === 'batch'
                    ? 'bg-white dark:bg-[#1E1E24] text-zinc-900 dark:text-zinc-100'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
                }`}
              >
                {tr('Batch Conversion', 'تبدیل دسته‌ای')}
              </button>
            </div>

            <button
              type="button"
              onClick={handleRefreshModels}
              className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] bg-white dark:bg-[#131317] text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-[#1B1B21] transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{tr('Scan Models', 'اسکن مدل‌ها')}</span>
            </button>
          </div>
        }
      />

      {models.length > 0 && (
        <SelectField
          id="vc-scanned-model"
          label={tr('Scanned Models', 'مدل‌های یافت‌شده')}
          value={mode === 'single' ? single.modelPath : batch.modelPath}
          options={[
            {value: '', label: '—'},
            ...models.map((model) => ({
              value: model.filePath,
              label: model.name === model.fileName.replace(/\.pth$/i, '')
                ? model.name
                : `${model.name} (${model.fileName})`,
            })),
          ]}
          onChange={(v) => {
            // Pair the .index found beside the model (same folder) so a
            // folder-shaped download converts with retrieval immediately.
            const paired = models.find((model) => model.filePath === v)?.associatedIndexPath ?? '';
            if (mode === 'single') {
              setSingle((s) => ({...s, modelPath: v, indexPath: paired || s.indexPath}));
            } else {
              setBatch((b) => ({...b, modelPath: v, indexPath: paired || b.indexPath}));
            }
          }}
        />
      )}

      {mode === 'single' ? (
        <div className="space-y-6">
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
            <div className="xl:col-span-5 flex flex-col">
              <AcousticParticleOrb
                mode={orbMode}
                onModeChange={onOrbModeChange}
                theme={theme}
                title={tr('Acoustic Spatial Core', 'هسته فضایی آکوستیک')}
                subtitle={tr(
                  'Drag to orbit · Click for impulse · Move cursor to sculpt',
                  'برای چرخش بکشید · کلیک برای پالس موج · حرکت نشانگر برای شکل‌دهی'
                )}
              />
            </div>

            <div className="xl:col-span-7 flex flex-col justify-between gap-4">
              <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-4">
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
                  <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    {tr('Voice Model & Input Routing', 'مسیر مدل صدا و فایل ورودی')}
                  </h2>
                  <span dir="ltr" className="font-mono text-[11px] text-zinc-500 dark:text-zinc-500">
                    assets/weights/**/*.pth
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
                  <div className="sm:col-span-9">
                    <PathInputField
                      id="vc-model-path"
                      label={tr('Inferencing Voice Model (.pth)', 'فایل مدل صدای مقصد (.pth)')}
                      value={single.modelPath}
                      placeholder="assets/weights/speaker_model.pth"
                      onChange={(v) => setSingle((s) => ({...s, modelPath: v}))}
                      onBrowseRequest={async () => {
                        const path = await pickFile(['pth']);
                        if (path) setSingle((s) => ({...s, modelPath: path}));
                      }}
                      browseLabel={tr('Select', 'انتخاب')}
                    />
                  </div>
                  <div className="sm:col-span-3 space-y-1.5">
                    <label
                      htmlFor="vc-speaker-id"
                      className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                    >
                      {tr('Speaker ID (sid)', 'شناسه گوینده (sid)')}
                    </label>
                    <input
                      id="vc-speaker-id"
                      dir="ltr"
                      type="number"
                      min={0}
                      max={2333}
                      value={single.speakerId}
                      onChange={(e) =>
                        setSingle((s) => ({
                          ...s,
                          speakerId: Math.max(0, Number(e.target.value) || 0),
                        }))
                      }
                      className="w-full h-9 px-3 font-mono text-xs rounded-md bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429] text-zinc-900 dark:text-zinc-100 tabular-nums focus:outline-none focus:border-zinc-500 dark:focus:border-zinc-400"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <PathInputField
                    id="vc-index-path"
                    label={tr('Feature Index File (.index)', 'فایل ایندکس ویژگی (.index)')}
                    value={single.indexPath}
                    placeholder="logs/<exp>/added_IVF..._v2.index"
                    onChange={(v) => setSingle((s) => ({...s, indexPath: v}))}
                    onBrowseRequest={async () => {
                      const path = await pickFile(['index']);
                      if (path) setSingle((s) => ({...s, indexPath: path}));
                    }}
                  />
                  <PathInputField
                    id="vc-input-audio"
                    label={tr('Source Audio File Path', 'مسیر فایل صوتی ورودی')}
                    value={single.inputAudioPath}
                    placeholder="/path/to/vocals.wav"
                    onChange={(v) => setSingle((s) => ({...s, inputAudioPath: v}))}
                    onBrowseRequest={async () => {
                      const path = await pickFile(['wav', 'flac', 'mp3', 'm4a', 'ogg', 'opus', 'aac']);
                      if (path) setSingle((s) => ({...s, inputAudioPath: path}));
                    }}
                    browseLabel={tr('Pick', 'انتخاب فایل')}
                  />
                </div>

                <PathInputField
                  id="vc-output-dir"
                  label={tr('Output Folder (empty = app outputs)', 'پوشه‌ی خروجی (خالی = خروجی‌های برنامه)')}
                  value={single.outputDir}
                  placeholder={tr('Choose where the converted file is saved', 'محل ذخیره‌ی فایل تبدیل‌شده را انتخاب کنید')}
                  onChange={(v) => setSingle((s) => ({...s, outputDir: v}))}
                  onBrowseRequest={async () => {
                    const path = await pickFolder();
                    if (path) setSingle((s) => ({...s, outputDir: path}));
                  }}
                />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center pt-1">
                  <ToggleParameter
                    id="vc-auto-index"
                    label={tr('Auto-Match Feature Index', 'تطبیق خودکار فایل ایندکس')}
                    description={tr(
                      'Pair selected .pth voice with matching .index file.',
                      'اتصال خودکار فایل .pth انتخاب‌شده به فایل .index متناظر.'
                    )}
                    checked={single.autoMatchIndex}
                    onChange={(checked) => setSingle((s) => ({...s, autoMatchIndex: checked}))}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <RealWaveform
                  title={tr('Source Input Deck', 'دک صوتی ورودی')}
                  path={single.inputAudioPath}
                  emptyReason={tr('Awaiting source audio', 'در انتظار فایل صوتی ورودی')}
                  onTransportAction={(act) =>
                    handleTransportPreview('Source Input', 'ورودی اصلی', act)
                  }
                />
                <RealWaveform
                  title={tr('Master Output Deck', 'دک خروجی نهایی')}
                  path={outputPath}
                  emptyReason={tr('Awaiting voice conversion', 'در انتظار تبدیل صدا')}
                  onTransportAction={(act) =>
                    handleTransportPreview('Master Output', 'خروجی مستر', act)
                  }
                />
              </div>
              {outputPath && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleDownloadOutput()}
                    className="h-9 px-4 inline-flex items-center gap-2 rounded-md border border-zinc-200 dark:border-[#26262D] bg-white dark:bg-[#131317] text-xs font-semibold text-zinc-800 dark:text-zinc-100 whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{tr('Download converted vocal', 'دانلود وکال تبدیل‌شده')}</span>
                  </button>
                  {onSendToMix && (
                    <button
                      type="button"
                      onClick={() => onSendToMix(outputPath)}
                      className="h-9 px-4 inline-flex items-center gap-2 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-xs font-semibold whitespace-nowrap"
                    >
                      <span>{tr('Send converted vocal to Final Mix', 'ارسال وکال تبدیل‌شده به میکس نهایی')}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
              <div className="flex items-center gap-2">
                <Sliders className="w-4 h-4 text-[#DC4433]" />
                <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {tr('DSP & Acoustic Mastering Rack', 'رک پردازش DSP و مسترینگ صدا')}
                </h2>
              </div>
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                {tr(
                  'Drag rotary encoders vertically, scroll, or double-click to reset',
                  'پیچ‌ها را عمودی بکشید، اسکرول کنید یا برای بازنشانی دابل‌کلیک کنید'
                )}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5">
              <StudioRotaryKnob
                id="vc-pitch"
                label={tr('Transpose', 'تغییر گام (Pitch)')}
                value={single.f0UpKey}
                min={-24}
                max={24}
                step={1}
                defaultValue={0}
                formatValue={(v) => `${v > 0 ? `+${v}` : v} st`}
                hint={tr('Semitone pitch offset', 'تغییر گام بر حسب نیم‌پرده')}
                onChange={(v) => setSingle((s) => ({...s, f0UpKey: v}))}
              />
              <StudioRotaryKnob
                id="vc-index-rate"
                label={tr('Index Ratio', 'ضریب ایندکس')}
                value={single.indexRate}
                min={0}
                max={1}
                step={0.01}
                defaultValue={0.75}
                formatValue={(v) => v.toFixed(2)}
                hint={tr('Timbre feature retrieval', 'شدت اعمال رنگ صدای مدل')}
                onChange={(v) => setSingle((s) => ({...s, indexRate: v}))}
              />
              <StudioRotaryKnob
                id="vc-rms-mix"
                label={tr('RMS Mix', 'ترکیب بلندی (RMS)')}
                value={single.rmsMixRate}
                min={0}
                max={1}
                step={0.01}
                defaultValue={0.25}
                formatValue={(v) => v.toFixed(2)}
                hint={tr('Volume envelope blend', 'تطبیق پوش بلندی ورودی و خروجی')}
                onChange={(v) => setSingle((s) => ({...s, rmsMixRate: v}))}
              />
              <StudioRotaryKnob
                id="vc-protect"
                label={tr('Protect', 'محافظت صامت‌ها')}
                value={single.protect}
                min={0}
                max={0.5}
                step={0.01}
                defaultValue={0.33}
                formatValue={(v) => v.toFixed(2)}
                hint={tr('Voiceless consonants', 'حفاظت از حروف بی‌صدا و تنفس')}
                onChange={(v) => setSingle((s) => ({...s, protect: v}))}
              />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 pt-2 border-t border-zinc-100 dark:border-[#1E1E24] items-end">
              <div className="lg:col-span-6 space-y-3">
                <Phase1ReadinessNote
                  message={tr(
                    'Pitch extraction: AstraF0 (automatic, no method to choose). F0 models need astraf0.pt from System & Dependencies; no-F0 models convert without it.',
                    'استخراج گام با AstraF0 به‌صورت خودکار انجام می‌شود و روش دیگری برای انتخاب نیست. مدل‌های دارای F0 به فایل astraf0.pt از بخش سیستم و وابستگی‌ها نیاز دارند؛ مدل‌های بدون F0 بدون آن تبدیل می‌شوند.'
                  )}
                />
              </div>

              <div className="lg:col-span-3 space-y-3">
                <SelectField
                  id="vc-resample"
                  label={tr('Resample Output (Hz)', 'نمونه‌برداری مجدد خروجی (Hz)')}
                  value={String(single.resampleSr)}
                  options={resampleOptions}
                  onChange={(v) => setSingle((s) => ({...s, resampleSr: Number(v)}))}
                />
                <StudioSegmentedControl
                  label={tr('Export Format', 'فرمت فایل خروجی')}
                  value={single.outputFormat}
                  options={OUTPUT_FORMATS.map((fmt) => ({
                    value: fmt,
                    label: fmt.toUpperCase(),
                  }))}
                  onChange={(v) =>
                    setSingle((s) => ({...s, outputFormat: v as AudioOutputFormat}))
                  }
                />
              </div>

              <div className="lg:col-span-3 space-y-2.5">
                <button
                  type="button"
                  onClick={handleRunSingle}
                  disabled={isConverting}
                  className="w-full h-11 px-5 inline-flex items-center justify-center gap-2 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] disabled:opacity-60 text-white text-sm font-semibold transition-colors"
                >
                  <Play className="w-4 h-4" />
                  <span>{isConverting ? tr('Converting…', 'در حال تبدیل…') : tr('Convert Voice', 'تبدیل صدا')}</span>
                </button>
                {isConverting && (
                  <button
                    type="button"
                    onClick={() => void handleCancelSingle()}
                    className="w-full h-9 px-4 inline-flex items-center justify-center gap-2 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold"
                  >
                    <Square className="w-3.5 h-3.5" />
                    <span>{tr('Cancel conversion', 'لغو تبدیل')}</span>
                  </button>
                )}
                <TaskStatus task={singleTask} />
                <Phase1ReadinessNote
                  message={tr(
                    'Runs locally through the Python RVC engine. The output path appears after completion.',
                    'پردازش با موتور محلی Python RVC انجام می‌شود و مسیر خروجی پس از پایان نمایش داده می‌شود.'
                  )}
                />
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          <div className="xl:col-span-7 space-y-5">
            <AcousticParticleOrb
              mode={orbMode}
              onModeChange={onOrbModeChange}
              theme={theme}
              compact
              title={tr('Batch Spatial Core', 'هسته فضایی پردازش دسته‌ای')}
              subtitle={tr(
                'Drag to orbit · Pulses during batch queue dispatch',
                'برای چرخش بکشید · هنگام ارسال صف دسته‌ای پالس می‌زند'
              )}
            />
            <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
                <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {tr('Batch Folder Routing', 'مسیر پوشه‌های پردازش دسته‌ای')}
                </h2>
                <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  {tr('Sequential GPU Queue', 'صف پردازش ترتیبی GPU')}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
                <div className="sm:col-span-9">
                  <PathInputField
                    id="batch-model-path"
                    label={tr('Target Voice Model (.pth)', 'مدل صدای مقصد (.pth)')}
                    value={batch.modelPath}
                    placeholder="assets/weights/speaker_model.pth"
                    onChange={(v) => setBatch((b) => ({...b, modelPath: v}))}
                    onBrowseRequest={async () => {
                      const path = await pickFile(['pth']);
                      if (path) setBatch((b) => ({...b, modelPath: path}));
                    }}
                  />
                </div>
                <div className="sm:col-span-3 space-y-1.5">
                  <label
                    htmlFor="batch-speaker-id"
                    className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                  >
                    {tr('Speaker ID', 'شناسه گوینده')}
                  </label>
                  <input
                    id="batch-speaker-id"
                    dir="ltr"
                    type="number"
                    min={0}
                    max={2333}
                    value={batch.speakerId}
                    onChange={(e) =>
                      setBatch((b) => ({
                        ...b,
                        speakerId: Math.max(0, Number(e.target.value) || 0),
                      }))
                    }
                    className="w-full h-9 px-3 font-mono text-xs rounded-md bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429] text-zinc-900 dark:text-zinc-100 tabular-nums"
                  />
                </div>
              </div>

              <PathInputField
                id="batch-index-path"
                label={tr('Feature Index File (.index)', 'فایل ایندکس ویژگی (.index)')}
                value={batch.indexPath}
                placeholder="logs/<experiment>/added_IVF..._v2.index"
                onChange={(v) => setBatch((b) => ({...b, indexPath: v}))}
                onBrowseRequest={async () => {
                  const path = await pickFile(['index']);
                  if (path) setBatch((b) => ({...b, indexPath: path}));
                }}
              />

              <PathInputField
                id="batch-input-dir"
                label={tr('Input Audio Folder Path', 'پوشه فایل‌های صوتی ورودی')}
                value={batch.inputDir}
                placeholder="/path/to/raw_vocals_folder"
                onChange={(v) => setBatch((b) => ({...b, inputDir: v}))}
                onBrowseRequest={async () => {
                  const path = await pickFolder();
                  if (path) setBatch((b) => ({...b, inputDir: path}));
                }}
              />

              <PathInputField
                id="batch-output-dir"
                label={tr('Output Folder Path', 'پوشه ذخیره فایل‌های خروجی')}
                value={batch.outputDir}
                placeholder="opt"
                onChange={(v) => setBatch((b) => ({...b, outputDir: v}))}
                onBrowseRequest={async () => {
                  const path = await pickFolder();
                  if (path) setBatch((b) => ({...b, outputDir: path}));
                }}
              />
            </div>

            <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] overflow-hidden">
              <div className="px-5 py-3.5 border-b border-zinc-100 dark:border-[#1E1E24] flex items-center justify-between">
                <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {tr('Batch Processing Queue', 'صف پردازش دسته‌ای')}
                </h3>
              </div>
              <div className="p-5">
                <ToggleParameter
                  id="batch-recursive"
                  label={tr('Recursive (keep folder structure)', 'بازگشتی (حفظ ساختار پوشه‌ها)')}
                  description={tr(
                    'Convert audio in subfolders too and mirror the folder structure in the output, with a per-file result list.',
                    'صداهای زیرپوشه‌ها هم تبدیل و ساختار پوشه‌ها در خروجی حفظ می‌شود، با فهرست نتیجه‌ی فایل‌به‌فایل.'
                  )}
                  checked={batch.recursive}
                  onChange={(checked) => setBatch((b) => ({...b, recursive: checked}))}
                />
                <TaskStatus task={batchTask} />
              </div>
            </div>
          </div>

          <div className="xl:col-span-5 studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-5">
            <div className="pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
              <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {tr('Shared Batch Console', 'کنسول مشترک پردازش دسته‌ای')}
              </h2>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <StudioRotaryKnob
                id="batch-pitch"
                label={tr('Transpose', 'تغییر گام')}
                value={batch.f0UpKey}
                min={-24}
                max={24}
                step={1}
                defaultValue={0}
                formatValue={(v) => `${v > 0 ? `+${v}` : v} st`}
                onChange={(v) => setBatch((b) => ({...b, f0UpKey: v}))}
              />
              <StudioRotaryKnob
                id="batch-index-rate"
                label={tr('Index Ratio', 'ضریب ایندکس')}
                value={batch.indexRate}
                min={0}
                max={1}
                step={0.01}
                defaultValue={0.75}
                formatValue={(v) => v.toFixed(2)}
                onChange={(v) => setBatch((b) => ({...b, indexRate: v}))}
              />
              <StudioRotaryKnob
                id="batch-rms-mix"
                label={tr('RMS Mix', 'ترکیب RMS')}
                value={batch.rmsMixRate}
                min={0}
                max={1}
                step={0.01}
                defaultValue={0.25}
                formatValue={(v) => v.toFixed(2)}
                onChange={(v) => setBatch((b) => ({...b, rmsMixRate: v}))}
              />
              <StudioRotaryKnob
                id="batch-protect"
                label={tr('Protect', 'محافظت صامت')}
                value={batch.protect}
                min={0}
                max={0.5}
                step={0.01}
                defaultValue={0.33}
                formatValue={(v) => v.toFixed(2)}
                onChange={(v) => setBatch((b) => ({...b, protect: v}))}
              />
            </div>

            <Phase1ReadinessNote
              message={tr(
                'Pitch extraction: AstraF0 (automatic). F0 models need astraf0.pt from System & Dependencies.',
                'استخراج گام با AstraF0 به‌صورت خودکار انجام می‌شود. مدل‌های دارای F0 به فایل astraf0.pt از بخش سیستم و وابستگی‌ها نیاز دارند.'
              )}
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-zinc-100 dark:border-[#1E1E24]">
              <SelectField
                id="batch-resample"
                label={tr('Resample Output', 'نرخ نمونه‌برداری خروجی')}
                value={String(batch.resampleSr)}
                options={resampleOptions}
                onChange={(v) => setBatch((b) => ({...b, resampleSr: Number(v)}))}
              />
              <SelectField
                id="batch-format"
                label={tr('Output Format', 'فرمت خروجی')}
                value={batch.outputFormat}
                options={OUTPUT_FORMATS.map((fmt) => ({
                  value: fmt,
                  label: fmt.toUpperCase(),
                }))}
                onChange={(v) =>
                  setBatch((b) => ({...b, outputFormat: v as AudioOutputFormat}))
                }
              />
            </div>

            <div className="pt-2 flex items-center gap-2.5">
              <button
                type="button"
                onClick={handleRunBatch}
                className="flex-1 h-10 px-4 inline-flex items-center justify-center gap-2 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-xs font-semibold transition-colors whitespace-nowrap"
              >
                <FolderSync className="w-4 h-4" />
                <span>{tr('Start Batch Conversion', 'شروع تبدیل دسته‌ای')}</span>
              </button>
              <button
                type="button"
                onClick={handleCancelBatch}
                className="h-10 px-3.5 inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-[#1A1A20] whitespace-nowrap"
              >
                <Square className="w-3.5 h-3.5" />
                <span>{tr('Stop', 'توقف')}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
