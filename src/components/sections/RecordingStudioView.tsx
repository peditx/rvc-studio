import React, {useEffect, useRef, useState} from 'react';
import {Mic, Pause, Play, RefreshCw, Square, Trash2, Upload} from 'lucide-react';
import {RecordingEntry} from '../../types/rvc';
import {BridgeDispatchResult, audioObjectUrl, rvcBackendBridge} from '../../bridges/rvcBackendBridge';
import {SectionHeader} from '../shared/AudioControls';
import {useI18n} from '../../i18n/translations';

interface RecordingStudioViewProps {
  onBridgeReceipt: (receipt: BridgeDispatchResult) => void;
  onContinueToTraining?: (expName: string, datasetDir: string) => void;
}

export function RecordingStudioView({onBridgeReceipt, onContinueToTraining}: RecordingStudioViewProps) {
  const {tr} = useI18n();
  const [recordings, setRecordings] = useState<RecordingEntry[]>([]);
  const [category, setCategory] = useState('session-1');
  const [tags, setTags] = useState('');
  const [expName, setExpName] = useState('');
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
    const res = await rvcBackendBridge.listRecordings();
    const payload = res.payloadPreview as {recordings?: RecordingEntry[]} | undefined;
    if (res.accepted && payload) setRecordings(payload.recordings ?? []);
  };

  useEffect(() => {
    void refresh();
  }, []);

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
        btoa(binary)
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
        btoa(binary)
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

  const sendToDataset = async (categoryName: string) => {
    const res = await rvcBackendBridge.sendRecordingsToDataset(expName.trim(), categoryName);
    onBridgeReceipt(res);
    const payload = res.payloadPreview as {expName?: string; datasetDir?: string} | undefined;
    if (res.accepted && payload?.datasetDir) {
      setLastDataset({expName: payload.expName ?? expName.trim(), datasetDir: payload.datasetDir});
    }
  };

  const categories = Array.from(new Set(recordings.map((entry) => entry.category)));
  const selectedCount = recordings.filter((entry) => entry.selected).length;
  const inputClass =
    'h-9 px-3 rounded-md border border-zinc-200 dark:border-[#26262D] bg-transparent text-xs';

  return (
    <div className="space-y-6">
      <SectionHeader
        title={tr('Recording Studio', 'استودیوی ضبط صدا')}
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
            <span className="text-[11px] font-medium">{tr('Session / category (Persian OK)', 'جلسه / دسته (فارسی هم می‌شود)')}</span>
            <input value={category} onChange={(e) => setCategory(e.target.value)} className={`${inputClass} block w-44`} />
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
              {recordings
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
                            const res = await rvcBackendBridge.updateRecording(entry.path, editCategory.trim(), editTags);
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
                      {tr('Delete', 'حذف')}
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
