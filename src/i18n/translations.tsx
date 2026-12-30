import React, {createContext, useContext} from 'react';
import {
  DependencyCategory,
  DependencyImportance,
  DependencyLifecycleState,
  DependencyStatusIndicator,
  RvcFeatureTag,
  VerificationStatus,
  WorkspaceSectionId,
} from '../types/rvc';

export type AppLocale = 'en' | 'fa';

let currentGlobalLocale: AppLocale = 'en';

export function setGlobalLocaleSnapshot(locale: AppLocale) {
  currentGlobalLocale = locale;
}

export function getGlobalLocaleSnapshot(): AppLocale {
  return currentGlobalLocale;
}

interface LanguageContextValue {
  locale: AppLocale;
  isRtl: boolean;
  setLocale: (locale: AppLocale) => void;
  toggleLocale: () => void;
  tr: (en: string, fa: string) => string;
}

const LanguageContext = createContext<LanguageContextValue>({
  locale: 'en',
  isRtl: false,
  setLocale: () => {},
  toggleLocale: () => {},
  tr: (en) => en,
});

export function LanguageProvider({
  locale,
  setLocale,
  children,
}: {
  locale: AppLocale;
  setLocale: (locale: AppLocale) => void;
  children: React.ReactNode;
}) {
  setGlobalLocaleSnapshot(locale);

  const value: LanguageContextValue = {
    locale,
    isRtl: locale === 'fa',
    setLocale,
    toggleLocale: () => setLocale(locale === 'fa' ? 'en' : 'fa'),
    tr: (en: string, fa: string) => (locale === 'fa' ? fa : en),
  };

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useI18n() {
  return useContext(LanguageContext);
}

/* ---------- Shared Enum Label Maps ---------- */

export const SECTION_TITLES_LOCALE: Record<WorkspaceSectionId, {en: string; fa: string}> = {
  'voice-conversion': {en: 'Voice Conversion', fa: 'تبدیل صدا'},
  realtime: {en: 'Real-Time Voice Conversion', fa: 'تبدیل زنده صدا (Real-Time)'},
  'audio-separation': {en: 'Audio Separation (UVR5)', fa: 'جداسازی صدا و موسیقی (UVR5)'},
  'training-pipeline': {en: 'Training & Index Pipeline', fa: 'پایپ‌لاین آموزش و ایندکس'},
  'recording-studio': {en: 'Recording Studio', fa: 'استودیوی ضبط صدا'},
  'model-workshop': {en: 'Models, Checkpoints & Export', fa: 'مدل‌ها، چک‌پوینت‌ها و خروجی'},
  'system-dependencies': {en: 'System & Dependencies', fa: 'سیستم و وابستگی‌ها'},
  'global-settings': {en: 'Audio & Engine Config', fa: 'تنظیمات صدا و موتور'},
};

export const NAV_LABELS_LOCALE: Record<WorkspaceSectionId, {en: string; fa: string}> = {
  'voice-conversion': {en: 'Voice Conversion', fa: 'تبدیل صدا'},
  realtime: {en: 'Real-Time RVC', fa: 'تبدیل زنده RVC'},
  'audio-separation': {en: 'Audio Separation', fa: 'جداسازی صوت (UVR5)'},
  'training-pipeline': {en: 'Training Pipeline', fa: 'آموزش مدل'},
  'recording-studio': {en: 'Recording Studio', fa: 'ضبط صدا'},
  'model-workshop': {en: 'Models & Checkpoints', fa: 'مدل‌ها و چک‌پوینت‌ها'},
  'system-dependencies': {en: 'System & Dependencies', fa: 'سیستم و وابستگی‌ها'},
  'global-settings': {en: 'Audio & Engine Config', fa: 'تنظیمات موتور'},
};

export const NAV_GROUPS_LOCALE: Record<'inference' | 'training' | 'environment', {en: string; fa: string}> = {
  inference: {en: 'Inference & Live', fa: 'پردازش و پخش زنده'},
  training: {en: 'Training & Models', fa: 'آموزش و مدیریت مدل'},
  environment: {en: 'Environment', fa: 'محیط سیستم'},
};

export const DEPENDENCY_CATEGORY_LOCALE: Record<DependencyCategory, {en: string; fa: string}> = {
  'Essential Runtime': {en: 'Essential Runtime', fa: 'زیرساخت اصلی اجرا'},
  'Voice Conversion': {en: 'Voice Conversion', fa: 'تبدیل صدا'},
  'Model Training': {en: 'Model Training', fa: 'آموزش مدل'},
  'Model Export & Conversion': {en: 'Model Export & Conversion', fa: 'خروجی و تبدیل مدل'},
  'GPU Acceleration': {en: 'GPU Acceleration', fa: 'شتاب‌دهنده‌های گرافیکی (GPU)'},
  'Audio Processing': {en: 'Audio Processing', fa: 'پردازش صوتی'},
  'Real-Time Voice Conversion': {en: 'Real-Time Voice Conversion', fa: 'تبدیل زنده صدا'},
  'Optional Models and Extensions': {en: 'Optional Models and Extensions', fa: 'مدل‌ها و افزونه‌های اختیاری'},
};

export const FEATURE_TAG_LOCALE: Record<RvcFeatureTag, {en: string; fa: string}> = {
  'Essential Runtime': {en: 'Essential Runtime', fa: 'زیرساخت اصلی'},
  'Voice Conversion': {en: 'Voice Conversion', fa: 'تبدیل صدا'},
  'Batch Voice Conversion': {en: 'Batch Voice Conversion', fa: 'تبدیل دسته‌ای صدا'},
  'Real-Time Voice Conversion': {en: 'Real-Time Voice Conversion', fa: 'تبدیل زنده صدا'},
  'Audio Separation (UVR5)': {en: 'Audio Separation (UVR5)', fa: 'جداسازی صوت (UVR5)'},
  'Dataset Preparation': {en: 'Dataset Preparation', fa: 'آماده‌سازی دیتاست'},
  'Feature & Pitch Extraction': {en: 'Feature & Pitch Extraction', fa: 'استخراج ویژگی و گام (F0)'},
  'Model Training': {en: 'Model Training', fa: 'آموزش مدل'},
  'Index Creation': {en: 'Index Creation', fa: 'ساخت فایل ایندکس'},
  'Model Export & Conversion': {en: 'Model Export & Conversion', fa: 'خروجی و تبدیل مدل'},
};

export const IMPORTANCE_LOCALE: Record<DependencyImportance, {en: string; fa: string}> = {
  required: {en: 'Required', fa: 'ضروری'},
  recommended: {en: 'Recommended', fa: 'پیشنهادی'},
  optional: {en: 'Optional', fa: 'اختیاری'},
  hardware_specific: {en: 'Hardware-Specific', fa: 'مخصوص سخت‌افزار'},
};

export const STATUS_INDICATOR_LOCALE: Record<DependencyStatusIndicator, {en: string; fa: string}> = {
  Installed: {en: 'Installed', fa: 'نصب شده'},
  Missing: {en: 'Missing', fa: 'نصب نشده'},
  'Update Available': {en: 'Update Available', fa: 'بروزرسانی موجود'},
  Incompatible: {en: 'Incompatible', fa: 'ناسازگار'},
  Optional: {en: 'Optional', fa: 'اختیاری'},
  'Not Required': {en: 'Not Required', fa: 'غیرضروری برای این سیستم'},
};

export const LIFECYCLE_LOCALE: Record<DependencyLifecycleState, {en: string; fa: string}> = {
  not_installed: {en: 'Not Installed', fa: 'نصب نشده'},
  ready_to_install: {en: 'Ready to Install', fa: 'آماده نصب'},
  downloading: {en: 'Downloading', fa: 'در حال دانلود'},
  installing: {en: 'Installing', fa: 'در حال نصب'},
  installed: {en: 'Successfully Installed', fa: 'با موفقیت نصب شد'},
  failed: {en: 'Installation Failed', fa: 'نصب ناموفق'},
  update_available: {en: 'Update Available', fa: 'بروزرسانی موجود'},
  compatibility_error: {en: 'Compatibility Error', fa: 'خطای سازگاری'},
};

export const VERIFICATION_STATUS_LOCALE: Record<VerificationStatus, {en: string; fa: string}> = {
  'Awaiting Backend': {en: 'Awaiting Backend', fa: 'در انتظار اتصال بک‌اند'},
  'Pending Verification': {en: 'Pending Verification', fa: 'در حال راستی‌آزمایی'},
  'Checked on Disk by Backend': {en: 'Checked on disk by backend (presence only, no checksum)', fa: 'بررسی‌شده روی دیسک توسط بک‌اند (فقط حضور فایل، بدون هش)'},
  'Verification Failed': {en: 'Verification Failed', fa: 'راستی‌آزمایی ناموفق'},
  'Incompatible Build': {en: 'Incompatible Build', fa: 'نسخه ناسازگار'},
};
