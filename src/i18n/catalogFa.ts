import {AppLocale} from './translations';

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
    whyRequired: 'استخراج ویژگی HuBERT، سنتز صدا، استخراج گام AstraF0 (با شتاب CPU از numba و threadpoolctl) و گراف آموزش VITS همگی روی PyTorch اجرا می‌شوند.',
    downloadSourceLabel: 'مخزن رسمی PyTorch (download.pytorch.org)',
  },
  'fairseq-core': {
    name: 'Transformers (بارگذاری HuBERT)',
    shortDescription: 'موتور Hugging Face Transformers برای بارگذاری استخراج‌کننده ویژگی HuBERT.',
    whyRequired: 'تبدیل گفتار ورودی به بردارهای آکوستیک HuBERT (۲۵۶ بعدی v1 / ۷۶۸ بعدی v2).',
    downloadSourceLabel: 'مخزن PyPI (transformers)',
  },
  'hubert-base': {
    name: 'وزن‌های پایه HuBERT (hubert_base)',
    shortDescription: 'مدل رمزگذار آکوستیک پایه ContentVec / HuBERT.',
    whyRequired: 'استخراج محتوای آوایی از صدای ورودی بدون وابستگی به هویت گوینده اصلی.',
    downloadSourceLabel: 'HuggingFace · lj1995/VoiceConversionWebUI',
  },
  'astraf0-weights': {
    name: 'وزن استخراج گام AstraF0 (astraf0.pt)',
    shortDescription: 'چک‌پوینت رسمی AstraF0 نسخه ۰.۱.۰؛ تنها استخراج‌گر گام در موتور تازه، جایگزین pm و rmvpe و fcpe.',
    whyRequired: 'برای مدل‌های دارای F0 در تبدیل صدا، تبدیل زنده و استخراج گام آموزش لازم است؛ مدل‌های بدون F0 به آن نیاز ندارند. دانلود از منبع رسمی KdaiP/AstraF0 با راستی‌آزمایی اندازه و هش انجام می‌شود.',
    downloadSourceLabel: 'GitHub · KdaiP/AstraF0 (چک‌پوینت رسمی ۰.۱.۰)',
  },
  'faiss-index': {
    name: 'موتور جستجوی برداری Faiss (faiss-cpu)',
    shortDescription: 'موتور جستجوی نزدیک‌ترین همسایه برای تطبیق رنگ صدا از فایل‌های .index.',
    whyRequired: 'بارگذاری و جستجوی بانک ویژگی‌های .index هنگام تبدیل صدا و ساخت IndexIVFFlat پس از آموزش.',
    downloadSourceLabel: 'مخزن PyPI (faiss-cpu)',
  },
  'pretrained-v2-f0': {
    name: 'وزن‌های پایه پیش‌آموزش‌دیده RVC v2 (با F0)',
    shortDescription: 'چک‌پوینت‌های پایه Generator و Discriminator در نرخ‌های 32k، 40k و 48k. فایل‌های دستی و پوشه‌ی assets ثبت‌شده‌ی پکیج رسمی RVC (کارگاه مدل ← استفاده از assets موجود RVC) درجا شناسایی می‌شوند و دوباره دانلود نمی‌شوند؛ برای دانلود همه‌ی واریانت‌های v1/v2 با F0 و بدون F0 از ریپوی رسمی upstream از بسته‌ی pretrained-all استفاده کنید.',
    whyRequired: 'وزن‌های شروع ضروری برای تنظیم دقیق (Fine-Tuning) مدل‌های جدید RVC v2.',
    downloadSourceLabel: 'HuggingFace · pretrained_v2',
  },
  'pretrained-all': {
    name: 'همه‌ی واریانت‌های پیش‌آموزش‌دیده (v1/v2، با F0 و بدون F0)',
    shortDescription: 'هر ۲۴ واریانت رسمی G/D (نسخه‌های v1 و v2، با F0 و بدون F0، در نرخ‌های 32k/40k/48k) به‌همراه بسته‌ی mute از ریپوی رسمی upstream در Hugging Face. فایل‌های دستی و پوشه‌ی assets ثبت‌شده‌ی پکیج رسمی RVC (کارگاه مدل ← استفاده از assets موجود RVC) درجا شناسایی می‌شوند و دوباره دانلود نمی‌شوند.',
    whyRequired: 'تنظیم دقیق هر ترکیب نسخه/گام از جفت پیش‌آموزش‌دیده‌ی متناظرش شروع می‌شود.',
    downloadSourceLabel: 'HuggingFace · lj1995/VoiceConversionWebUI',
  },
  'onnx-export': {
    name: 'خروجی ONNX (onnx)',
    shortDescription: 'کتابخانه‌ی گراف ONNX برای خروجی‌گرفتن و راستی‌آزمایی مدل ONNX با checker رسمی.',
    whyRequired: 'فقط برای خروجی ONNX در کارگاه مدل لازم است.',
    downloadSourceLabel: 'PyPI (pypi.org/project/onnx)',
  },
  'training-toolkit': {
    name: 'ابزارهای آموزش TensorBoard، SciPy، scikit-learn و Matplotlib',
    shortDescription: 'ثبت نمودارهای خطای آموزش، ارزیابی مل‌اسپکتروگرام و ابزارهای بهینه‌ساز.',
    whyRequired: 'ضروری: آماده‌سازی دیتاست SciPy را ایمپورت می‌کند و بدون این بسته شروع نمی‌شود؛ نمودار تلفات Generator/Discriminator/KL را هم هنگام آموزش ثبت می‌کند.',
    downloadSourceLabel: 'مخزن PyPI (tensorboard)',
  },
  'cuda-pytorch-wheel': {
    name: 'شتاب‌دهنده NVIDIA CUDA 12.x و cuDNN',
    shortDescription: 'هسته‌های پردازش موازی CUDA 12.4 و cuDNN برای کارت‌های گرافیک انویدیا.',
    whyRequired: 'افزایش ۱۵ تا ۴۰ برابری سرعت تبدیل صدا و امکان آموزش مدل در تعداد ایپاک بالا.',
    downloadSourceLabel: 'شاخص PyTorch CUDA (cu124)',
  },
  'directml-runtime': {
    name: 'شتاب‌دهنده DirectML (torch-directml)',
    shortDescription: 'شتاب‌دهی گرافیکی DirectX 12 برای کارت‌های AMD Radeon و Intel Arc در ویندوز.',
    whyRequired: 'اجرای سخت‌افزاری تبدیل صدا در سیستم‌های ویندوزی فاقد کارت گرافیک NVIDIA CUDA.',
    downloadSourceLabel: 'PyPI · Microsoft DirectML',
  },
  'ffmpeg-ffprobe': {
    name: 'مجموعه ابزار FFmpeg و FFprobe',
    shortDescription: 'رمزگشا، نمونه‌بردار مجدد و مبدل تمام فرمت‌های صوتی (WAV، FLAC، MP3، M4A).',
    whyRequired: 'خواندن فایل‌های صوتی و تصویری ورودی و ذخیره خروجی نهایی در تمام فرمت‌ها.',
    downloadSourceLabel: 'HuggingFace · lj1995/VoiceConversionWebUI (ffmpeg.exe / ffprobe.exe)',
  },
  'librosa-soundfile': {
    name: 'کتابخانه‌های Librosa، SoundFile و PyAV',
    shortDescription: 'ورودی/خروجی آرایه صوتی، محاسبه پوش بلندی صدا (RMS) و فیلترهای نمونه‌برداری.',
    whyRequired: 'بارگذاری دقیق موج‌های PCM، محاسبه نرخ ترکیب RMS و برش فایل‌های دیتاست.',
    downloadSourceLabel: 'مخزن PyPI (librosa)',
  },
  'sounddevice-portaudio': {
    name: 'درایور صوتی SoundDevice و PortAudio',
    shortDescription: 'رابط جریان صوتی کم‌تأخیر برای WASAPI و ASIO در ویندوز.',
    whyRequired: 'دریافت بافر میکروفون و ارسال صدای تبدیل‌شده به خروجی یا کابل مجازی صدا.',
    downloadSourceLabel: 'مخزن PyPI (sounddevice)',
  },
  'uvr5-weights-pack': {
    name: 'وزن‌های جداسازی PyMSS (بسته Roformer)',
    shortDescription: 'پنج چک‌پوینت Roformer برای جداسازی وکال/موسیقی، کارائوکه و حذف ریورب.',
    whyRequired: 'بسته‌ی کامل اختیاری برای بخش جداسازی صوت (UVR5) است. جداسازی فقط به مدل انتخابی نیاز دارد و همان مدل را می‌توانید مستقیماً از همان بخش دانلود کنید.',
    downloadSourceLabel: 'HuggingFace · baicai1145/pymss',
  },
};

export function localizeUnprobedText(enValue: string, locale: AppLocale): string {
  if (locale === 'en') return enValue;
  const map: Record<string, string> = {
    'Awaiting local probe': 'در انتظار اسکن محلی',
    'AVX2 / FMA check pending': 'در انتظار بررسی AVX2 / FMA',
    'Pending probe': 'در انتظار بررسی',
    'Awaiting GPU enumeration': 'در انتظار شناسایی کارت گرافیک',
    'Run the system probe to detect CUDA, DirectML, or CPU.':
      'برای تشخیص CUDA، DirectML یا CPU اسکن سیستم را اجرا کنید.',
    'Pending binary check': 'در انتظار بررسی فایل اجرایی',
    'Pending directory scan': 'در انتظار اسکن پوشه',
    'Awaiting backend status': 'در انتظار وضعیت بک‌اند',
    'Requires system probe to determine GPU/OS applicability.':
      'برای تشخیص سازگاری GPU و سیستم‌عامل، اسکن سیستم لازم است.',
    'Waiting for the local backend to report this dependency.':
      'در انتظار گزارش این وابستگی از بک‌اند محلی.',
    'Not applicable': 'غیرقابل استفاده در این سیستم',
    'Not installed': 'نصب نشده',
    'Not found': 'یافت نشد',
    'Not found in PATH': 'در PATH یافت نشد',
  };
  return map[enValue] ?? enValue;
}
