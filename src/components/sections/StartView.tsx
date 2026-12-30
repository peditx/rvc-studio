import React, {useCallback, useEffect, useState} from 'react';
import {ArrowLeft, ArrowRight, CheckCircle2, Circle, Loader2, RefreshCw} from 'lucide-react';
import {VoiceProfile, WorkspaceSectionId} from '../../types/rvc';
import {rvcBackendBridge} from '../../bridges/rvcBackendBridge';
import {SectionHeader} from '../shared/AudioControls';
import {useI18n} from '../../i18n/translations';

interface StartViewProps {
  voiceProfile?: VoiceProfile | null;
  dependencyMissingCount: number;
  dependenciesLoaded: boolean;
  hasInstrumental: boolean;
  hasConvertedVocal: boolean;
  onNavigate: (section: WorkspaceSectionId) => void;
  onOpenRecording?: (project: 'singing' | 'speaking') => void;
}

interface StepFacts {
  models: number | null;
  checkpoints: number | null;
  indices: number | null;
  recordings: number | null;
  selectedRecordings: number | null;
  singingSeconds: number | null;
  speakingSeconds: number | null;
  trainState: string | null;
  trainStage: string;
  trainEpoch: number | null;
  trainEpochPercent: number | null;
  separated: boolean | null;
  converted: boolean | null;
  mixed: boolean | null;
  backendReachable: boolean;
}

const EMPTY_FACTS: StepFacts = {
  models: null,
  checkpoints: null,
  indices: null,
  recordings: null,
  selectedRecordings: null,
  singingSeconds: null,
  speakingSeconds: null,
  trainState: null,
  trainStage: '',
  trainEpoch: null,
  trainEpochPercent: null,
  separated: null,
  converted: null,
  mixed: null,
  backendReachable: false,
};

/**
 * Guided start: the clone-training path first, then the song path.
 * Every status
 * comes from a real backend answer (dependency check, model scan,
 * recordings list, task states) — nothing is marked done by guessing.
 */
export function StartView({
  voiceProfile,
  dependencyMissingCount,
  dependenciesLoaded,
  hasInstrumental,
  hasConvertedVocal,
  onNavigate,
  onOpenRecording,
}: StartViewProps) {
  const {locale, tr} = useI18n();
  const [facts, setFacts] = useState<StepFacts>(EMPTY_FACTS);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    const [inventory, recordings, tasks, separation] = await Promise.all([
      rvcBackendBridge.refreshModelInventory(),
      rvcBackendBridge.listRecordings(voiceProfile?.id ?? ''),
      rvcBackendBridge.tasks(),
      rvcBackendBridge.uvr5Status(),
    ]);
    const inventoryPayload = inventory.payloadPreview as
      | {models?: unknown[]; checkpoints?: unknown[]; indices?: unknown[]}
      | undefined;
    const recordingsPayload = recordings.payloadPreview as
      | {recordings?: unknown[]; selectedCount?: number; projects?: {id: string; totalSeconds: number}[]}
      | undefined;
    const tasksPayload = tasks.payloadPreview as
      | {
          tasks?: Record<
            string,
            {
              state?: string;
              progress?: {
                stageLabel?: string;
                epoch?: number | null;
                epochPercent?: number | null;
              };
            }
          >;
        }
      | undefined;
    const separationPayload = separation.payloadPreview as
      | {state?: string; pairs?: unknown[]; outputs?: unknown[]}
      | undefined;
    const taskSucceeded = (key: string) => tasksPayload?.tasks?.[key]?.state === 'succeeded';
    const trainTasks = Object.entries(tasksPayload?.tasks ?? {})
      .filter(([key]) => key.startsWith('train:'))
      .map(([, task]) => task);
    const trainSucceeded = trainTasks.some((task) => task.state === 'succeeded');
    const runningTrain = trainTasks.find((task) => task.state === 'running');
    setFacts({
      models: inventory.accepted ? (inventoryPayload?.models?.length ?? 0) : null,
      checkpoints: inventory.accepted
        ? (inventoryPayload?.checkpoints?.length ?? 0) + (trainSucceeded ? 1 : 0)
        : null,
      indices: inventory.accepted ? (inventoryPayload?.indices?.length ?? 0) : null,
      recordings: recordings.accepted ? (recordingsPayload?.recordings?.length ?? 0) : null,
      selectedRecordings: recordings.accepted ? (recordingsPayload?.selectedCount ?? 0) : null,
      singingSeconds: recordings.accepted
        ? (recordingsPayload?.projects?.find((item) => item.id === 'singing')?.totalSeconds ?? 0)
        : null,
      speakingSeconds: recordings.accepted
        ? (recordingsPayload?.projects?.find((item) => item.id === 'speaking')?.totalSeconds ?? 0)
        : null,
      trainState: tasks.accepted
        ? runningTrain
          ? 'running'
          : trainSucceeded
            ? 'succeeded'
            : trainTasks.length
              ? (trainTasks[trainTasks.length - 1].state ?? '')
              : ''
        : null,
      trainStage: runningTrain?.progress?.stageLabel ?? '',
      trainEpoch: runningTrain?.progress?.epoch ?? null,
      trainEpochPercent: runningTrain?.progress?.epochPercent ?? null,
      separated: separation.accepted
        ? Boolean(separationPayload?.pairs?.length || separationPayload?.outputs?.length)
        : null,
      converted: tasks.accepted ? taskSucceeded('inference.single') : null,
      mixed: tasks.accepted ? taskSucceeded('mix.final') : null,
      backendReachable: inventory.accepted || recordings.accepted || tasks.accepted,
    });
    setLoading(false);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // The heart of the app is clone training, so the guided path is the
  // training path first: install -> base model -> record -> dataset ->
  // one-click training -> fresh index -> clone ready; only then the
  // song path (separate -> convert -> final mix) continues from it.
  const datasetReady =
    facts.selectedRecordings == null && facts.checkpoints == null
      ? null
      : (facts.selectedRecordings ?? 0) > 0 || (facts.checkpoints ?? 0) > 0;
  const trainingDone =
    facts.checkpoints == null ? null : facts.checkpoints > 0;
  const indexDone = facts.indices == null ? null : facts.indices > 0;
  const cloneReady =
    trainingDone == null || indexDone == null ? null : trainingDone && indexDone;
  const trainProgressEn =
    facts.trainState === 'running'
      ? `Training is running now${facts.trainStage ? ` — stage: ${facts.trainStage}` : ''}${
          facts.trainEpoch != null
            ? `, epoch ${facts.trainEpoch}${facts.trainEpochPercent != null ? ` (${Math.round(facts.trainEpochPercent)}%)` : ''}`
            : ''
        }.`
      : null;
  const trainProgressFa =
    facts.trainState === 'running'
      ? `آموزش همین حالا در حال اجراست${facts.trainStage ? ` — مرحله: ${facts.trainStage}` : ''}${
          facts.trainEpoch != null
            ? `، ایپاک ${facts.trainEpoch}${facts.trainEpochPercent != null ? ` (${Math.round(facts.trainEpochPercent)}٪)` : ''}`
            : ''
        }.`
      : null;

  const steps: Array<{
    id: WorkspaceSectionId;
    titleEn: string;
    titleFa: string;
    descEn: string;
    descFa: string;
    buttonEn: string;
    buttonFa: string;
    done: boolean | null;
    detailEn: string;
    detailFa: string;
  }> = [
    {
      id: 'system-dependencies',
      titleEn: 'Install what training needs',
      titleFa: 'نصب لازم‌های آموزش',
      descEn: 'One click installs everything training and cloning need. Do this once.',
      descFa: 'با یک کلیک همه‌ی لازم‌های آموزش و کلون نصب می‌شود. فقط یک بار لازم است.',
      buttonEn: 'Go to install',
      buttonFa: 'برو به نصب',
      done: dependenciesLoaded ? dependencyMissingCount === 0 : null,
      detailEn: dependenciesLoaded
        ? dependencyMissingCount === 0
          ? 'Everything required is installed.'
          : `${dependencyMissingCount} required item(s) still missing.`
        : 'Checking…',
      detailFa: dependenciesLoaded
        ? dependencyMissingCount === 0
          ? 'همه‌ی لازم‌ها نصب است.'
          : `${dependencyMissingCount} مورد لازم هنوز نصب نشده است.`
        : 'در حال بررسی…',
    },
    {
      id: 'model-workshop',
      titleEn: 'Download / choose the base model',
      titleFa: 'دانلود / انتخاب مدل پایه',
      descEn: 'Pick a ready voice model; your voice will be trained into it.',
      descFa: 'یک مدل صدای آماده انتخاب کن؛ صدای تو روی همان آموزش داده می‌شود.',
      buttonEn: 'Go to models',
      buttonFa: 'برو به مدل‌ها',
      done: facts.models == null ? null : facts.models > 0,
      detailEn: facts.models == null ? 'Checking…' : `${facts.models} model(s) found on this PC.`,
      detailFa: facts.models == null ? 'در حال بررسی…' : `${facts.models} مدل روی این سیستم پیدا شد.`,
    },
    {
      id: 'recording-studio',
      titleEn: 'Record and sort your voice',
      titleFa: 'ضبط و دسته‌بندی صدای خودت',
      descEn: `Two separate models for the selected profile${voiceProfile ? ` (${voiceProfile.name})` : ''}: Singing (priority) and Speaking. Record into their ready-made categories; categories only organise quality, each model trains from one combined dataset.`,
      descFa: `دو مدل جدا برای پروفایل انتخابی${voiceProfile ? ` (${voiceProfile.name})` : ''}: خوانندگی (اولویت‌دار) و گفتار. در دسته‌های آماده‌شان ضبط کن؛ دسته‌ها فقط برای مدیریت کیفیت‌اند و هر مدل از یک دیتاست ترکیبی واحد آموزش می‌بیند.`,
      buttonEn: 'Go to recording',
      buttonFa: 'برو به ضبط صدا',
      done: facts.recordings == null ? null : facts.recordings > 0,
      detailEn: facts.recordings == null
        ? 'Checking…'
        : `Singing ${Math.round((facts.singingSeconds ?? 0) / 60)} min · Speaking ${Math.round((facts.speakingSeconds ?? 0) / 60)} min (full target 30-45 min each, pilot first).`,
      detailFa: facts.recordings == null
        ? 'در حال بررسی…'
        : `خوانندگی ${Math.round((facts.singingSeconds ?? 0) / 60)} دقیقه · گفتار ${Math.round((facts.speakingSeconds ?? 0) / 60)} دقیقه (هدف کامل هرکدام ۳۰ تا ۴۵ دقیقه، اول پایلوت).`,
    },
    {
      id: 'recording-studio',
      titleEn: 'Prepare the training dataset',
      titleFa: 'آماده‌سازی دیتاست آموزش',
      descEn: 'Select your best takes and send them to the training dataset.',
      descFa: 'بهترین ضبط‌ها را انتخاب کن و به دیتاست آموزش بفرست.',
      buttonEn: 'Go to recording',
      buttonFa: 'برو به ضبط صدا',
      done: datasetReady,
      detailEn:
        datasetReady == null
          ? 'Checking…'
          : (facts.selectedRecordings ?? 0) > 0
            ? `${facts.selectedRecordings} take(s) selected for the dataset.`
            : datasetReady
              ? 'Training output already exists, so a dataset was prepared before.'
              : 'No takes selected for the dataset yet.',
      detailFa:
        datasetReady == null
          ? 'در حال بررسی…'
          : (facts.selectedRecordings ?? 0) > 0
            ? `${facts.selectedRecordings} ضبط برای دیتاست انتخاب شده است.`
            : datasetReady
              ? 'خروجی آموزش هست، پس دیتاست قبلاً آماده شده است.'
              : 'هنوز ضبطی برای دیتاست انتخاب نشده است.',
    },
    {
      id: 'training-pipeline',
      titleEn: 'One-click training',
      titleFa: 'آموزش یک‌کلیکه',
      descEn: 'One button runs preparation, feature extraction and training, with stage and epoch progress.',
      descFa: 'یک دکمه آماده‌سازی، استخراج ویژگی و آموزش را اجرا می‌کند، با پیشرفت مرحله و ایپاک.',
      buttonEn: 'Go to training',
      buttonFa: 'برو به آموزش',
      done: trainingDone,
      detailEn:
        trainProgressEn ??
        (trainingDone == null
          ? 'Checking…'
          : trainingDone
            ? 'Training output found on this PC.'
            : 'No training output yet.'),
      detailFa:
        trainProgressFa ??
        (trainingDone == null
          ? 'در حال بررسی…'
          : trainingDone
            ? 'خروجی آموزش روی این سیستم پیدا شد.'
            : 'هنوز خروجی آموزشی نیست.'),
    },
    {
      id: 'training-pipeline',
      titleEn: 'Build the fresh index',
      titleFa: 'ساخت ایندکس تازه',
      descEn: 'A new index is built from your own voice features (the base model index is never reused).',
      descFa: 'ایندکس تازه از ویژگی‌های صدای خودت ساخته می‌شود (ایندکس مدل پایه هرگز دوباره استفاده نمی‌شود).',
      buttonEn: 'Go to training',
      buttonFa: 'برو به آموزش',
      done: indexDone,
      detailEn:
        indexDone == null
          ? 'Checking…'
          : indexDone
            ? `${facts.indices} index file(s) found on this PC.`
            : 'No index file yet; it is built right after training.',
      detailFa:
        indexDone == null
          ? 'در حال بررسی…'
          : indexDone
            ? `${facts.indices} فایل ایندکس روی این سیستم پیدا شد.`
            : 'هنوز فایل ایندکسی نیست؛ بلافاصله بعد از آموزش ساخته می‌شود.',
    },
    {
      id: 'voice-conversion',
      titleEn: 'Your clone is ready',
      titleFa: 'کلون تو آماده است',
      descEn: 'Trained weights plus the fresh index mean your cloned voice can sing.',
      descFa: 'وزن آموزش‌دیده به‌همراه ایندکس تازه یعنی صدای کلون‌شده‌ات آماده‌ی خواندن است.',
      buttonEn: 'Use my clone',
      buttonFa: 'استفاده از کلون من',
      done: cloneReady,
      detailEn:
        cloneReady == null
          ? 'Checking…'
          : cloneReady
            ? 'Clone weights and index are both present.'
            : 'Clone is not complete yet — finish training and the index first.',
      detailFa:
        cloneReady == null
          ? 'در حال بررسی…'
          : cloneReady
            ? 'وزن کلون و ایندکس هر دو حاضرند.'
            : 'کلون هنوز کامل نیست — اول آموزش و ایندکس را تمام کن.',
    },
    {
      id: 'audio-separation',
      titleEn: 'Separate a song',
      titleFa: 'جداسازی یک آهنگ',
      descEn: 'Split a song into the singer vocal and the music without vocals.',
      descFa: 'یک آهنگ را به وکال خواننده و موزیک بدون وکال جدا کن.',
      buttonEn: 'Go to separation',
      buttonFa: 'برو به جداسازی',
      done: hasInstrumental ? true : facts.separated,
      detailEn: hasInstrumental
        ? 'Instrumental already sent to the final mix.'
        : facts.separated == null
          ? 'Checking…'
          : facts.separated
            ? 'A separated song was found in this session.'
            : 'No separated song in this session yet.',
      detailFa: hasInstrumental
        ? 'موزیک بدون وکال به میکس نهایی ارسال شده است.'
        : facts.separated == null
          ? 'در حال بررسی…'
          : facts.separated
            ? 'در این اجرا آهنگ جداشده پیدا شد.'
            : 'در این اجرا هنوز آهنگی جدا نشده است.',
    },
    {
      id: 'voice-conversion',
      titleEn: 'Convert the vocal with your clone',
      titleFa: 'تبدیل وکال با کلون خودت',
      descEn: 'The singer vocal becomes your cloned voice.',
      descFa: 'وکال خواننده با صدای کلون‌شده‌ی تو تبدیل می‌شود.',
      buttonEn: 'Go to conversion',
      buttonFa: 'برو به تبدیل صدا',
      done: hasConvertedVocal ? true : facts.converted,
      detailEn: hasConvertedVocal
        ? 'Converted vocal already sent to the final mix.'
        : facts.converted == null
          ? 'Checking…'
          : facts.converted
            ? 'A finished conversion was found in this session.'
            : 'No finished conversion in this session yet.',
      detailFa: hasConvertedVocal
        ? 'وکال تبدیل‌شده به میکس نهایی ارسال شده است.'
        : facts.converted == null
          ? 'در حال بررسی…'
          : facts.converted
            ? 'در این اجرا تبدیل تمام‌شده پیدا شد.'
            : 'در این اجرا هنوز تبدیلی تمام نشده است.',
    },
    {
      id: 'final-mix',
      titleEn: 'Final mix and export',
      titleFa: 'میکس نهایی و خروجی',
      descEn: 'Put your cloned vocal over the music and save the finished song.',
      descFa: 'وکال کلون‌شده را روی موزیک بنشان و آهنگ نهایی را ذخیره کن.',
      buttonEn: 'Go to final mix',
      buttonFa: 'برو به میکس نهایی',
      done: facts.mixed,
      detailEn:
        facts.mixed == null
          ? 'Checking…'
          : facts.mixed
            ? 'A finished song was mixed in this session.'
            : 'No finished song in this session yet.',
      detailFa:
        facts.mixed == null
          ? 'در حال بررسی…'
          : facts.mixed
            ? 'در این اجرا آهنگ نهایی ساخته شد.'
            : 'در این اجرا هنوز آهنگ نهایی ساخته نشده است.',
    },
  ];

  const firstOpenIndex = steps.findIndex((step) => step.done !== true);
  const Arrow = locale === 'fa' ? ArrowLeft : ArrowRight;

  return (
    <div className="space-y-6">
      <SectionHeader
        title={tr('Start Here', 'از اینجا شروع کن')}
        subtitle={tr(
          'This app is about cloning and training your voice. Follow the training steps in order, then make the song. Each step shows its real status on this PC — start with the first step that is not done yet.',
          'قلب این برنامه کلون و آموزش صدای توست. قدم‌های آموزش را به‌ترتیب برو، بعد آهنگ را بساز. وضعیت هر قدم واقعی و از روی همین سیستم است؛ از اولین قدمی که هنوز انجام نشده شروع کن.'
        )}
        actions={
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={loading}
            className="h-9 px-4 inline-flex items-center gap-2 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold whitespace-nowrap disabled:opacity-50"
          >
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            <span>{tr('Check again', 'بررسی دوباره')}</span>
          </button>
        }
      />

      {!loading && !facts.backendReachable && (
        <p className="text-xs text-amber-600 dark:text-amber-400">
          {tr(
            'The backend did not answer yet, so step statuses cannot be checked. Wait a few seconds and press Check again; if it stays, see logs/backend.log in the data folder.',
            'بک‌اند هنوز جواب نداده و وضعیت قدم‌ها قابل بررسی نیست. چند ثانیه صبر کن و «بررسی دوباره» را بزن؛ اگر ماند، فایل logs/backend.log در پوشه‌ی داده را ببین.'
          )}
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        {([
          {
            id: 'singing' as const,
            title: tr(`🎤 ${voiceProfile?.name ?? 'My Voice'} — Singing (priority)`, `🎤 ${voiceProfile?.name ?? 'صدای من'} — خوانندگی (اولویت‌دار)`),
            desc: tr('Your singing clone: record singing categories, train one dataset, convert song vocals to your voice.',
                     'کلون خوانندگی تو: دسته‌های خوانندگی را ضبط کن، یک دیتاست آموزش بده و وکال آهنگ را به صدای خودت تبدیل کن.'),
            seconds: facts.singingSeconds,
            button: tr('Record singing', 'ضبط خوانندگی'),
          },
          {
            id: 'speaking' as const,
            title: tr(`🗣 ${voiceProfile?.name ?? 'My Voice'} — Speaking & dubbing`, `🗣 ${voiceProfile?.name ?? 'صدای من'} — گفتار و دوبله`),
            desc: tr('Your speaking clone: record speech categories, train one dataset, use it for dubbing and narration.',
                     'کلون گفتاری تو: دسته‌های صحبت را ضبط کن، یک دیتاست آموزش بده و برای دوبله و نریشن استفاده کن.'),
            seconds: facts.speakingSeconds,
            button: tr('Record speaking', 'ضبط گفتار'),
          },
        ]).map((card) => (
          <div key={card.id} className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-4 space-y-2">
            <p className="text-base font-bold">{card.title}</p>
            <p className="text-xs text-zinc-600 dark:text-zinc-300">{card.desc}</p>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {card.seconds == null
                ? tr('Checking recorded time…', 'در حال بررسی مدت ضبط‌شده…')
                : tr(`Recorded: ${Math.round(card.seconds / 60)} min of 30-45 useful minutes (pilot first).`,
                     `ضبط‌شده: ${Math.round(card.seconds / 60)} دقیقه از ۳۰ تا ۴۵ دقیقه‌ی مفید (اول پایلوت).`)}
            </p>
            <button type="button"
              onClick={() => (onOpenRecording ? onOpenRecording(card.id) : onNavigate('recording-studio'))}
              className="h-9 px-4 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-xs font-semibold">
              {card.button}
            </button>
          </div>
        ))}
      </div>

      <ol className="space-y-3">
        {steps.map((step, index) => {
          const state = step.done === true ? 'done' : index === firstOpenIndex ? 'next' : 'waiting';
          const blockedBy = state === 'waiting' && firstOpenIndex >= 0 ? steps[firstOpenIndex] : null;
          return (
            <li
              key={`${index}-${step.id}`}
              className={`studio-panel rounded-xl border bg-white dark:bg-[#111114] p-4 flex flex-wrap items-center gap-4 ${
                state === 'next'
                  ? 'border-[#DC4433]'
                  : 'border-zinc-200 dark:border-[#242429]'
              }`}
            >
              <span
                className={`w-9 h-9 shrink-0 inline-flex items-center justify-center rounded-full text-sm font-bold ${
                  state === 'done'
                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                    : state === 'next'
                      ? 'bg-[#DC4433] text-white'
                      : 'bg-zinc-100 text-zinc-500 dark:bg-[#1E1E24] dark:text-zinc-400'
                }`}
              >
                {state === 'done' ? <CheckCircle2 className="w-5 h-5" /> : index + 1}
              </span>
              <div className="flex-1 min-w-[220px] space-y-1">
                <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {tr(step.titleEn, step.titleFa)}
                  <span
                    className={`ms-2 text-[11px] font-medium ${
                      state === 'done'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : state === 'next'
                          ? 'text-[#DC4433]'
                          : 'text-zinc-500 dark:text-zinc-400'
                    }`}
                  >
                    {state === 'done'
                      ? tr('Done', 'انجام شده')
                      : state === 'next'
                        ? tr('Your next step', 'قدم بعدی تو')
                        : blockedBy
                          ? tr(
                              `After step ${firstOpenIndex + 1}: ${blockedBy.titleEn}`,
                              `بعد از قدم ${firstOpenIndex + 1}: ${blockedBy.titleFa}`
                            )
                          : tr('Waiting', 'در انتظار')}
                  </span>
                </p>
                <p className="text-xs text-zinc-600 dark:text-zinc-300">{tr(step.descEn, step.descFa)}</p>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  {step.done === null && loading ? (
                    <span className="inline-flex items-center gap-1">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      {tr('Checking…', 'در حال بررسی…')}
                    </span>
                  ) : (
                    tr(step.detailEn, step.detailFa)
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate(step.id)}
                className={`h-9 px-4 inline-flex items-center gap-2 rounded-md text-xs font-semibold whitespace-nowrap shrink-0 ${
                  state === 'next'
                    ? 'bg-[#DC4433] hover:bg-[#C63A2A] text-white'
                    : 'border border-zinc-200 dark:border-[#26262D] text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-[#1A1A20]'
                }`}
              >
                <span>{tr(step.buttonEn, step.buttonFa)}</span>
                <Arrow className="w-3.5 h-3.5" />
              </button>
            </li>
          );
        })}
      </ol>

      <p className="text-[11px] text-zinc-500 dark:text-zinc-400 inline-flex items-center gap-1.5">
        <Circle className="w-3 h-3" />
        {tr(
          'Advanced tools (model workshop details, real-time voice, settings) are in the separate menu group below the main path.',
          'ابزارهای پیشرفته (جزئیات کارگاه مدل، صدای زنده، تنظیمات) در گروه جدا و پایین‌تر از مسیر اصلی منو هستند.'
        )}
      </p>
    </div>
  );
}
