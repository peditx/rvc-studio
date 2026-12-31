import React, {useEffect, useRef, useState} from 'react';
import {Mic, Pause, Play, RefreshCw, Square, Trash2, Upload} from 'lucide-react';
import {RecordingEntry, VoiceProfile, VoiceProjectSummary} from '../../types/rvc';
import {pickFiles, pickFolder} from '../../bridges/desktopBridge';
import {BridgeDispatchResult, audioObjectUrl, rvcBackendBridge} from '../../bridges/rvcBackendBridge';
import {SectionHeader} from '../shared/AudioControls';
import {useI18n} from '../../i18n/translations';

interface RecordingStudioViewProps {
  voiceProfile?: VoiceProfile | null;
  onBridgeReceipt: (receipt: BridgeDispatchResult) => void;
  onContinueToTraining?: (expName: string, datasetDir: string) => void;
  initialProject?: string;
}

// The two voice projects must be visible even before (or without) a
// backend answer: previously the tabs only rendered from the backend
// payload, so while dependencies were still installing the studio
// showed no Singing/Speaking choice at all and looked voice-only.
const FALLBACK_PROJECTS: VoiceProjectSummary[] = [
  {
    id: 'singing', expName: 'my-voice-singing',
    titleEn: 'Singing', titleFa: 'خوانندگی',
    count: 0, totalSeconds: 0, selectedSeconds: 0,
    fullTargetMinSeconds: 1800, fullTargetMaxSeconds: 2700,
    categories: [], pilot: [],
  },
  {
    id: 'speaking', expName: 'my-voice-speaking',
    titleEn: 'Speaking', titleFa: 'گفتار',
    count: 0, totalSeconds: 0, selectedSeconds: 0,
    fullTargetMinSeconds: 1800, fullTargetMaxSeconds: 2700,
    categories: [], pilot: [],
  },
];

export function RecordingStudioView({voiceProfile, onBridgeReceipt, onContinueToTraining, initialProject}: RecordingStudioViewProps) {
  const {tr} = useI18n();
  const [recordings, setRecordings] = useState<RecordingEntry[]>([]);
  const [category, setCategory] = useState('natural');
  const [tags, setTags] = useState('');
  const [expName, setExpName] = useState(voiceProfile?.singingExpName ?? 'my-voice-singing');
  const [projects, setProjects] = useState<VoiceProjectSummary[]>([]);
  const [projectTab, setProjectTab] = useState<string>(initialProject || 'singing');
  const [recordingsRoot, setRecordingsRoot] = useState('');
  const [rootPath, setRootPath] = useState('');
  const [moveExisting, setMoveExisting] = useState(false);
  const [importMode, setImportMode] = useState<'copy' | 'register'>('copy');
  const [importReport, setImportReport] = useState<{imported: unknown[]; skipped: {source: string; reason: string}[]} | null>(null);
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lastDataset, setLastDataset] = useState<{expName: string; datasetDir: string} | null>(null);
  const [audioUrls, setAudioUrls] = useState<Record<string, string>>({});
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const [microphones, setMicrophones] = useState<MediaDeviceInfo[]>([]);
  const [microphoneId, setMicrophoneId] = useState('');
  const [paused, setPaused] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState(0);
  const [editPath, setEditPath] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [editTags, setEditTags] = useState('');
  const meterRef = useRef<{context: AudioContext; timer: number} | null>(null);
  const startedAtRef = useRef(0);
  const pausedTotalRef = useRef(0);
  const pauseStartedRef = useRef(0);

  const refreshMicrophones = async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setMicrophones(devices.filter((device) => device.kind === 'audioinput'));
    } catch {
      setMicrophones([]);
    }
  };

  useEffect(() => {
    void refreshMicrophones();
  }, []);

  const stopMeter = () => {
    if (meterRef.current) {
      window.clearInterval(meterRef.current.timer);
      void meterRef.current.context.close();
      meterRef.current = null;
    }
    setLevel(0);
  };

  const refresh = async () => {
    const res = await rvcBackendBridge.listRecordings(voiceProfile?.id ?? '');
    const payload = res.payloadPreview as {
      recordings?: RecordingEntry[];
      projects?: VoiceProjectSummary[];
      recordingsRoot?: string;
    } | undefined;
    if (res.accepted && payload) {
      setRecordings(payload.recordings ?? []);
      setProjects(payload.projects ?? []);
      setRecordingsRoot(payload.recordingsRoot ?? '');
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  useEffect(() => {
    if (initialProject) {
      setProjectTab(initialProject);
      setExpName(initialProject === 'speaking' ? (voiceProfile?.speakingExpName ?? 'my-voice-speaking') : (voiceProfile?.singingExpName ?? 'my-voice-singing'));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialProject]);

  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: microphoneId ? {deviceId: {exact: microphoneId}} : true,
      });
      void refreshMicrophones();
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunksRef.current.push(event.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        void saveTake(recorder.mimeType);
      };
      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
      setPaused(false);
      setElapsed(0);
      startedAtRef.current = Date.now();
      pausedTotalRef.current = 0;
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      context.createMediaStreamSource(stream).connect(analyser);
      const samples = new Uint8Array(analyser.fftSize);
      const timer = window.setInterval(() => {
        analyser.getByteTimeDomainData(samples);
        let peak = 0;
        samples.forEach((sample) => {
          peak = Math.max(peak, Math.abs(sample - 128) / 128);
        });
        setLevel(peak);
        if (recorderRef.current?.state === 'recording') {
          setElapsed((Date.now() - startedAtRef.current - pausedTotalRef.current) / 1000);
        }
      }, 100);
      meterRef.current = {context, timer};
    } catch (error) {
      onBridgeReceipt({
        accepted: false,
        implementedInPhase: 1,
        actionId: 'recordings.mic',
        endpointContract: 'getUserMedia',
        summary: tr(
          'Microphone access was denied or no microphone was found.',
          'دسترسی به میکروفون رد شد یا میکروفونی پیدا نشد.'
        ),
        timestampIso: new Date().toISOString(),
      });
    }
  };

  const togglePause = () => {
    const recorder = recorderRef.current;
    if (!recorder) return;
    if (recorder.state === 'recording') {
      recorder.pause();
      pauseStartedRef.current = Date.now();
      setPaused(true);
    } else if (recorder.state === 'paused') {
      recorder.resume();
      pausedTotalRef.current += Date.now() - pauseStartedRef.current;
      setPaused(false);
    }
  };

  const importFile = async (file: File) => {
    const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
    const format = ['wav', 'webm', 'ogg', 'mp3', 'm4a'].includes(extension) ? extension : '';
    if (!format) {
      onBridgeReceipt({
        accepted: false,
        implementedInPhase: 1,
        actionId: 'recordings.import',
        endpointContract: 'saveRecording',
        summary: tr(
          'Import supports wav, webm, ogg, mp3 and m4a files.',
          'واردکردن فقط فایل‌های wav و webm و ogg و mp3 و m4a را پشتیبانی می‌کند.'
        ),
        timestampIso: new Date().toISOString(),
      });
      return;
    }
    const buffer = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    for (let i = 0; i < buffer.length; i += 0x8000) {
      binary += String.fromCharCode(...buffer.subarray(i, i + 0x8000));
    }
    setBusy(true);
    try {
      const res = await rvcBackendBridge.saveRecording(
        category.trim() || 'default',
        tags,
        format,
        btoa(binary),
        projectTab,
        voiceProfile?.id ?? ''
      );
      onBridgeReceipt(res);
      if (res.accepted) await refresh();
    } finally {
      setBusy(false);
    }
  };

  const saveTake = async (mimeType: string) => {
    setRecording(false);
    setPaused(false);
    stopMeter();
    const blob = new Blob(chunksRef.current, {type: mimeType || 'audio/webm'});
    if (!blob.size) return;
    const format = mimeType.includes('ogg') ? 'ogg' : mimeType.includes('mp4') ? 'm4a' : 'webm';
    const buffer = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    buffer.forEach((byte) => {
      binary += String.fromCharCode(byte);
    });
    setBusy(true);
    try {
      const res = await rvcBackendBridge.saveRecording(
        category.trim() || 'default',
        tags,
        format,
        btoa(binary),
        projectTab,
        voiceProfile?.id ?? ''
      );
      onBridgeReceipt(res);
      if (res.accepted) await refresh();
    } finally {
      setBusy(false);
    }
  };

  const play = async (entry: RecordingEntry) => {
    if (!audioUrls[entry.path]) {
      const url = await audioObjectUrl(entry.path);
      setAudioUrls((current) => ({...current, [entry.path]: url}));
    }
  };

  const sendToDataset = async (categoryName: string, allProject = false) => {
    const res = await rvcBackendBridge.sendRecordingsToDataset(
      expName.trim(), categoryName, projectTab, allProject, voiceProfile?.id ?? '');
    onBridgeReceipt(res);
    const payload = res.payloadPreview as {expName?: string; datasetDir?: string} | undefined;
    if (res.accepted && payload?.datasetDir) {
      setLastDataset({expName: payload.expName ?? expName.trim(), datasetDir: payload.datasetDir});
    }
  };

  const visibleRecordings = recordings.filter((entry) => entry.project === projectTab);
  const categories = Array.from(new Set(visibleRecordings.map((entry) => entry.category)));
  const selectedCount = visibleRecordings.filter((entry) => entry.selected).length;
  const shownProjects = FALLBACK_PROJECTS.map(
    (fallback) => projects.find((item) => item.id === fallback.id) ?? fallback
  );
  const activeProject = shownProjects.find((item) => item.id === projectTab);
  const formatSeconds = (seconds: number) =>
    seconds >= 60 ? `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}` : `${Math.round(seconds)}s`;
  const switchProject = (next: string) => {
    setProjectTab(next);
    const summary = shownProjects.find((item) => item.id === next);
    if (summary) {
      setExpName(summary.expName);
      setCategory(summary.categories[0]?.id ?? 'default');
    } else {
      setCategory('session-1');
    }
  };
  const importPaths = async (paths: string[]) => {
    if (!paths.length) return;
    setBusy(true);
    try {
      const res = await rvcBackendBridge.importRecordings(paths, projectTab, category, importMode, voiceProfile?.id ?? '');
      onBridgeReceipt(res);
      const payload = res.payloadPreview as typeof importReport;
      if (res.accepted && payload) setImportReport(payload);
      await refresh();
    } finally {
      setBusy(false);
    }
  };
  const applyRecordingsRoot = async () => {
    if (!rootPath.trim()) return;
    setBusy(true);
    try {
      const res = await rvcBackendBridge.changeRecordingsRoot(rootPath.trim(), moveExisting);
      onBridgeReceipt(res);
      setRootPath('');
      await refresh();
    } finally {
      setBusy(false);
    }
  };
  const inputClass =
    'h-9 px-3 rounded-md border border-zinc-200 dark:border-[#26262D] bg-white dark:bg-[#17171C] text-zinc-900 dark:text-zinc-100 text-xs [&>option]:bg-white dark:[&>option]:bg-[#17171C] [&>option]:text-zinc-900 dark:[&>option]:text-zinc-100';
  // Step 5 shows only the takes of the category chosen in step 3, so the
  // user always knows which bucket they are looking at. Custom categories
  // that exist in recordings but not in the summary still get a chip.
  const knownCategoryIds = new Set((activeProject?.categories ?? []).map((item) => item.id));
  const extraCategories = categories.filter((cat) => !knownCategoryIds.has(cat));
  const categoryRecordings = visibleRecordings.filter((entry) => entry.category === category);
  const stepLabel = (step: number, en: string, fa: string) => (
    <h2 className="flex items-center gap-2.5 text-base font-bold">
      <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#DC4433] text-sm font-bold text-white">
        {step}
      </span>
      {tr(en, fa)}
    </h2>
  );

  return (
    <div className="space-y-4">
      <SectionHeader
        title={tr('Record your voice', 'ضبط صدا')}
        subtitle={tr(
          'Five steps: profile, singing or speaking, category, record, approve the best takes.',
          'پنج قدم: پروفایل، خوانندگی یا گفتار، دسته‌بندی، ضبط، تأیید بهترین برداشت‌ها.'
        )}
        actions={
          <button
            type="button"
            onClick={() => void refresh()}
            className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] bg-white dark:bg-[#131317] text-xs font-medium whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{tr('Refresh', 'تازه‌سازی')}</span>
          </button>
        }
      />

      {/* Step 1 — profile (switching lives in the profile bar above) */}
      <section className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-2">
        {stepLabel(1, 'Profile', 'پروفایل')}
        <p className="text-lg font-bold">{voiceProfile?.name ?? tr('My Voice', 'صدای من')}</p>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          {tr(
            'Everything you record here belongs to this profile only. To record for someone else, switch the profile in the bar at the top of the app first.',
            'هرچه اینجا ضبط کنی فقط مال همین پروفایل است. برای ضبط صدای شخص دیگر، اول پروفایل را از نوار بالای برنامه عوض کن.'
          )}
        </p>
      </section>

      {/* Step 2 — singing or speaking */}
      <section className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-3">
        {stepLabel(2, 'Singing or speaking?', 'خوانندگی یا گفتار؟')}
        <div className="grid gap-3 sm:grid-cols-2">
          {shownProjects.map((item) => (
            <button key={item.id} type="button" onClick={() => switchProject(item.id)}
              className={`text-start rounded-xl border p-4 space-y-1 ${projectTab === item.id ? 'border-[#DC4433] ring-1 ring-[#DC4433]' : 'border-zinc-200 dark:border-[#26262D]'}`}>
              <span className="block text-base font-bold">
                {item.id === 'singing' ? tr('🎤 Singing', '🎤 خوانندگی') : tr('🗣 Speaking', '🗣 گفتار و دوبله')}
              </span>
              <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                {item.id === 'singing'
                  ? tr('For converting song vocals to this voice.', 'برای تبدیل وکال آهنگ به این صدا.')
                  : tr('For dubbing, narration and characters.', 'برای دوبله، نریشن و شخصیت‌ها.')}
              </span>
              <span className="block text-xs font-semibold">
                {tr('Recorded so far', 'تا حالا ضبط شده')}: {formatSeconds(item.totalSeconds)}
                {projectTab === item.id ? tr(' · selected now', ' · الان انتخاب شده') : ''}
              </span>
            </button>
          ))}
        </div>
        <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
          {tr(
            'Singing and speaking are two separate models and are never mixed.',
            'خوانندگی و گفتار دو مدل جدا هستند و هرگز با هم مخلوط نمی‌شوند.'
          )}
        </p>
      </section>

      {/* Step 3 — category */}
      <section className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-3">
        {stepLabel(3, 'Pick a category', 'دسته‌بندی را انتخاب کن')}
        {activeProject ? (
          <>
            <div className="flex flex-wrap gap-1.5">
              {activeProject.categories.map((item) => (
                <button key={item.id} type="button" onClick={() => setCategory(item.id)}
                  className={`px-3 py-2 rounded-md border text-xs ${category === item.id ? 'border-[#DC4433] bg-[#DC4433] text-white font-semibold' : 'border-zinc-200 dark:border-[#26262D]'}`}>
                  {tr(item.labelEn, item.labelFa)} · {formatSeconds(item.seconds)}
                </button>
              ))}
              {extraCategories.map((cat) => (
                <button key={cat} type="button" onClick={() => setCategory(cat)}
                  className={`px-3 py-2 rounded-md border text-xs ${category === cat ? 'border-[#DC4433] bg-[#DC4433] text-white font-semibold' : 'border-zinc-200 dark:border-[#26262D]'}`}>
                  {cat}
                </button>
              ))}
            </div>
            <div className="space-y-1">
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                {tr(
                  `Goal: 30–45 useful minutes in total. Recorded: ${formatSeconds(activeProject.totalSeconds)} · approved: ${formatSeconds(activeProject.selectedSeconds)}.`,
                  `هدف: در مجموع ۳۰ تا ۴۵ دقیقه‌ی مفید. ضبط‌شده: ${formatSeconds(activeProject.totalSeconds)} · تأییدشده: ${formatSeconds(activeProject.selectedSeconds)}.`
                )}
              </p>
              <span dir="ltr" className="block h-2 w-full max-w-md rounded bg-zinc-200 dark:bg-[#242429] overflow-hidden">
                <span className="block h-full bg-[#DC4433]" style={{width: `${Math.min(100, (activeProject.totalSeconds / activeProject.fullTargetMinSeconds) * 100)}%`}} />
              </span>
            </div>
          </>
        ) : (
          <label className="space-y-1 block">
            <span className="text-[11px] font-medium">{tr('Category name', 'نام دسته')}</span>
            <input value={category} onChange={(e) => setCategory(e.target.value)} className={`${inputClass} block w-56`} />
          </label>
        )}
      </section>

      {/* Step 4 — record or upload */}
      <section className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-3">
        {stepLabel(4, 'Record or upload', 'ضبط کن یا آپلود کن')}
        <div className="flex flex-wrap items-center gap-3">
          {recording ? (
            <>
              <button
                type="button"
                onClick={() => recorderRef.current?.stop()}
                className="h-14 px-8 inline-flex items-center gap-2 rounded-xl bg-red-600 text-white text-base font-bold"
              >
                <Square className="w-5 h-5" />
                {tr('Stop & save', 'توقف و ذخیره')}
              </button>
              <button type="button" onClick={togglePause}
                className="h-14 px-5 inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 dark:border-[#26262D] text-sm font-semibold">
                {paused ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
                {paused ? tr('Resume', 'ادامه') : tr('Pause', 'مکث')}
              </button>
              <span dir="ltr" className="font-mono text-base tabular-nums">
                {String(Math.floor(elapsed / 60)).padStart(2, '0')}:{String(Math.floor(elapsed % 60)).padStart(2, '0')}
              </span>
              <span dir="ltr" className="inline-block w-32 h-2.5 rounded bg-zinc-200 dark:bg-[#242429] overflow-hidden">
                <span className="block h-full bg-[#DC4433] transition-all" style={{width: `${Math.min(100, level * 100)}%`}} />
              </span>
              <span className="text-sm text-red-500 font-medium">
                {paused ? tr('Paused', 'مکث') : tr('Recording…', 'در حال ضبط…')}
              </span>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void startRecording()}
                className="h-14 px-8 inline-flex items-center gap-2 rounded-xl bg-[#DC4433] hover:bg-[#C63A2A] text-white text-base font-bold disabled:opacity-40"
              >
                <Mic className="w-5 h-5" />
                {busy ? tr('Saving…', 'در حال ذخیره…') : tr('Record', 'ضبط')}
              </button>
              <label className="h-14 px-8 inline-flex items-center gap-2 rounded-xl border border-zinc-200 dark:border-[#26262D] text-base font-semibold cursor-pointer">
                <Upload className="w-5 h-5" />
                {tr('Upload audio', 'آپلود صدا')}
                <input type="file" accept=".wav,.webm,.ogg,.mp3,.m4a,audio/*" className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void importFile(file);
                    e.target.value = '';
                  }} />
              </label>
            </>
          )}
        </div>
        <details className="text-xs text-zinc-500 dark:text-zinc-400">
          <summary className="cursor-pointer font-semibold text-zinc-700 dark:text-zinc-200">
            {tr('Microphone, tags and recording guide', 'میکروفون، برچسب‌ها و راهنمای ضبط')}
          </summary>
          <div className="flex flex-wrap items-end gap-2 pt-3">
            <label className="space-y-1">
              <span className="text-[11px] font-medium">{tr('Microphone', 'میکروفون')}</span>
              <select value={microphoneId} onChange={(e) => setMicrophoneId(e.target.value)} className={`${inputClass} block w-52`}>
                <option value="">{tr('System default', 'پیش‌فرض سیستم')}</option>
                {microphones.map((device, index) => (
                  <option key={device.deviceId || index} value={device.deviceId}>
                    {device.label || `${tr('Microphone', 'میکروفون')} ${index + 1}`}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] font-medium">{tr('Tags (comma separated)', 'برچسب‌ها (با ویرگول)')}</span>
              <input value={tags} onChange={(e) => setTags(e.target.value)} className={`${inputClass} block w-56`} />
            </label>
          </div>
          <p className="pt-3 leading-5">
            {tr(
              'Record dry raw voice: WAV PCM, 48 kHz, 24-bit, mono, 8-15 cm from the mic, peaks around -12 to -6 dBFS, no reverb/delay, no auto-tune, no noise gate or aggressive noise removal, no clipping, same room and distance every take, and always keep the raw original. Honest note: in-app browser recording is usually webm/opus and cannot guarantee 48 kHz / 24-bit WAV; for the real dataset record WAV in your DAW and upload it above. Converting to WAV for training does not restore quality that was never captured.',
              'صدای خام و خشک ضبط کن: WAV، ‏48kHz، ‏24-bit، مونو، فاصله‌ی ۸ تا ۱۵ سانتی‌متر از میکروفون، پیک حدود ‎-12 تا ‎-6 dBFS، بدون ریورب و دیلی، بدون اتوتیون، بدون گیت و حذف نویز تهاجمی، بدون کلیپینگ، محیط و فاصله در همه‌ی ضبط‌ها ثابت، و فایل خام همیشه حفظ شود. صادقانه: ضبط داخل برنامه معمولاً webm/opus است و 48kHz و 24-bit WAV را تضمین نمی‌کند؛ برای دیتاست واقعی در DAW به‌صورت WAV ضبط و بالا آپلودش کن. تبدیل به WAV برای آموزش، کیفیتی را که گرفته نشده برنمی‌گرداند.'
            )}
          </p>
        </details>
      </section>

      {/* Step 5 — takes of the chosen category */}
      <section className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-3">
        {stepLabel(5, 'Approve the best takes', 'بهترین برداشت‌ها را تأیید کن')}
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          {tr(
            'Tick the takes that sound good. Only ticked takes go into training.',
            'برداشت‌هایی را که خوب‌اند تیک بزن. فقط تیک‌خورده‌ها وارد آموزش می‌شوند.'
          )}
        </p>
        {categoryRecordings.length === 0 ? (
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            {tr(
              'No takes in this category yet — record or upload one in step 4.',
              'در این دسته هنوز برداشتی نیست؛ در قدم ۴ ضبط یا آپلود کن.'
            )}
          </p>
        ) : (
          <div className="divide-y divide-zinc-100 dark:divide-[#1E1E24]">
            {categoryRecordings.map((entry) => (
              <div key={entry.path} className="py-3 flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-2 text-sm font-semibold cursor-pointer">
                  <input
                    type="checkbox"
                    className="h-5 w-5 accent-[#DC4433]"
                    checked={entry.selected}
                    onChange={async (e) => {
                      const res = await rvcBackendBridge.selectRecording(entry.path, e.target.checked);
                      onBridgeReceipt(res);
                      await refresh();
                    }}
                  />
                  {tr('Approve', 'تأیید')}
                </label>
                {audioUrls[entry.path] ? (
                  <audio controls src={audioUrls[entry.path]} className="h-8" />
                ) : (
                  <button type="button" onClick={() => void play(entry)} className="text-xs font-medium underline">
                    {tr('Play', 'پخش')}
                  </button>
                )}
                <span dir="ltr" className="font-mono text-[11px]">{entry.fileName}</span>
                <span className="text-[11px] text-zinc-500">{entry.sizeLabel}</span>
                {entry.durationSeconds != null && (
                  <span dir="ltr" className="text-[11px] text-zinc-500 font-mono">{formatSeconds(entry.durationSeconds)}</span>
                )}
                {entry.external && (
                  <span className="text-[11px] text-zinc-500">{tr('registered in place', 'ثبت‌شده در محل اصلی')}</span>
                )}
                {entry.tags.length > 0 && (
                  <span className="text-[11px] text-zinc-500">{entry.tags.join(' · ')}</span>
                )}
                <button type="button" className="text-[11px] font-medium underline"
                  onClick={() => {
                    setEditPath(entry.path);
                    setEditCategory(entry.category);
                    setEditTags(entry.tags.join(', '));
                  }}>
                  {tr('Edit', 'ویرایش')}
                </button>
                {editPath === entry.path && (
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <input value={editCategory} onChange={(e) => setEditCategory(e.target.value)}
                      aria-label={tr('Category', 'دسته')} className={`${inputClass} w-32`} />
                    <input value={editTags} onChange={(e) => setEditTags(e.target.value)}
                      aria-label={tr('Tags', 'برچسب‌ها')} className={`${inputClass} w-40`} />
                    <button type="button" className="h-9 px-3 rounded-md bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-[11px] font-semibold"
                      onClick={async () => {
                        const res = await rvcBackendBridge.updateRecording(entry.path, editCategory.trim(), editTags, entry.project);
                        onBridgeReceipt(res);
                        setEditPath('');
                        await refresh();
                      }}>
                      {tr('Save', 'ذخیره')}
                    </button>
                  </span>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    const res = await rvcBackendBridge.deleteRecording(entry.path);
                    onBridgeReceipt(res);
                    await refresh();
                  }}
                  className="inline-flex items-center gap-1 text-[11px] text-red-500 font-medium"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {entry.external ? tr('Unregister', 'لغو ثبت') : tr('Delete', 'حذف')}
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Next step: build the dataset from approved takes */}
        <div className="space-y-2 pt-3 border-t border-zinc-100 dark:border-[#1E1E24]">
          <p className="text-sm font-semibold">
            {tr(
              `Approved so far: ${selectedCount} take(s) across all categories.`,
              `تا حالا تأیید شده: ${selectedCount} برداشت در همه‌ی دسته‌ها.`
            )}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {activeProject ? (
              <button
                type="button"
                disabled={selectedCount === 0}
                onClick={() => void sendToDataset('', true)}
                className="h-11 px-5 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-sm font-semibold disabled:opacity-40"
              >
                {tr('Build dataset from approved takes', 'ساختن دیتاست از برداشت‌های تأییدشده')}
              </button>
            ) : (
              <button
                type="button"
                disabled={!expName.trim() || selectedCount === 0}
                onClick={() => void sendToDataset('')}
                className="h-11 px-5 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-sm font-semibold disabled:opacity-40"
              >
                {tr(
                  `Send ${selectedCount} approved to dataset`,
                  `ارسال ${selectedCount} برداشت تأییدشده به دیتاست`
                )}
              </button>
            )}
            {lastDataset && (
              <button
                type="button"
                onClick={() => onContinueToTraining?.(lastDataset.expName, lastDataset.datasetDir)}
                className="h-11 px-5 rounded-md border border-zinc-200 dark:border-[#26262D] text-sm font-semibold"
              >
                {tr('Continue to training →', 'ادامه به آموزش ←')}
              </button>
            )}
          </div>
          {lastDataset && (
            <p dir="ltr" className="font-mono text-[11px] text-zinc-500">{lastDataset.datasetDir}</p>
          )}
        </div>
      </section>

      {/* Advanced: everything else, collapsed */}
      <details className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 text-xs text-zinc-500 dark:text-zinc-400">
        <summary className="cursor-pointer text-sm font-semibold text-zinc-700 dark:text-zinc-200">
          {tr('Advanced: import, folders, pilot checklist', 'پیشرفته: واردکردن، پوشه‌ها، چک‌لیست پایلوت')}
        </summary>
        <div className="space-y-4 pt-4">
          <div className="space-y-2">
            <p className="font-semibold text-zinc-700 dark:text-zinc-200">{tr('Import from your computer', 'واردکردن از کامپیوتر')}</p>
            <div className="flex flex-wrap items-center gap-2">
              <select value={importMode} onChange={(e) => setImportMode(e.target.value as 'copy' | 'register')} className={inputClass}>
                <option value="copy">{tr('Copy into the app (originals untouched)', 'کپی به برنامه (اصل فایل دست‌نخورده)')}</option>
                <option value="register">{tr('Register in place (no copy)', 'ثبت در همان محل (بدون کپی)')}</option>
              </select>
              <button type="button" disabled={busy} className="h-9 px-3 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold disabled:opacity-40"
                onClick={async () => void importPaths(await pickFiles(['wav', 'webm', 'ogg', 'mp3', 'm4a']))}>
                {tr('Import audio files…', 'واردکردن فایل‌های صوتی…')}
              </button>
              <button type="button" disabled={busy} className="h-9 px-3 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold disabled:opacity-40"
                onClick={async () => { const path = await pickFolder(); if (path) void importPaths([path]); }}>
                {tr('Import a whole folder…', 'واردکردن یک پوشه‌ی کامل…')}
              </button>
            </div>
            <p>
              {tr(
                'Folder import maps subfolders automatically, e.g. Singing/Low-Register and Speaking/Narration. Originals are copied or registered, never moved.',
                'واردکردن پوشه زیرپوشه‌ها را خودکار نگاشت می‌کند، مثل Singing/Low-Register و Speaking/Narration. اصل فایل‌ها کپی یا ثبت می‌شوند و هرگز جابه‌جا نمی‌شوند.'
              )}
            </p>
            {importReport && (
              <div className="space-y-1">
                <p className="font-semibold">
                  {tr(`Imported ${importReport.imported.length} file(s); skipped ${importReport.skipped.length}.`,
                      `${importReport.imported.length} فایل وارد شد؛ ${importReport.skipped.length} فایل رد شد.`)}
                </p>
                {importReport.skipped.slice(0, 20).map((item, index) => (
                  <p key={index} dir="ltr" className="font-mono">{item.source} — {item.reason}</p>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <p className="font-semibold text-zinc-700 dark:text-zinc-200">{tr('Samples & recordings folder', 'پوشه‌ی سمپل‌ها و ضبط‌ها')}</p>
            <p>
              {tr('Current folder:', 'پوشه‌ی فعلی:')}{' '}
              <span dir="ltr" className="font-mono">{recordingsRoot}</span>
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <input dir="ltr" value={rootPath} onChange={(e) => setRootPath(e.target.value)}
                placeholder={tr('New folder path', 'مسیر پوشه‌ی تازه')} className={`${inputClass} w-72 font-mono`} />
              <button type="button" className="h-9 px-3 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold"
                onClick={async () => { const path = await pickFolder(); if (path) setRootPath(path); }}>
                {tr('Choose folder', 'انتخاب پوشه')}
              </button>
              <label className="inline-flex items-center gap-1.5">
                <input type="checkbox" checked={moveExisting} onChange={(e) => setMoveExisting(e.target.checked)} />
                {tr('Move existing takes there too', 'ضبط‌های قبلی هم منتقل شوند')}
              </label>
              <button type="button" disabled={busy || !rootPath.trim()} onClick={() => void applyRecordingsRoot()}
                className="h-9 px-4 rounded-md bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold disabled:opacity-40">
                {tr('Use this folder', 'استفاده از این پوشه')}
              </button>
            </div>
            <p>
              {tr(
                'If moving is off, existing takes stay in the old folder and only new recordings use the new one; the result message reports exactly what moved or stayed.',
                'اگر انتقال خاموش باشد ضبط‌های قبلی در پوشه‌ی قبلی می‌مانند و فقط ضبط‌های تازه به پوشه‌ی جدید می‌روند؛ پیام نتیجه دقیقاً می‌گوید چه چیزی منتقل شد و چه چیزی ماند.'
              )}
            </p>
          </div>

          {activeProject && activeProject.pilot.length > 0 && (
            <div className="space-y-2">
              <p className="font-semibold text-zinc-700 dark:text-zinc-200">
                {tr('Pilot checklist — validate the chain first', 'چک‌لیست پایلوت — اول مسیر را اعتبارسنجی کن')}
              </p>
              {activeProject.pilot.map((item) => (
                <div key={item.id} className="flex items-center gap-3">
                  <span className={item.done ? 'text-emerald-500 font-bold' : 'text-zinc-400'}>{item.done ? '✓' : '○'}</span>
                  <span className="w-64">{tr(item.labelEn, item.labelFa)}</span>
                  <span dir="ltr" className="inline-block w-40 h-2 rounded bg-zinc-200 dark:bg-[#242429] overflow-hidden">
                    <span className="block h-full bg-[#DC4433]" style={{width: `${Math.min(100, (item.seconds / item.targetSeconds) * 100)}%`}} />
                  </span>
                  <span dir="ltr" className="font-mono tabular-nums">{formatSeconds(item.seconds)} / {formatSeconds(item.targetSeconds)}</span>
                </div>
              ))}
            </div>
          )}

          <div className="space-y-2">
            <p className="font-semibold text-zinc-700 dark:text-zinc-200">{tr('Dataset details', 'جزئیات دیتاست')}</p>
            <div className="flex flex-wrap items-end gap-2">
              <label className="space-y-1">
                <span className="text-[11px] font-medium">{tr('Training experiment name', 'نام آزمایش آموزش')}</span>
                <input dir="ltr" value={expName} onChange={(e) => setExpName(e.target.value)} className={`${inputClass} block w-48 font-mono`} />
              </label>
              <button
                type="button"
                disabled={!expName.trim() || selectedCount === 0}
                onClick={() => void sendToDataset('')}
                className="h-9 px-4 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold disabled:opacity-40"
              >
                {tr(
                  `Send ${selectedCount} approved to dataset`,
                  `ارسال ${selectedCount} برداشت تأییدشده به دیتاست`
                )}
              </button>
              <button
                type="button"
                disabled={!expName.trim() || categoryRecordings.length === 0}
                onClick={() => void sendToDataset(category)}
                className="h-9 px-4 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold disabled:opacity-40"
              >
                {tr('Send whole category to dataset', 'ارسال کل دسته به دیتاست')}
              </button>
            </div>
            <p>
              {tr(
                'Takes are converted to WAV for training. The experiment name must be English letters/numbers/-/_ because the engine uses it in file paths; categories may be Persian. Categories are only for organising and quality control — standard RVC does not learn category labels, and no category becomes its own model.',
                'ضبط‌ها برای آموزش به WAV تبدیل می‌شوند. نام آزمایش باید حروف انگلیسی/عدد/-/_ باشد چون موتور آن را در مسیر فایل‌ها به کار می‌برد؛ دسته‌ها می‌توانند فارسی باشند. دسته‌ها فقط برای مدیریت و کنترل کیفیت‌اند؛ RVC استاندارد لیبل دسته را یاد نمی‌گیرد و هیچ دسته‌ای مدل جدا نمی‌سازد.'
              )}
            </p>
            <button type="button" onClick={() => switchProject('')}
              className={`h-8 px-3 rounded-md text-[11px] font-medium border ${projectTab === '' ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950' : 'border-zinc-200 dark:border-[#26262D] text-zinc-500'}`}>
              {tr('Unassigned / custom takes', 'برداشت‌های بدون پروژه / سفارشی')}
            </button>
          </div>
        </div>
      </details>
    </div>
  );
}
