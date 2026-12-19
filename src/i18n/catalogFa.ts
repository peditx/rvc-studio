import {AppLocale} from './translations';

export const PITCH_METHODS_FA: Record<string, {label: string; description: string; sublabel: string}> = {
  rmvpe: {
    label: 'RMVPE (پیشنهادی)',
    description: 'تخمین عصبی دقیق گام آواز و گفتار با حداقل نویز و خطا.',
    sublabel: 'استاندارد آواز',
  },
  fcpe: {
    label: 'FCPE (بسیار سریع)',
    description: 'تخمین گام فوق‌سریع با تأخیر بسیار کم، مناسب استریم زنده و پردازش دسته‌ای.',
    sublabel: 'تأخیر بسیار کم',
  },
  crepe: {
    label: 'CREPE',
    description: 'ردیاب گام CNN با دقت بالا و طول گام (Hop Length) قابل تنظیم.',
    sublabel: 'دقت ویبراتو',
  },
  harvest: {
    label: 'Harvest',
    description: 'الگوریتم کلاسیک دقیق F0 با پشتیبانی از فیلتر میانه برای نرم‌سازی گام.',
    sublabel: 'الگوریتم کلاسیک',
  },
  pm: {
    label: 'PM (Parselmouth)',
    description: 'تخمین سریع روی CPU با حداقل مصرف منابع پردازشی.',
    sublabel: 'سریع روی CPU',
  },
};

export const TRAINING_PITCH_METHODS_FA: Record<string, string> = {
  rmvpe_gpu: 'rmvpe_gpu (پیشنهادی روی کارت گرافیک)',
  rmvpe: 'rmvpe (پردازشگر CPU / تکی)',
  harvest: 'harvest (چندنخی روی CPU)',
  pm: 'pm (سریع روی CPU)',
  dio: 'dio (قدیمی روی CPU)',
};

export const SAMPLE_RATES_FA: Record<string, string> = {
  '32k': '32k (۳۲,۰۰۰ هرتز)',
  '40k': '40k (۴۰,۰۰۰ هرتز · استاندارد RVC v2)',
  '48k': '48k (۴۸,۰۰۰ هرتز · کیفیت استودیویی)',
};

export const RVC_VERSIONS_FA: Record<string, string> = {
  v2: 'نسخه v2 (HuBERT ۷۶۸ بعدی · پیشنهادی)',
  v1: 'نسخه v1 (HuBERT ۲۵۶ بعدی · قدیمی)',
};

export const RESAMPLE_RATES_FA: Record<number, string> = {
  0: '0 (حفظ نرخ نمونه‌برداری اصلی مدل)',
  16000: '۱۶,۰۰۰ هرتز',
  32000: '۳۲,۰۰۰ هرتز',
  40000: '۴۰,۰۰۰ هرتز',
  44100: '۴۴,۱۰۰ هرتز (استاندارد CD)',
  48000: '۴۸,۰۰۰ هرتز (استودیویی / DAW)',
};

export const UVR5_MODELS_FA: Record<string, string> = {
  HP2_all_vocals: 'HP2_all_vocals — استخراج کامل صدای خواننده و هم‌خوان‌ها',
  HP3_all_vocals: 'HP3_all_vocals — جداسازی متعادل صدای اصلی و پس‌زمینه',
  HP5_only_main_vocal: 'HP5_only_main_vocal — ایزوله‌سازی صدای لید (حذف هم‌خوان‌ها)',
  'VR-DeEcho-Normal': 'VR-DeEcho-Normal — حذف اکو و دیلی معمولی محیط',
  'VR-DeEcho-Aggressive': 'VR-DeEcho-Aggressive — حذف شدید اکو برای ضبط‌های خیس',
  'VR-DeEcho-DeReverb': 'VR-DeEcho-DeReverb — حذف همزمان اکو و ریورب اتاق',
  onnx_dereverb_By_FoxJoy: 'onnx_dereverb_By_FoxJoy — حذف ریورب با شفافیت بالا (MDX-Net ONNX)',
};

export const SYSTEM_PROFILE_LABELS_FA: Record<string, string> = {
  unprobed: 'پیش‌فرض (در انتظار بررسی سخت‌افزار فاز ۲)',
  'win-nvidia': 'پیش‌نمایش: Windows 11 · NVIDIA RTX 4090 (CUDA 12.4)',
  'linux-amd': 'پیش‌نمایش: Linux · AMD Radeon RX 7900 XTX (ROCm 6.1)',
  'win-intel': 'پیش‌نمایش: Windows 11 · Intel Arc A770 (DirectML / XPU)',
  'macos-arm64': 'پیش‌نمایش: macOS 15 · Apple M3 Max (MPS)',
  'linux-cpu': 'پیش‌نمایش: Linux · ایستگاه کاری فقط CPU (بدون GPU مجزا)',
};

export interface DependencyFaText {
  name: string;
  shortDescription: string;
  whyRequired: string;
  downloadSourceLabel: string;
}

export const DEPENDENCY_CATALOG_FA: Record<string, DependencyFaText> = {
  'python-runtime': {
    name: 'موتور اجرای پایتون (CPython)',
    shortDescription: 'مفسر پایتون که در اولین اجرا دانلود می‌شود و اسکریپت‌های RVC درون آن اجرا می‌گردند.',
    whyRequired: 'تمام مراحل استنتاج، پیش‌پردازش و آموزش RVC درون موتور پایتون ۳.۱۲ دانلودشده در اولین اجرا انجام می‌شوند.',
    downloadSourceLabel: 'astral-sh/python-build-standalone (اولین اجرا)',
  },
  'pytorch-core': {
    name: 'هسته PyTorch و TorchAudio',
    shortDescription: 'موتور پردازش تانسور و ابزارهای اسپکتروگرام صوتی مورد استفاده در کل RVC.',
    whyRequired: 'استخراج ویژگی HuBERT، سنتز صدا، RMVPE و گراف آموزش VITS همگی روی PyTorch اجرا می‌شوند.',
    downloadSourceLabel: 'مخزن رسمی PyTorch (download.pytorch.org)',
  },
  'fairseq-core': {
    name: 'Transformers (بارگذاری HuBERT)',
    shortDescription: 'موتور Hugging Face Transformers برای بارگذاری استخراج‌کننده ویژگی HuBERT.',
    whyRequired: 'تبدیل گفتار ورودی به بردارهای آکوستیک HuBERT (۲۵۶ بعدی v1 / ۷۶۸ بعدی v2).',
    downloadSourceLabel: 'مخزن PyPI (transformers)',
  },
  'hubert-base': {
    name: 'وزن‌های پایه HuBERT (hubert_base.pt)',
    shortDescription: 'مدل رمزگذار آکوستیک پایه ContentVec / HuBERT.',
    whyRequired: 'استخراج محتوای آوایی از صدای ورودی بدون وابستگی به هویت گوینده اصلی.',
    downloadSourceLabel: 'HuggingFace · lj1995/VoiceConversionWebUI',
  },
  'rmvpe-weights': {
    name: 'تخمین‌گر گام RMVPE (rmvpe.pt)',
    shortDescription: 'مدل مقاوم تشخیص گام آواز در فایل‌های چندصدایی و نویزدار.',
    whyRequired: 'بهترین و پیشنهادی‌ترین روش استخراج فرکانس پایه (F0) برای آواز و گفتار تمیز در RVC v2.',
    downloadSourceLabel: 'HuggingFace · lj1995/VoiceConversionWebUI',
  },
  'faiss-index': {
    name: 'موتور جستجوی برداری Faiss (faiss-cpu)',
    shortDescription: 'موتور جستجوی نزدیک‌ترین همسایه برای تطبیق رنگ صدا از فایل‌های .index.',
    whyRequired: 'بارگذاری و جستجوی بانک ویژگی‌های .index هنگام تبدیل صدا و ساخت IndexIVFFlat پس از آموزش.',
    downloadSourceLabel: 'مخزن PyPI (faiss-cpu)',
  },
  'pitch-extractors-pack': {
    name: 'بسته PyWorld، TorchCrepe و Parselmouth',
    shortDescription: 'کتابخانه‌های کلاسیک و عصبی استخراج F0 شامل pm، harvest، dio و crepe.',
    whyRequired: 'تأمین الگوریتم‌های جایگزین و تخصصی گام صدا در بخش‌های تبدیل و آموزش مدل.',
    downloadSourceLabel: 'مخزن PyPI',
  },
  'pretrained-v2-f0': {
    name: 'وزن‌های پایه پیش‌آموزش‌دیده RVC v2 (با F0)',
    shortDescription: 'چک‌پوینت‌های پایه Generator و Discriminator در نرخ‌های 32k، 40k و 48k.',
    whyRequired: 'وزن‌های شروع ضروری برای تنظیم دقیق (Fine-Tuning) مدل‌های جدید RVC v2.',
    downloadSourceLabel: 'HuggingFace · pretrained_v2',
  },
  'training-toolkit': {
    name: 'ابزارهای آموزش TensorBoard و SciPy',
    shortDescription: 'ثبت نمودارهای خطای آموزش، ارزیابی مل‌اسپکتروگرام و ابزارهای بهینه‌ساز.',
    whyRequired: 'نمایش تلفات Generator/Discriminator/KL هنگام آموزش و پشتیبانی از برش دیتاست.',
    downloadSourceLabel: 'مخزن PyPI (tensorboard)',
  },
  'cuda-pytorch-wheel': {
    name: 'شتاب‌دهنده NVIDIA CUDA 12.x و cuDNN',
    shortDescription: 'هسته‌های پردازش موازی CUDA 12.4 و cuDNN برای کارت‌های گرافیک انویدیا.',
    whyRequired: 'افزایش ۱۵ تا ۴۰ برابری سرعت تبدیل صدا و امکان آموزش مدل در تعداد ایپاک بالا.',
    downloadSourceLabel: 'شاخص PyTorch CUDA (cu124)',
  },
  'rocm-pytorch-wheel': {
    name: 'محیط اجرای AMD ROCm HIP (لینوکس)',
    shortDescription: 'هسته‌های تانسوری ROCm 6.x برای کارت‌های گرافیک پشتیبانی‌شده AMD Radeon در لینوکس.',
    whyRequired: 'فعال‌سازی شتاب‌دهی بومی PyTorch روی GPUهای AMD در سیستم‌عامل لینوکس.',
    downloadSourceLabel: 'شاخص PyTorch ROCm (rocm6.1)',
  },
  'directml-runtime': {
    name: 'شتاب‌دهنده DirectML (torch-directml / ONNX)',
    shortDescription: 'شتاب‌دهی گرافیکی DirectX 12 برای کارت‌های AMD Radeon و Intel Arc در ویندوز.',
    whyRequired: 'اجرای سخت‌افزاری تبدیل صدا در سیستم‌های ویندوزی فاقد کارت گرافیک NVIDIA CUDA.',
    downloadSourceLabel: 'PyPI · Microsoft DirectML',
  },
  'apple-mps-runtime': {
    name: 'شتاب‌دهنده Apple Silicon Metal (MPS)',
    shortDescription: 'بک‌اند Metal Performance Shaders با بازگشت خودکار روی CPU در مک‌های ARM64.',
    whyRequired: 'استفاده از هسته‌های گرافیکی سری Apple M برای تبدیل صدا و تخمین گام RMVPE.',
    downloadSourceLabel: 'داخلی در PyTorch نسخه macOS arm64',
  },
  'ffmpeg-ffprobe': {
    name: 'مجموعه ابزار FFmpeg و FFprobe',
    shortDescription: 'رمزگشا، نمونه‌بردار مجدد و مبدل تمام فرمت‌های صوتی (WAV، FLAC، MP3، M4A).',
    whyRequired: 'خواندن فایل‌های صوتی و تصویری ورودی و ذخیره خروجی نهایی در تمام فرمت‌ها.',
    downloadSourceLabel: 'GitHub · BtbN/FFmpeg-Builds و مخزن سیستم',
  },
  'librosa-soundfile': {
    name: 'کتابخانه‌های Librosa، SoundFile و PyAV',
    shortDescription: 'ورودی/خروجی آرایه صوتی، محاسبه پوش بلندی صدا (RMS) و فیلترهای نمونه‌برداری.',
    whyRequired: 'بارگذاری دقیق موج‌های PCM، محاسبه نرخ ترکیب RMS و برش فایل‌های دیتاست.',
    downloadSourceLabel: 'مخزن PyPI (librosa)',
  },
  'sounddevice-portaudio': {
    name: 'درایور صوتی SoundDevice و PortAudio',
    shortDescription: 'رابط جریان صوتی کم‌تأخیر برای WASAPI، ASIO، CoreAudio و ALSA.',
    whyRequired: 'دریافت بافر میکروفون و ارسال صدای تبدیل‌شده به خروجی یا کابل مجازی صدا.',
    downloadSourceLabel: 'مخزن PyPI (sounddevice)',
  },
  'fcpe-realtime-weights': {
    name: 'مدل گام فوق‌سریع FCPE (fcpe.pt)',
    shortDescription: 'مدل تخمین سریع گام بر پایه کانتکست بهینه‌شده برای استریم زنده با تأخیر بسیار کم.',
    whyRequired: 'استخراج‌گر اختیاری که تأخیر هر فریم در حالت تبدیل زنده را به زیر ۲۰ میلی‌ثانیه می‌رساند.',
    downloadSourceLabel: 'HuggingFace · RVC-Boss/FCPE',
  },
  'uvr5-weights-pack': {
    name: 'بسته وزن‌های جداسازی و حذف اکو UVR5',
    shortDescription: 'مدل‌های جداسازی وکال HP2، HP3، HP5 و مدل‌های حذف اکو و ریورب VR-DeEcho.',
    whyRequired: 'تنها هنگام استفاده از بخش جداسازی صوت (UVR5) برای ایزوله‌سازی صدای خشک خواننده لازم است.',
    downloadSourceLabel: 'HuggingFace · uvr5_weights',
  },
  'onnx-exporter-pack': {
    name: 'پل خروجی ONNX و ONNXRuntime',
    shortDescription: 'مبدل گراف ONNX و موتور اجرا برای تولید مدل‌های قابل‌حمل .onnx.',
    whyRequired: 'تنها برای تبدیل مدل‌های .pth به فرمت .onnx یا اجرای استنتاج با ONNX نیاز است.',
    downloadSourceLabel: 'مخزن PyPI (onnxruntime)',
  },
};

export function localizeUnprobedText(enValue: string, locale: AppLocale): string {
  if (locale === 'en') return enValue;
  const map: Record<string, string> = {
    'Awaiting local probe': 'در انتظار اسکن محلی',
    'AVX2 / FMA check pending': 'در انتظار بررسی AVX2 / FMA',
    'Pending probe': 'در انتظار بررسی',
    'Awaiting GPU enumeration': 'در انتظار شناسایی کارت گرافیک',
    'Connect Phase 2 probe to detect CUDA, ROCm, DirectML, XPU, or MPS.':
      'برای تشخیص CUDA، ROCm، DirectML، XPU یا MPS بررسی فاز ۲ را متصل کنید.',
    'Pending binary check': 'در انتظار بررسی فایل اجرایی',
    'Pending directory scan': 'در انتظار اسکن پوشه',
    'Awaiting Phase 2 probe': 'در انتظار اسکن فاز ۲',
    'Requires system probe to determine GPU/OS applicability.':
      'برای تشخیص سازگاری GPU و سیستم‌عامل، اسکن سیستم لازم است.',
    'Pending Phase 2 local environment verification.':
      'در انتظار تأیید محیط محلی در فاز ۲.',
    'Not applicable': 'غیرقابل استفاده در این سیستم',
    'Not installed': 'نصب نشده',
    'Not found': 'یافت نشد',
    'Not found in PATH': 'در PATH یافت نشد',
  };
  return map[enValue] ?? enValue;
}
