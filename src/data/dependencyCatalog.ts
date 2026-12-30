import {
  DependencyCatalogItem,
  DependencyCategory,
  DependencyRuntimeView,
  SystemProfile,
} from '../types/rvc';

export const DEPENDENCY_CATEGORIES: DependencyCategory[] = [
  'Essential Runtime',
  'Voice Conversion',
  'Model Training',
  'GPU Acceleration',
  'Audio Processing',
  'Real-Time Voice Conversion',
  'Optional Models and Extensions',
];

/**
 * Honest placeholder shown until the local backend answers a system probe.
 * It never claims detected hardware, versions, or installed packages.
 */
export const UNPROBED_PROFILE: SystemProfile = {
  id: 'unprobed',
  label: 'Not probed yet',
  isProbed: false,
  os: 'unprobed',
  osVersion: 'Awaiting local probe',
  architecture: 'unprobed',
  cpuModel: 'Awaiting local probe',
  cpuCapabilities: 'Awaiting local probe',
  ramTotal: 'Pending probe',
  gpuVendor: 'unprobed',
  gpuModel: 'Awaiting GPU enumeration',
  vramTotal: 'Pending probe',
  gpuDriverVersion: 'Pending probe',
  acceleratorBackend: 'unprobed',
  acceleratorVersion: 'Pending probe',
  acceleratorCompatibility: 'Run the system probe to detect CUDA, DirectML, XPU, or CPU.',
  pythonVersion: 'Pending probe',
  pytorchVersion: 'Pending probe',
  torchaudioVersion: 'Pending probe',
  ffmpegStatus: 'Pending binary check',
  ffprobeStatus: 'Pending binary check',
  pretrainedWeightsStatus: 'Pending directory scan',
};

/**
 * Catalog metadata mirrors backend/server.py (MODULE_DEPENDENCIES,
 * SOURCE_PAGES, DESTINATION_LABELS). Sizes are only stated where the
 * backend actually pins them; everything else says how it is installed
 * instead of inventing a number.
 */
export const DEPENDENCY_CATALOG: DependencyCatalogItem[] = [
  /* 1. Essential Runtime */
  {
    id: 'python-runtime',
    name: 'Python Runtime (CPython)',
    category: 'Essential Runtime',
    importance: 'required',
    shortDescription: 'CPython interpreter downloaded on first launch for local RVC inference and training processes.',
    whyRequired: 'RVC inference, preprocessing, and training pipelines execute inside the Python 3.12 runtime downloaded on first launch.',
    dependentFeatures: ['Essential Runtime', 'Voice Conversion', 'Model Training', 'Real-Time Voice Conversion'],
    requiredVersionRange: '>= 3.12.0, < 3.13.0',
    downloadSourceLabel: 'astral-sh/python-build-standalone (first launch)',
    downloadSourceUrl: 'https://github.com/astral-sh/python-build-standalone',
    downloadSizeLabel: 'Downloaded on first launch',
    destinationPath: 'App data directory (python-runtime)',
  },
  {
    id: 'pytorch-core',
    name: 'PyTorch & TorchAudio Core (CPU)',
    category: 'Essential Runtime',
    importance: 'required',
    shortDescription: 'Deep learning tensor engine and audio spectrogram primitives used across RVC (CPU build).',
    whyRequired: 'All HuBERT feature extraction, Synthesizer inference, RMVPE, and VITS training graphs run on PyTorch.',
    dependentFeatures: ['Essential Runtime', 'Voice Conversion', 'Model Training', 'Audio Separation (UVR5)'],
    requiredVersionRange: 'torch==2.4.1+cpu · torchaudio==2.4.1+cpu',
    downloadSourceLabel: 'PyTorch CPU Wheel Index',
    downloadSourceUrl: 'https://download.pytorch.org/whl/cpu',
    downloadSizeLabel: 'Installed by the app (pip)',
    destinationPath: 'App Python runtime (site-packages)',
  },
  {
    // ID stays 'fairseq-core' for API compatibility; the py3.12 engine loads
    // HuBERT through Hugging Face transformers, not fairseq.
    id: 'fairseq-core',
    name: 'Transformers (HuBERT Loader)',
    category: 'Essential Runtime',
    importance: 'required',
    shortDescription: 'Hugging Face Transformers runtime used to load the HuBERT feature extractor.',
    whyRequired: 'Decodes HuBERT acoustic embeddings (256-dim v1 / 768-dim v2) from source speech.',
    dependentFeatures: ['Voice Conversion', 'Batch Voice Conversion', 'Feature & Pitch Extraction'],
    requiredVersionRange: 'transformers>=4.49.0,<4.50',
    downloadSourceLabel: 'PyPI (pypi.org/project/transformers)',
    downloadSourceUrl: 'https://pypi.org/project/transformers/',
    downloadSizeLabel: 'Installed by the app (pip)',
    destinationPath: 'App Python runtime (site-packages)',
  },

  /* 2. Voice Conversion */
  {
    id: 'hubert-base',
    name: 'HuBERT Base Weights (hubert_base)',
    category: 'Voice Conversion',
    importance: 'required',
    shortDescription: 'HuBERT base acoustic encoder files (config, preprocessor config, pytorch_model.bin).',
    whyRequired: 'Extracts phonetic content representations from input audio while discarding speaker identity.',
    dependentFeatures: ['Voice Conversion', 'Batch Voice Conversion', 'Real-Time Voice Conversion', 'Feature & Pitch Extraction'],
    requiredVersionRange: 'Hugging Face hubert_base file set',
    downloadSourceLabel: 'HuggingFace · lj1995/VoiceConversionWebUI (hubert_base)',
    downloadSourceUrl: 'https://huggingface.co/lj1995/VoiceConversionWebUI/tree/main/hubert_base',
    downloadSizeLabel: 'Downloaded by the app',
    destinationPath: './assets/hubert_base/',
  },
  {
    id: 'rmvpe-weights',
    name: 'RMVPE Pitch Estimator (rmvpe.pt)',
    category: 'Voice Conversion',
    importance: 'recommended',
    shortDescription: 'Robust Model for Vocal Pitch Estimation in polyphonic and noisy audio.',
    whyRequired: 'Primary recommended F0 pitch tracker in RVC v2 for clean singing and speech pitch contours.',
    dependentFeatures: ['Voice Conversion', 'Batch Voice Conversion', 'Real-Time Voice Conversion', 'Feature & Pitch Extraction'],
    requiredVersionRange: 'rmvpe.pt (upstream file)',
    downloadSourceLabel: 'HuggingFace · lj1995/VoiceConversionWebUI',
    downloadSourceUrl: 'https://huggingface.co/lj1995/VoiceConversionWebUI/resolve/main/rmvpe.pt',
    downloadSizeLabel: 'Downloaded by the app',
    destinationPath: './assets/rmvpe/rmvpe.pt',
  },
  {
    id: 'faiss-index',
    name: 'Faiss Vector Search (faiss-cpu)',
    category: 'Voice Conversion',
    importance: 'recommended',
    shortDescription: 'Nearest-neighbor vector retrieval engine for .index timbre matching.',
    whyRequired: 'Loads and queries .index feature banks during conversion and builds IndexIVFFlat files after training.',
    dependentFeatures: ['Voice Conversion', 'Batch Voice Conversion', 'Index Creation'],
    requiredVersionRange: 'faiss-cpu>=1.13.0,<2',
    downloadSourceLabel: 'PyPI (pypi.org/project/faiss-cpu)',
    downloadSourceUrl: 'https://pypi.org/project/faiss-cpu/',
    downloadSizeLabel: 'Installed by the app (pip)',
    destinationPath: 'App Python runtime (site-packages)',
  },
  {
    id: 'pitch-extractors-pack',
    name: 'Parselmouth, TorchFCPE & Hyper-Connections',
    category: 'Voice Conversion',
    importance: 'required',
    shortDescription: 'Pitch extraction libraries installed by the app (pm via Parselmouth, fcpe via TorchFCPE).',
    whyRequired: 'Provides the pm and fcpe pitch algorithms selectable in Inference and Training.',
    dependentFeatures: ['Voice Conversion', 'Feature & Pitch Extraction', 'Real-Time Voice Conversion'],
    requiredVersionRange: 'praat-parselmouth>=0.4.5,<1 · torchfcpe>=0.0.4,<0.1 · hyper-connections>=0.1.8,<0.4.3',
    downloadSourceLabel: 'PyPI (pypi.org)',
    downloadSourceUrl: 'https://pypi.org/simple/',
    downloadSizeLabel: 'Installed by the app (pip)',
    destinationPath: 'App Python runtime (site-packages)',
  },

  /* 3. Model Training */
  {
    id: 'pretrained-v2-f0',
    name: 'RVC v2 Pretrained Base Weights (F0)',
    category: 'Model Training',
    importance: 'required',
    shortDescription: 'Generator & Discriminator base checkpoints (f0G/f0D 32k, 40k, 48k) plus the mute bundle. Hand-placed v1/v2, F0/no-F0 files in assets/pretrained and assets/pretrained_v2 (including subfolders) are recognised and never re-downloaded; only v2 F0 has an in-app downloader, the other variants are manual-placement only.',
    whyRequired: 'Required starting weights for fine-tuning custom RVC v2 pitch-guided voice models.',
    dependentFeatures: ['Model Training'],
    requiredVersionRange: 'RVC v2 (32k / 40k / 48k)',
    downloadSourceLabel: 'HuggingFace · lj1995/VoiceConversionWebUI',
    downloadSourceUrl: 'https://huggingface.co/lj1995/VoiceConversionWebUI/tree/main/pretrained_v2',
    downloadSizeLabel: 'Downloaded by the app',
    destinationPath: './assets/pretrained_v2/',
  },
  {
    id: 'training-toolkit',
    name: 'TensorBoard, SciPy, scikit-learn & Matplotlib',
    category: 'Model Training',
    importance: 'required',
    shortDescription: 'Loss telemetry logging, mel-spectrogram validation, and optimizer utilities.',
    whyRequired: 'Required: dataset preprocessing imports SciPy and will not start without this pack; it also logs generator/discriminator/KL losses during training.',
    dependentFeatures: ['Model Training', 'Dataset Preparation'],
    requiredVersionRange: 'tensorboard>=2.19.0 · scipy>=1.13.1,<2 · scikit-learn>=1.6.0,<2 · matplotlib>=3.8.2,<4',
    downloadSourceLabel: 'PyPI (pypi.org/project/tensorboard)',
    downloadSourceUrl: 'https://pypi.org/project/tensorboard/',
    downloadSizeLabel: 'Installed by the app (pip)',
    destinationPath: 'App Python runtime (site-packages)',
  },

  /* 4. GPU Acceleration */
  {
    id: 'cuda-pytorch-wheel',
    name: 'NVIDIA CUDA PyTorch Wheel (cu124)',
    category: 'GPU Acceleration',
    importance: 'hardware_specific',
    shortDescription: 'CUDA 12.4 PyTorch build for NVIDIA GPUs on Windows.',
    whyRequired: 'Accelerates RVC inference and enables multi-epoch GPU model training on NVIDIA cards.',
    dependentFeatures: ['Voice Conversion', 'Model Training', 'Real-Time Voice Conversion', 'Audio Separation (UVR5)'],
    requiredVersionRange: 'torch==2.4.1+cu124 · torchaudio==2.4.1+cu124',
    downloadSourceLabel: 'PyTorch CUDA Wheel Index (cu124)',
    downloadSourceUrl: 'https://download.pytorch.org/whl/cu124',
    downloadSizeLabel: 'Installed by the app (pip)',
    destinationPath: 'App Python runtime (site-packages)',
    supportedBackends: ['cuda'],
    supportedOs: ['windows'],
    supportedArch: ['x86_64'],
  },
  {
    id: 'directml-runtime',
    name: 'DirectML Acceleration (torch-directml)',
    category: 'GPU Acceleration',
    importance: 'hardware_specific',
    shortDescription: 'DirectX 12 GPU acceleration for AMD Radeon & Intel Arc on Windows.',
    whyRequired: 'Provides hardware-accelerated voice conversion on Windows systems without NVIDIA CUDA.',
    dependentFeatures: ['Voice Conversion', 'Real-Time Voice Conversion', 'Model Export & Conversion'],
    requiredVersionRange: 'torch-directml==0.2.5.dev240914',
    downloadSourceLabel: 'PyPI · Microsoft DirectML',
    downloadSourceUrl: 'https://pypi.org/project/torch-directml/',
    downloadSizeLabel: 'Installed by the app (pip)',
    destinationPath: 'App Python runtime (site-packages)',
    supportedBackends: ['directml', 'xpu'],
    supportedOs: ['windows'],
    supportedArch: ['x86_64'],
  },

  /* 5. Audio Processing */
  {
    id: 'ffmpeg-ffprobe',
    name: 'FFmpeg & FFprobe Suite',
    category: 'Audio Processing',
    importance: 'required',
    shortDescription: 'Universal audio decoder, resampler, and container muxer (WAV, FLAC, MP3, M4A).',
    whyRequired: 'Decodes uploaded audio/video files and encodes converted exports across all formats.',
    dependentFeatures: ['Voice Conversion', 'Batch Voice Conversion', 'Audio Separation (UVR5)', 'Dataset Preparation'],
    requiredVersionRange: 'ffmpeg.exe + ffprobe.exe (upstream Windows builds)',
    downloadSourceLabel: 'HuggingFace · lj1995/VoiceConversionWebUI (ffmpeg.exe / ffprobe.exe)',
    downloadSourceUrl: 'https://huggingface.co/lj1995/VoiceConversionWebUI/resolve/main/ffmpeg.exe',
    downloadSizeLabel: 'Downloaded by the app',
    destinationPath: './bin/ffmpeg/',
  },
  {
    id: 'librosa-soundfile',
    name: 'Librosa, SoundFile & PyAV',
    category: 'Audio Processing',
    importance: 'required',
    shortDescription: 'Audio array I/O, RMS loudness envelope computation, and resampling filters.',
    whyRequired: 'Handles high-precision PCM waveform loading, RMS mix rate calculation, and dataset slicing.',
    dependentFeatures: ['Voice Conversion', 'Dataset Preparation', 'Audio Separation (UVR5)'],
    requiredVersionRange: 'librosa>=0.10.2,<0.11 · soundfile>=0.13.0,<1 · av>=15.1.0,<16',
    downloadSourceLabel: 'PyPI (pypi.org/project/librosa)',
    downloadSourceUrl: 'https://pypi.org/project/librosa/',
    downloadSizeLabel: 'Installed by the app (pip)',
    destinationPath: 'App Python runtime (site-packages)',
  },

  /* 6. Real-Time Voice Conversion */
  {
    id: 'sounddevice-portaudio',
    name: 'SoundDevice & PortAudio Host Bindings',
    category: 'Real-Time Voice Conversion',
    importance: 'required',
    shortDescription: 'Low-latency WASAPI and ASIO audio stream I/O library for Windows.',
    whyRequired: 'Captures microphone buffers and routes converted speech to virtual/output audio devices.',
    dependentFeatures: ['Real-Time Voice Conversion'],
    requiredVersionRange: 'sounddevice>=0.5.0,<1',
    downloadSourceLabel: 'PyPI (pypi.org/project/sounddevice)',
    downloadSourceUrl: 'https://pypi.org/project/sounddevice/',
    downloadSizeLabel: 'Installed by the app (pip)',
    destinationPath: 'App Python runtime (site-packages)',
  },
  {
    id: 'fcpe-realtime-weights',
    name: 'FCPE Fast Pitch Model (fcpe.pt)',
    category: 'Real-Time Voice Conversion',
    importance: 'optional',
    shortDescription: 'Fast Context-based Pitch Estimation, bundled inside the torchfcpe package.',
    whyRequired: 'Optional pitch extractor for Real-Time mode. The fcpe weights ship inside the torchfcpe pip package — no separate weight download is needed.',
    dependentFeatures: ['Real-Time Voice Conversion', 'Voice Conversion'],
    requiredVersionRange: 'torchfcpe>=0.0.4,<0.1 (weights bundled)',
    downloadSourceLabel: 'PyPI (pypi.org/project/torchfcpe)',
    downloadSourceUrl: 'https://pypi.org/project/torchfcpe/',
    downloadSizeLabel: 'Included in package',
    destinationPath: 'App Python runtime (site-packages)',
  },

  /* 7. Optional Models and Extensions */
  {
    id: 'uvr5-weights-pack',
    name: 'PyMSS Separation Weights (Roformer Pack)',
    category: 'Optional Models and Extensions',
    importance: 'optional',
    shortDescription: 'Five PyMSS Roformer checkpoints: vocal/instrumental separation, karaoke and de-reverb.',
    whyRequired: 'Optional full pack for the Audio Separation (UVR5) workspace. Separation requires only the selected model, which can be downloaded directly from that workspace.',
    dependentFeatures: ['Audio Separation (UVR5)'],
    requiredVersionRange: 'PyMSS Roformer checkpoints (5 models)',
    downloadSourceLabel: 'HuggingFace · baicai1145/pymss',
    downloadSourceUrl: 'https://huggingface.co/baicai1145/pymss',
    downloadSizeLabel: '~0.64–0.91 GB per model',
    destinationPath: './assets/pymss_weights/',
  },
];

/**
 * Baseline view for one catalog row. Installed/missing truth comes only
 * from the backend dependency-status endpoint (applied by the view);
 * this function only decides hardware relevance from the probed profile
 * and otherwise reports that the backend has not answered yet.
 */
export function evaluateDependencyForProfile(
  item: DependencyCatalogItem,
  profile: SystemProfile
): DependencyRuntimeView {
  if (!profile.isProbed) {
    return {
      item,
      statusIndicator: item.importance === 'optional' ? 'Optional' : 'Missing',
      lifecycleState: 'not_installed',
      detectedVersion: 'Awaiting backend status',
      compatibilityNote:
        item.importance === 'hardware_specific'
          ? 'Requires system probe to determine GPU applicability.'
          : 'Waiting for the local backend to report this dependency.',
      isRelevantToHardware: true,
      verificationStatus: 'Awaiting Backend',
    };
  }

  // A physical NVIDIA card (probed via nvidia-smi, independent of the
  // PyTorch build) makes CUDA wheels installable even while the active
  // runtime backend is still CPU.
  const nvidiaHardwareReady =
    profile.gpuVendor === 'nvidia' && Boolean(item.supportedBackends?.includes('cuda'));
  const backendMatch =
    !item.supportedBackends ||
    item.supportedBackends.includes(profile.acceleratorBackend) ||
    nvidiaHardwareReady;
  const osMatch = !item.supportedOs || item.supportedOs.includes(profile.os);
  const archMatch = !item.supportedArch || item.supportedArch.includes(profile.architecture);
  const isRelevantToHardware = backendMatch && osMatch && archMatch;

  if (item.importance === 'hardware_specific' && !isRelevantToHardware) {
    const reasonParts: string[] = [];
    if (!osMatch) reasonParts.push(`not built for ${profile.os}`);
    if (!backendMatch)
      reasonParts.push(`active accelerator is ${profile.acceleratorBackend.toUpperCase()}`);
    if (!archMatch) reasonParts.push(`requires ${item.supportedArch?.join('/')} architecture`);

    return {
      item,
      statusIndicator: 'Not Required',
      lifecycleState: 'not_installed',
      detectedVersion: 'Not applicable',
      compatibilityNote: `Not required for this machine (${reasonParts.join(', ')}).`,
      isRelevantToHardware: false,
      verificationStatus: 'Awaiting Backend',
    };
  }

  return {
    item,
    statusIndicator: item.importance === 'optional' ? 'Optional' : 'Missing',
    lifecycleState: 'not_installed',
    detectedVersion: 'Awaiting backend status',
    compatibilityNote: `Compatible with ${profile.osVersion}.`,
    isRelevantToHardware: true,
    verificationStatus: 'Awaiting Backend',
  };
}
