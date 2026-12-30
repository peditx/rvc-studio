<div align="center" dir="rtl">

# 🎙️ PeDitX RVC Studio

[![English](https://img.shields.io/badge/🇺🇸_English-README-blue?style=for-the-badge)](README.md) [![فارسی](https://img.shields.io/badge/🇮🇷_فارسی-README--fa-green?style=for-the-badge)](README-fa.md)

[![PeDitX](https://img.shields.io/badge/PeDitX-Project-00C48C?style=for-the-badge&logo=data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyNCIgaGVpZ2h0PSIyNCIgdmlld0JveD0iMCAwIDI0IDI0Ij48cGF0aCBmaWxsPSIjMDBDNDhDIiBkPSJNMTIgMkM2LjQ4IDIgMiA2LjQ4IDIgMTJzNC40OCAxMCAxMCAxMCAxMC00LjQ4IDEwLTEwUzE3LjUyIDIgMTIgMnptMCAxOGMtNC40MSAwLTgtMy41OS04LThzMy41OS04IDgtOCA4IDMuNTkgOCA4LTMuNTkgOC04IDh6bTAtMTZjLTQuNDEgMC04IDMuNTktOCA4czMuNTkgOCA4IDggOCAzLjU5IDgtOC0zLjU5LTgtOHoiLz48L3N2Zz4=)](https://peditx.ir)
[![Website](https://img.shields.io/badge/وب‌سایت-peditx.ir-00C48C?style=for-the-badge)](https://peditx.ir)
[![Release](https://img.shields.io/github/v/release/peditx/rvc-studio?style=for-the-badge&color=00C48C)](https://github.com/peditx/rvc-studio/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-00C48C?style=for-the-badge)](LICENSE)

**مجوز: MIT** — [LICENSE](LICENSE) · موتور RVC بالادستی نیز MIT است (© 2023 liujing04)

**اپلیکیشن دسکتاپ بومی برای ویندوز (Tauri 2) جهت تبدیل صدا بر پایه بازیابی صدا (RVC)**

[📥 دانلود (ویندوز)](https://github.com/peditx/rvc-studio/releases/latest) • [📖 English Documentation](README.md) • [🐛 گزارش خطا](https://github.com/peditx/rvc-studio/issues)

</div>

---

## 🎯 این برنامه چیه و چی کار می‌کنه؟ (What is this?)

**PeDitX RVC Studio** یه **اپلیکیشن دسکتاپ بومی برای ویندوز**ه که بهت اجازه میده **صوت یک نفر رو به صوت نفر دیگه تبدیل کنی** (Voice Conversion / تغییر صدا).

> **تمایز مهم:** RVC صدای **ضبط‌شده** رو به صدای مدل هدف تبدیل می‌کنه — خودش موتور تولید گفتار از متن (TTS) **نیست**. برای دوبله و نریشن، ورودی گفتاری رو تبدیل می‌کنیم.

### 🔧 در عمل چه کاربردی داره؟
- **دوبله**: صداهای بازی/انیمه/فیلم رو با صدای بازیگران دیگه دوبله کن
- **موسیقی/آوازی**: آوازخوانی رو با صدای خواننده‌های معروف شبیه‌سازی کن
- **دوبله محتوا**: ویدیوهای یوتیوب/آموزشی رو با صداهای مختلف دوبله کن
- **پردازش محلی**: تبدیل و آموزش روی سیستم خودت اجرا میشه. موتور پایتون، پکیج‌ها و وزن‌های مدل در اولین استفاده دانلود میشن؛ بعد از اون صدای تو از سیستمت خارج نمیشه

### ⚙️ تکنولوژی پشت صحنه
- **موتور اصلی**: [RVC (Retrieval-based Voice Conversion)](https://github.com/RVC-Project/Retrieval-based-Voice-Conversion-WebUI) — اپستریم رسمی
- **فرانت‌اند**: Tauri 2 + React (رابط بومی، سریع، کم‌حجم)
- **بک‌اند**: FastAPI + Python 3.12 (توکن‌محور، امن، RESTful)
- **بدون Gradio** — همه در اپ بومی، سبک و سریع

![PeDitX RVC Studio](docs/screenshot.png)

---

## 🎤 خوانندگی و ساخت پروفایل صدا

**پروفایل صدا** یک مدل RVC آموزش‌دیده روی صدای یک خواننده/گوینده مشخص است — تمبر (رنگ) صدای او را نگه می‌دارد تا هر صدای ورودی‌ای به آن پروفایل تبدیل شود. **هر خواننده به پروفایل آموزش‌دیده اختصاصی خودش نیاز دارد.**

### مراحل کار داخل برنامه

1. **صدای خشک و تمیز ضبط کن** — خواننده را بدون موزیک ضبط کن (حداقل ۱۰ دقیقه، ۳۰ تا ۶۰ دقیقه پیشنهاد می‌شود؛ بدون موزیک، نویز و ریورب)، یا از **جداسازی صدا (PyMSS)** برای گرفتن ستم وکال خشک از یک آهنگ موجود استفاده کن.
2. **آماده‌سازی دیتاست** (پایپلاین آموزش) — فایل‌ها را به تکه‌های قابل آموزش اسلایس، ریسپل و نورمالایز می‌کند.
3. **استخراج ویژگی** — ویژگی‌های HuBERT (و گام/f0) از دیتاست آماده‌شده استخراج می‌شود.
4. **آموزش (Train)** — با یک نام اکسپریمنت شروع کن؛ نسخه مدل (v1/v2) و با/بدون گام (f0) را انتخاب کن. **GPU خیلی توصیه می‌شود** — آموزش روی CPU هم ممکن است ولی کند است. آموزش به‌صورت تسک پس‌زمینه با لاگ زنده اجرا می‌شود و در هر لحظه قابل توقف است.
5. **ساخت ایندکس** (اختیاری ولی پیشنهادی) — ایندکس retrieval از دیتاست، شباهت و پایداری صدای تبدیل‌شده را محسوس بهتر می‌کند.
6. **تبدیل کن و آواز بخوان** — در **تبدیل صدا** (تک‌فایل / دسته‌جمعی) یا **تبدیل زنده** (میکروفون لحظه‌ای) پروفایل آموزش‌دیده را انتخاب و تنظیم کن:
   - **Pitch (گام، بر حسب نیم‌پرده)**: `0` رنج صدا را حفظ می‌کند؛ `+12`/`-12` یک اکتاو جابه‌جا می‌کند؛ تنظیمات کوچک برای تطبیق رنج صداهای متفاوت.
   - **Index rate** برای تنظیم دقیق تمبر؛ Formant shift در حالت تبدیل زنده در دسترس است.

### نکات برای نتیجه بهتر در خوانندگی

- ضبط خشک، تمیز و یکنواخت خیلی بهتر از ضبط طولانی ولی شلوغ است — نویز و ریورب کیفیت را خراب می‌کنند.
- برای هر خواننده یک پروفایل جدا آموزش بده؛ ادغام تمبرها فقط از طریق **Model Merge** در کارگاه مدل ممکن است.
- برای آهنگ‌های کامل: اول بک‌ترک را با PyMSS جدا کن، ستم وکال را تبدیل کن، و بعد آن را دوباره با موسیقی بی‌کلام میکس کن.

---

## 🪟 نصب‌کننده ویندوز

از [GitHub Releases](https://github.com/peditx/rvc-studio/releases) دانلود کنید:

| پلتفرم | بسته |
|--------|------|
| ویندوز | نصب‌کننده NSIS `.exe` (پوشه نصب قابل انتخاب است) |

این برنامه فقط برای ویندوز است. لینوکس و macOS پشتیبانی نمی‌شوند.

- **Runtime Python 3.12 به‌صورت خودکار در اولین اجرا دانلود می‌شود** (CPython از astral-sh؛ CPU و DirectML روی ویندوز)
- **وزن‌های مدل‌های حجیم** (فایل‌های `.pth` / `.index` مربوط به RVC) به‌صورت جداگانه از پنل **System & Dependencies** دانلود می‌شوند
- **محل ذخیره‌سازی قابل انتخاب است** — تنظیمات ← Storage & Data Location مشخص می‌کند داده‌های جدید runtime، موتور، مدل‌ها و خروجی‌ها کجا باشند (مثلاً D:) و پوشه داده‌ها با یک کلیک باز می‌شود. فایل‌های موجود خودکار منتقل نمی‌شوند؛ اگر محل را عوض کردید، خودتان کپی‌شان کنید
- **وزن‌هایی که خودتان دانلود کرده‌اید در هر حجمی کار می‌کنند** — فایل‌هایی که خودتان می‌گذارید (`.pth` / `.index` مربوط به RVC، چک‌پوینت‌های جداسازی PyMSS — مثلاً یک بسته چند گیگابایتی از برنامه‌ای دیگر) بدون هیچ بررسی حجمی استفاده می‌شوند؛ سایزهای پین‌شده فقط فایل‌هایی را که خودِ برنامه از کاتالوگ آپ‌استریم دانلود می‌کند راستی‌آزمایی می‌کنند و فایل کاربر هرگز تغییر یا حذف نمی‌شود
- **Upstream RVC** به کامیت `81eed5e8f68b6bed1789f682fe78cdd324495afc` پین شده (submodule)

---

## ✨ قابلیت‌ها

| قابلیت | وضعیت |
|---------|-------|
| **استنتاج تکی (Single Inference)** | پیاده‌سازی شده (استخراج‌کننده‌های `pm` • `rmvpe` • `fcpe`)؛ راستی‌آزمایی سرتاسری روی GPU واقعی ویندوز هنوز انجام نشده |
| **تبدیل دسته‌ای (Batch Conversion)** | پیاده‌سازی شده؛ راستی‌آزمایی سرتاسری در انتظار است |
| **ادغام / استخراج مدل** | پیاده‌سازی شده؛ راستی‌آزمایی سرتاسری در انتظار است |
| **جداسازی PyMSS (UVR5)** | پیاده‌سازی شده (دانلود وزن به‌ازای هر مدل یا استفاده از وزن خودتان)؛ راستی‌آزمایی سرتاسری در انتظار است |
| **ساخت ایندکس Faiss** | پیاده‌سازی شده؛ راستی‌آزمایی سرتاسری در انتظار است |
| **آموزش مدل** | پیاده‌سازی شده؛ وزن‌های پایه‌ی دستی v1/v2 با F0 و بدون F0 در `assets/pretrained` و `assets/pretrained_v2` (از جمله زیرپوشه‌ها) شناسایی و دوباره استفاده می‌شوند، فقط v2 با F0 دانلودکننده‌ی داخل برنامه دارد و یک آموزش کامل هنوز سرتاسری راستی‌آزمایی نشده |
| **اسکن انبار مدل‌ها** | پیاده‌سازی شده (شناسایی بازگشتی `.pth` و `.index`، جفت‌شدن پوشه‌ی مدل با ایندکس همان پوشه؛ فایل‌ها حتی پیش از نصب PyTorch شناسایی می‌شوند و متادیتا نامعلوم علامت می‌خورد) |
| **بررسی سیستم (System Probe)** | پیاده‌سازی شده (تشخیص CPU/GPU/DirectML؛ کارت‌های NVIDIA حتی پیش از فعال بودن CUDA با nvidia-smi شناسایی می‌شوند) |
| **شتاب‌دهی GPU (CUDA)** | پیاده‌سازی شده (ویل CUDA PyTorch نسخه torch 2.4.1+cu124 از بخش System & Dependencies؛ runtime نسخه CPU جایگزین باقی می‌ماند)؛ راستی‌آزمایی GPU در انتظار است |
| **حفظ تنظیمات** | پیاده‌سازی شده (کانفیگ JSON با UI) |
| **پیش‌نمایش/دانلود صدا** | پیاده‌سازی شده (WAV • FLAC • MP3 • M4A) |
| **تبدیل بی‌درنگ (Realtime)** | پیاده‌سازی شده (ورکر sounddevice/PortAudio؛ وابستگی `sounddevice-portaudio` نصب شود)؛ راستی‌آزمایی صدای زنده در انتظار است |
| **صادرات ONNX** | پیاده‌سازی شده (تریس گراف مولد به ONNX، اپست ۱۶/۱۷)؛ گراف خروجی هنوز با اجرای واقعی اعتبارسنجی نمی‌شود |
---

## 🛠 توسعه

**پیش‌نیازها:** Node.js 22+، Rust stable، Python 3.12 (برای بک‌اند لوکال)

```bash
# کلون با submodule
git clone --recurse-submodules https://github.com/peditx/rvc-studio.git
cd rvc-studio

# نصب وابستگی‌های فرانت
npm ci

# اجرای بک‌اند (در ترمینال جداگانه)
RVC_API_TOKEN=development python3 backend/server.py

# اجرای Tauri dev
VITE_RVC_API_TOKEN=development npm run tauri dev
```

**پیش‌نمایش مرورگر** (نیاز به بک‌اند لوکال یکسان دارد):
```bash
npm run dev
```

---

## ✅ چک‌لیست‌ها

```bash
# TypeScript / Lint
npm run lint

# بیلد تولید
npm run build

# تست‌های بک‌اند (۵۰ تست)
cd backend && python3 -m unittest discover -s tests -v

# قالب‌بندی Rust
rustfmt --edition 2021 --check src-tauri/src/*.rs
```

> **بیلد ویندوز و ساخت نصب‌کننده فقط روی GitHub Actions اکانت builder یعنی `peditxos-passwall/rvc-studio-builder` انجام می‌شود، نه روی Actions این ریپازیتوری.**
> انتشار Releaseها روی همین ریپازیتوری منبع.

---

## 📦 Upstream (منبع رسمی)

| کامپوننت | منبع | کامیت |
|-----------|------|-------|
| **موتور RVC** | [RVC-Project/Retrieval-based-Voice-Conversion-WebUI](https://github.com/RVC-Project/Retrieval-based-Voice-Conversion-WebUI) | `81eed5e8f68b6bed1789f682fe78cdd324495afc` |
| **مجوز** | MIT (آپ‌استریم RVC + پوسته PeDitX) | LICENSE ریشه · LICENSE ساب‌ماژول |

---

## 🌐 لینک‌ها

| لینک | توضیح |
|------|-------|
| [🌐 وب‌سایت PeDitX](https://peditx.ir) | سایت رسمی پروژه PeDitX |
| [🐙 سورس GitHub](https://github.com/peditx/rvc-studio) | کد منبع |
| [📦 Releaseها](https://github.com/peditx/rvc-studio/releases) | دانلود نصب‌کننده ویندوز |

---

<div align="center" dir="rtl">

**ساخته شده با ❤️ توسط [PeDitX](https://peditx.ir)**

</div>