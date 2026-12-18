import {
  AudioOutputFormat,
  PitchMethod,
  RvcSampleRate,
  RvcVersion,
  TrainingPitchMethod,
} from '../types/rvc';

export const PITCH_METHODS: Array<{
  value: PitchMethod;
  label: string;
  description: string;
}> = [
  {
    value: 'rmvpe',
    label: 'RMVPE (Recommended)',
    description: 'Deep vocal pitch estimation; crisp speech and singing F0 with low artifacts.',
  },
  {
    value: 'fcpe',
    label: 'FCPE (Fast Context)',
    description: 'Ultra-low-latency neural pitch estimation suited for real-time and fast batch runs.',
  },
  {
    value: 'pm',
    label: 'PM (Parselmouth)',
    description: 'Fast CPU Praat autocorrelation estimator; lowest compute overhead.',
  },
];

export const TRAINING_PITCH_METHODS: Array<{
  value: TrainingPitchMethod;
  label: string;
}> = [
  {value: 'rmvpe_gpu', label: 'rmvpe_gpu (Recommended on GPU)'},
  {value: 'rmvpe', label: 'rmvpe (CPU/Single)'},
  {value: 'pm', label: 'pm (Fast CPU)'},
];

export const SAMPLE_RATES: Array<{value: RvcSampleRate; label: string}> = [
  {value: '32k', label: '32k (32,000 Hz)'},
  {value: '40k', label: '40k (40,000 Hz · RVC v2 Standard)'},
  {value: '48k', label: '48k (48,000 Hz · Studio High-Band)'},
];

export const RVC_VERSIONS: Array<{value: RvcVersion; label: string}> = [
  {value: 'v2', label: 'v2 (768-dim HuBERT · Recommended)'},
  {value: 'v1', label: 'v1 (256-dim HuBERT · Legacy)'},
];

export const RESAMPLE_RATES: Array<{value: number; label: string}> = [
  {value: 0, label: '0 (Keep model native sample rate)'},
  {value: 16000, label: '16,000 Hz'},
  {value: 32000, label: '32,000 Hz'},
  {value: 40000, label: '40,000 Hz'},
  {value: 44100, label: '44,100 Hz (CD Standard)'},
  {value: 48000, label: '48,000 Hz (Broadcast / DAW)'},
];

export const OUTPUT_FORMATS: AudioOutputFormat[] = ['wav', 'flac', 'mp3', 'm4a'];

export const UVR5_MODELS: Array<{value: string; label: string; category: string}> = [
  {
    value: 'vocals-bs-roformer-368',
    label: 'BS Roformer 368 — Vocal / instrumental separation',
    category: 'Vocal Separation',
  },
  {
    value: 'vocals-bs-roformer-317',
    label: 'BS Roformer 317 — Aggressive vocal isolation',
    category: 'Lead Isolation',
  },
  {
    value: 'karaoke-mel-roformer-10.1956',
    label: 'Mel Roformer Karaoke — Main vocal / backing',
    category: 'Karaoke',
  },
  {
    value: 'dereverb-less-aggressive-18.8050',
    label: 'Mel Roformer — Gentle de-reverb',
    category: 'De-Reverb',
  },
  {
    value: 'dereverb-anvuew-19.1729',
    label: 'Mel Roformer — Aggressive de-reverb',
    category: 'De-Reverb',
  },
];

export const PRETRAINED_WEIGHT_OPTIONS = {
  v2: {
    '32k': {
      f0: {
        G: 'assets/pretrained_v2/f0G32k.pth',
        D: 'assets/pretrained_v2/f0D32k.pth',
      },
      noF0: {
        G: 'assets/pretrained_v2/G32k.pth',
        D: 'assets/pretrained_v2/D32k.pth',
      },
    },
    '40k': {
      f0: {
        G: 'assets/pretrained_v2/f0G40k.pth',
        D: 'assets/pretrained_v2/f0D40k.pth',
      },
      noF0: {
        G: 'assets/pretrained_v2/G40k.pth',
        D: 'assets/pretrained_v2/D40k.pth',
      },
    },
    '48k': {
      f0: {
        G: 'assets/pretrained_v2/f0G48k.pth',
        D: 'assets/pretrained_v2/f0D48k.pth',
      },
      noF0: {
        G: 'assets/pretrained_v2/G48k.pth',
        D: 'assets/pretrained_v2/D48k.pth',
      },
    },
  },
  v1: {
    '32k': {
      f0: {
        G: 'assets/pretrained/f0G32k.pth',
        D: 'assets/pretrained/f0D32k.pth',
      },
      noF0: {
        G: 'assets/pretrained/G32k.pth',
        D: 'assets/pretrained/D32k.pth',
      },
    },
    '40k': {
      f0: {
        G: 'assets/pretrained/f0G40k.pth',
        D: 'assets/pretrained/f0D40k.pth',
      },
      noF0: {
        G: 'assets/pretrained/G40k.pth',
        D: 'assets/pretrained/D40k.pth',
      },
    },
    '48k': {
      f0: {
        G: 'assets/pretrained/f0G48k.pth',
        D: 'assets/pretrained/f0D48k.pth',
      },
      noF0: {
        G: 'assets/pretrained/G48k.pth',
        D: 'assets/pretrained/D48k.pth',
      },
    },
  },
};
