export type WorkspaceSectionId =
  | 'voice-conversion'
  | 'realtime'
  | 'audio-separation'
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

export type PitchMethod = 'rmvpe' | 'fcpe' | 'crepe' | 'harvest' | 'pm';
export type TrainingPitchMethod = 'rmvpe' | 'rmvpe_gpu' | 'harvest' | 'pm' | 'dio';
export type RvcVersion = 'v1' | 'v2';
export type RvcSampleRate = '32k' | '40k' | '48k';
export type AudioOutputFormat = 'wav' | 'flac' | 'mp3' | 'm4a';

export interface VoiceConversionParams {
  modelPath: string;
  speakerId: number;
  inputAudioPath: string;
  indexPath: string;
  autoMatchIndex: boolean;
  f0UpKey: number;
  f0Method: PitchMethod;
  crepeHopLength: number;
  f0FilePath: string;
  indexRate: number;
  filterRadius: number;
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
  indexPath: string;
  f0UpKey: number;
  f0Method: PitchMethod;
  indexRate: number;
  filterRadius: number;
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
  f0Method: PitchMethod;
  indexRate: number;
  rmsMixRate: number;
  blockTime: number;
  crossfadeLength: number;
  extraTime: number;
  cpuThreads: number;
  inputNoiseReduce: boolean;
  outputNoiseReduce: boolean;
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
}

export interface Uvr5Params {
  inputDir: string;
  inputFiles: string[];
  modelName: string;
  vocalsOutputDir: string;
  instrumentalOutputDir: string;
  aggressiveness: number;
  outputFormat: AudioOutputFormat;
}

export interface Uvr5ModelStatus {
  ready: boolean;
  missingFiles: string[];
  downloadBytes: number;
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
}

export interface FeatureExtractionParams {
  expName: string;
  version: RvcVersion;
  ifF0: boolean;
  gpuIndices: string;
  f0Method: TrainingPitchMethod;
  cpuThreads: number;
  rmvpeGpuMode: boolean;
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
  saveOnlyLatest: boolean;
  saveEveryWeights: boolean;
  pretrainedGPath: string;
  pretrainedDPath: string;
  gpus: string;
  baseModelPath: string;
  resumeMode: '' | 'resume' | 'fresh';
  buildIndexAfterTraining: boolean;
}

export interface IndexBuildParams {
  expName: string;
  version: RvcVersion;
  featureDir: string;
  indexAlgorithm: 'IndexIVFFlat' | 'IndexFlatL2';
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
  ifF0: boolean;
  version: RvcVersion;
  info: string;
}

export interface ModelExtractParams {
  checkpointPath: string;
  saveName: string;
  sampleRate: RvcSampleRate;
  ifF0: boolean;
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
  device: 'auto' | 'cuda:0' | 'cuda:1' | 'dml' | 'xpu' | 'cpu';
  isHalf: boolean;
  xPad: number;
  xQuery: number;
  xCenter: number;
  xMax: number;
  weightRoot: string;
  weightUvr5Root: string;
  indexRoot: string;
  rmvpeRoot: string;
  hubertPath: string;
  downloadRoot: string;
  ffmpegBinaryPath: string;
  language: 'en_US' | 'fa_IR';
}

/* ---------- System & Dependency Center Types ---------- */

export type OperatingSystem = 'windows' | 'unprobed';
export type CpuArch = 'x86_64' | 'arm64' | 'unprobed';
export type GpuVendor = 'nvidia' | 'amd' | 'intel' | 'none' | 'unprobed';
export type AcceleratorBackend = 'cuda' | 'directml' | 'xpu' | 'cpu' | 'unprobed';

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
}

export interface TaskInfo {
  state: 'running' | 'succeeded' | 'failed' | 'cancelled';
  exitCode: number | null;
  logPath: string;
  logTail: string;
}

export type DependencyStatusMap = Record<string, DependencyStatusEntry>;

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

export interface RecordingEntry {
  path: string;
  fileName: string;
  category: string;
  tags: string[];
  selected: boolean;
  createdIso: string;
  sizeLabel: string;
}
