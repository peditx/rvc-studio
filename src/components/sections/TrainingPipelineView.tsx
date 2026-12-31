import React, {useEffect, useState} from 'react';
import {
  Activity,
  Cpu,
  Database,
  FolderTree,
  Play,
  RefreshCw,
  Square,
} from 'lucide-react';
import {
  DatasetInspection,
  DatasetPrepParams,
  FeatureExtractionParams,
  IndexBuildParams,
  CheckpointEntry,
  IndexFileEntry,
  ModelInventory,
  ModelInventoryEntry,
  PretrainedVariant,
  RvcSampleRate,
  TrainingMemoryPlan,
  TrainingMode,
  RvcVersion,
  VoiceProfile,
  VoiceProjectSummary,
} from '../../types/rvc';
import {PRETRAINED_WEIGHT_OPTIONS, RVC_VERSIONS, SAMPLE_RATES} from '../../data/rvcOptions';
import {BridgeDispatchResult, rvcBackendBridge} from '../../bridges/rvcBackendBridge';
import {pickFile, pickFolder} from '../../bridges/desktopBridge';
import {
  PathInputField,
  Phase1ReadinessNote,
  SectionHeader,
  SelectField,
  SliderParameter,
  ToggleParameter,
} from '../shared/AudioControls';
import {TaskStatus, useTask} from '../shared/TaskStatus';
import {useI18n} from '../../i18n/translations';
import {RVC_VERSIONS_FA, SAMPLE_RATES_FA} from '../../i18n/catalogFa';

interface TrainingPipelineViewProps {
  voiceProfile?: VoiceProfile | null;
  onBridgeReceipt: (receipt: BridgeDispatchResult) => void;
  initialExpName?: string;
  initialDatasetDir?: string;
  handoffNonce?: number;
  onUseClone?: (modelPath: string, indexPath: string) => void;
}

type TrainingStageTab = 'dataset' | 'features' | 'train' | 'index';

export function TrainingPipelineView({voiceProfile, onBridgeReceipt, initialExpName, initialDatasetDir, handoffNonce, onUseClone}: TrainingPipelineViewProps) {
  const {locale, tr} = useI18n();
  const [stage, setStage] = useState<TrainingStageTab>('dataset');

  const [project, setProject] = useState<'singing' | 'speaking'>('singing');
  const [expName, setExpName] = useState(voiceProfile?.singingExpName ?? 'my-voice-singing');
  const [voiceProjects, setVoiceProjects] = useState<VoiceProjectSummary[]>([]);
  const [recordingsRoot, setRecordingsRoot] = useState('');
  const [sampleRate, setSampleRate] = useState<RvcSampleRate>('40k');
  const [version, setVersion] = useState<RvcVersion>('v2');
  const [ifF0, setIfF0] = useState(true);
  const [trainingMode, setTrainingMode] = useState<TrainingMode>('single');

  const [dataset, setDataset] = useState<
    Omit<DatasetPrepParams, 'expName' | 'sampleRate' | 'version' | 'ifF0' | 'trainingMode'>
  >({
    trainsetDir: '',
    cpuProcesses: 8,
    normalizeLoudness: true,
    maxSliceSeconds: 3.7,
  });

  const [features, setFeatures] = useState<
    Omit<FeatureExtractionParams, 'expName' | 'version' | 'ifF0'>
  >({
    gpuIndices: '',
  });

  const [totalEpoch, setTotalEpoch] = useState(200);
  const [saveEveryEpoch, setSaveEveryEpoch] = useState(25);
  const [batchSize, setBatchSize] = useState(8);
  // Memory settings are detected automatically from real free VRAM;
  // manual batch/cache/half values live under Advanced only.
  const [memoryMode, setMemoryMode] = useState<'auto' | 'manual'>('auto');
  const [halfPrecision, setHalfPrecision] = useState(true);
  const [memoryPlan, setMemoryPlan] = useState<TrainingMemoryPlan | null>(null);
  const [speakerId, setSpeakerId] = useState(0);
  const [cacheDataInGpu, setCacheDataInGpu] = useState(false);
  const [saveOnlyLatest, setSaveOnlyLatest] = useState(true);
  const [saveEveryWeights, setSaveEveryWeights] = useState(true);
  const [gpus, setGpus] = useState('');
  const [pretrainedGPath, setPretrainedGPath] = useState(
    PRETRAINED_WEIGHT_OPTIONS.v2['40k'].f0.G
  );
  const [pretrainedDPath, setPretrainedDPath] = useState(
    PRETRAINED_WEIGHT_OPTIONS.v2['40k'].f0.D
  );

  const [indexAlgorithm, setIndexAlgorithm] = useState<'IndexIVFFlat' | 'IndexFlatL2'>(
    'IndexIVFFlat'
  );
  const [baseMode, setBaseMode] = useState<'downloaded' | 'pretrained' | 'scratch'>('pretrained');
  const [baseModelPath, setBaseModelPath] = useState('');
  const [models, setModels] = useState<ModelInventoryEntry[]>([]);
  const [checkpoints, setCheckpoints] = useState<CheckpointEntry[]>([]);
  const [pretrainedVariants, setPretrainedVariants] = useState<PretrainedVariant[]>([]);
  const [resumeMode, setResumeMode] = useState<'' | 'resume' | 'fresh'>('');
  const [resumePrompt, setResumePrompt] = useState(false);
  const [buildIndexAfterTraining, setBuildIndexAfterTraining] = useState(true);
  const [customFeatureDir, setCustomFeatureDir] = useState('');
  const [indices, setIndices] = useState<IndexFileEntry[]>([]);
  const [datasetInspection, setDatasetInspection] = useState<DatasetInspection | null>(null);
  const [datasetInspecting, setDatasetInspecting] = useState(false);
  const [datasetInspectionError, setDatasetInspectionError] = useState('');

  const task = useTask(`train:${expName}`);

  useEffect(() => {
    if (task?.state === 'succeeded') void handleScanIndices(false);
  }, [task?.state]);

  // Changing version/rate/F0 must never silently erase a downloaded base
  // model the user selected; only the official pretrained pair follows it.
  useEffect(() => {
    const f0Key = ifF0 ? 'f0' : 'noF0';
    const pair = PRETRAINED_WEIGHT_OPTIONS[version][sampleRate][f0Key];
    if (baseMode === 'pretrained') setPretrainedGPath(pair.G);
    if (baseMode !== 'scratch') setPretrainedDPath(pair.D);
  }, [version, sampleRate, ifF0, baseMode]);

  useEffect(() => {
    if (!handoffNonce) return;
    if (initialExpName) setExpName(initialExpName);
    if (initialDatasetDir) setDataset((d) => ({...d, trainsetDir: initialDatasetDir}));
    setStage('dataset');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoffNonce]);

  const handleScanInventory = async (notify = false) => {
    const res = await rvcBackendBridge.refreshModelInventory();
    const payload = res.payloadPreview as ModelInventory | undefined;
    if (res.accepted && payload) {
      setModels(payload.models ?? []);
      setIndices(payload.indices ?? []);
      setCheckpoints(payload.checkpoints ?? []);
      setPretrainedVariants(payload.pretrained?.variants ?? []);
    }
    if (notify) onBridgeReceipt(res);
    return payload;
  };

  const refreshVoiceProjects = async () => {
    const res = await rvcBackendBridge.listRecordings(voiceProfile?.id ?? '');
    const payload = res.payloadPreview as
      | {projects?: VoiceProjectSummary[]; recordingsRoot?: string}
      | undefined;
    if (res.accepted && payload) {
      setVoiceProjects(payload.projects ?? []);
      setRecordingsRoot(payload.recordingsRoot ?? '');
    }
  };

  useEffect(() => {
    let active = true;
    void rvcBackendBridge.trainingMemoryPlan(sampleRate, version, gpus).then((res) => {
      if (!active || !res.accepted || !res.payloadPreview) return;
      setMemoryPlan(res.payloadPreview);
      if (memoryMode === 'auto') {
        setBatchSize(res.payloadPreview.batchSize);
        setCacheDataInGpu(res.payloadPreview.cacheDataInGpu);
        setHalfPrecision(res.payloadPreview.halfPrecision);
      }
    });
    return () => { active = false; };
  }, [sampleRate, version, gpus, memoryMode]);

  useEffect(() => {
    void refreshVoiceProjects();
    void handleScanInventory(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A manually chosen folder is checked before anything starts: the user
  // sees how many usable audio files and how much measured duration the
  // backend found, or the readable empty-dataset reason.
  useEffect(() => {
    const trainsetDir = dataset.trainsetDir.trim();
    if (!trainsetDir) {
      setDatasetInspection(null);
      setDatasetInspecting(false);
      setDatasetInspectionError('');
      return;
    }
    let active = true;
    setDatasetInspecting(true);
    const timer = window.setTimeout(() => {
      void rvcBackendBridge.inspectTrainingDataset(trainsetDir, trainingMode).then((res) => {
        if (!active) return;
        setDatasetInspecting(false);
        if (res.accepted && res.payloadPreview) {
          setDatasetInspection(res.payloadPreview);
          setDatasetInspectionError('');
        } else {
          setDatasetInspection(null);
          setDatasetInspectionError(res.summary);
        }
      });
    }, 500);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [dataset.trainsetDir, trainingMode]);

  const selectedBaseModel = models.find((model) => model.filePath === baseModelPath);
  const baseMismatch = Boolean(
    baseMode === 'downloaded' && selectedBaseModel?.metadataKnown &&
    (selectedBaseModel.version !== version ||
      selectedBaseModel.sampleRate !== sampleRate ||
      selectedBaseModel.ifF0 !== ifF0)
  );
  const officialD = pretrainedVariants.find(
    (variant) => variant.kind === 'D' && variant.version === version &&
      variant.sampleRate === sampleRate && variant.ifF0 === ifF0
  );
  const existingCheckpoints = checkpoints.filter((checkpoint) => checkpoint.expName === expName);

  const selectBaseModel = (path: string) => {
    setBaseModelPath(path);
    const model = models.find((item) => item.filePath === path);
    if (model?.metadataKnown) {
      if (model.version !== 'unknown') setVersion(model.version);
      if (model.sampleRate !== 'unknown') setSampleRate(model.sampleRate);
      if (model.ifF0 !== null) setIfF0(model.ifF0);
    }
  };

  const handleUseClone = async () => {
    const payload = await handleScanInventory(false);
    const cloneModels = (payload?.models ?? []).filter((model) =>
      model.name.startsWith(`${expName}_e`)
    );
    const clone = cloneModels[cloneModels.length - 1];
    if (!clone) {
      onBridgeReceipt({
        accepted: false, implementedInPhase: 1, actionId: 'clone.ready',
        endpointContract: 'GET /api/models/inventory',
        summary: tr(
          'No finished clone model for this experiment yet; finish training first.',
          'هنوز مدل کلون آماده‌ای برای این آزمایش نیست؛ اول آموزش را تمام کنید.'
        ),
        timestampIso: new Date().toISOString(),
      });
      return;
    }
    const index = (payload?.indices ?? []).find((item) => item.expName === expName);
    onUseClone?.(clone.filePath, clone.associatedIndexPath || index?.filePath || '');
  };

  const featureDir = customFeatureDir || `logs/${expName || 'unnamed'}/${
    version === 'v2' ? '3_feature768' : '3_feature256'
  }`;

  const handleProcessData = async () => {
    const res = await rvcBackendBridge.preprocessDataset({
      expName,
      sampleRate,
      version,
      ifF0,
      trainingMode,
      ...dataset,
    });
    onBridgeReceipt(res);
  };

  const handleExtractFeatures = async () => {
    const res = await rvcBackendBridge.extractFeatures({
      expName,
      version,
      ifF0,
      ...features,
    });
    onBridgeReceipt(res);
  };

  const handleStartTraining = async (
    modeOverride?: '' | 'resume' | 'fresh',
    memoryOverride?: {batchSize: number; cacheDataInGpu: boolean; halfPrecision: boolean},
  ) => {
    const chosenResumeMode = modeOverride ?? resumeMode;
    const res = await rvcBackendBridge.startTraining({
      expName,
      sampleRate,
      version,
      ifF0,
      speakerId,
      totalEpoch,
      saveEveryEpoch,
      batchSize: memoryOverride?.batchSize ?? batchSize,
      cacheDataInGpu: memoryOverride?.cacheDataInGpu ?? cacheDataInGpu,
      memoryMode: memoryOverride ? 'manual' : memoryMode,
      halfPrecision: memoryOverride?.halfPrecision ?? halfPrecision,
      saveOnlyLatest,
      saveEveryWeights,
      pretrainedGPath: baseMode === 'pretrained' ? pretrainedGPath : '',
      pretrainedDPath: baseMode === 'scratch' ? '' : pretrainedDPath,
      gpus,
      baseModelPath: baseMode === 'downloaded' ? baseModelPath : '',
      resumeMode: chosenResumeMode,
      buildIndexAfterTraining,
      trainingMode,
    });
    if (!res.accepted && res.summary.includes('RESUME_CONFIRMATION_REQUIRED')) {
      setResumePrompt(true);
    }
    onBridgeReceipt(res);
  };

  const handleOneClick = async (modeOverride?: '' | 'resume' | 'fresh') => {
    const res = await rvcBackendBridge.oneClickTraining({
      expName,
      sampleRate,
      version,
      ifF0,
      trainsetDir: dataset.trainsetDir,
      cpuProcesses: dataset.cpuProcesses,
      normalizeLoudness: dataset.normalizeLoudness,
      maxSliceSeconds: dataset.maxSliceSeconds,
      gpuIndices: features.gpuIndices,
      speakerId,
      totalEpoch,
      saveEveryEpoch,
      batchSize,
      cacheDataInGpu,
      memoryMode,
      halfPrecision,
      saveOnlyLatest,
      saveEveryWeights,
      pretrainedGPath: baseMode === 'pretrained' ? pretrainedGPath : '',
      pretrainedDPath: baseMode === 'scratch' ? '' : pretrainedDPath,
      gpus,
      baseModelPath: baseMode === 'downloaded' ? baseModelPath : '',
      resumeMode: modeOverride ?? resumeMode,
      trainingMode,
      indexAlgorithm,
    });
    if (!res.accepted && res.summary.includes('RESUME_CONFIRMATION_REQUIRED')) {
      setResumePrompt(true);
    }
    onBridgeReceipt(res);
  };

  const handleStopTraining = async () => {
    const res = await rvcBackendBridge.stopTraining(expName);
    onBridgeReceipt(res);
  };

  const handleScanIndices = async (notify = true) => {
    await handleScanInventory(notify);
  };

  const handleBuildIndex = async () => {
    const payload: IndexBuildParams = {
      expName,
      version,
      featureDir,
      indexAlgorithm,
      trainingMode,
    };
    const res = await rvcBackendBridge.buildFeatureIndex(payload);
    onBridgeReceipt(res);
  };

  const activeVoiceProject = voiceProjects.find((item) => item.id === project);
  const fallbackCategories = project === 'singing'
    ? ['Natural','Low Register','Mid Register','High Register','Sustained Notes','Vibrato','Melisma & Runs','Falsetto','Chest Voice','Head Voice','Belt','Soft Singing','Breathiness','Vocal Fry','Rap','Emotional','Rock / Metal']
    : ['Natural Speech','Narration','Documentary','Storytelling','Commercial','Neutral Dubbing','Emotional Dubbing','Angry','Sad','Happy','Whispering','Shouting','Deep Voice','Soft Voice','Character Voices','Laughing','Crying','Breathing'];
  const fmtMin = (seconds?: number) => `${Math.round((seconds ?? 0) / 60)} ${tr('min','دقیقه')}`;
  const fmtDuration = (seconds: number) => {
    const rounded = Math.round(seconds);
    if (rounded < 60) return `${rounded} ${tr('sec','ثانیه')}`;
    const minutes = Math.floor(rounded / 60);
    const rest = rounded % 60;
    return rest
      ? `${minutes} ${tr('min','دقیقه')} ${rest} ${tr('sec','ثانیه')}`
      : `${minutes} ${tr('min','دقیقه')}`;
  };
  const datasetBlocked = datasetInspecting || Boolean(datasetInspection && !datasetInspection.ready);
  const selectVoiceProject = (next: 'singing' | 'speaking') => {
    setProject(next);
    setExpName(next === 'singing' ? (voiceProfile?.singingExpName ?? 'my-voice-singing') : (voiceProfile?.speakingExpName ?? 'my-voice-speaking'));
    setDataset((d) => ({...d, trainsetDir: ''}));
    setResumeMode('');
  };
  const buildDataset = async () => {
    const res = await rvcBackendBridge.sendRecordingsToDataset(expName, '', project, true, voiceProfile?.id ?? '');
    onBridgeReceipt(res);
    const payload = res.payloadPreview as {datasetDir?: string} | undefined;
    if (res.accepted && payload?.datasetDir) {
      setDataset((d) => ({...d, trainsetDir: payload.datasetDir ?? d.trainsetDir}));
    }
    void refreshVoiceProjects();
  };
  const planSteps: Array<{label: string; done: boolean | null; detail: string}> = [
    {label: tr('1. Record categories','۱. ضبط دسته‌ها'), done: (activeVoiceProject?.totalSeconds ?? 0) > 0,
     detail: `${fmtMin(activeVoiceProject?.totalSeconds)} / ${tr('30-45 useful min','۳۰ تا ۴۵ دقیقه‌ی مفید')}`},
    {label: tr('2. Approved takes','۲. برداشت‌های تأییدشده'), done: (activeVoiceProject?.selectedSeconds ?? 0) > 0,
     detail: fmtMin(activeVoiceProject?.selectedSeconds)},
    {label: tr('3. One combined dataset','۳. دیتاست واحد ترکیبی'), done: datasetInspection?.ready ?? false,
     detail: datasetInspection?.ready
       ? `${datasetInspection.fileCount} ${tr('audio files','فایل صوتی')} · ${fmtDuration(datasetInspection.totalSeconds)}`
       : dataset.trainsetDir || tr('Press “Build dataset” below','دکمه‌ی «ساخت دیتاست» پایین را بزن')},
    {label: tr('4. Preprocess (slice/resample)','۴. آماده‌سازی (برش/نمونه‌برداری)'), done: task?.state === 'succeeded' ? true : null,
     detail: task?.progress?.stageLabel ?? tr('Runs in one-click training','در آموزش یک‌کلیکه اجرا می‌شود')},
    {label: tr('5. Pitch (AstraF0) + HuBERT features','۵. گام (AstraF0) + ویژگی HuBERT'), done: task?.state === 'succeeded' ? true : null,
     detail: tr('Extracted automatically','خودکار استخراج می‌شود')},
    {label: tr('6. Train model','۶. آموزش مدل'), done: existingCheckpoints.length > 0,
     detail: existingCheckpoints.length ? `${existingCheckpoints.length} checkpoint` : tr('Not trained yet','هنوز آموزش ندیده')},
    {label: tr('7. Index + final .pth','۷. ایندکس + مدل نهایی .pth'),
     done: indices.some((i) => i.expName === expName) && models.some((m) => m.name.startsWith(`${expName}_e`)),
     detail: `${expName}.pth + Index`},
  ];

  const stageTabs: Array<{
    id: TrainingStageTab;
    label: string;
    icon: React.ComponentType<{className?: string}>;
  }> = [
    {id: 'dataset', label: tr('01. Dataset Preparation', '۰۱. آماده‌سازی دیتاست'), icon: Database},
    {id: 'features', label: tr('02. Feature & Pitch Extraction', '۰۲. استخراج ویژگی و گام'), icon: Cpu},
    {id: 'train', label: tr('03. Model Training', '۰۳. آموزش مدل'), icon: Activity},
    {id: 'index', label: tr('04. Index Creation', '۰۴. ساخت ایندکس'), icon: FolderTree},
  ];

  return (
    <div className="space-y-6">
      <SectionHeader
        title={tr('Train My Clone — Singing & Speaking', 'آموزش کلون من — خوانندگی و گفتار')}
        subtitle={tr(
          'Prepare sliced voice datasets, extract HuBERT embeddings and F0 contours, train RVC v1/v2 VITS models, and build Faiss retrieval indices.',
          'برش و نرمال‌سازی دیتاست صوتی، استخراج بردارهای HuBERT و منحنی گام F0، آموزش مدل‌های RVC v1/v2 و ساخت ایندکس Faiss.'
        )}
      />

      <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          {(['singing','speaking'] as const).map((id) => (
            <button key={id} type="button" onClick={() => selectVoiceProject(id)}
              className={`text-start rounded-xl border p-4 space-y-1 ${project === id ? 'border-[#DC4433] ring-1 ring-[#DC4433]' : 'border-zinc-200 dark:border-[#26262D]'}`}>
              <span className="block text-base font-bold">
                {id === 'singing'
                  ? tr(`🎤 ${voiceProfile?.name ?? 'My Voice'} — Singing (priority)`,`🎤 ${voiceProfile?.name ?? 'صدای من'} — خوانندگی (اولویت‌دار)`)
                  : tr(`🗣 ${voiceProfile?.name ?? 'My Voice'} — Speaking & dubbing`,`🗣 ${voiceProfile?.name ?? 'صدای من'} — گفتار و دوبله`)}
              </span>
              <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                {id === 'singing'
                  ? tr(`All singing categories -> ONE dataset -> ${voiceProfile?.singingExpName ?? 'my-voice-singing'}.pth + Index`,`همه‌ی دسته‌های خوانندگی ← یک دیتاست واحد ← ${voiceProfile?.singingExpName ?? 'my-voice-singing'}.pth + ایندکس`)
                  : tr(`All speaking categories -> ONE dataset -> ${voiceProfile?.speakingExpName ?? 'my-voice-speaking'}.pth + Index`,`همه‌ی دسته‌های گفتار ← یک دیتاست واحد ← ${voiceProfile?.speakingExpName ?? 'my-voice-speaking'}.pth + ایندکس`)}
              </span>
              <span className="block text-xs font-semibold">
                {tr('Recorded','ضبط‌شده')}: {fmtMin(voiceProjects.find((v) => v.id === id)?.totalSeconds)}
                {project === id ? tr(' · selected now',' · الان انتخاب شده') : ''}
              </span>
            </button>
          ))}
        </div>

        <div>
          <h2 className="text-sm font-semibold mb-2">{tr('Planned training steps','مراحل برنامه‌ریزی‌شده‌ی آموزش')}</h2>
          <ol className="space-y-1.5">
            {planSteps.map((step) => (
              <li key={step.label} className="flex flex-wrap items-center gap-2 text-xs">
                <span className={step.done ? 'text-emerald-500 font-bold' : 'text-zinc-400'}>{step.done ? '✓' : '○'}</span>
                <span className="w-64 font-medium">{step.label}</span>
                <span dir="auto" className="text-zinc-500 dark:text-zinc-400">{step.detail}</span>
              </li>
            ))}
          </ol>
        </div>

        <div>
          <h2 className="text-sm font-semibold mb-2">
            {project === 'singing' ? tr('Singing categories','دسته‌های خوانندگی') : tr('Speaking categories','دسته‌های گفتار')}
          </h2>
          <div className="flex flex-wrap gap-1.5">
            {(activeVoiceProject?.categories?.length
              ? activeVoiceProject.categories.map((c) => ({id: c.id, label: tr(c.labelEn, c.labelFa), seconds: c.seconds}))
              : fallbackCategories.map((label) => ({id: label, label, seconds: 0}))
            ).map((c) => (
              <span key={c.id} className="px-2.5 py-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] text-[11px]">
                {c.label} · {fmtMin(c.seconds)}
              </span>
            ))}
          </div>
        </div>

        <div className="space-y-1.5 text-xs">
          <h2 className="text-sm font-semibold">{tr('Training folders','پوشه‌های آموزش')}</h2>
          {[
            [tr('01 Original recordings','۰۱ ضبط‌های اصل'), recordingsRoot ? `${recordingsRoot}\\profiles\\${voiceProfile?.id ?? ''}\\${project}` : tr('waiting for backend…','در انتظار بک‌اند…')],
            [tr('02 Approved takes','۰۲ برداشت‌های تأییدشده'), tr('selected takes in the recording studio','برداشت‌های انتخاب‌شده در استودیو ضبط')],
            [tr('03 Training dataset (one combined)','۰۳ دیتاست آموزش (یک دیتاست واحد)'), dataset.trainsetDir || `datasets/${expName}`],
            [tr('04 Trained model','۰۴ مدل آموزش‌دیده'), `assets/weights/${expName}_e*.pth + Index`],
          ].map(([label, path]) => (
            <p key={label} className="flex flex-wrap gap-2">
              <span className="w-64 font-medium">{label}</span>
              <span dir="ltr" className="font-mono text-zinc-500 dark:text-zinc-400">{path}</span>
            </p>
          ))}
          <div className="flex flex-wrap gap-2 pt-2">
            <button type="button" onClick={() => void buildDataset()}
              className="h-9 px-4 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-xs font-semibold">
              {tr('Build dataset from approved takes','ساخت دیتاست از برداشت‌های تأییدشده')}
            </button>
            <button type="button" className="h-9 px-3 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold"
              onClick={async () => { const path = await pickFolder(); if (path) { onBridgeReceipt(await rvcBackendBridge.importRecordings([path], project, '', 'copy')); void refreshVoiceProjects(); } }}>
              {tr('Import samples from elsewhere…','واردکردن سمپل از جای دیگر…')}
            </button>
            <button type="button" className="h-9 px-3 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold"
              onClick={async () => { const path = await pickFolder(); if (path) { onBridgeReceipt(await rvcBackendBridge.changeRecordingsRoot(path, false)); void refreshVoiceProjects(); } }}>
              {tr('Change samples folder…','تغییر پوشه‌ی سمپل‌ها…')}
            </button>
            <button type="button" className="h-9 px-3 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold"
              onClick={() => void refreshVoiceProjects()}>
              {tr('Refresh status','تازه‌سازی وضعیت')}
            </button>
          </div>
        </div>
      </div>

      <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-end">
          <div className="space-y-1.5">
            <label
              htmlFor="exp-name"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
            >
              {tr('Experiment Name (logs/<name>)', 'نام پروژه آزمایش (logs/<name>)')}
            </label>
            <input
              id="exp-name"
              dir="ltr"
              type="text"
              value={expName}
              onChange={(e) => setExpName(e.target.value)}
              placeholder="speaker-model-v2"
              className="w-full h-9 px-3 font-mono text-xs rounded-md bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429] text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-500 dark:focus:border-zinc-400"
            />
          </div>

          <SelectField
            id="exp-sr"
            label={tr('Target Sample Rate', 'نرخ نمونه‌برداری هدف')}
            value={sampleRate}
            options={SAMPLE_RATES.map((r) => ({
              value: r.value,
              label: locale === 'fa' ? SAMPLE_RATES_FA[r.value] ?? r.label : r.label,
            }))}
            onChange={(v) => setSampleRate(v as RvcSampleRate)}
          />

          <SelectField
            id="exp-version"
            label={tr('Model Architecture', 'معماری مدل')}
            value={version}
            options={RVC_VERSIONS.map((ver) => ({
              value: ver.value,
              label: locale === 'fa' ? RVC_VERSIONS_FA[ver.value] ?? ver.label : ver.label,
            }))}
            onChange={(v) => setVersion(v as RvcVersion)}
          />

          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
              {tr('Pitch Guidance (if_f0)', 'هدایت گام صدا (if_f0)')}
            </span>
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-md bg-zinc-100 dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429]">
              <button
                type="button"
                onClick={() => setIfF0(true)}
                className={`h-7 rounded text-xs font-medium transition-colors ${
                  ifF0
                    ? 'bg-white dark:bg-[#1E1E24] text-zinc-900 dark:text-zinc-100'
                    : 'text-zinc-600 dark:text-zinc-400'
                }`}
              >
                {tr('True (Pitch)', 'فعال (با گام)')}
              </button>
              <button
                type="button"
                onClick={() => setIfF0(false)}
                className={`h-7 rounded text-xs font-medium transition-colors ${
                  !ifF0
                    ? 'bg-white dark:bg-[#1E1E24] text-zinc-900 dark:text-zinc-100'
                    : 'text-zinc-600 dark:text-zinc-400'
                }`}
              >
                {tr('False (No F0)', 'غیرفعال (بدون گام)')}
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5">
        <div className="flex flex-wrap items-end gap-4">
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
              {tr('Training mode', 'حالت آموزش')}
            </span>
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-md bg-zinc-100 dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429]">
              <button
                type="button"
                onClick={() => setTrainingMode('single')}
                className={`h-7 px-3 rounded text-xs font-medium transition-colors ${trainingMode === 'single' ? 'bg-white dark:bg-[#1E1E24] text-zinc-900 dark:text-zinc-100' : 'text-zinc-600 dark:text-zinc-400'}`}
              >
                {tr('Single speaker', 'تک‌گوینده')}
              </button>
              <button
                type="button"
                onClick={() => setTrainingMode('multi')}
                className={`h-7 px-3 rounded text-xs font-medium transition-colors ${trainingMode === 'multi' ? 'bg-white dark:bg-[#1E1E24] text-zinc-900 dark:text-zinc-100' : 'text-zinc-600 dark:text-zinc-400'}`}
              >
                {tr('Multi-speaker', 'چندگوینده')}
              </button>
            </div>
          </div>
          <p className="flex-1 min-w-64 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
            {trainingMode === 'multi'
              ? tr(
                  'Multi-speaker: the dataset folder holds one subfolder per speaker named Name_ID_Repeat (ID 0–109, e.g. Sara_0_2, Reza_5_1). Repeat duplicates that speaker in training; a separate retrieval index is built per speaker.',
                  'چندگوینده: پوشه‌ی دیتاست برای هر گوینده یک زیرپوشه به شکل Name_ID_Repeat دارد (شناسه ۰ تا ۱۰۹، مثل Sara_0_2 و Reza_5_1). عدد Repeat آن گوینده را در آموزش تکرار می‌کند و برای هر گوینده ایندکس بازیابی جدا ساخته می‌شود.'
                )
              : tr(
                  'One-click runs preprocessing, feature extraction, training and index building as one chain with stage/epoch progress above; Stop cancels the whole chain. Set the dataset folder and training options in the steps below first.',
                  'آموزش یک‌کلیکه پیش‌پردازش، استخراج ویژگی، آموزش و ساخت ایندکس را زنجیره‌ای با پیشرفت مرحله/ایپاک در بالا اجرا می‌کند؛ توقف کل زنجیره را لغو می‌کند. اول پوشه‌ی دیتاست و گزینه‌های آموزش را در گام‌های زیر تنظیم کنید.'
                )}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={datasetBlocked}
              onClick={() => void handleOneClick()}
              className="h-10 px-4 inline-flex items-center gap-2 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] disabled:cursor-not-allowed disabled:opacity-50 text-white text-xs font-semibold"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{tr('One-click training', 'آموزش یک‌کلیکه')}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleStopTraining()}
              className="h-10 px-4 inline-flex items-center gap-2 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold"
            >
              <Square className="w-3.5 h-3.5" />
              <span>{tr('Stop', 'توقف')}</span>
            </button>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {stageTabs.map((tab) => {
          const Icon = tab.icon;
          const active = stage === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStage(tab.id)}
              className={`h-9 px-4 inline-flex items-center gap-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 font-semibold'
                  : 'bg-white dark:bg-[#111114] border border-zinc-200 dark:border-[#242429] text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5">
        <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 mb-2">
          {tr('Job Status & Log', 'وضعیت و گزارش کار')}
        </h2>
        <TaskStatus task={task} />
        {task?.state === 'failed' && task.errorKind === 'cuda_oom' && task.suggestedBatchSize ? (
          <button
            type="button"
            onClick={() => {
              const suggested = task.suggestedBatchSize ?? 1;
              setMemoryMode('manual');
              setBatchSize(suggested);
              setCacheDataInGpu(false);
              setHalfPrecision(true);
              void handleStartTraining(undefined, {
                batchSize: suggested, cacheDataInGpu: false, halfPrecision: true,
              });
            }}
            className="mt-3 h-9 px-4 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-xs font-semibold"
          >
            {tr(
              `Retry automatically with batch size ${task.suggestedBatchSize}`,
              `تلاش دوباره‌ی خودکار با اندازه‌ی دسته‌ی ${task.suggestedBatchSize}`,
            )}
          </button>
        ) : null}
      </div>

      {stage === 'dataset' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          <div className="xl:col-span-7 studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-5">
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
              {tr('Step 1 — Audio Slicing & Resampling', 'گام اول — برش قطعات صوتی و نمونه‌برداری')}
            </h2>

            <PathInputField
              id="ds-trainset-dir"
              label={tr('Training Audio Folder Path', 'پوشه فایل‌های صوتی آموزش')}
              value={dataset.trainsetDir}
              placeholder="/path/to/clean_speaker_dataset"
              hint={trainingMode === 'multi'
                ? tr(
                    'Root folder with one Name_ID_Repeat subfolder per speaker (ID 0–109).',
                    'پوشه‌ی اصلی با یک زیرپوشه‌ی Name_ID_Repeat برای هر گوینده (شناسه ۰ تا ۱۰۹).'
                  )
                : tr(
                    'Folder containing clean, dry mono/stereo recordings of the target voice (10–30 min recommended).',
                    'پوشه حاوی ضبط‌های خشک و بدون اکو از صدای گوینده هدف (۱۰ تا ۳۰ دقیقه صوت تمیز پیشنهاد می‌شود).'
                  )}
              onChange={(v) => setDataset((d) => ({...d, trainsetDir: v}))}
              onBrowseRequest={async () => {
                const path = await pickFolder();
                if (path) setDataset((d) => ({...d, trainsetDir: path}));
              }}
            />

            {dataset.trainsetDir.trim() ? (
              <div
                aria-live="polite"
                className={`rounded-md border px-3 py-2 text-[11px] leading-relaxed ${
                  datasetInspection?.ready
                    ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300'
                    : 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300'
                }`}
              >
                {datasetInspecting
                  ? tr('Checking this dataset folder…', 'در حال بررسی این پوشه‌ی دیتاست…')
                  : datasetInspection?.ready
                    ? tr(
                        `Found ${datasetInspection.fileCount} usable audio file(s) · ${datasetInspection.unknownDurationCount ? 'at least ' : ''}${fmtDuration(datasetInspection.totalSeconds)} measured${datasetInspection.unknownDurationCount ? ` (${datasetInspection.unknownDurationCount} duration(s) could not be measured)` : ''}.`,
                        `${datasetInspection.fileCount} فایل صوتی قابل استفاده پیدا شد · ${datasetInspection.unknownDurationCount ? 'دست‌کم ' : ''}${fmtDuration(datasetInspection.totalSeconds)} اندازه‌گیری‌شده${datasetInspection.unknownDurationCount ? ` (مدت ${datasetInspection.unknownDurationCount} فایل قابل اندازه‌گیری نبود)` : ''}.`
                      )
                    : datasetInspection
                      ? (locale === 'fa' ? datasetInspection.messageFa : datasetInspection.messageEn)
                      : datasetInspectionError}
              </div>
            ) : null}

            <SliderParameter
              id="ds-cpu-proc"
              label={tr('CPU Preprocessing Threads (np)', 'تعداد پردازش‌های موازی CPU (np)')}
              value={dataset.cpuProcesses}
              min={1}
              max={32}
              step={1}
              defaultValue={8}
              hint={tr(
                'Parallel worker processes used by preprocess_trainset.py for slicing and resampling.',
                'تعداد رشته‌های پردازشی موازی برای برش و تغییر نرخ نمونه‌برداری در اسکریپت پیش‌پردازش.'
              )}
              onChange={(v) => setDataset((d) => ({...d, cpuProcesses: v}))}
            />

            <SliderParameter
              id="ds-slice-len"
              label={tr('Target Slice Window', 'پنجره زمانی برش صوت')}
              value={dataset.maxSliceSeconds}
              min={1.5}
              max={6.0}
              step={0.1}
              defaultValue={3.7}
              formatValue={(v) => `${v.toFixed(1)} s`}
              hint={tr(
                'Standard RVC slicing targets ~3.7s chunks aligned on silence boundaries.',
                'برش استاندارد RVC قطعات حدود ۳.۷ ثانیه‌ای را در مرز سکوت جدا می‌کند.'
              )}
              onChange={(v) => setDataset((d) => ({...d, maxSliceSeconds: v}))}
            />

          </div>

          <div className="xl:col-span-5 studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-4">
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
              {tr('Preprocessing Output Targets', 'مسیرهای خروجی پیش‌پردازش')}
            </h2>
            <div className="space-y-2 text-xs">
              <div className="flex justify-between gap-4 py-1.5 border-b border-zinc-100 dark:border-[#1E1E24]">
                <span className="text-zinc-500 dark:text-zinc-400">
                  {tr('Ground Truth Wavs', 'فایل‌های مرجع (GT)')}
                </span>
                <code dir="ltr" className="font-mono text-zinc-800 dark:text-zinc-200">
                  logs/{expName || 'unnamed'}/0_gt_wavs/
                </code>
              </div>
              <div className="flex justify-between gap-4 py-1.5 border-b border-zinc-100 dark:border-[#1E1E24]">
                <span className="text-zinc-500 dark:text-zinc-400">
                  {tr('16k HuBERT Input Wavs', 'ورودی ۱۶ کیلوهرتز HuBERT')}
                </span>
                <code dir="ltr" className="font-mono text-zinc-800 dark:text-zinc-200">
                  logs/{expName || 'unnamed'}/1_16k_wavs/
                </code>
              </div>
              <div className="flex justify-between gap-4 py-1.5">
                <span className="text-zinc-500 dark:text-zinc-400">
                  {tr('Target Sample Rate', 'نرخ نمونه‌برداری هدف')}
                </span>
                <span dir="ltr" className="font-mono text-zinc-800 dark:text-zinc-200">{sampleRate}</span>
              </div>
            </div>

            <button
              type="button"
              disabled={datasetBlocked}
              onClick={handleProcessData}
              className="w-full h-10 px-4 inline-flex items-center justify-center gap-2 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] disabled:cursor-not-allowed disabled:opacity-50 text-white text-xs font-semibold transition-colors"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{tr('Process Dataset', 'پردازش دیتاست')}</span>
            </button>

            <Phase1ReadinessNote
              message={tr(
                'Dataset slicing and resampling run in the background; progress appears above.',
                'برش و نمونه‌برداری دیتاست در پس‌زمینه اجرا می‌شود؛ پیشرفت کار بالا نمایش داده می‌شود.'
              )}
            />
          </div>
        </div>
      )}

      {stage === 'features' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          <div className="xl:col-span-7 studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-5">
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
              {tr('Step 2 — F0 Pitch & HuBERT Feature Extraction', 'گام دوم — استخراج گام F0 و ویژگی‌های HuBERT')}
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="fe-gpus"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  {tr('GPU Indices (e.g. 0 or 0-1)', 'شماره کارت‌های گرافیک (مثلاً 0 یا 0-1)')}
                </label>
                <input
                  id="fe-gpus"
                  dir="ltr"
                  type="text"
                  value={features.gpuIndices}
                  onChange={(e) => setFeatures((f) => ({...f, gpuIndices: e.target.value}))}
                  placeholder="0"
                  className="w-full h-9 px-3 font-mono text-xs rounded-md bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429] text-zinc-900 dark:text-zinc-100"
                />
              </div>

            </div>

            <Phase1ReadinessNote
              message={tr(
                'Pitch extraction: AstraF0 (automatic; CUDA when available, CPU otherwise). Re-running this step regenerates stale pre-AstraF0 pitch and skips current slices, so old experiments are repaired here before training.',
                'استخراج گام با AstraF0 به‌صورت خودکار انجام می‌شود (CUDA در صورت موجود بودن، وگرنه CPU). اجرای دوباره‌ی این گام، گام کهنه‌ی پیش از AstraF0 را بازسازی و برش‌های به‌روز را رد می‌کند؛ پس اکسپریمنت‌های قدیمی پیش از آموزش همین‌جا اصلاح می‌شوند.'
              )}
            />
          </div>

          <div className="xl:col-span-5 studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-4">
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
              {tr('Feature Output Directories', 'مسیرهای ذخیره ویژگی‌ها')}
            </h2>

            <div className="space-y-2 text-xs">
              <div className="flex justify-between gap-4 py-1.5 border-b border-zinc-100 dark:border-[#1E1E24]">
                <span className="text-zinc-500 dark:text-zinc-400">
                  {tr('Pitch Contours (2a / 2b)', 'منحنی‌های گام (2a / 2b)')}
                </span>
                <code dir="ltr" className="font-mono text-zinc-800 dark:text-zinc-200">
                  {ifF0 ? `logs/${expName}/2a_f0/` : tr('Skipped (if_f0 = False)', 'رد شده (if_f0 غیرفعال)')}
                </code>
              </div>
              <div className="flex justify-between gap-4 py-1.5 border-b border-zinc-100 dark:border-[#1E1E24]">
                <span className="text-zinc-500 dark:text-zinc-400">
                  {tr('HuBERT Embeddings', 'بردارهای HuBERT')}
                </span>
                <code dir="ltr" className="font-mono text-zinc-800 dark:text-zinc-200">{featureDir}/</code>
              </div>
              <div className="flex justify-between gap-4 py-1.5">
                <span className="text-zinc-500 dark:text-zinc-400">
                  {tr('Embedding Dimension', 'ابعاد بردار ویژگی')}
                </span>
                <span className="font-mono text-zinc-800 dark:text-zinc-200">
                  {version === 'v2' ? tr('768-dim (v2)', '۷۶۸ بعدی (v2)') : tr('256-dim (v1)', '۲۵۶ بعدی (v1)')}
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={handleExtractFeatures}
              className="w-full h-10 px-4 inline-flex items-center justify-center gap-2 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-xs font-semibold transition-colors"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{tr('Extract Features & Pitch', 'استخراج ویژگی‌ها و گام')}</span>
            </button>

            <Phase1ReadinessNote
              message={tr(
                'Requires the hubert_base weights and, for F0 training, astraf0.pt from System & Dependencies.',
                'نیازمند وزن‌های hubert_base و برای آموزش دارای F0، فایل astraf0.pt از بخش سیستم و وابستگی‌ها است.'
              )}
            />
          </div>
        </div>
      )}

      {stage === 'train' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          <div className="xl:col-span-6 studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-5">
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
              {tr('Step 3 — Training Hyperparameters', 'گام سوم — ابرپارامترهای آموزش مدل')}
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <SliderParameter
                id="tr-total-epoch"
                label={tr('Total Training Epochs', 'تعداد کل ایپاک‌های آموزش')}
                value={totalEpoch}
                min={10}
                max={1000}
                step={5}
                defaultValue={200}
                onChange={setTotalEpoch}
              />

              <SliderParameter
                id="tr-save-freq"
                label={tr('Save Frequency (Epochs)', 'فاصله ذخیره چک‌پوینت (ایپاک)')}
                value={saveEveryEpoch}
                min={1}
                max={100}
                step={1}
                defaultValue={25}
                onChange={setSaveEveryEpoch}
              />
            </div>

            <div className="rounded-md border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 p-3 space-y-1">
              <p className="text-xs font-semibold text-emerald-800 dark:text-emerald-200">
                {tr('GPU memory: detected automatically', 'حافظه‌ی گرافیک: شناسایی خودکار')}
              </p>
              <p className="text-[11px] leading-relaxed text-emerald-700 dark:text-emerald-300">
                {memoryPlan
                  ? (locale === 'fa' ? memoryPlan.messageFa : memoryPlan.messageEn)
                  : tr('Measuring your graphics card…', 'در حال اندازه‌گیری کارت گرافیک شما…')}
              </p>
              {memoryPlan ? (
                <p dir="ltr" className="font-mono text-[11px] text-emerald-800 dark:text-emerald-200">
                  batch={memoryMode === 'auto' ? memoryPlan.batchSize : batchSize}
                  {' · '}cache={String(memoryMode === 'auto' ? memoryPlan.cacheDataInGpu : cacheDataInGpu)}
                  {' · '}half={String(memoryMode === 'auto' ? memoryPlan.halfPrecision : halfPrecision)}
                </p>
              ) : null}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="tr-speaker-id"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  {tr('Speaker ID', 'شناسه گوینده')}
                </label>
                <input
                  id="tr-speaker-id"
                  dir="ltr"
                  type="number"
                  min={0}
                  max={4}
                  value={speakerId}
                  onChange={(e) => setSpeakerId(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full h-9 px-3 font-mono text-xs rounded-md bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429] text-zinc-900 dark:text-zinc-100 tabular-nums"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="tr-gpus"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  {tr('GPU Indices', 'شماره GPUها')}
                </label>
                <input
                  id="tr-gpus"
                  dir="ltr"
                  type="text"
                  value={gpus}
                  onChange={(e) => setGpus(e.target.value)}
                  className="w-full h-9 px-3 font-mono text-xs rounded-md bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429] text-zinc-900 dark:text-zinc-100"
                />
              </div>
            </div>

            <div className="pt-2 border-t border-zinc-100 dark:border-[#1E1E24] space-y-4">
              <SelectField
                id="tr-base-mode"
                label={tr('Training base', 'پایه‌ی آموزش')}
                value={baseMode}
                options={[
                  {value: 'downloaded', label: tr('Downloaded voice model → train with my voice (clone)', 'مدل دانلودشده ← آموزش با صدای من (کلون)')},
                  {value: 'pretrained', label: tr('Official pretrained weights', 'وزن‌های پایه‌ی رسمی')},
                  {value: 'scratch', label: tr('From scratch', 'از صفر')},
                ]}
                hint={tr(
                  'Clone path: pick a downloaded model, train it on your recorded voice, and your voice replaces it.',
                  'مسیر کلون: مدل دانلودشده را انتخاب کنید، با صدای ضبط‌شده‌ی خودتان آموزشش دهید تا صدای شما جایگزینش شود.'
                )}
                onChange={(v) => setBaseMode(v as 'downloaded' | 'pretrained' | 'scratch')}
              />
              {baseMode === 'downloaded' && (
                <div className="space-y-2">
                  <div className="flex items-end gap-2">
                    <div className="flex-1">
                      <SelectField
                        id="tr-base-model"
                        label={tr('Downloaded base model', 'مدل پایه‌ی دانلودشده')}
                        value={baseModelPath}
                        options={[
                          {value: '', label: tr('Select a downloaded model…', 'یک مدل دانلودشده انتخاب کنید…')},
                          ...models.map((model) => ({
                            value: model.filePath,
                            label: `${model.name} · ${model.version} · ${model.sampleRate} · ${model.ifF0 === null ? 'F0 ?' : model.ifF0 ? 'F0' : 'no F0'}`,
                          })),
                        ]}
                        onChange={selectBaseModel}
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleScanInventory(true)}
                      className="h-9 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-medium"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      {tr('Refresh', 'تازه‌سازی')}
                    </button>
                  </div>
                  {models.length === 0 && (
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      {tr(
                        'No downloaded models found. Download one in Model Workshop first.',
                        'مدل دانلودشده‌ای پیدا نشد؛ اول در کارگاه مدل یکی دانلود کنید.'
                      )}
                    </p>
                  )}
                  {selectedBaseModel && !selectedBaseModel.metadataKnown && (
                    <p className="text-[11px] text-amber-600 dark:text-amber-400">
                      {tr(
                        'Model metadata is unknown (PyTorch not installed); version/rate/F0 cannot be auto-applied and will be checked before training.',
                        'متادیتای مدل نامعلوم است (PyTorch نصب نیست)؛ نسخه/نرخ/F0 خودکار تنظیم نمی‌شود و پیش از آموزش بررسی خواهد شد.'
                      )}
                    </p>
                  )}
                  {baseMismatch && (
                    <p className="text-[11px] text-amber-600 dark:text-amber-400">
                      {tr(
                        'Current version/rate/F0 settings differ from the selected model. Your model selection is kept; training will refuse to start until they match.',
                        'تنظیمات فعلی نسخه/نرخ/F0 با مدل انتخابی فرق دارد. انتخاب مدل شما حفظ شده؛ آموزش تا هماهنگ شدنشان شروع نمی‌شود.'
                      )}
                    </p>
                  )}
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    {tr(
                      'Downloaded models carry no discriminator, so the matching official pretrained D is paired automatically below.',
                      'مدل‌های دانلودشده Discriminator ندارند؛ برای همین D رسمی متناظر در پایین خودکار جفت می‌شود.'
                    )}
                  </p>
                  {officialD && !officialD.present && (
                    <p className="text-[11px] text-red-500">
                      {tr(
                        `Official discriminator ${officialD.fileName} is missing. ${version === 'v2' && ifF0 ? 'Download pretrained-v2-f0 from System & Dependencies.' : 'Place it by hand in the pretrained folder; this variant has no in-app downloader.'}`,
                        `Discriminator رسمی ${officialD.fileName} موجود نیست. ${version === 'v2' && ifF0 ? 'از بخش سیستم و وابستگی‌ها pretrained-v2-f0 را دانلود کنید.' : 'آن را دستی در پوشه‌ی pretrained بگذارید؛ این واریانت دانلودکننده‌ی داخل برنامه ندارد.'}`
                      )}
                    </p>
                  )}
                </div>
              )}
              {baseMode === 'pretrained' && (
              <PathInputField
                id="tr-pre-g"
                label={tr('Pretrained Generator Path (G)', 'مسیر مدل پایه Generator (G)')}
                value={pretrainedGPath}
                placeholder="assets/pretrained_v2/f0G40k.pth"
                onChange={setPretrainedGPath}
                onBrowseRequest={async () => {
                  const path = await pickFile(['pth']);
                  if (path) setPretrainedGPath(path);
                }}
              />
              )}
              {baseMode !== 'scratch' && (
              <PathInputField
                id="tr-pre-d"
                label={tr('Pretrained Discriminator Path (D)', 'مسیر مدل پایه Discriminator (D)')}
                value={pretrainedDPath}
                placeholder="assets/pretrained_v2/f0D40k.pth"
                onChange={setPretrainedDPath}
                onBrowseRequest={async () => {
                  const path = await pickFile(['pth']);
                  if (path) setPretrainedDPath(path);
                }}
              />
              )}
            </div>

            <details className="rounded-md border border-zinc-200 dark:border-[#242429] p-3">
              <summary className="cursor-pointer text-xs font-semibold">
                {tr('Advanced: manual GPU memory settings', 'پیشرفته: تنظیمات دستی حافظه‌ی گرافیک')}
              </summary>
              <div className="pt-3 space-y-4">
                <ToggleParameter
                  id="tr-memory-manual"
                  label={tr('Set memory values manually', 'تنظیم دستی مقادیر حافظه')}
                  description={tr(
                    'Off is recommended: batch size, GPU cache and half precision are detected from real free VRAM.',
                    'خاموش توصیه می‌شود: اندازه‌ی دسته، ذخیره در حافظه‌ی گرافیک و دقت نیمه از VRAM آزاد واقعی شناسایی می‌شوند.'
                  )}
                  checked={memoryMode === 'manual'}
                  onChange={(checked) => setMemoryMode(checked ? 'manual' : 'auto')}
                />
                {memoryMode === 'manual' ? (
                  <>
                    <SliderParameter
                      id="tr-batch-size"
                      label={tr('Batch Size per GPU', 'اندازه دسته (Batch) به ازای GPU')}
                      value={batchSize}
                      min={1}
                      max={64}
                      step={1}
                      defaultValue={memoryPlan?.batchSize ?? 8}
                      onChange={setBatchSize}
                    />
                    <ToggleParameter
                      id="tr-cache-gpu"
                      label={tr('Cache Training Set in GPU VRAM', 'ذخیره دیتاست در حافظه گرافیک (VRAM)')}
                      description={tr(
                        'Speeds up small datasets by preloading wavs to VRAM; can cause out-of-memory on smaller cards.',
                        'با بارگذاری پیش‌دستانه در VRAM دیتاست‌های کوتاه را سریع‌تر می‌کند؛ روی کارت‌های کوچک‌تر می‌تواند حافظه را پر کند.'
                      )}
                      checked={cacheDataInGpu}
                      onChange={setCacheDataInGpu}
                    />
                    <ToggleParameter
                      id="tr-half-precision"
                      label={tr('Half precision (FP16)', 'دقت نیمه (FP16)')}
                      description={tr(
                        'Uses less VRAM on CUDA cards; keep on unless training becomes unstable.',
                        'روی کارت‌های CUDA حافظه‌ی کمتری مصرف می‌کند؛ مگر هنگام ناپایداری آموزش روشن بماند.'
                      )}
                      checked={halfPrecision}
                      onChange={setHalfPrecision}
                    />
                  </>
                ) : null}
              </div>
            </details>

            <div className="pt-2 border-t border-zinc-100 dark:border-[#1E1E24] divide-y divide-zinc-100 dark:divide-[#1E1E24]">
              <ToggleParameter
                id="tr-save-latest"
                label={tr('Save Only Latest Checkpoint (G/D)', 'ذخیره تنها آخرین چک‌پوینت (G/D)')}
                description={tr(
                  'Overwrite previous G_xxxx.pth and D_xxxx.pth files to conserve disk space.',
                  'بازنویسی فایل‌های قبلی G_xxxx.pth و D_xxxx.pth برای صرفه‌جویی در فضای دیسک.'
                )}
                checked={saveOnlyLatest}
                onChange={setSaveOnlyLatest}
              />
              <ToggleParameter
                id="tr-save-weights"
                label={tr(
                  'Export Small Final Weights at Every Save',
                  'خروجی وزن سبک نهایی در هر ذخیره'
                )}
                description={tr(
                  'Write lightweight inference .pth files to assets/weights/ at each checkpoint interval.',
                  'تولید فایل‌های سبک .pth برای تبدیل صدا در پوشه assets/weights/ در هر دوره ذخیره.'
                )}
                checked={saveEveryWeights}
                onChange={setSaveEveryWeights}
              />
              <ToggleParameter
                id="tr-build-index"
                label={tr('Build retrieval index right after training', 'ساخت ایندکس بازیابی بلافاصله بعد از آموزش')}
                description={tr(
                  'Builds a fresh index from your own extracted voice features; the downloaded model index is never reused for your clone.',
                  'ایندکس تازه از ویژگی‌های صدای خودتان ساخته می‌شود؛ ایندکس مدل دانلودشده هرگز برای کلون شما استفاده نمی‌شود.'
                )}
                checked={buildIndexAfterTraining}
                onChange={setBuildIndexAfterTraining}
              />
            </div>
          </div>

          <div className="xl:col-span-6 space-y-5">
            <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-4">
              {(resumePrompt || existingCheckpoints.length > 0) && (
                <div className="rounded-md border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 p-3 space-y-2">
                  <p className="text-xs font-semibold text-amber-800 dark:text-amber-200">
                    {tr(
                      'This experiment already has training checkpoints.',
                      'این آزمایش از قبل چک‌پوینت آموزشی دارد.'
                    )}
                  </p>
                  <p className="text-[11px] text-amber-700 dark:text-amber-300">
                    {tr(
                      'Resuming continues the previous training and ignores the newly selected base model. Starting fresh archives the old checkpoints (nothing is deleted) and trains from the selected base.',
                      'ادامه دادن، آموزش قبلی را ادامه می‌دهد و مدل پایه‌ی تازه انتخاب‌شده نادیده گرفته می‌شود. شروع تازه چک‌پوینت‌های قبلی را بایگانی می‌کند (چیزی حذف نمی‌شود) و از پایه‌ی انتخابی آموزش می‌دهد.'
                    )}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => { setResumeMode('resume'); setResumePrompt(false); void handleStartTraining('resume'); }}
                      className="h-8 px-3 rounded-md border border-amber-400 text-xs font-semibold">
                      {tr('Resume previous training', 'ادامه‌ی آموزش قبلی')}
                    </button>
                    <button type="button" onClick={() => { setResumeMode('fresh'); setResumePrompt(false); void handleStartTraining('fresh'); }}
                      className="h-8 px-3 rounded-md bg-amber-600 text-white text-xs font-semibold">
                      {tr('Archive & start fresh from selected base', 'بایگانی و شروع تازه از پایه‌ی انتخابی')}
                    </button>
                  </div>
                </div>
              )}
              <div className="flex items-center gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => void handleStartTraining()}
                  className="flex-1 h-10 px-4 inline-flex items-center justify-center gap-2 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-xs font-semibold transition-colors whitespace-nowrap"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>{tr('Train Model', 'شروع آموزش مدل')}</span>
                </button>
                <button
                  type="button"
                  onClick={handleStopTraining}
                  className="h-10 px-4 inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-[#1B1B21] whitespace-nowrap"
                >
                  <Square className="w-3.5 h-3.5" />
                  <span>{tr('Stop', 'توقف')}</span>
                </button>
              </div>
              <button
                type="button"
                onClick={() => void handleUseClone()}
                className="w-full h-10 px-4 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold"
              >
                {tr('Use my finished clone in Voice Conversion', 'استفاده از کلون آماده‌ام در تبدیل صدا')}
              </button>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                {tr(
                  'Finished clone weights and the fresh index are copied into your chosen model folder and selected in Voice Conversion.',
                  'وزن کلون آماده و ایندکس تازه به پوشه‌ی مدل انتخابی شما کپی و در تبدیل صدا انتخاب می‌شوند.'
                )}
              </p>
            </div>
          </div>
        </div>
      )}

      {stage === 'index' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          <div className="xl:col-span-5 studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-4">
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
              {tr('Step 4 — Train Feature Index (Faiss)', 'گام چهارم — ساخت ایندکس ویژگی (Faiss)')}
            </h2>

            <PathInputField
              id="idx-feature-dir"
              label={tr('Extracted Feature Directory', 'پوشه ویژگی‌های استخراج‌شده')}
              value={featureDir}
              placeholder="logs/<experiment>/3_feature768"
              onChange={setCustomFeatureDir}
              onBrowseRequest={async () => {
                const path = await pickFolder();
                if (path) setCustomFeatureDir(path);
              }}
            />

            <SelectField
              id="idx-algo"
              label={tr('Faiss Index Algorithm', 'الگوریتم ساخت ایندکس Faiss')}
              value={indexAlgorithm}
              options={[
                {
                  value: 'IndexIVFFlat',
                  label: tr(
                    'IndexIVFFlat (Recommended · Fast K-means IVF)',
                    'IndexIVFFlat (پیشنهادی · جستجوی سریع خوشه‌ای)'
                  ),
                },
                {
                  value: 'IndexFlatL2',
                  label: tr(
                    'IndexFlatL2 (Exact Exhaustive Search)',
                    'IndexFlatL2 (جستجوی دقیق کامل)'
                  ),
                },
              ]}
              hint={tr(
                'Builds added_IVF<clusters>_Flat_nprobe_1_<exp>_v2.index inside the experiment folder.',
                'فایل added_IVF..._v2.index را درون پوشه پروژه آموزش می‌سازد.'
              )}
              onChange={(v) =>
                setIndexAlgorithm(v as 'IndexIVFFlat' | 'IndexFlatL2')
              }
            />

            <button
              type="button"
              onClick={handleBuildIndex}
              className="w-full h-10 px-4 inline-flex items-center justify-center gap-2 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-xs font-semibold transition-colors"
            >
              <FolderTree className="w-3.5 h-3.5" />
              <span>{tr('Train Feature Index', 'ساخت ایندکس ویژگی')}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleUseClone()}
              className="w-full h-10 px-4 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold"
            >
              {tr('Clone ready — convert with my voice', 'کلون آماده است — با صدای من تبدیل کن')}
            </button>

            <Phase1ReadinessNote
              message={tr(
                'Index clustering requires faiss-cpu from System & Dependencies.',
                'خوشه‌بندی ایندکس نیازمند پکیج faiss-cpu از بخش سیستم و وابستگی‌ها است.'
              )}
            />
          </div>

          <div className="xl:col-span-7 studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-zinc-100 dark:border-[#1E1E24] flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {tr('Discovered .index Files', 'فایل‌های .index یافت‌شده')}
              </h2>
              <button
                type="button"
                onClick={() => void handleScanIndices()}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#DC4433] hover:underline"
              >
                <RefreshCw className="w-3 h-3" />
                <span>{tr('Scan Indices', 'اسکن ایندکس‌ها')}</span>
              </button>
            </div>

            {indices.length ? (
              <div className="divide-y divide-zinc-100 dark:divide-[#1E1E24]">
                {indices.map((index) => (
                  <div key={index.id} className="px-5 py-3 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <p className="text-xs font-medium truncate">{index.fileName}</p>
                      <p dir="ltr" className="mt-1 font-mono text-[11px] text-zinc-500 truncate">
                        {index.filePath}
                      </p>
                    </div>
                    <span className="font-mono text-[11px] text-zinc-500 whitespace-nowrap">
                      {index.version} · {index.vectorCount} · {index.sizeLabel}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-8 text-center space-y-2">
                <FolderTree className="w-6 h-6 mx-auto text-zinc-400 dark:text-zinc-500" />
                <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  {tr('No feature indices found', 'هیچ فایل ایندکسی پیدا نشد')}
                </p>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400 max-w-md mx-auto">
                  {tr(
                    'Scan logs/ and assets/indices/, or build an index after feature extraction.',
                    'پوشه‌های logs/ و assets/indices/ را اسکن کنید یا پس از استخراج ویژگی یک ایندکس بسازید.'
                  )}
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
