import {invoke} from '@tauri-apps/api/core';
import {getGlobalLocaleSnapshot} from '../i18n/translations';
import {
  BatchConversionParams,
  DatasetPrepParams,
  DependencyStatusMap,
  FeatureExtractionParams,
  GlobalConfigParams,
  IndexBuildParams,
  ModelExtractParams,
  ModelMergeParams,
  ModelOnnxExportParams,
  RealtimeDeviceList,
  RealtimeParams,
  RealtimeSessionStatus,
  SystemProfile,
  TaskInfo,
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
async function readyConnection(): Promise<BackendConnection> {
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
        const ping = await fetch(`${connection.url}/api/config`, {
          headers: connection.token ? {'X-RVC-Token': connection.token} : {},
        });
        if (ping.status !== 401) return connection;
      } catch {
        // not listening yet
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

  refreshModelInventory: () => dispatch('models.scan', '/api/models/inventory', undefined, 'GET'),
  downloadVoiceModel: (source: string, name: string) =>
    dispatch('models.download', '/api/models/download', {source, name}),
  runSingleVoiceConversion: (params: VoiceConversionParams) =>
    dispatch('inference.single', '/api/inference/convert', params),
  runBatchVoiceConversion: (params: BatchConversionParams) =>
    dispatch('inference.batch', '/api/inference/batch', params),
  cancelBatchVoiceConversion: () =>
    dispatch('inference.batch.cancel', '/api/inference/batch/cancel', {}),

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

  preprocessDataset: (params: DatasetPrepParams) =>
    dispatch('train.preprocess', '/api/training/preprocess', params),
  extractFeatures: (params: FeatureExtractionParams) =>
    dispatch('train.extract', '/api/training/extract', params),
  startTraining: (params: TrainingParams) =>
    dispatch('train.start', '/api/training/start', params),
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

  listRecordings: () => dispatch('recordings.list', '/api/recordings', undefined, 'GET'),
  saveRecording: (category: string, tags: string, format: string, audioBase64: string) =>
    dispatch('recordings.save', '/api/recordings', {category, tags, format, audioBase64}),
  selectRecording: (path: string, selected: boolean) =>
    dispatch('recordings.select', '/api/recordings/select', {path, selected}),
  deleteRecording: (path: string) =>
    dispatch('recordings.delete', '/api/recordings/delete', {path}),
  sendRecordingsToDataset: (expName: string, category: string) =>
    dispatch('recordings.dataset', '/api/recordings/send-to-dataset', {expName, category}),

  loadGlobalConfig: () => dispatch<GlobalConfigParams>('config.load', '/api/config', undefined, 'GET'),
  saveGlobalConfig: (params: GlobalConfigParams) =>
    dispatch('config.save', '/api/config', params, 'PUT'),
};

export async function audioObjectUrl(path: string): Promise<string> {
  const connection = await readyConnection();
  const response = await fetch(`${connection.url}/api/audio?path=${encodeURIComponent(path)}`, {
    headers: connection.token ? {'X-RVC-Token': connection.token} : {},
  });
  if (!response.ok) throw new Error(`Audio HTTP ${response.status}`);
  return URL.createObjectURL(await response.blob());
}

export function formatSystemSummaryLine(profile: SystemProfile): string {
  const isFa = getGlobalLocaleSnapshot() === 'fa';
  if (!profile.isProbed) return isFa ? 'سیستم هنوز بررسی نشده' : 'System not probed yet';
  return `${profile.osVersion} · ${profile.gpuModel} · ${profile.acceleratorBackend.toUpperCase()}`;
}
