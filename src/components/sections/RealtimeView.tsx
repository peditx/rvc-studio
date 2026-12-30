import React, {useEffect, useState} from 'react';
import {Mic, Play, RefreshCw, Square} from 'lucide-react';
import {ModelInventoryEntry, RealtimeDeviceList, RealtimeParams, RealtimeSessionStatus} from '../../types/rvc';
import {BridgeDispatchResult, rvcBackendBridge} from '../../bridges/rvcBackendBridge';
import {
  PathInputField,
  Phase1ReadinessNote,
  SectionHeader,
  SelectField,
  SliderParameter,
  StudioRotaryKnob,
  ToggleParameter,
} from '../shared/AudioControls';
import {AcousticParticleOrb, OrbOperationMode} from '../shared/AcousticParticleOrb';
import {useI18n} from '../../i18n/translations';

interface RealtimeViewProps {
  onBridgeReceipt: (receipt: BridgeDispatchResult) => void;
  orbMode: OrbOperationMode;
  onOrbModeChange: (mode: OrbOperationMode) => void;
  theme: 'dark' | 'light';
}

export function RealtimeView({
  onBridgeReceipt,
  orbMode,
  onOrbModeChange,
  theme,
}: RealtimeViewProps) {
  const {tr} = useI18n();
  const [devices, setDevices] = useState<RealtimeDeviceList | null>(null);
  const [status, setStatus] = useState<RealtimeSessionStatus | null>(null);
  const [streamArmed, setStreamArmed] = useState(false);
  const [params, setParams] = useState<RealtimeParams>({
    modelPath: '',
    indexPath: '',
    speakerId: 0,
    hostApi: '',
    inputDevice: '',
    outputDevice: '',
    exclusiveMode: false,
    sampleRate: 40000,
    thresholdDb: -45,
    pitch: 0,
    formantShift: 0,
    indexRate: 0.3,
    rmsMixRate: 0.25,
    blockTime: 0.25,
    crossfadeLength: 0.05,
    extraTime: 2.5,
    cpuThreads: 4,
    inputNoiseReduce: false,
    outputNoiseReduce: false,
    recordOutput: false,
  });
  const [models, setModels] = useState<ModelInventoryEntry[]>([]);

  const fetchDevices = async (hostApi: string, selectDefaults: boolean) => {
    const res = await rvcBackendBridge.realtimeDevices(hostApi);
    if (!res.accepted) {
      onBridgeReceipt(res);
      return;
    }
    const list = res.payloadPreview as RealtimeDeviceList;
    setDevices(list);
    if (!selectDefaults) return;
    setParams((p) => ({
      ...p,
      hostApi: list.selectedHostApi || p.hostApi,
      inputDevice: list.inputDevices.some((d) => d.name === p.inputDevice)
        ? p.inputDevice
        : list.defaultInput || list.inputDevices[0]?.name || '',
      outputDevice: list.outputDevices.some((d) => d.name === p.outputDevice)
        ? p.outputDevice
        : list.defaultOutput || list.outputDevices[0]?.name || '',
    }));
  };

  useEffect(() => {
    void fetchDevices('', true);
    void rvcBackendBridge.refreshModelInventory().then((res) => {
      const payload = res.payloadPreview as {models?: ModelInventoryEntry[]} | undefined;
      if (res.accepted && payload?.models) setModels(payload.models);
    });
    // A stream started before this view was reopened keeps running.
    void rvcBackendBridge.realtimeStatus().then((res) => {
      if (res.accepted && (res.payloadPreview as RealtimeSessionStatus).running) setStreamArmed(true);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!streamArmed) return;
    let active = true;
    const poll = async () => {
      const res = await rvcBackendBridge.realtimeStatus();
      if (!active || !res.accepted) return;
      const next = res.payloadPreview as RealtimeSessionStatus;
      setStatus(next);
      if (!next.running) setStreamArmed(false);
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 2000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [streamArmed]);

  // Live parameters the engine can change mid-stream (pitch/formant/index
  // rate via upstream change_*; gate/mix/noise read per block). Timing,
  // model and speaker need a restart and are not sent here.
  useEffect(() => {
    if (!streamArmed) return;
    const timer = window.setTimeout(() => {
      void rvcBackendBridge.realtimeLiveParams({
        pitch: params.pitch,
        formantShift: params.formantShift,
        indexRate: params.indexRate,
        thresholdDb: params.thresholdDb,
        rmsMixRate: params.rmsMixRate,
        inputNoiseReduce: params.inputNoiseReduce,
        outputNoiseReduce: params.outputNoiseReduce,
      });
    }, 400);
    return () => window.clearTimeout(timer);
  }, [
    streamArmed,
    params.pitch,
    params.formantShift,
    params.indexRate,
    params.thresholdDb,
    params.rmsMixRate,
    params.inputNoiseReduce,
    params.outputNoiseReduce,
  ]);

  const selectedModel = models.find((model) => model.filePath === params.modelPath);

  const handleStart = async () => {
    const res = await rvcBackendBridge.startRealtimeConversion(params);
    onBridgeReceipt(res);
    if (res.accepted) {
      setStatus(null);
      setStreamArmed(true);
    }
  };

  const handleStop = async () => {
    const res = await rvcBackendBridge.stopRealtimeConversion();
    onBridgeReceipt(res);
    if (res.accepted) {
      setStreamArmed(false);
      setStatus((current) => (current ? {...current, running: false, state: 'stopped'} : current));
    }
  };

  const totalLatencyMs =
    status?.estimatedLatencyMs != null
      ? Math.round(status.estimatedLatencyMs)
      : Math.round((params.blockTime + params.crossfadeLength) * 1000);

  return (
    <div className="space-y-6">
      <SectionHeader
        title={tr('Real-Time Voice Conversion', 'تبدیل زنده صدا (Real-Time)')}
        subtitle={tr(
          'Low-latency live microphone rack (gui_v1 pipeline) with WASAPI/ASIO/CoreAudio routing, rotary DSP encoders, and block buffer timing.',
          'رک میکروفون زنده با تأخیر کم (پایپ‌لاین gui_v1) همراه با مسیریابی WASAPI/ASIO/CoreAudio، کنترلرهای چرخشی و زمان‌بندی بافر.'
        )}
        actions={
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={handleStop}
              className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] bg-white dark:bg-[#131317] text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-[#1B1B21] whitespace-nowrap"
            >
              <Square className="w-3.5 h-3.5" />
              <span>{tr('Stop Stream', 'توقف استریم')}</span>
            </button>
            <button
              type="button"
              onClick={handleStart}
              className="h-9 px-4 inline-flex items-center gap-2 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-xs font-semibold whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{tr('Start Audio Conversion', 'شروع تبدیل زنده صدا')}</span>
            </button>
          </div>
        }
      />

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-6 space-y-5">
          <AcousticParticleOrb
            mode={orbMode}
            onModeChange={onOrbModeChange}
            theme={theme}
            title={tr('Live Voice Spatial Core', 'هسته فضایی صدای زنده')}
            subtitle={tr(
              'Reacts to live stream activation and pointer orbit gestures',
              'پاسخگو به فعال‌سازی استریم زنده و حرکات چرخشی نشانگر'
            )}
          />

          <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
              <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {tr('Audio Interface Routing', 'مسیریابی کارت صدا و ورودی/خروجی')}
              </h2>
              <button
                type="button"
                onClick={() => void fetchDevices(params.hostApi, true)}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#DC4433] hover:underline"
              >
                <RefreshCw className="w-3 h-3" />
                <span>{tr('Refresh Devices', 'بروزرسانی دستگاه‌ها')}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <SelectField
                id="rt-host-api"
                label={tr('Audio Host API', 'رابط درایور صوتی (Host API)')}
                value={params.hostApi}
                options={(devices?.hostApis ?? (params.hostApi ? [params.hostApi] : [])).map((hostApi) => ({
                  value: hostApi,
                  label: hostApi,
                }))}
                onChange={(v) => {
                  setParams((p) => ({...p, hostApi: v}));
                  void fetchDevices(v, true);
                }}
              />

              <SelectField
                id="rt-sr"
                label={tr('Stream Sample Rate', 'نرخ نمونه‌برداری استریم')}
                value={String(params.sampleRate)}
                options={[
                  {value: '40000', label: tr('40,000 Hz (Model Native)', '۴۰,۰۰۰ هرتز (بومی مدل)')},
                  {value: '48000', label: tr('48,000 Hz (Device Sync)', '۴۸,۰۰۰ هرتز (همگام‌سازی دستگاه)')},
                ]}
                onChange={(v) =>
                  setParams((p) => ({...p, sampleRate: Number(v) as 40000 | 48000}))
                }
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <SelectField
                id="rt-input-dev"
                label={tr('Input Microphone Device', 'دستگاه میکروفون ورودی')}
                value={params.inputDevice}
                options={
                  devices?.inputDevices.length
                    ? devices.inputDevices.map((d) => ({
                        value: d.name,
                        label: `${d.name} — ${d.defaultSamplerate} Hz, ${d.maxChannels} ch`,
                      }))
                    : [{value: params.inputDevice, label: tr('No input device found', 'دستگاه ورودی یافت نشد')}]
                }
                onChange={(v) => setParams((p) => ({...p, inputDevice: v}))}
              />

              <SelectField
                id="rt-output-dev"
                label={tr('Output / Virtual Cable Device', 'دستگاه خروجی / کابل مجازی')}
                value={params.outputDevice}
                options={
                  devices?.outputDevices.length
                    ? devices.outputDevices.map((d) => ({
                        value: d.name,
                        label: `${d.name} — ${d.defaultSamplerate} Hz, ${d.maxChannels} ch`,
                      }))
                    : [{value: params.outputDevice, label: tr('No output device found', 'دستگاه خروجی یافت نشد')}]
                }
                onChange={(v) => setParams((p) => ({...p, outputDevice: v}))}
              />
            </div>

            <ToggleParameter
              id="rt-exclusive"
              label={tr('WASAPI Exclusive Mode', 'حالت انحصاری WASAPI (Exclusive)')}
              description={tr(
                'Bypass OS audio mixer for minimal buffer latency when using WASAPI.',
                'دور زدن میکسر سیستم‌عامل برای رسیدن به کمترین تأخیر ممکن هنگام استفاده از WASAPI.'
              )}
              checked={params.exclusiveMode}
              onChange={(checked) => setParams((p) => ({...p, exclusiveMode: checked}))}
            />

            {models.length > 0 && (
              <div className="pt-2 border-t border-zinc-100 dark:border-[#1E1E24]">
                <SelectField
                  id="rt-scanned-model"
                  label={tr('Model from list', 'انتخاب مدل از فهرست')}
                  value={params.modelPath}
                  options={[
                    {value: '', label: '—'},
                    ...models.map((model) => ({value: model.filePath, label: model.name})),
                  ]}
                  onChange={(v) => {
                    const paired = models.find((model) => model.filePath === v)?.associatedIndexPath ?? '';
                    setParams((p) => ({...p, modelPath: v, indexPath: paired || p.indexPath, speakerId: 0}));
                  }}
                />
              </div>
            )}
            <div className="pt-2 border-t border-zinc-100 dark:border-[#1E1E24] grid grid-cols-1 sm:grid-cols-2 gap-4">
              <PathInputField
                id="rt-model-path"
                label={tr('Live Model (.pth)', 'مدل صدای زنده (.pth)')}
                value={params.modelPath}
                placeholder="assets/weights/live_voice.pth"
                onChange={(v) => setParams((p) => ({...p, modelPath: v}))}
              />
              <PathInputField
                id="rt-index-path"
                label={tr('Feature Index (.index)', 'فایل ایندکس (.index)')}
                value={params.indexPath}
                placeholder="logs/<exp>/added_...index"
                onChange={(v) => setParams((p) => ({...p, indexPath: v}))}
              />
            </div>

            <div className="pt-2 grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
              {selectedModel?.speakerInfo?.length ? (
                <SelectField
                  id="rt-speaker"
                  label={tr('Speaker', 'گوینده')}
                  value={String(params.speakerId)}
                  options={selectedModel.speakerInfo.map((speaker) => ({
                    value: String(speaker.id),
                    label: `${speaker.id} — ${speaker.name}`,
                  }))}
                  onChange={(v) => setParams((p) => ({...p, speakerId: Number(v)}))}
                />
              ) : (
                <div className="space-y-1.5">
                  <label htmlFor="rt-speaker-id" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    {tr('Speaker ID (0–109)', 'شناسه‌ی گوینده (۰ تا ۱۰۹)')}
                  </label>
                  <input id="rt-speaker-id" dir="ltr" type="number" min={0} max={109}
                    value={params.speakerId}
                    onChange={(e) => setParams((p) => ({...p, speakerId: Math.min(109, Math.max(0, Number(e.target.value) || 0))}))}
                    className="w-full h-9 px-3 font-mono text-xs rounded-md bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429] tabular-nums" />
                </div>
              )}
              <ToggleParameter
                id="rt-record"
                label={tr('Record converted output', 'ضبط خروجی تبدیل‌شده')}
                description={tr(
                  'Saves the live converted voice to a WAV file in the app outputs folder.',
                  'صدای تبدیل‌شده‌ی زنده را در فایل WAV در پوشه‌ی خروجی‌های برنامه ذخیره می‌کند.'
                )}
                checked={params.recordOutput}
                onChange={(checked) => setParams((p) => ({...p, recordOutput: checked}))}
              />
            </div>
            {status?.recordPath && (
              <p dir="ltr" className="text-[11px] font-mono text-zinc-500">{status.recordPath}</p>
            )}
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {tr(
                'Pitch, formant, index rate, gate, mix and noise reduction apply live while streaming; model, speaker and block timing need a restart.',
                'گام، فورمنت، نرخ ایندکس، گیت، میکس و کاهش نویز حین پخش زنده اعمال می‌شوند؛ مدل، گوینده و زمان‌بندی بلاک نیاز به شروع دوباره دارند.'
              )}
            </p>

            <div className="pt-2 grid grid-cols-3 gap-3 border-t border-zinc-100 dark:border-[#1E1E24]">
              <div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  {tr('Estimated Latency', 'تأخیر برآوردی')}
                </div>
                <div dir="ltr" className="mt-0.5 font-mono text-sm font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums text-start">
                  {totalLatencyMs} ms
                </div>
                {status?.blockMs != null && (
                  <div dir="ltr" className="text-[10px] font-mono text-zinc-500 tabular-nums">
                    block {status.blockMs} + crossfade {status.crossfadeMs} + inference {status.inferenceMs ?? '--'} ms
                  </div>
                )}
              </div>
              <div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  {tr('Inference Time', 'زمان پردازش فریم')}
                </div>
                <div dir="ltr" className="mt-0.5 font-mono text-sm font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums text-start">
                  {status?.inferenceMs != null ? `${status.inferenceMs} ms` : '-- ms'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  {tr('Stream State', 'وضعیت استریم')}
                </div>
                <div className="mt-0.5 inline-flex items-center gap-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-300">
                  <Mic className="w-3.5 h-3.5" />
                  <span>
                    {status?.state === 'error'
                      ? tr('Worker Error', 'خطای ورکر')
                      : status?.state === 'running' && streamArmed
                        ? tr('Streaming', 'در حال پخش زنده')
                        : streamArmed
                          ? tr('Starting…', 'در حال شروع…')
                          : tr('Idle', 'آماده‌باش')}
                  </span>
                </div>
              </div>
            </div>

            {status?.error ? (
              <p className="text-[11px] leading-relaxed text-red-600 dark:text-red-400" dir="ltr">
                {status.error}
              </p>
            ) : null}
          </div>
        </div>

        <div className="xl:col-span-6 space-y-5">
          <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-5">
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
              {tr('Live Acoustic Rotary Console', 'کنسول چرخشی آکوستیک زنده')}
            </h2>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3.5">
              <StudioRotaryKnob
                id="rt-threshold"
                label={tr('Noise Gate', 'آستانه نویز (Gate)')}
                value={params.thresholdDb}
                min={-60}
                max={0}
                step={1}
                defaultValue={-45}
                formatValue={(v) => `${v} dB`}
                hint={tr('Silence floor', 'حد قطع سکوت و نویز محیط')}
                onChange={(v) => setParams((p) => ({...p, thresholdDb: v}))}
              />
              <StudioRotaryKnob
                id="rt-pitch"
                label={tr('Pitch Shift', 'تغییر گام')}
                value={params.pitch}
                min={-24}
                max={24}
                step={1}
                defaultValue={0}
                formatValue={(v) => `${v > 0 ? `+${v}` : v} st`}
                onChange={(v) => setParams((p) => ({...p, pitch: v}))}
              />
              <StudioRotaryKnob
                id="rt-formant"
                label={tr('Formant Shift', 'تغییر فورمانت')}
                value={params.formantShift}
                min={-2}
                max={2}
                step={0.05}
                defaultValue={0}
                formatValue={(v) => v.toFixed(2)}
                onChange={(v) => setParams((p) => ({...p, formantShift: v}))}
              />
              <StudioRotaryKnob
                id="rt-index-rate"
                label={tr('Index Rate', 'ضریب ایندکس')}
                value={params.indexRate}
                min={0}
                max={1}
                step={0.01}
                defaultValue={0.3}
                formatValue={(v) => v.toFixed(2)}
                onChange={(v) => setParams((p) => ({...p, indexRate: v}))}
              />
              <StudioRotaryKnob
                id="rt-rms-mix"
                label={tr('Loudness Mix', 'ترکیب بلندی')}
                value={params.rmsMixRate}
                min={0}
                max={1}
                step={0.01}
                defaultValue={0.25}
                formatValue={(v) => v.toFixed(2)}
                onChange={(v) => setParams((p) => ({...p, rmsMixRate: v}))}
              />
            </div>

            <Phase1ReadinessNote
              message={tr(
                'Pitch detection: AstraF0 (automatic, streaming). F0 models need astraf0.pt from System & Dependencies; no-F0 models run without it.',
                'تشخیص گام با AstraF0 به‌صورت خودکار و جریانی انجام می‌شود. مدل‌های دارای F0 به فایل astraf0.pt از بخش سیستم و وابستگی‌ها نیاز دارند؛ مدل‌های بدون F0 بدون آن اجرا می‌شوند.'
              )}
            />
          </div>

          <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-5">
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
              {tr('Buffer Timing & Noise Suppression', 'زمان‌بندی بافر و کاهش نویز')}
            </h2>

            <SliderParameter
              id="rt-block-time"
              label={tr('Sample Length (Block Time)', 'طول بلوک نمونه (Block Time)')}
              value={params.blockTime}
              min={0.05}
              max={1.5}
              step={0.01}
              defaultValue={0.25}
              formatValue={(v) => `${v.toFixed(2)} s`}
              hint={tr(
                'Keep block time above inference duration to prevent buffer dropouts.',
                'برای جلوگیری از قطع‌ووصلی صدا، زمان بلوک را بیشتر از زمان پردازش فریم نگه دارید.'
              )}
              onChange={(v) => setParams((p) => ({...p, blockTime: v}))}
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <SliderParameter
                id="rt-crossfade"
                label={tr('Crossfade Length', 'طول کراس‌فید (Crossfade)')}
                value={params.crossfadeLength}
                min={0.01}
                max={0.15}
                step={0.01}
                defaultValue={0.05}
                formatValue={(v) => `${v.toFixed(2)} s`}
                onChange={(v) => setParams((p) => ({...p, crossfadeLength: v}))}
              />
              <SliderParameter
                id="rt-extra-time"
                label={tr('Extra Inference Context', 'بازه کانتکست اضافی')}
                value={params.extraTime}
                min={0.05}
                max={5.0}
                step={0.05}
                defaultValue={2.5}
                formatValue={(v) => `${v.toFixed(2)} s`}
                onChange={(v) => setParams((p) => ({...p, extraTime: v}))}
              />
            </div>

            <SliderParameter
              id="rt-cpu-threads"
              label={tr('CPU Threads', 'تعداد رشته‌های CPU')}
              value={params.cpuThreads}
              min={1}
              max={16}
              step={1}
              defaultValue={4}
              onChange={(v) => setParams((p) => ({...p, cpuThreads: v}))}
            />

            <div className="pt-2 border-t border-zinc-100 dark:border-[#1E1E24] divide-y divide-zinc-100 dark:divide-[#1E1E24]">
              <ToggleParameter
                id="rt-in-nr"
                label={tr('Input Noise Reduction', 'کاهش نویز ورودی')}
                description={tr(
                  'Apply spectral noise reduction to incoming microphone audio before conversion.',
                  'اعمال فیلتر کاهش نویز طیفی روی صدای میکروفون قبل از تبدیل.'
                )}
                checked={params.inputNoiseReduce}
                onChange={(checked) => setParams((p) => ({...p, inputNoiseReduce: checked}))}
              />
              <ToggleParameter
                id="rt-out-nr"
                label={tr('Output Noise Reduction', 'کاهش نویز خروجی')}
                description={tr(
                  'Smooth residual artifacts on converted output stream.',
                  'صاف‌سازی آرتیفکت‌های باقی‌مانده در جریان خروجی تبدیل‌شده.'
                )}
                checked={params.outputNoiseReduce}
                onChange={(checked) => setParams((p) => ({...p, outputNoiseReduce: checked}))}
              />
            </div>

            <Phase1ReadinessNote
              message={tr(
                'Real-time runs in a separate worker process on sounddevice/PortAudio. Install the sounddevice-portaudio dependency first. The start receipt carries the worker log path; live timing streams from the worker heartbeat.',
                'تبدیل زنده در یک پردازش جداگانه با sounddevice/PortAudio اجرا می‌شود. ابتدا وابستگی sounddevice-portaudio را نصب کنید. رسید شروع، مسیر لاگ پردازش را نشان می‌دهد و زمان‌بندی زنده از ضربان همان پردازش می‌رسد.'
              )}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
