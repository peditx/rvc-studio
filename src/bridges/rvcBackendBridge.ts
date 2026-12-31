import {invoke} from '@tauri-apps/api/core';
import {getGlobalLocaleSnapshot} from '../i18n/translations';
import {
  BatchConversionParams,
  DatasetInspection,
  DatasetPrepParams,
  DependencyProgressPayload,
  DependencyStatusMap,
  FeatureExtractionParams,
  FinalMixParams,
  GlobalConfigParams,
  IndexBuildParams,
  ModelExtractParams,
  ModelMergeParams,
  ModelOnnxExportParams,
  OneClickTrainingParams,
  RealtimeDeviceList,
  RealtimeParams,
  RealtimeSessionStatus,
  SystemProfile,
  TaskInfo,
  TrainingMemoryPlan,
  TrainingParams,
  Uvr5ModelStatus,
  Uvr5Params,
  VoiceConversionParams,
} from '../types/rvc';

export interface BridgeDispatchResult<T = unknown> {
  accepted: boolean;
  implementedInPhase: 1 | 2;
  actionId: string;
  endpointContract: string;
  summary: string;
  payloadPreview?: T;
  timestampIso: string;
}

interface BackendConnection {
  url: string;
  token?: string;
  status?: string;
  error?: string;
}

// Not cached: the URL, token and startup error all change when the backend restarts.
function backendConnection(): Promise<BackendConnection> {
  return '__TAURI_INTERNALS__' in window
    ? invoke<BackendConnection>('backend_info')
    : Promise.resolve({
        url: import.meta.env.VITE_RVC_API_URL ?? 'http://127.0.0.1:8765',
        token: import.meta.env.VITE_RVC_API_TOKEN,
      });
}

// Waits with a harmless GET, so every real request is sent exactly once.
// Single-flight: polls fire every 1.5 s whether or not the previous one
// finished, and without sharing, a busy backend accumulated dozens of
// queued readiness pings in the webview that starved real fetches
// (in-app playback) behind them.
let readyConnectionInFlight: Promise<BackendConnection> | null = null;
function readyConnection(): Promise<BackendConnection> {
  readyConnectionInFlight ??= waitForReadyConnection().finally(() => {
    readyConnectionInFlight = null;
  });
  return readyConnectionInFlight;
}

async function waitForReadyConnection(): Promise<BackendConnection> {
  let unresponsive = 0;
  for (;;) {
    const connection = await backendConnection();
    if (connection.error) throw new Error(connection.error);
    if (connection.url && (connection.status === 'stopped' || connection.status === 'error')) {
      throw new Error(
        getGlobalLocaleSnapshot() === 'fa'
          ? 'Backend متوقف شده است؛ فایل logs/backend.log را ببینید.'
          : 'The backend stopped; see logs/backend.log in the data folder.',
      );
    }
    if (connection.url) {
      try {
        // Lightweight async health endpoint with its own timeout: a ping
        // that hangs forever on a busy backend must not hang every caller.
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3000);
        try {
          const ping = await fetch(`${connection.url}/api/health`, {
            headers: connection.token ? {'X-RVC-Token': connection.token} : {},
            signal: controller.signal,
          });
          if (ping.status !== 401) return connection;
        } finally {
          clearTimeout(timer);
        }
      } catch {
        // not listening yet, or too busy to answer within 3 s
      }
    }
    // The first launch downloads Python for minutes ('starting'); do not time that out.
    if (connection.status !== 'starting' && ++unresponsive > (connection.status ? 480 : 40)) {
      throw new Error(getGlobalLocaleSnapshot() === 'fa' ? 'Backend آماده نشد.' : 'Backend did not start.');
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

async function dispatch<T>(
  actionId: string,
  endpoint: string,
  body?: unknown,
  method = 'POST'
): Promise<BridgeDispatchResult<T>> {
  const isFa = getGlobalLocaleSnapshot() === 'fa';
  try {
    const connection = await readyConnection();
    const response = await fetch(`${connection.url}${endpoint}`, {
      method,
      headers: {
        ...(body === undefined ? {} : {'Content-Type': 'application/json'}),
        ...(connection.token ? {'X-RVC-Token': connection.token} : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).catch(() => {
      throw new Error(
        isFa
          ? 'ارتباط با Backend قطع شد؛ ممکن است عملیات هنوز در حال اجرا باشد.'
          : 'Lost the connection to the backend; the operation may still be running.',
      );
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = data?.detail;
      throw new Error(
        typeof detail === 'string' ? `HTTP ${response.status}: ${detail}` : `Backend HTTP ${response.status}`,
      );
    }
    return {
      accepted: data?.accepted ?? true,
      implementedInPhase: 1,
      actionId: data?.actionId ?? actionId,
      endpointContract: `${method} ${endpoint}`,
      summary: data?.summary ?? (isFa ? 'عملیات با موفقیت انجام شد.' : 'Operation completed.'),
      payloadPreview: data?.payload as T,
      timestampIso: data?.timestampIso ?? new Date().toISOString(),
    };
  } catch (error) {
    return {
      accepted: false,
      implementedInPhase: 1,
      actionId,
      endpointContract: `${method} ${endpoint}`,
      summary:
        error instanceof Error
          ? error.message
          : isFa
            ? 'اتصال به Backend برقرار نشد.'
            : 'Could not connect to the backend.',
      timestampIso: new Date().toISOString(),
    };
  }
}

export const rvcBackendBridge = {
  tasks: () => dispatch<{tasks: Record<string, TaskInfo>}>('tasks.list', '/api/tasks', undefined, 'GET'),
  probeSystemEnvironment: () =>
    dispatch<SystemProfile>('system.probe', '/api/system/probe', {}),
  dependencyStatuses: () =>
    dispatch<DependencyStatusMap>('dependencies.status', '/api/dependencies/status', undefined, 'GET'),
  downloadDependency: (dependencyId: string, sourceUrl: string, destPath: string) =>
    dispatch(`dependency.download:${dependencyId}`, `/api/dependencies/${dependencyId}/download`, {
      sourceUrl,
      destPath,
    }),
  installDependency: (dependencyId: string, options?: {localWheelPaths?: string[]; indexUrl?: string}) =>
    dispatch(`dependency.install:${dependencyId}`, `/api/dependencies/${dependencyId}/install`, options ?? {}),
  updateOrRepairDependency: (dependencyId: string, options?: {localWheelPaths?: string[]; indexUrl?: string}) =>
    dispatch(`dependency.repair:${dependencyId}`, `/api/dependencies/${dependencyId}/repair`, options ?? {}),
  verifyDependency: (dependencyId: string) =>
    dispatch(`dependency.verify:${dependencyId}`, `/api/dependencies/${dependencyId}/verify`, {}),
  cancelDependencyOperation: (dependencyId: string) =>
    dispatch(`dependency.cancel:${dependencyId}`, `/api/dependencies/${dependencyId}/cancel`, {}),
  installAllDependencies: (includeOptional: boolean, includeGpu: boolean) =>
    dispatch('dependencies.install_all', '/api/dependencies/install-all', {includeOptional, includeGpu}),
  cancelInstallAll: () =>
    dispatch('dependencies.install_all.cancel', '/api/dependencies/install-all/cancel', {}),
  dependencyProgress: () =>
    dispatch<DependencyProgressPayload>('dependencies.progress', '/api/dependencies/progress', undefined, 'GET'),

  refreshModelInventory: () => dispatch('models.scan', '/api/models/inventory', undefined, 'GET'),
  downloadVoiceModel: (source: string, name: string, files: string[] = []) =>
    dispatch('models.download', '/api/models/download', {source, name, files}),
  hfModelFiles: (repoId: string) =>
    dispatch<{repoId: string; files: Array<{path: string; sizeBytes: number | null; sizeLabel: string}>}>(
      'models.hf_files', '/api/models/hf-files', {repoId}),
  modelDownloadStatus: () =>
    dispatch('models.download.status', '/api/models/download/status', undefined, 'GET'),
  cancelModelDownload: () =>
    dispatch('models.download.cancel', '/api/models/download/cancel', {}),
  mergeCheck: (modelAPath: string, modelBPath: string) =>
    dispatch('ckpt.merge_check', '/api/models/merge-check', {modelAPath, modelBPath}),
  updateModelInfo: (modelPath: string, info: string) =>
    dispatch('ckpt.info', '/api/models/info', {modelPath, info}),
  deleteModel: (modelPath: string) =>
    dispatch('ckpt.delete', '/api/models/delete', {modelPath}),
  renameModel: (modelPath: string, newName: string) =>
    dispatch('ckpt.rename', '/api/models/rename', {modelPath, newName}),
  importModel: (sourcePath: string, name: string, indexPath: string) =>
    dispatch('ckpt.import', '/api/models/import', {sourcePath, name, indexPath}),
  registerAssets: (paths: string[]) =>
    dispatch('assets.register', '/api/assets/register', {paths}),
  runSingleVoiceConversion: (params: VoiceConversionParams) =>
    dispatch('inference.single', '/api/inference/convert', params),
  runBatchVoiceConversion: (params: BatchConversionParams) =>
    dispatch('inference.batch', '/api/inference/batch', params),
  cancelBatchVoiceConversion: () =>
    dispatch('inference.batch.cancel', '/api/inference/batch/cancel', {}),
  cancelSingleVoiceConversion: () =>
    dispatch('inference.single.cancel', '/api/inference/convert/cancel', {}),

  startRealtimeConversion: (params: RealtimeParams) =>
    dispatch('realtime.start', '/api/realtime/start', params),
  stopRealtimeConversion: () => dispatch('realtime.stop', '/api/realtime/stop', {}),
  realtimeDevices: (hostApi: string) =>
    dispatch<RealtimeDeviceList>(
      'realtime.devices',
      `/api/realtime/devices?hostApi=${encodeURIComponent(hostApi)}`,
      undefined,
      'GET',
    ),
  realtimeLiveParams: (params: {
    pitch: number; formantShift: number; indexRate: number; thresholdDb: number;
    rmsMixRate: number; inputNoiseReduce: boolean; outputNoiseReduce: boolean;
  }) => dispatch('realtime.params', '/api/realtime/params', params),
  realtimeStatus: () =>
    dispatch<RealtimeSessionStatus>(
      'realtime.status',
      '/api/realtime/status',
      undefined,
      'GET',
    ),

  runUvr5Separation: (params: Uvr5Params) =>
    dispatch('uvr5.separate', '/api/uvr5/separate', params),
  uvr5ModelStatus: () =>
    dispatch<{models: Record<string, Uvr5ModelStatus>}>(
      'uvr5.models',
      '/api/uvr5/models',
      undefined,
      'GET',
    ),
  downloadUvr5Model: (modelId: string) =>
    dispatch('uvr5.download_model', '/api/uvr5/download-model', {modelId}),
  uvr5Status: () => dispatch('uvr5.status', '/api/uvr5/status', undefined, 'GET'),
  cancelUvr5Separation: () => dispatch('uvr5.cancel', '/api/uvr5/cancel', {}),

  runFinalMix: (params: FinalMixParams) => dispatch('mix.final', '/api/mix', params),
  cancelFinalMix: () => dispatch('mix.final.cancel', '/api/mix/cancel', {}),

  inspectTrainingDataset: (trainsetDir: string, trainingMode: string) =>
    dispatch<DatasetInspection>(
      'train.dataset_inspect',
      '/api/training/dataset-inspect',
      {trainsetDir, trainingMode},
    ),
  preprocessDataset: (params: DatasetPrepParams) =>
    dispatch('train.preprocess', '/api/training/preprocess', params),
  extractFeatures: (params: FeatureExtractionParams) =>
    dispatch('train.extract', '/api/training/extract', params),
  trainingMemoryPlan: (sampleRate: string, version: string, gpus: string) =>
    dispatch<TrainingMemoryPlan>('train.memory_plan', '/api/training/memory-plan', {sampleRate, version, gpus}),
  startTraining: (params: TrainingParams) =>
    dispatch('train.start', '/api/training/start', params),
  oneClickTraining: (params: OneClickTrainingParams) =>
    dispatch('train.one_click', '/api/training/one-click', params),
  stopTraining: (expName: string) =>
    dispatch('train.stop', '/api/training/stop', {expName}),
  buildFeatureIndex: (params: IndexBuildParams) =>
    dispatch('train.index', '/api/training/index', params),

  mergeModels: (params: ModelMergeParams) =>
    dispatch('ckpt.merge', '/api/models/merge', params),
  extractInferenceWeights: (params: ModelExtractParams) =>
    dispatch('ckpt.extract', '/api/models/extract', params),
  exportOnnxModel: (params: ModelOnnxExportParams) =>
    dispatch('ckpt.export_onnx', '/api/models/export-onnx', params),
  inspectModelMetadata: (modelPath: string) =>
    dispatch('ckpt.inspect', '/api/models/inspect', {modelPath}),

  listProfiles: () => dispatch('profiles.list', '/api/profiles', undefined, 'GET'),
  createProfile: (name: string) =>
    dispatch('profiles.create', '/api/profiles', {name}),
  renameProfile: (id: string, name: string) =>
    dispatch('profiles.rename', '/api/profiles/rename', {id, name}),
  setActiveProfile: (id: string) =>
    dispatch('profiles.active', '/api/profiles/active', {id}),

  listRecordings: (profileId = '') =>
    dispatch('recordings.list', `/api/recordings?profileId=${encodeURIComponent(profileId)}`, undefined, 'GET'),
  saveRecording: (category: string, tags: string, format: string, audioBase64: string, project: string, profileId = '') =>
    dispatch('recordings.save', '/api/recordings', {category, tags, format, audioBase64, project, profileId}),
  selectRecording: (path: string, selected: boolean) =>
    dispatch('recordings.select', '/api/recordings/select', {path, selected}),
  deleteRecording: (path: string) =>
    dispatch('recordings.delete', '/api/recordings/delete', {path}),
  updateRecording: (path: string, category: string, tags: string, project: string) =>
    dispatch('recordings.update', '/api/recordings/update', {path, category, tags, project}),
  sendRecordingsToDataset: (expName: string, category: string, project: string, allProject: boolean, profileId = '') =>
    dispatch('recordings.dataset', '/api/recordings/send-to-dataset', {expName, category, project, allProject, profileId}),
  changeRecordingsRoot: (path: string, moveExisting: boolean) =>
    dispatch('recordings.root', '/api/recordings/root', {path, moveExisting}),
  importRecordings: (paths: string[], project: string, category: string, mode: string, profileId = '') =>
    dispatch('recordings.import', '/api/recordings/import', {paths, project, category, mode, profileId}),

  loadGlobalConfig: () => dispatch<GlobalConfigParams>('config.load', '/api/config', undefined, 'GET'),
  saveGlobalConfig: (params: GlobalConfigParams) =>
    dispatch('config.save', '/api/config', params, 'PUT'),
};

// Fetching a finished output used to be a single fetch: if the backend was
// momentarily busy or restarting (its URL/token change on restart), the
// webview's raw "Failed to fetch" reached the user. Retry with a fresh
// connection each time and explain the real cause when it still fails.
export async function fetchAudioBlob(path: string): Promise<Blob> {
  const isFa = getGlobalLocaleSnapshot() === 'fa';
  const attempts = 6;
  let lastCause = '';
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const connection = await readyConnection();
      const controller = new AbortController();
      // A finished song is tens of MB of WAV; on a CPU busy with mixing
      // or separation 30 s was tight enough to abort healthy downloads.
      const timer = setTimeout(() => controller.abort(), 120000);
      let response: Response;
      let blob: Blob | null = null;
      try {
        response = await fetch(`${connection.url}/api/audio?path=${encodeURIComponent(path)}`, {
          headers: connection.token ? {'X-RVC-Token': connection.token} : {},
          signal: controller.signal,
        });
        if (response.ok) blob = await response.blob();
      } finally {
        clearTimeout(timer);
      }
      if (response.ok && blob) {
        if (blob.size > 0) return blob;
        lastCause = isFa ? 'فایل خروجی خالی برگشت.' : 'The output file came back empty.';
      } else {
        const data = await response.json().catch(() => null);
        const detail = typeof data?.detail === 'string' ? data.detail : '';
        if (![401, 408, 429].includes(response.status) && response.status < 500) {
          throw new Error(
            isFa
              ? `فایل صوتی خوانده نشد (HTTP ${response.status})${detail ? `: ${detail}` : ''} مسیر فایل را بررسی کنید و اگر تبدیل تازه تمام شده، یک بار دیگر پخش یا دانلود را بزنید.`
              : `The audio file could not be read (HTTP ${response.status})${detail ? `: ${detail}` : ''} Check the file path, and if conversion just finished, press play or download once more.`,
          );
        }
        lastCause = `HTTP ${response.status}${detail ? `: ${detail}` : ''}`;
      }
    } catch (error) {
      if (error instanceof Error && /HTTP 4(00|03|04|15)|backend stopped|متوقف شده/.test(error.message)) throw error;
      lastCause = error instanceof Error ? error.message : String(error);
      if (error instanceof Error && error.name === 'AbortError') {
        lastCause = isFa
          ? 'دریافت فایل بیش از ۱۲۰ ثانیه طول کشید و متوقف شد؛ سیستم زیر بار کار سنگین است.'
          : 'Downloading the file took over 120 seconds and was stopped; the system is under heavy load.';
      } else if (/failed to fetch|networkerror|load failed/i.test(lastCause)) {
        // The health ping answered just before this fetch, so the backend
        // process was up; the connection itself dropped mid-transfer.
        lastCause = isFa
          ? 'اتصال به Backend محلی وسط دریافت فایل قطع شد، با اینکه Backend پاسخ‌گو بود.'
          : 'The connection to the local backend dropped while the file was downloading, even though the backend itself was answering.';
      }
    }
    if (attempt < attempts) {
      await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
    }
  }
  throw new Error(
    isFa
      ? `دریافت فایل صوتی پس از ${attempts} تلاش خودکار نشد. علت: ${lastCause} چند ثانیه صبر کنید و دوباره پخش یا دانلود را بزنید؛ اگر باز هم نشد، logs/backend.log در پوشه‌ی داده را بررسی کنید. فایل تبدیل‌شده روی دیسک سالم است و از همان مسیر هم قابل بازکردن است.`
      : `Fetching the audio file failed after ${attempts} automatic attempts. Cause: ${lastCause} Wait a few seconds and press play or download again; if it still fails, check logs/backend.log in the data folder. The converted file itself is safe on disk at the shown path.`,
  );
}

export async function audioObjectUrl(path: string): Promise<string> {
  return URL.createObjectURL(await fetchAudioBlob(path));
}

export async function downloadAudioFile(path: string): Promise<string> {
  const blob = await fetchAudioBlob(path);
  const fileName = path.split(/[\\/]/).filter(Boolean).pop() || 'converted-audio.wav';
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return fileName;
}

export function formatSystemSummaryLine(profile: SystemProfile): string {
  const isFa = getGlobalLocaleSnapshot() === 'fa';
  if (!profile.isProbed) return isFa ? 'سیستم هنوز بررسی نشده' : 'System not probed yet';
  return `${profile.osVersion} · ${profile.gpuModel} · ${profile.acceleratorBackend.toUpperCase()}`;
}
