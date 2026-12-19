import {
  DependencyCatalogItem,
  DependencyCategory,
  DependencyLifecycleState,
  DependencyRuntimeView,
  DependencyStatusIndicator,
  SystemProfile,
  VerificationStatus,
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

export const SYSTEM_PREVIEW_PROFILES: SystemProfile[] = [
  {
    id: 'unprobed',
    label: 'Default (Awaiting Phase 2 Probe)',
    isProbed: false,
    os: 'unprobed',
    osVersion: 'Awaiting local probe',
    architecture: 'unprobed',
    cpuModel: 'Awaiting local probe',
    cpuCapabilities: 'AVX2 / FMA check pending',
    ramTotal: 'Pending probe',
    gpuVendor: 'unprobed',
    gpuModel: 'Awaiting GPU enumeration',
    vramTotal: 'Pending probe',
    gpuDriverVersion: 'Pending probe',
    acceleratorBackend: 'unprobed',
    acceleratorVersion: 'Pending probe',
    acceleratorCompatibility: 'Connect Phase 2 probe to detect CUDA, ROCm, DirectML, XPU, or MPS.',
    pythonVersion: 'Pending probe',
    pytorchVersion: 'Pending probe',
    torchaudioVersion: 'Pending probe',
    ffmpegStatus: 'Pending binary check',
    ffprobeStatus: 'Pending binary check',
    pretrainedWeightsStatus: 'Pending directory scan',
  },
  {
    id: 'win-nvidia',
    label: 'Preview: Windows 11 · NVIDIA RTX 4090 (CUDA 12.4)',
    isProbed: true,
    os: 'windows',
    osVersion: 'Windows 11 Pro 23H2 (Build 22631)',
    architecture: 'x86_64',
    cpuModel: 'AMD Ryzen 9 7950X (16C / 32T)',
    cpuCapabilities: 'x86_64 · AVX2 · AVX-512 · FMA',
    ramTotal: '64.0 GB DDR5',
    gpuVendor: 'nvidia',
    gpuModel: 'NVIDIA GeForce RTX 4090',
    vramTotal: '24.0 GB GDDR6X',
    gpuDriverVersion: '560.94 (WDDM 3.1)',
    acceleratorBackend: 'cuda',
    acceleratorVersion: 'CUDA 12.4 · cuDNN 9.1',
    acceleratorCompatibility: 'Compatible · FP16 & Tensor Cores supported',
    pythonVersion: 'Python 3.10.11 (venv)',
    pytorchVersion: '2.4.1+cu124',
    torchaudioVersion: '2.4.1+cu124',
    ffmpegStatus: 'Available (ffmpeg 7.0.2-essentials)',
    ffprobeStatus: 'Available (ffprobe 7.0.2)',
    pretrainedWeightsStatus: '2 / 3 core weights present',
  },
  {
    id: 'linux-amd',
    label: 'Preview: Linux · AMD Radeon RX 7900 XTX (ROCm 6.1)',
    isProbed: true,
    os: 'linux',
    osVersion: 'Ubuntu 24.04.1 LTS (Kernel 6.8)',
    architecture: 'x86_64',
    cpuModel: 'AMD Ryzen 7 7800X3D (8C / 16T)',
    cpuCapabilities: 'x86_64 · AVX2 · FMA',
    ramTotal: '32.0 GB DDR5',
    gpuVendor: 'amd',
    gpuModel: 'AMD Radeon RX 7900 XTX (gfx1100)',
    vramTotal: '24.0 GB GDDR6',
    gpuDriverVersion: 'amdgpu 6.7.0 (ROCm 6.1.2)',
    acceleratorBackend: 'rocm',
    acceleratorVersion: 'ROCm 6.1.2 · HIP',
    acceleratorCompatibility: 'Compatible · PyTorch ROCm Linux wheel required',
    pythonVersion: 'Python 3.10.14',
    pytorchVersion: '2.4.1+rocm6.1',
    torchaudioVersion: '2.4.1+rocm6.1',
    ffmpegStatus: 'Available (/usr/bin/ffmpeg 6.1.1)',
    ffprobeStatus: 'Available (/usr/bin/ffprobe 6.1.1)',
    pretrainedWeightsStatus: '1 / 3 core weights present',
  },
  {
    id: 'win-intel',
    label: 'Preview: Windows 11 · Intel Arc A770 (DirectML / XPU)',
    isProbed: true,
    os: 'windows',
    osVersion: 'Windows 11 Home 23H2',
    architecture: 'x86_64',
    cpuModel: 'Intel Core i7-14700K (20C / 28T)',
    cpuCapabilities: 'x86_64 · AVX2 · VNNI',
    ramTotal: '32.0 GB DDR5',
    gpuVendor: 'intel',
    gpuModel: 'Intel Arc A770 Graphics 16GB',
    vramTotal: '16.0 GB GDDR6',
    gpuDriverVersion: '32.0.101.6078',
    acceleratorBackend: 'directml',
    acceleratorVersion: 'DirectML 1.15 / IPEX XPU',
    acceleratorCompatibility: 'Compatible for Inference · FP32 recommended',
    pythonVersion: 'Python 3.10.11',
    pytorchVersion: '2.4.0 (CPU + DirectML)',
    torchaudioVersion: '2.4.0',
    ffmpegStatus: 'Missing from PATH',
    ffprobeStatus: 'Missing from PATH',
    pretrainedWeightsStatus: '0 / 3 core weights present',
  },
  {
    id: 'macos-arm64',
    label: 'Preview: macOS 15 · Apple M3 Max (MPS)',
    isProbed: true,
    os: 'macos',
    osVersion: 'macOS Sequoia 15.1',
    architecture: 'arm64',
    cpuModel: 'Apple M3 Max (16-Core)',
    cpuCapabilities: 'arm64 · NEON · AMX',
    ramTotal: '64.0 GB Unified Memory',
    gpuVendor: 'apple',
    gpuModel: 'Apple M3 Max 40-Core GPU',
    vramTotal: 'Unified (up to 48 GB)',
    gpuDriverVersion: 'Metal 3.2 (Apple Silicon)',
    acceleratorBackend: 'mps',
    acceleratorVersion: 'Apple MPS (Metal Performance Shaders)',
    acceleratorCompatibility: 'Compatible · PYTORCH_ENABLE_MPS_FALLBACK=1 active',
    pythonVersion: 'Python 3.10.15 (Homebrew)',
    pytorchVersion: '2.4.1 (MPS enabled)',
    torchaudioVersion: '2.4.1',
    ffmpegStatus: 'Available (/opt/homebrew/bin/ffmpeg)',
    ffprobeStatus: 'Available (/opt/homebrew/bin/ffprobe)',
    pretrainedWeightsStatus: '3 / 3 core weights present',
  },
  {
    id: 'linux-cpu',
    label: 'Preview: Linux · CPU-Only Workstation (No Discrete GPU)',
    isProbed: true,
    os: 'linux',
    osVersion: 'Debian 12 (Bookworm)',
    architecture: 'x86_64',
    cpuModel: 'Intel Xeon E-2388G (8C / 16T)',
    cpuCapabilities: 'x86_64 · AVX2 · AVX-512',
    ramTotal: '32.0 GB ECC DDR4',
    gpuVendor: 'none',
    gpuModel: 'None detected (Headless / Integrated)',
    vramTotal: '0 GB',
    gpuDriverVersion: 'N/A',
    acceleratorBackend: 'cpu',
    acceleratorVersion: 'CPU Only (oneDNN / MKL)',
    acceleratorCompatibility: 'Inference & UVR5 supported (FP32) · Training slow',
    pythonVersion: 'Python 3.10.13',
    pytorchVersion: '2.4.1+cpu',
    torchaudioVersion: '2.4.1+cpu',
    ffmpegStatus: 'Available (/usr/bin/ffmpeg)',
    ffprobeStatus: 'Available (/usr/bin/ffprobe)',
    pretrainedWeightsStatus: '2 / 3 core weights present',
  },
];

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
    name: 'PyTorch & TorchAudio Core',
    category: 'Essential Runtime',
    importance: 'required',
    shortDescription: 'Deep learning tensor engine and audio spectrogram primitives used across RVC.',
    whyRequired: 'All HuBERT feature extraction, Synthesizer inference, RMVPE, and VITS training graphs run on PyTorch.',
    dependentFeatures: ['Essential Runtime', 'Voice Conversion', 'Model Training', 'Audio Separation (UVR5)'],
    requiredVersionRange: '>= 2.1.2, <= 2.4.1',
    downloadSourceLabel: 'PyTorch Official Index (download.pytorch.org)',
    downloadSourceUrl: 'https://download.pytorch.org/whl/',
    downloadSizeLabel: '2.48 GB',
    destinationPath: './venv/lib/site-packages/torch/',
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
    requiredVersionRange: '>= 4.49.0, < 4.50',
    downloadSourceLabel: 'PyPI (pypi.org/project/transformers)',
    downloadSourceUrl: 'https://pypi.org/project/transformers/',
    downloadSizeLabel: 'Installed by the app (pip)',
    destinationPath: 'App Python runtime (site-packages)',
  },

  /* 2. Voice Conversion */
  {
    id: 'hubert-base',
    name: 'HuBERT Base Weights (hubert_base.pt)',
    category: 'Voice Conversion',
    importance: 'required',
    shortDescription: 'ContentVec / HuBERT base acoustic encoder model.',
    whyRequired: 'Extracts phonetic content representations from input audio while discarding speaker identity.',
    dependentFeatures: ['Voice Conversion', 'Batch Voice Conversion', 'Real-Time Voice Conversion', 'Feature & Pitch Extraction'],
    requiredVersionRange: 'RVC v1/v2 Standard (SHA-256 verified)',
    downloadSourceLabel: 'HuggingFace · lj1995/VoiceConversionWebUI',
    downloadSourceUrl: 'https://huggingface.co/lj1995/VoiceConversionWebUI/resolve/main/hubert_base.pt',
    downloadSizeLabel: '189.6 MB',
    destinationPath: './assets/hubert/hubert_base.pt',
  },
  {
    id: 'rmvpe-weights',
    name: 'RMVPE Pitch Estimator (rmvpe.pt)',
    category: 'Voice Conversion',
    importance: 'recommended',
    shortDescription: 'Robust Model for Vocal Pitch Estimation in polyphonic and noisy audio.',
    whyRequired: 'Primary recommended F0 pitch tracker in RVC v2 for clean singing and speech pitch contours.',
    dependentFeatures: ['Voice Conversion', 'Batch Voice Conversion', 'Real-Time Voice Conversion', 'Feature & Pitch Extraction'],
    requiredVersionRange: 'v2023.08 (181 MB)',
    downloadSourceLabel: 'HuggingFace · lj1995/VoiceConversionWebUI',
    downloadSourceUrl: 'https://huggingface.co/lj1995/VoiceConversionWebUI/resolve/main/rmvpe.pt',
    downloadSizeLabel: '181.2 MB',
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
    requiredVersionRange: '>= 1.7.3, <= 1.8.0',
    downloadSourceLabel: 'PyPI (pypi.org/project/faiss-cpu)',
    downloadSourceUrl: 'https://pypi.org/project/faiss-cpu/',
    downloadSizeLabel: '26.8 MB',
    destinationPath: './venv/lib/site-packages/faiss/',
  },
  {
    id: 'pitch-extractors-pack',
    name: 'PyWorld, TorchCrepe & Parselmouth',
    category: 'Voice Conversion',
    importance: 'required',
    shortDescription: 'Classical and neural F0 extraction libraries (pm, harvest, dio, crepe).',
    whyRequired: 'Provides fallback and specialized pitch algorithms selectable in Inference and Training.',
    dependentFeatures: ['Voice Conversion', 'Feature & Pitch Extraction', 'Real-Time Voice Conversion'],
    requiredVersionRange: 'pyworld>=0.3.4 · torchcrepe>=0.0.20',
    downloadSourceLabel: 'PyPI (pypi.org)',
    downloadSourceUrl: 'https://pypi.org/simple/',
    downloadSizeLabel: '42.0 MB',
    destinationPath: './venv/lib/site-packages/',
  },

  /* 3. Model Training */
  {
    id: 'pretrained-v2-f0',
    name: 'RVC v2 Pretrained Base Weights (F0)',
    category: 'Model Training',
    importance: 'required',
    shortDescription: 'Generator & Discriminator base checkpoints (f0G/f0D 32k, 40k, 48k).',
    whyRequired: 'Required starting weights for fine-tuning custom RVC v2 pitch-guided voice models.',
    dependentFeatures: ['Model Training'],
    requiredVersionRange: 'RVC v2 (32k / 40k / 48k)',
    downloadSourceLabel: 'HuggingFace · lj1995/VoiceConversionWebUI',
    downloadSourceUrl: 'https://huggingface.co/lj1995/VoiceConversionWebUI/tree/main/pretrained_v2',
    downloadSizeLabel: '662.0 MB',
    destinationPath: './assets/pretrained_v2/',
  },
  {
    id: 'training-toolkit',
    name: 'TensorBoard & SciPy Training Utilities',
    category: 'Model Training',
    importance: 'recommended',
    shortDescription: 'Loss telemetry logging, mel-spectrogram validation, and optimizer utilities.',
    whyRequired: 'Logs generator/discriminator/KL losses during training and supports dataset slicing.',
    dependentFeatures: ['Model Training', 'Dataset Preparation'],
    requiredVersionRange: 'tensorboard>=2.13 · scipy>=1.10',
    downloadSourceLabel: 'PyPI (pypi.org)',
    downloadSourceUrl: 'https://pypi.org/project/tensorboard/',
    downloadSizeLabel: '54.5 MB',
    destinationPath: './venv/lib/site-packages/tensorboard/',
  },

  /* 4. GPU Acceleration */
  {
    id: 'cuda-pytorch-wheel',
    name: 'NVIDIA CUDA 12.x & cuDNN Runtime',
    category: 'GPU Acceleration',
    importance: 'hardware_specific',
    shortDescription: 'CUDA 12.4 tensor acceleration and cuDNN kernels for NVIDIA GPUs.',
    whyRequired: 'Accelerates RVC inference by 15x–40x and enables multi-epoch GPU model training.',
    dependentFeatures: ['Voice Conversion', 'Model Training', 'Real-Time Voice Conversion', 'Audio Separation (UVR5)'],
    requiredVersionRange: 'CUDA 11.8 or 12.1–12.4 · Driver >= 530',
    downloadSourceLabel: 'PyTorch CUDA Wheel Index (cu124)',
    downloadSourceUrl: 'https://download.pytorch.org/whl/cu124',
    downloadSizeLabel: '2.35 GB',
    destinationPath: './venv/lib/site-packages/nvidia/',
    supportedBackends: ['cuda'],
    supportedOs: ['windows', 'linux'],
    supportedArch: ['x86_64'],
  },
  {
    id: 'rocm-pytorch-wheel',
    name: 'AMD ROCm HIP Runtime (Linux)',
    category: 'GPU Acceleration',
    importance: 'hardware_specific',
    shortDescription: 'ROCm 6.x HIP tensor kernels for supported AMD Radeon GPUs on Linux.',
    whyRequired: 'Enables native PyTorch GPU acceleration for inference and training on AMD Linux systems.',
    dependentFeatures: ['Voice Conversion', 'Model Training', 'Real-Time Voice Conversion'],
    requiredVersionRange: 'ROCm >= 6.0 (Linux x86_64)',
    downloadSourceLabel: 'PyTorch ROCm Wheel Index (rocm6.1)',
    downloadSourceUrl: 'https://download.pytorch.org/whl/rocm6.1',
    downloadSizeLabel: '2.78 GB',
    destinationPath: './venv/lib/site-packages/torch/',
    supportedBackends: ['rocm'],
    supportedOs: ['linux'],
    supportedArch: ['x86_64'],
  },
  {
    id: 'directml-runtime',
    name: 'DirectML Acceleration (torch-directml / ONNX)',
    category: 'GPU Acceleration',
    importance: 'hardware_specific',
    shortDescription: 'DirectX 12 GPU acceleration for AMD Radeon & Intel Arc on Windows.',
    whyRequired: 'Provides hardware-accelerated voice conversion on Windows systems without NVIDIA CUDA.',
    dependentFeatures: ['Voice Conversion', 'Real-Time Voice Conversion', 'Model Export & Conversion'],
    requiredVersionRange: 'torch-directml>=0.2.3 · onnxruntime-directml>=1.18',
    downloadSourceLabel: 'PyPI · Microsoft DirectML',
    downloadSourceUrl: 'https://pypi.org/project/torch-directml/',
    downloadSizeLabel: '94.0 MB',
    destinationPath: './venv/lib/site-packages/onnxruntime/',
    supportedBackends: ['directml', 'xpu'],
    supportedOs: ['windows'],
    supportedArch: ['x86_64'],
  },
  {
    id: 'apple-mps-runtime',
    name: 'Apple Silicon Metal (MPS) Accelerate',
    category: 'GPU Acceleration',
    importance: 'hardware_specific',
    shortDescription: 'Metal Performance Shaders backend with automatic CPU fallback flags for macOS arm64.',
    whyRequired: 'Uses Apple M-series GPU cores for RVC inference and RMVPE pitch estimation.',
    dependentFeatures: ['Voice Conversion', 'Real-Time Voice Conversion', 'Audio Separation (UVR5)'],
    requiredVersionRange: 'macOS >= 13.0 · PyTorch >= 2.1 MPS',
    downloadSourceLabel: 'Built into PyTorch macOS arm64',
    downloadSourceUrl: 'https://pytorch.org/docs/stable/notes/mps.html',
    downloadSizeLabel: 'Included in PyTorch',
    destinationPath: './venv/lib/site-packages/torch/backends/mps/',
    supportedBackends: ['mps'],
    supportedOs: ['macos'],
    supportedArch: ['arm64'],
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
    requiredVersionRange: '>= 5.1 (FFmpeg + FFprobe)',
    downloadSourceLabel: 'GitHub · BtbN/FFmpeg-Builds & System Package',
    downloadSourceUrl: 'https://github.com/BtbN/FFmpeg-Builds/releases',
    downloadSizeLabel: '132.0 MB',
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
    requiredVersionRange: 'librosa==0.9.2 · soundfile>=0.12.1',
    downloadSourceLabel: 'PyPI (pypi.org)',
    downloadSourceUrl: 'https://pypi.org/project/librosa/',
    downloadSizeLabel: '19.6 MB',
    destinationPath: './venv/lib/site-packages/librosa/',
  },

  /* 6. Real-Time Voice Conversion */
  {
    id: 'sounddevice-portaudio',
    name: 'SoundDevice & PortAudio Host Bindings',
    category: 'Real-Time Voice Conversion',
    importance: 'required',
    shortDescription: 'Low-latency WASAPI, ASIO, CoreAudio, and ALSA audio stream I/O library.',
    whyRequired: 'Captures microphone buffers and routes converted speech to virtual/output audio devices.',
    dependentFeatures: ['Real-Time Voice Conversion'],
    requiredVersionRange: 'sounddevice>=0.4.6 · PortAudio v19',
    downloadSourceLabel: 'PyPI (pypi.org/project/sounddevice)',
    downloadSourceUrl: 'https://pypi.org/project/sounddevice/',
    downloadSizeLabel: '3.8 MB',
    destinationPath: './venv/lib/site-packages/sounddevice/',
  },
  {
    id: 'fcpe-realtime-weights',
    name: 'FCPE Fast Pitch Model (fcpe.pt)',
    category: 'Real-Time Voice Conversion',
    importance: 'optional',
    shortDescription: 'Fast Context-based Pitch Estimation optimized for ultra-low-latency live streams.',
    whyRequired: 'Optional pitch extractor that lowers frame inference latency below 20ms in Real-Time mode.',
    dependentFeatures: ['Real-Time Voice Conversion', 'Voice Conversion'],
    requiredVersionRange: 'torchfcpe>=0.0.4 (40 MB)',
    downloadSourceLabel: 'HuggingFace · RVC-Boss/FCPE',
    downloadSourceUrl: 'https://huggingface.co/datasets/Sydd/FCPE',
    downloadSizeLabel: '41.4 MB',
    destinationPath: './assets/fcpe/fcpe.pt',
  },

  /* 7. Optional Models and Extensions */
  {
    id: 'uvr5-weights-pack',
    name: 'UVR5 Vocal & De-Echo Separation Pack',
    category: 'Optional Models and Extensions',
    importance: 'optional',
    shortDescription: 'HP2, HP3, HP5 vocal isolation and VR-DeEcho/DeReverb neural weights.',
    whyRequired: 'Required only when using the Audio Separation (UVR5) workspace to isolate dry vocals.',
    dependentFeatures: ['Audio Separation (UVR5)'],
    requiredVersionRange: 'UVR5 VR-Arch v5',
    downloadSourceLabel: 'HuggingFace · lj1995/VoiceConversionWebUI/uvr5_weights',
    downloadSourceUrl: 'https://huggingface.co/lj1995/VoiceConversionWebUI/tree/main/uvr5_weights',
    downloadSizeLabel: '418.0 MB',
    destinationPath: './assets/uvr5_weights/',
  },
  {
    id: 'onnx-exporter-pack',
    name: 'ONNX & ONNXRuntime Export Bridge',
    category: 'Optional Models and Extensions',
    importance: 'optional',
    shortDescription: 'ONNX graph exporter and runtime verifier for portable .onnx RVC deployment.',
    whyRequired: 'Needed only if exporting .pth models to .onnx or running ONNX-accelerated inference.',
    dependentFeatures: ['Model Export & Conversion', 'Real-Time Voice Conversion'],
    requiredVersionRange: 'onnx>=1.15 · onnxruntime>=1.18',
    downloadSourceLabel: 'PyPI (pypi.org/project/onnxruntime)',
    downloadSourceUrl: 'https://pypi.org/project/onnxruntime/',
    downloadSizeLabel: '38.2 MB',
    destinationPath: './venv/lib/site-packages/onnx/',
  },
];

export function evaluateDependencyForProfile(
  item: DependencyCatalogItem,
  profile: SystemProfile
): DependencyRuntimeView {
  // Unprobed honest default: never fake detected versions or installation success.
  if (!profile.isProbed) {
    const isHwSpecific = item.importance === 'hardware_specific';
    return {
      item,
      statusIndicator: item.importance === 'optional' ? 'Optional' : 'Missing',
      lifecycleState: 'not_installed',
      detectedVersion: 'Awaiting Phase 2 probe',
      compatibilityNote: isHwSpecific
        ? 'Requires system probe to determine GPU/OS applicability.'
        : 'Pending Phase 2 local environment verification.',
      isRelevantToHardware: true,
      downloadProgress: 0,
      installProgress: 0,
      verificationStatus: 'Awaiting Backend',
    };
  }

  // Evaluate hardware/OS relevance for hardware-specific packages
  const backendMatch =
    !item.supportedBackends || item.supportedBackends.includes(profile.acceleratorBackend);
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
      downloadProgress: 0,
      installProgress: 0,
      verificationStatus: 'Awaiting Backend',
    };
  }

  // Deterministic preview mapping per profile (UI preview only)
  if (profile.id === 'win-nvidia') {
    if (item.id === 'python-runtime') {
      return makeView(item, 'Installed', 'installed', '3.10.11', 'Matches Windows x86_64 venv.', true);
    }
    if (item.id === 'pytorch-core') {
      return makeView(item, 'Installed', 'installed', '2.4.1+cu124', 'CUDA 12.4 wheel verified.', true);
    }
    if (item.id === 'cuda-pytorch-wheel') {
      return makeView(item, 'Installed', 'installed', 'CUDA 12.4 / cuDNN 9.1', 'RTX 4090 Tensor Cores active.', true);
    }
    if (item.id === 'ffmpeg-ffprobe') {
      return makeView(item, 'Installed', 'installed', '7.0.2', 'Both ffmpeg and ffprobe detected.', true);
    }
    if (item.id === 'hubert-base') {
      return makeView(item, 'Installed', 'installed', 'SHA-256 verified', 'Ready for v1/v2 inference.', true);
    }
    if (item.id === 'rmvpe-weights') {
      return makeView(
        item,
        'Update Available',
        'update_available',
        'v2023.06 (Outdated)',
        'Newer v2023.08 weights reduce octave jitter.',
        true
      );
    }
    if (item.id === 'uvr5-weights-pack') {
      return makeView(
        item,
        'Optional',
        'ready_to_install',
        'Not installed',
        'Optional: install only if using UVR5 Vocal Separation.',
        true
      );
    }
  }

  if (profile.id === 'linux-amd') {
    if (item.id === 'python-runtime' || item.id === 'pytorch-core' || item.id === 'ffmpeg-ffprobe') {
      return makeView(item, 'Installed', 'installed', 'Verified', 'Compatible with Ubuntu 24.04 x86_64.', true);
    }
    if (item.id === 'rocm-pytorch-wheel') {
      return makeView(
        item,
        'Installed',
        'installed',
        'ROCm 6.1.2 (gfx1100)',
        'HIP kernels active for RX 7900 XTX.',
        true
      );
    }
    if (item.id === 'hubert-base') {
      return makeView(item, 'Missing', 'ready_to_install', 'Not found', 'Required for voice conversion.', true);
    }
  }

  if (profile.id === 'win-intel') {
    if (item.id === 'ffmpeg-ffprobe') {
      return makeView(
        item,
        'Missing',
        'ready_to_install',
        'Not found in PATH',
        'Required for WAV/FLAC/MP3 decoding & export.',
        true
      );
    }
    if (item.id === 'directml-runtime') {
      return makeView(
        item,
        'Missing',
        'ready_to_install',
        'Not installed',
        'Recommended for Intel Arc DirectML acceleration on Windows.',
        true
      );
    }
    if (item.id === 'pretrained-v2-f0') {
      return makeView(
        item,
        'Incompatible',
        'compatibility_error',
        'Training limited on DirectML',
        'PyTorch DirectML does not support full VITS backward training kernels; inference works cleanly.',
        true,
        'DirectML backend lacks sparse/complex backward ops required by HiFi-GAN discriminator training.'
      );
    }
  }

  if (profile.id === 'macos-arm64') {
    if (
      item.id === 'python-runtime' ||
      item.id === 'pytorch-core' ||
      item.id === 'apple-mps-runtime' ||
      item.id === 'ffmpeg-ffprobe' ||
      item.id === 'hubert-base' ||
      item.id === 'rmvpe-weights'
    ) {
      return makeView(
        item,
        'Installed',
        'installed',
        'arm64 MPS Verified',
        'Apple Silicon native arm64 build active.',
        true
      );
    }
  }

  if (profile.id === 'linux-cpu') {
    if (item.id === 'python-runtime' || item.id === 'ffmpeg-ffprobe' || item.id === 'hubert-base') {
      return makeView(item, 'Installed', 'installed', 'x86_64 CPU', 'Verified CPU build.', true);
    }
    if (item.id === 'pytorch-core') {
      return makeView(
        item,
        'Installed',
        'installed',
        '2.4.1+cpu (oneDNN)',
        'CPU-only configuration active (FP32 forced).',
        true
      );
    }
    if (item.id === 'pretrained-v2-f0') {
      return makeView(
        item,
        'Optional',
        'not_installed',
        'Not installed',
        'CPU-only machine: model training is possible but significantly slower without a GPU.',
        true
      );
    }
  }

  // Fallback for preview profiles
  return {
    item,
    statusIndicator: item.importance === 'optional' ? 'Optional' : 'Missing',
    lifecycleState: item.importance === 'optional' ? 'not_installed' : 'ready_to_install',
    detectedVersion: 'Not installed',
    compatibilityNote: `Compatible with ${profile.osVersion}.`,
    isRelevantToHardware: true,
    downloadProgress: 0,
    installProgress: 0,
    verificationStatus: 'Awaiting Backend',
  };
}

function makeView(
  item: DependencyCatalogItem,
  statusIndicator: DependencyStatusIndicator,
  lifecycleState: DependencyLifecycleState,
  detectedVersion: string,
  compatibilityNote: string,
  isRelevantToHardware: boolean,
  errorDetails?: string
): DependencyRuntimeView {
  const verificationStatus: VerificationStatus =
    lifecycleState === 'installed'
      ? 'Verified (SHA-256 & Import OK)'
      : lifecycleState === 'compatibility_error'
      ? 'Incompatible Build'
      : 'Awaiting Backend';

  return {
    item,
    statusIndicator,
    lifecycleState,
    detectedVersion,
    compatibilityNote,
    isRelevantToHardware,
    downloadProgress: lifecycleState === 'installed' ? 100 : 0,
    installProgress: lifecycleState === 'installed' ? 100 : 0,
    verificationStatus,
    errorDetails,
  };
}

/**
 * Generates an explicit 8-state visual gallery across the first 8 catalog items
 * for Phase 1 UI design review. Never presented as live system detection.
 */
export function applyEightStateShowcase(
  views: DependencyRuntimeView[],
  locale: 'en' | 'fa' = 'en'
): DependencyRuntimeView[] {
  const isFa = locale === 'fa';
  const states: Array<{
    state: DependencyLifecycleState;
    indicator: DependencyStatusIndicator;
    dl: number;
    inst: number;
    ver: VerificationStatus;
    detected: string;
    note: string;
    err?: string;
  }> = [
    {
      state: 'not_installed',
      indicator: 'Missing',
      dl: 0,
      inst: 0,
      ver: 'Awaiting Backend',
      detected: isFa ? 'نصب نشده' : 'Not installed',
      note: isFa
        ? 'وضعیت ۱/۸ · نصب نشده — بسته در پوشه مقصد وجود ندارد.'
        : 'State 1/8 · Not installed — package absent from target directory.',
    },
    {
      state: 'ready_to_install',
      indicator: 'Missing',
      dl: 0,
      inst: 0,
      ver: 'Awaiting Backend',
      detected: isFa ? 'کش شده / آماده' : 'Cached / Ready',
      note: isFa
        ? 'وضعیت ۲/۸ · آماده نصب — منبع تأیید شده و سازگار است.'
        : 'State 2/8 · Ready to install — source verified and compatible.',
    },
    {
      state: 'downloading',
      indicator: 'Missing',
      dl: 64,
      inst: 0,
      ver: 'Pending Verification',
      detected: isFa ? 'دریافت 121.3 / 189.6 MB' : 'Fetching 121.3 / 189.6 MB',
      note: isFa
        ? 'وضعیت ۳/۸ · در حال دانلود — دریافت فایل از مخزن بالادستی.'
        : 'State 3/8 · Downloading — streaming artifact from upstream repository.',
    },
    {
      state: 'installing',
      indicator: 'Missing',
      dl: 100,
      inst: 72,
      ver: 'Pending Verification',
      detected: isFa ? 'استخراج و پیونددهی' : 'Unpacking & linking',
      note: isFa
        ? 'وضعیت ۴/۸ · در حال نصب — بررسی پکیج/وزن‌ها و به‌روزرسانی محیط.'
        : 'State 4/8 · Installing — verifying wheel/weights and updating environment.',
    },
    {
      state: 'installed',
      indicator: 'Installed',
      dl: 100,
      inst: 100,
      ver: 'Verified (SHA-256 & Import OK)',
      detected: isFa ? 'تأیید و فعال' : 'Verified active',
      note: isFa
        ? 'وضعیت ۵/۸ · با موفقیت نصب شد — هش و ایمپورت زمان اجرا تأیید شدند.'
        : 'State 5/8 · Successfully installed — checksum and runtime import passed.',
    },
    {
      state: 'failed',
      indicator: 'Missing',
      dl: 100,
      inst: 38,
      ver: 'Verification Failed',
      detected: isFa ? 'نصب متوقف شد' : 'Install aborted',
      note: isFa
        ? 'وضعیت ۶/۸ · نصب ناموفق — جزئیات خطا را بررسی کرده یا دوباره تلاش کنید.'
        : 'State 6/8 · Installation failed — inspect error details or retry.',
      err: isFa
        ? 'عدم تطابق هش SHA-256 پس از استخراج (انتظار 8f4c...a91b، دریافت 3d10...77e2). دانلود را تکرار کنید یا آینه را تغییر دهید.'
        : 'SHA-256 checksum mismatch after extraction (expected 8f4c...a91b, got 3d10...77e2). Retry download or switch mirror.',
    },
    {
      state: 'update_available',
      indicator: 'Update Available',
      dl: 0,
      inst: 0,
      ver: 'Verified (SHA-256 & Import OK)',
      detected: isFa ? 'v0.3.2 نصب‌شده (v0.3.5 موجود)' : 'v0.3.2 installed (v0.3.5 available)',
      note: isFa
        ? 'وضعیت ۷/۸ · به‌روزرسانی موجود — نسخه سازگار جدیدتر منتشر شده است.'
        : 'State 7/8 · Update available — newer compatible release published.',
    },
    {
      state: 'compatibility_error',
      indicator: 'Incompatible',
      dl: 0,
      inst: 0,
      ver: 'Incompatible Build',
      detected: isFa ? 'عدم تطابق CUDA 11.7 با درایور 12.4' : 'CUDA 11.7 vs Driver 12.4 mismatch',
      note: isFa
        ? 'وضعیت ۸/۸ · خطای سازگاری — بیلد نصب‌شده با زمان اجرای فعال هم‌خوانی ندارد.'
        : 'State 8/8 · Compatibility error — installed build does not match active runtime.',
      err: isFa
        ? 'پکیج cu117 شناسایی‌شده نیازمند درایور NVIDIA >= 515 با زمان اجرای CUDA 11 است، اما محیط CUDA 12.4 را گزارش می‌دهد.'
        : 'Detected cu117 wheel requires NVIDIA driver >= 515 with matching CUDA 11 runtime, but environment reports CUDA 12.4.',
    },
  ];

  return views.map((view, idx) => {
    if (idx >= states.length) return view;
    const spec = states[idx];
    return {
      ...view,
      lifecycleState: spec.state,
      statusIndicator: spec.indicator,
      downloadProgress: spec.dl,
      installProgress: spec.inst,
      verificationStatus: spec.ver,
      detectedVersion: spec.detected,
      compatibilityNote: spec.note,
      isRelevantToHardware: true,
      errorDetails: spec.err,
    };
  });
}
