export type WorkspaceSectionId =
  | 'start'
  | 'voice-conversion'
  | 'realtime'
  | 'audio-separation'
  | 'final-mix'
  | 'training-pipeline'
  | 'recording-studio'
  | 'model-workshop'
  | 'system-dependencies'
  | 'global-settings';

export type RvcFeatureTag =
  | 'Essential Runtime'
  | 'Voice Conversion'
  | 'Batch Voice Conversion'
  | 'Real-Time Voice Conversion'
  | 'Audio Separation (UVR5)'
  | 'Dataset Preparation'
  | 'Feature & Pitch Extraction'
  | 'Model Training'
  | 'Index Creation'
  | 'Model Export & Conversion';

// Pitch extraction is AstraF0 only upstream; there is no method type.
export type RvcVersion = 'v1' | 'v2';
export type RvcSampleRate = '32k' | '40k' | '48k';
export type AudioOutputFormat = 'wav' | 'flac' | 'mp3' | 'm4a';

export interface VoiceConversionParams {
  modelPath: string;
  speakerId: number;
  inputAudioPath: string;
  outputDir: string;
  indexPath: string;
  autoMatchIndex: boolean;
  f0UpKey: number;
  indexRate: number;
  resampleSr: number;
  rmsMixRate: number;
  protect: number;
  outputFormat: AudioOutputFormat;
}

export interface BatchQueueItem {
  id: string;
  fileName: string;
  sourcePath: string;
  outputPath: string;
  durationLabel: string;
  sampleRateLabel: string;
  state: 'awaiting_backend' | 'queued';
}

export interface BatchConversionParams {
  modelPath: string;
  speakerId: number;
  inputDir: string;
  outputDir: string;
  recursive: boolean;
  indexPath: string;
  f0UpKey: number;
  indexRate: number;
  resampleSr: number;
  rmsMixRate: number;
  protect: number;
  outputFormat: AudioOutputFormat;
}

export interface RealtimeParams {
  modelPath: string;
  indexPath: string;
  speakerId: number;
  hostApi: string;
  inputDevice: string;
  outputDevice: string;
  exclusiveMode: boolean;
  sampleRate: 40000 | 48000;
  thresholdDb: number;
  pitch: number;
  formantShift: number;
  indexRate: number;
  rmsMixRate: number;
  blockTime: number;
  crossfadeLength: number;
  extraTime: number;
  cpuThreads: number;
  inputNoiseReduce: boolean;
  outputNoiseReduce: boolean;
  recordOutput: boolean;
}

export interface RealtimeDeviceInfo {
  name: string;
  index: number;
  defaultSamplerate: number;
  maxChannels: number;
}

export interface RealtimeDeviceList {
  hostApis: string[];
  selectedHostApi: string;
  inputDevices: RealtimeDeviceInfo[];
  outputDevices: RealtimeDeviceInfo[];
  defaultInput: string;
  defaultOutput: string;
}

export interface RealtimeSessionStatus {
  running: boolean;
  state: string;
  inferenceMs: number | null;
  blocks: number;
  updatedAt: number | null;
  error: string | null;
  samplerate: number | null;
  blockMs: number | null;
  extraMs: number | null;
  crossfadeMs: number | null;
  estimatedLatencyMs: number | null;
  recordPath: string;
  speakerId: number | null;
  liveParams: Record<string, unknown> | null;
}

export interface Uvr5Params {
  inputDir: string;
  inputFiles: string[];
  modelName: string;
  vocalsOutputDir: string;
  instrumentalOutputDir: string;
  outputFormat: AudioOutputFormat;
}

export type MixOutputFormat = 'wav' | 'mp3' | 'flac';

export interface FinalMixParams {
  vocalPath: string;
  instrumentalPath: string;
  outputDir: string;
  outputName: string;
  vocalGainDb: number;
  instrumentalGainDb: number;
  outputFormat: MixOutputFormat;
  preventClipping: boolean;
}

export interface Uvr5ModelStatus {
  ready: boolean;
  missingFiles: string[];
  downloadBytes: number;
}

export type TrainingMode = 'single' | 'multi';

export interface DatasetInspection {
  trainsetDir: string;
  trainingMode: TrainingMode;
  ready: boolean;
  fileCount: number;
  totalSeconds: number;
  durationKnownCount: number;
  unknownDurationCount: number;
  nestedAudioCount: number;
  ignoredFileCount: number;
  emptyAudioCount: number;
  messageEn: string;
  messageFa: string;
}

export interface DatasetPrepParams {
  expName: string;
  sampleRate: RvcSampleRate;
  version: RvcVersion;
  ifF0: boolean;
  trainsetDir: string;
  cpuProcesses: number;
  normalizeLoudness: boolean;
  maxSliceSeconds: number;
  trainingMode: TrainingMode;
}

export interface FeatureExtractionParams {
  expName: string;
  version: RvcVersion;
  ifF0: boolean;
  gpuIndices: string;
}

export interface TrainingMemoryPlan {
  mode: 'auto' | 'manual';
  batchSize: number;
  cacheDataInGpu: boolean;
  halfPrecision: boolean;
  gpuModel?: string;
  vramTotalGiB?: number | null;
  vramFreeGiB?: number | null;
  messageEn: string;
  messageFa: string;
}

export interface TrainingParams {
  expName: string;
  sampleRate: RvcSampleRate;
  version: RvcVersion;
  ifF0: boolean;
  speakerId: number;
  totalEpoch: number;
  saveEveryEpoch: number;
  batchSize: number;
  cacheDataInGpu: boolean;
  memoryMode: 'auto' | 'manual';
  halfPrecision: boolean;
  saveOnlyLatest: boolean;
  saveEveryWeights: boolean;
  pretrainedGPath: string;
  pretrainedDPath: string;
  gpus: string;
  baseModelPath: string;
  resumeMode: '' | 'resume' | 'fresh';
  buildIndexAfterTraining: boolean;
  trainingMode: TrainingMode;
}

export interface OneClickTrainingParams {
  expName: string;
  sampleRate: RvcSampleRate;
  version: RvcVersion;
  ifF0: boolean;
  trainsetDir: string;
  cpuProcesses: number;
  normalizeLoudness: boolean;
  maxSliceSeconds: number;
  gpuIndices: string;
  speakerId: number;
  totalEpoch: number;
  saveEveryEpoch: number;
  batchSize: number;
  cacheDataInGpu: boolean;
  memoryMode: 'auto' | 'manual';
  halfPrecision: boolean;
  saveOnlyLatest: boolean;
  saveEveryWeights: boolean;
  pretrainedGPath: string;
  pretrainedDPath: string;
  gpus: string;
  baseModelPath: string;
  resumeMode: '' | 'resume' | 'fresh';
  trainingMode: TrainingMode;
  indexAlgorithm: 'IndexIVFFlat' | 'IndexFlatL2';
}

export interface IndexBuildParams {
  expName: string;
  version: RvcVersion;
  featureDir: string;
  indexAlgorithm: 'IndexIVFFlat' | 'IndexFlatL2';
  trainingMode: TrainingMode;
}

export interface ModelInventoryEntry {
  id: string;
  name: string;
  fileName: string;
  filePath: string;
  relativePath: string;
  // 'unknown' when the file is identified but PyTorch is not installed
  // to read its metadata; never guessed.
  version: RvcVersion | 'unknown';
  sampleRate: RvcSampleRate | 'unknown';
  ifF0: boolean | null;
  metadataKnown: boolean;
  associatedIndexPath: string;
  speakerInfo?: Array<{id: number; name: string}>;
  sizeLabel: string;
  modifiedLabel: string;
  note: string;
}

export interface CheckpointEntry {
  id: string;
  expName: string;
  generatorFile: string;
  discriminatorFile: string;
  epoch: number | null;
  step: number;
  sampleRate: RvcSampleRate;
  version: RvcVersion;
  ifF0: boolean | null;
  sizeLabel: string;
}

export interface PretrainedVariant {
  version: RvcVersion;
  ifF0: boolean;
  sampleRate: RvcSampleRate;
  kind: 'G' | 'D';
  fileName: string;
  present: boolean;
  filePath: string;
}

export interface ModelInventory {
  models: ModelInventoryEntry[];
  checkpoints: CheckpointEntry[];
  indices: IndexFileEntry[];
  pretrained?: {variants: PretrainedVariant[]; presentCount: number; totalCount: number};
  syncedOutputs?: string[];
}

export interface IndexFileEntry {
  id: string;
  fileName: string;
  filePath: string;
  expName: string;
  version: RvcVersion | 'unknown';
  vectorCount: string;
  sizeLabel: string;
}

export interface ModelMergeParams {
  modelAPath: string;
  modelBPath: string;
  alpha: number;
  saveName: string;
  sampleRate: RvcSampleRate;
  version: RvcVersion;
  info: string;
}

export interface ModelExtractParams {
  checkpointPath: string;
  saveName: string;
  sampleRate: RvcSampleRate;
  version: RvcVersion;
  info: string;
}

export interface ModelOnnxExportParams {
  sourceModelPath: string;
  outputOnnxPath: string;
  sampleRate: RvcSampleRate;
  opsetVersion: number;
}

export interface GlobalConfigParams {
  device: 'auto' | 'cuda:0' | 'cuda:1' | 'dml' | 'cpu';
  isHalf: boolean;
  xPad: number;
  xQuery: number;
  xCenter: number;
  xMax: number;
  weightRoot: string;
  weightUvr5Root: string;
  indexRoot: string;
  downloadRoot: string;
  recordingsRoot: string;
  assetsRoot: string;
  ffmpegBinaryPath: string;
  language: 'en_US' | 'fa_IR';
}

/* ---------- System & Dependency Center Types ---------- */

export type OperatingSystem = 'windows' | 'unprobed';
export type CpuArch = 'x86_64' | 'arm64' | 'unprobed';
export type GpuVendor = 'nvidia' | 'amd' | 'intel' | 'none' | 'unknown' | 'unprobed';
export type AcceleratorBackend = 'cuda' | 'directml' | 'cpu' | 'unprobed';

export interface SystemProfile {
  id: string;
  label: string;
  isProbed: boolean;
  os: OperatingSystem;
  osVersion: string;
  architecture: CpuArch;
  cpuModel: string;
  cpuCapabilities: string;
  ramTotal: string;
  gpuVendor: GpuVendor;
  gpuModel: string;
  vramTotal: string;
  gpuDriverVersion: string;
  acceleratorBackend: AcceleratorBackend;
  acceleratorVersion: string;
  acceleratorCompatibility: string;
  pythonVersion: string;
  pytorchVersion: string;
  torchaudioVersion: string;
  ffmpegStatus: string;
  ffprobeStatus: string;
  pretrainedWeightsStatus: string;
}

export type DependencyCategory =
  | 'Essential Runtime'
  | 'Voice Conversion'
  | 'Model Training'
  | 'Model Export & Conversion'
  | 'GPU Acceleration'
  | 'Audio Processing'
  | 'Real-Time Voice Conversion'
  | 'Optional Models and Extensions';

export type DependencyImportance =
  | 'required'
  | 'recommended'
  | 'optional'
  | 'hardware_specific';

export type DependencyStatusIndicator =
  | 'Installed'
  | 'Missing'
  | 'Update Available'
  | 'Incompatible'
  | 'Optional'
  | 'Not Required';

export type DependencyLifecycleState =
  | 'not_installed'
  | 'ready_to_install'
  | 'downloading'
  | 'installing'
  | 'installed'
  | 'failed'
  | 'update_available'
  | 'compatibility_error';

export type VerificationStatus =
  | 'Awaiting Backend'
  | 'Pending Verification'
  | 'Checked on Disk by Backend'
  | 'Verification Failed'
  | 'Incompatible Build';

export interface DependencyCatalogItem {
  id: string;
  name: string;
  category: DependencyCategory;
  importance: DependencyImportance;
  shortDescription: string;
  whyRequired: string;
  dependentFeatures: RvcFeatureTag[];
  requiredVersionRange: string;
  downloadSourceLabel: string;
  downloadSourceUrl: string;
  downloadSizeLabel: string;
  destinationPath: string;
  supportedBackends?: AcceleratorBackend[];
  supportedOs?: OperatingSystem[];
  supportedArch?: CpuArch[];
}

export interface DependencyStatusEntry {
  verified: boolean;
  active?: boolean;
  detectedVersion: string;
  detail: string;
  // Real cause of the last failed download/install (host, HTTP reason,
  // pip tail); empty when no attempt has failed yet.
  lastError?: string;
}

export interface TaskProgress {
  stageIndex: number | null;
  stageCount: number | null;
  stageLabel: string;
  epoch: number | null;
  epochPercent: number | null;
  percent: number | null;
  overallPercent?: number;
  detail: string;
  current?: number;
  total?: number;
  results?: Array<{input: string; relativePath: string; output: string; ok: boolean; error: string}>;
}

export interface TaskInfo {
  state: 'running' | 'succeeded' | 'failed' | 'cancelled';
  exitCode: number | null;
  logPath: string;
  logTail: string;
  outputs?: string[];
  progress?: TaskProgress;
  result?: Record<string, unknown> | null;
  messageEn?: string;
  messageFa?: string;
  errorKind?: string;
  currentBatchSize?: number | null;
  suggestedBatchSize?: number | null;
  trainingMemory?: TrainingMemoryPlan | null;
}

export type DependencyStatusMap = Record<string, DependencyStatusEntry>;

// Live shape of GET /api/dependencies/progress: real backend state for the
// install-all plan and the single active download/install operation.
export interface DependencyOperationProgress {
  file?: string;
  percent?: number | null;
  detail?: string;
  downloadedBytes?: number;
  totalBytes?: number | null;
}

export interface InstallAllProgress {
  state: 'idle' | 'running' | 'cancelling' | 'succeeded' | 'failed' | 'cancelled';
  current: string;
  completed: Array<{dependencyId: string; detail: string}>;
  failed: Array<{dependencyId: string; error: string}>;
  optionalFailed: Array<{dependencyId: string; error: string}>;
  total: number;
  detail: string;
}

export interface DependencyProgressPayload {
  active: string[];
  operations: Record<string, DependencyOperationProgress>;
  installAll: InstallAllProgress;
}

export interface DependencyRuntimeView {
  item: DependencyCatalogItem;
  statusIndicator: DependencyStatusIndicator;
  lifecycleState: DependencyLifecycleState;
  detectedVersion: string;
  compatibilityNote: string;
  isRelevantToHardware: boolean;
  verificationStatus: VerificationStatus;
  errorDetails?: string;
}

export interface VoiceProfile {
  id: string;
  name: string;
  slug: string;
  createdIso: string;
  singingExpName: string;
  speakingExpName: string;
}

export interface RecordingEntry {
  path: string;
  fileName: string;
  category: string;
  project: string;
  profileId: string;
  tags: string[];
  selected: boolean;
  createdIso: string;
  sizeLabel: string;
  durationSeconds: number | null;
  // True when the take is registered in place from the user's own folder;
  // the backend always sends it (False for takes inside recordingsRoot).
  external: boolean;
}

export interface VoiceProjectCategory {
  id: string;
  labelEn: string;
  labelFa: string;
  count: number;
  seconds: number;
  selectedSeconds: number;
}

export interface VoiceProjectPilotItem {
  id: string;
  labelEn: string;
  labelFa: string;
  targetSeconds: number;
  seconds: number;
  done: boolean;
}

export interface VoiceProjectSummary {
  id: string;
  expName: string;
  titleEn: string;
  titleFa: string;
  count: number;
  totalSeconds: number;
  selectedSeconds: number;
  fullTargetMinSeconds: number;
  fullTargetMaxSeconds: number;
  categories: VoiceProjectCategory[];
  pilot: VoiceProjectPilotItem[];
}
