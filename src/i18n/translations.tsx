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
  start: {en: 'Start Here', fa: 'از اینجا شروع کن'},
  'voice-conversion': {en: 'Convert Vocal With My Clone', fa: 'تبدیل وکال با کلون من'},
  realtime: {en: 'Real-Time Voice (advanced)', fa: 'صدای زنده (پیشرفته)'},
  'audio-separation': {en: 'Separate a Song', fa: 'جداسازی آهنگ'},
  'final-mix': {en: 'Final Mix', fa: 'میکس نهایی آهنگ'},
  'training-pipeline': {en: 'Train My Clone', fa: 'آموزش و ساخت کلون من'},
  'recording-studio': {en: 'Record Singing & Speaking', fa: 'ضبط خوانندگی و گفتار'},
  'model-workshop': {en: 'Models (download & manage)', fa: 'مدل‌ها (دانلود و مدیریت)'},
  'system-dependencies': {en: 'Install What the App Needs', fa: 'نصب لازم‌های برنامه'},
  'global-settings': {en: 'Settings (advanced)', fa: 'تنظیمات (پیشرفته)'},
};

export const NAV_LABELS_LOCALE: Record<WorkspaceSectionId, {en: string; fa: string}> = {
  start: {en: 'Start Here', fa: 'از اینجا شروع کن'},
  'system-dependencies': {en: 'Install What It Needs', fa: 'نصب لازم‌ها'},
  'model-workshop': {en: 'Models (download & manage)', fa: 'مدل‌ها (دانلود و مدیریت)'},
  'recording-studio': {en: 'Record My Voice', fa: 'ضبط صدای من'},
  'training-pipeline': {en: 'Train My Clone', fa: 'آموزش کلون من'},
  'audio-separation': {en: 'Separate a Song', fa: 'جداسازی آهنگ'},
  'voice-conversion': {en: 'Convert Vocal', fa: 'تبدیل وکال'},
  'final-mix': {en: 'Final Mix', fa: 'میکس نهایی'},
  realtime: {en: 'Real-Time Voice', fa: 'صدای زنده'},
  'global-settings': {en: 'Settings', fa: 'تنظیمات'},
};

export const NAV_GROUPS_LOCALE: Record<'main' | 'advanced', {en: string; fa: string}> = {
  main: {en: 'Make a Song, Step by Step', fa: 'ساخت آهنگ، قدم‌به‌قدم'},
  advanced: {en: 'Advanced Tools', fa: 'ابزارهای پیشرفته'},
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
