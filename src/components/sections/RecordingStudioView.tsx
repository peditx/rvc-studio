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
    'h-9 px-3 rounded-md border border-zinc-200 dark:border-[#26262D] bg-transparent text-xs';

  return (
    <div className="space-y-6">
      <SectionHeader
        title={tr('Record Singing & Speaking', 'ضبط خوانندگی و گفتار')}
        subtitle={tr(
          'Record training takes with your microphone, organise them by session/category and tags, keep the best ones, and send them to a training dataset.',
          'با میکروفون برای آموزش مدل ضبط کنید، بر اساس جلسه/دسته و برچسب مرتبشان کنید، بهترین‌ها را انتخاب کنید و به دیتاست آموزش بفرستید.'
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

      <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          {shownProjects.map((item) => (
            <button key={item.id} type="button" onClick={() => switchProject(item.id)}
              className={`text-start rounded-xl border p-4 space-y-1 ${projectTab === item.id ? 'border-[#DC4433] ring-1 ring-[#DC4433]' : 'border-zinc-200 dark:border-[#26262D]'}`}>
              <span className="block text-base font-bold">
                {item.id === 'singing'
                  ? tr(`🎤 ${voiceProfile?.name ?? 'My Voice'} — Singing (priority)`, `🎤 ${voiceProfile?.name ?? 'صدای من'} — خوانندگی (اولویت‌دار)`)
                  : tr(`🗣 ${voiceProfile?.name ?? 'My Voice'} — Speaking`, `🗣 ${voiceProfile?.name ?? 'صدای من'} — گفتار و دوبله`)}
              </span>
              <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                {item.id === 'singing'
                  ? tr('Record singing here: natural, low/mid/high, vibrato, falsetto, belt, rap, rock/metal… All categories combine into ONE dataset for this profile.',
                       'خوانندگی را اینجا ضبط کن: طبیعی، بم/میانی/اوج، ویبره، فالستو، بلت، رپ، راک/متال… همه‌ی دسته‌ها یک دیتاست واحد برای همین پروفایل می‌شوند.')
                  : tr('Record speech here: natural speech, narration, dubbing, characters, emotions… All categories combine into ONE dataset for this profile.',
                       'صحبت را اینجا ضبط کن: صحبت طبیعی، نریشن، دوبله، شخصیت‌ها، احساس‌ها… همه‌ی دسته‌ها یک دیتاست واحد برای همین پروفایل می‌شوند.')}
              </span>
              <span className="block text-xs font-semibold">
                {tr('Recorded so far', 'تا حالا ضبط شده')}: {formatSeconds(item.totalSeconds)}
                {projectTab === item.id ? tr(' · selected now', ' · الان انتخاب شده') : tr(' · tap to record for this model', ' · برای ضبط این مدل بزن')}
              </span>
            </button>
          ))}
        </div>
        <button type="button" onClick={() => switchProject('')}
          className={`h-8 px-3 rounded-md text-[11px] font-medium border ${projectTab === '' ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950' : 'border-zinc-200 dark:border-[#26262D] text-zinc-500'}`}>
          {tr('Unassigned / custom takes', 'برداشت‌های بدون پروژه / سفارشی')}
        </button>
        <p className="text-[11px] leading-5 text-zinc-500 dark:text-zinc-400">
          {tr(
            `Two independent models for this profile, never mixed: all Singing categories combine into one Singing training dataset -> ${voiceProfile?.singingExpName ?? 'my-voice-singing'}.pth + index; all Speaking categories combine into one Speaking training dataset -> ${voiceProfile?.speakingExpName ?? 'my-voice-speaking'}.pth + index. Categories are only for organising and quality control; standard RVC does not learn category labels, and no category becomes its own model.',
            `دو مدل مستقل برای همین پروفایل و هرگز مخلوط‌نشدنی: همه‌ی دسته‌های خوانندگی به یک دیتاست واحد آموزش خوانندگی وصل می‌شوند و خروجی ${voiceProfile?.singingExpName ?? 'my-voice-singing'}.pth + ایندکس است؛ همه‌ی دسته‌های گفتار هم به یک دیتاست واحد گفتار و خروجی ${voiceProfile?.speakingExpName ?? 'my-voice-speaking'}.pth + ایندکس. دسته‌ها فقط برای مدیریت و کنترل کیفیت‌اند؛ RVC استاندارد لیبل دسته را یاد نمی‌گیرد و هیچ دسته‌ای مدل جدا نمی‌سازد.'
          )}
        </p>
        {activeProject && (
          <>
            <div className="space-y-2">
              <h2 className="font-display text-sm font-semibold">
                {tr('Pilot checklist — validate the chain first', 'چک‌لیست پایلوت — اول مسیر را اعتبارسنجی کن')}
              </h2>
              {activeProject.pilot.map((item) => (
                <div key={item.id} className="flex items-center gap-3 text-xs">
                  <span className={item.done ? 'text-emerald-500 font-bold' : 'text-zinc-400'}>{item.done ? '✓' : '○'}</span>
                  <span className="w-64">{tr(item.labelEn, item.labelFa)}</span>
                  <span dir="ltr" className="inline-block w-40 h-2 rounded bg-zinc-200 dark:bg-[#242429] overflow-hidden">
                    <span className="block h-full bg-[#DC4433]" style={{width: `${Math.min(100, (item.seconds / item.targetSeconds) * 100)}%`}} />
                  </span>
                  <span dir="ltr" className="font-mono tabular-nums">{formatSeconds(item.seconds)} / {formatSeconds(item.targetSeconds)}</span>
                </div>
              ))}
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                {tr(
                  `Full target: 30-45 useful minutes. Recorded so far: ${formatSeconds(activeProject.totalSeconds)} (approved/selected: ${formatSeconds(activeProject.selectedSeconds)}).`,
                  `هدف کامل: ۳۰ تا ۴۵ دقیقه‌ی مفید. تا حالا ضبط شده: ${formatSeconds(activeProject.totalSeconds)} (تأییدشده/انتخاب‌شده: ${formatSeconds(activeProject.selectedSeconds)}).`
                )}
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {activeProject.categories.map((item) => (
                <button key={item.id} type="button" onClick={() => setCategory(item.id)}
                  className={`px-2.5 py-1.5 rounded-md border text-[11px] ${category === item.id ? 'border-[#DC4433] text-[#DC4433] font-semibold' : 'border-zinc-200 dark:border-[#26262D]'}`}>
                  {tr(item.labelEn, item.labelFa)} · {formatSeconds(item.seconds)}
                </button>
              ))}
            </div>
          </>
        )}
        <details className="text-[11px] leading-5 text-zinc-500 dark:text-zinc-400">
          <summary className="cursor-pointer font-semibold text-zinc-700 dark:text-zinc-200">
            {tr('Recording guide (Scarlett 2i2 + Rode PodMic)', 'راهنمای ضبط (Scarlett 2i2 و Rode PodMic)')}
          </summary>
          <p className="pt-2">
            {tr(
              'Record dry raw voice: WAV PCM, 48 kHz, 24-bit, mono, 8-15 cm from the mic, peaks around -12 to -6 dBFS, no reverb/delay, no auto-tune, no noise gate or aggressive noise removal, no clipping, same room and distance every take, and always keep the raw original. Honest note: in-app browser recording is usually webm/opus and cannot guarantee 48 kHz / 24-bit WAV; for the real dataset record WAV in your DAW with the Scarlett and import it below. Converting to WAV for training does not restore quality that was never captured.',
              'صدای خام و خشک ضبط کن: WAV، ‏48kHz، ‏24-bit، مونو، فاصله‌ی ۸ تا ۱۵ سانتی‌متر از میکروفون، پیک حدود ‎-12 تا ‎-6 dBFS، بدون ریورب و دیلی، بدون اتوتیون، بدون گیت و حذف نویز تهاجمی، بدون کلیپینگ، محیط و فاصله در همه‌ی ضبط‌ها ثابت، و فایل خام همیشه حفظ شود. صادقانه: ضبط داخل برنامه معمولاً webm/opus است و 48kHz و 24-bit WAV را تضمین نمی‌کند؛ برای دیتاست واقعی با Scarlett در DAW به‌صورت WAV ضبط و پایین واردش کن. تبدیل به WAV برای آموزش، کیفیتی را که گرفته نشده برنمی‌گرداند.'
            )}
          </p>
        </details>
        <div className="space-y-2 pt-2 border-t border-zinc-100 dark:border-[#1E1E24]">
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
            {tr('Samples & recordings folder:', 'پوشه‌ی سمپل‌ها و ضبط‌ها:')}{' '}
            <span dir="ltr" className="font-mono">{recordingsRoot}</span>
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input dir="ltr" value={rootPath} onChange={(e) => setRootPath(e.target.value)}
              placeholder={tr('New folder path', 'مسیر پوشه‌ی تازه')} className={`${inputClass} w-72 font-mono`} />
            <button type="button" className="h-9 px-3 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold"
              onClick={async () => { const path = await pickFolder(); if (path) setRootPath(path); }}>
              {tr('Choose folder', 'انتخاب پوشه')}
            </button>
            <label className="inline-flex items-center gap-1.5 text-xs">
              <input type="checkbox" checked={moveExisting} onChange={(e) => setMoveExisting(e.target.checked)} />
              {tr('Move existing takes there too', 'ضبط‌های قبلی هم منتقل شوند')}
            </label>
            <button type="button" disabled={busy || !rootPath.trim()} onClick={() => void applyRecordingsRoot()}
              className="h-9 px-4 rounded-md bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold disabled:opacity-40">
              {tr('Use this folder', 'استفاده از این پوشه')}
            </button>
          </div>
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
            {tr(
              'If moving is off, existing takes stay in the old folder and only new recordings use the new one; the result message reports exactly what moved or stayed.',
              'اگر انتقال خاموش باشد ضبط‌های قبلی در پوشه‌ی قبلی می‌مانند و فقط ضبط‌های تازه به پوشه‌ی جدید می‌روند؛ پیام نتیجه دقیقاً می‌گوید چه چیزی منتقل شد و چه چیزی ماند.'
            )}
          </p>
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
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
            {tr(
              'Folder import maps subfolders automatically, e.g. Singing/Low-Register and Speaking/Narration. Originals are copied or registered, never moved.',
              'واردکردن پوشه زیرپوشه‌ها را خودکار نگاشت می‌کند، مثل Singing/Low-Register و Speaking/Narration. اصل فایل‌ها کپی یا ثبت می‌شوند و هرگز جابه‌جا نمی‌شوند.'
            )}
          </p>
          {importReport && (
            <div className="text-[11px] space-y-1">
              <p className="font-semibold">
                {tr(`Imported ${importReport.imported.length} file(s); skipped ${importReport.skipped.length}.`,
                    `${importReport.imported.length} فایل وارد شد؛ ${importReport.skipped.length} فایل رد شد.`)}
              </p>
              {importReport.skipped.slice(0, 20).map((item, index) => (
                <p key={index} dir="ltr" className="font-mono text-zinc-500">{item.source} — {item.reason}</p>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-3">
        <div className="flex flex-wrap items-end gap-2">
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
            <span className="text-[11px] font-medium">{tr('Category', 'دسته')}</span>
            {activeProject ? (
              <select value={category} onChange={(e) => setCategory(e.target.value)} className={`${inputClass} block w-52`}>
                {activeProject.categories.map((item) => (
                  <option key={item.id} value={item.id}>{tr(item.labelEn, item.labelFa)}</option>
                ))}
              </select>
            ) : (
              <input value={category} onChange={(e) => setCategory(e.target.value)} className={`${inputClass} block w-44`} />
            )}
          </label>
          <label className="space-y-1">
            <span className="text-[11px] font-medium">{tr('Tags (comma separated)', 'برچسب‌ها (با ویرگول)')}</span>
            <input value={tags} onChange={(e) => setTags(e.target.value)} className={`${inputClass} block w-56`} />
          </label>
          {recording ? (
            <button
              type="button"
              onClick={() => recorderRef.current?.stop()}
              className="h-9 px-4 inline-flex items-center gap-1.5 rounded-md bg-red-600 text-white text-xs font-semibold"
            >
              <Square className="w-3.5 h-3.5" />
              {tr('Stop & save', 'توقف و ذخیره')}
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void startRecording()}
              className="h-9 px-4 inline-flex items-center gap-1.5 rounded-md bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold disabled:opacity-40"
            >
              <Mic className="w-3.5 h-3.5" />
              {busy ? tr('Saving…', 'در حال ذخیره…') : tr('Record', 'ضبط')}
            </button>
          )}
          {recording && (
            <>
              <button type="button" onClick={togglePause}
                className="h-9 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold">
                {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                {paused ? tr('Resume', 'ادامه') : tr('Pause', 'مکث')}
              </button>
              <span dir="ltr" className="font-mono text-xs tabular-nums">
                {String(Math.floor(elapsed / 60)).padStart(2, '0')}:{String(Math.floor(elapsed % 60)).padStart(2, '0')}
              </span>
              <span dir="ltr" className="inline-block w-28 h-2 rounded bg-zinc-200 dark:bg-[#242429] overflow-hidden">
                <span className="block h-full bg-[#DC4433] transition-all" style={{width: `${Math.min(100, level * 100)}%`}} />
              </span>
              <span className="text-xs text-red-500 font-medium">
                {paused ? tr('Paused', 'مکث') : tr('Recording…', 'در حال ضبط…')}
              </span>
            </>
          )}
          <label className="h-9 px-4 inline-flex items-center gap-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold cursor-pointer">
            <Upload className="w-3.5 h-3.5" />
            {tr('Import audio file', 'واردکردن فایل صوتی')}
            <input type="file" accept=".wav,.webm,.ogg,.mp3,.m4a,audio/*" className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void importFile(file);
                e.target.value = '';
              }} />
          </label>
        </div>
        <div className="flex flex-wrap items-end gap-2 pt-2 border-t border-zinc-100 dark:border-[#1E1E24]">
          <label className="space-y-1">
            <span className="text-[11px] font-medium">{tr('Training experiment name', 'نام آزمایش آموزش')}</span>
            <input dir="ltr" value={expName} onChange={(e) => setExpName(e.target.value)} placeholder="my-voice-v2" className={`${inputClass} block w-48 font-mono`} />
          </label>
          <button
            type="button"
            disabled={!expName.trim() || selectedCount === 0}
            onClick={() => void sendToDataset('')}
            className="h-9 px-4 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold disabled:opacity-40"
          >
            {tr(
              `Send ${selectedCount} selected to dataset`,
              `ارسال ${selectedCount} ضبط انتخاب‌شده به دیتاست`
            )}
          </button>
          {activeProject && (
            <button
              type="button"
              disabled={selectedCount === 0}
              onClick={() => void sendToDataset('', true)}
              className="h-9 px-4 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-xs font-semibold disabled:opacity-40"
            >
              {tr(
                `Send approved takes from all categories to the single ${activeProject.expName} dataset`,
                `ارسال ضبط‌های تأییدشده‌ی همه‌ی دسته‌ها به دیتاست واحد ${activeProject.expName}`
              )}
            </button>
          )}
          <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
            {tr(
              'Takes are converted to WAV for training; then continue straight to the training page. The experiment name must be English letters/numbers/-/_ because the engine uses it in file paths; categories above may be Persian.',
              'ضبط‌ها برای آموزش به WAV تبدیل می‌شوند؛ بعد مستقیم به صفحه‌ی آموزش بروید. نام آزمایش باید حروف انگلیسی/عدد/-/_ باشد چون موتور آن را در مسیر فایل‌ها به کار می‌برد؛ دسته‌ی بالا می‌تواند فارسی باشد.'
            )}
          </span>
        </div>
        {lastDataset && (
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-zinc-100 dark:border-[#1E1E24]">
            <span dir="ltr" className="font-mono text-[11px] text-zinc-500">{lastDataset.datasetDir}</span>
            <button
              type="button"
              onClick={() => onContinueToTraining?.(lastDataset.expName, lastDataset.datasetDir)}
              className="h-9 px-4 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-xs font-semibold"
            >
              {tr('Continue to training', 'ادامه به آموزش')}
            </button>
          </div>
        )}
      </div>

      {categories.length === 0 ? (
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          {tr('No recordings yet. Record your first take above.', 'هنوز ضبطی نیست؛ اولین ضبط را بالا انجام دهید.')}
        </p>
      ) : (
        categories.map((cat) => (
          <div key={cat} className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] overflow-hidden">
            <div className="px-5 py-3 border-b border-zinc-100 dark:border-[#1E1E24] flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold">{cat}</h2>
              <button
                type="button"
                disabled={!expName.trim()}
                onClick={() => void sendToDataset(cat)}
                className="text-[11px] font-medium underline disabled:opacity-40"
              >
                {tr('Send whole category to dataset', 'ارسال کل دسته به دیتاست')}
              </button>
            </div>
            <div className="divide-y divide-zinc-100 dark:divide-[#1E1E24]">
              {visibleRecordings
                .filter((entry) => entry.category === cat)
                .map((entry) => (
                  <div key={entry.path} className="px-5 py-3 flex flex-wrap items-center gap-3">
                    <label className="inline-flex items-center gap-1.5 text-xs">
                      <input
                        type="checkbox"
                        checked={entry.selected}
                        onChange={async (e) => {
                          const res = await rvcBackendBridge.selectRecording(entry.path, e.target.checked);
                          onBridgeReceipt(res);
                          await refresh();
                        }}
                      />
                      {tr('Keep', 'انتخاب')}
                    </label>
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
                    {audioUrls[entry.path] ? (
                      <audio controls src={audioUrls[entry.path]} className="h-8" />
                    ) : (
                      <button type="button" onClick={() => void play(entry)} className="text-[11px] font-medium underline">
                        {tr('Play', 'پخش')}
                      </button>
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
          </div>
        ))
      )}
    </div>
  );
}
