import React, {useState} from 'react';
import {
  Activity,
  AudioWaveform,
  Cpu,
  FolderCog,
  Home,
  Languages,
  Layers,
  Menu,
  Mic,
  Moon,
  Music,
  Scissors,
  SlidersHorizontal,
  Sun,
  X,
} from 'lucide-react';
import {SystemProfile, WorkspaceSectionId} from '../../types/rvc';
import {BridgeDispatchResult, formatSystemSummaryLine} from '../../bridges/rvcBackendBridge';
import {ActionDispatchNotice} from '../shared/AudioControls';
import {AcousticParticleOrb, OrbOperationMode} from '../shared/AcousticParticleOrb';
import {
  NAV_GROUPS_LOCALE,
  NAV_LABELS_LOCALE,
  SECTION_TITLES_LOCALE,
  useI18n,
} from '../../i18n/translations';

interface NavGroup {
  groupKey: 'main' | 'advanced';
  items: Array<{
    id: WorkspaceSectionId;
    icon: React.ComponentType<{className?: string}>;
  }>;
}

// The menu follows the song path itself, in order, so a new user can
// just walk down it. Advanced tools sit in their own quieter group.
const NAV_GROUPS: NavGroup[] = [
  {
    groupKey: 'main',
    items: [
      {id: 'start', icon: Home},
      {id: 'system-dependencies', icon: Cpu},
      {id: 'recording-studio', icon: Mic},
      {id: 'training-pipeline', icon: Activity},
      {id: 'audio-separation', icon: Scissors},
      {id: 'voice-conversion', icon: AudioWaveform},
      {id: 'final-mix', icon: Music},
    ],
  },
  {
    groupKey: 'advanced',
    items: [
      {id: 'model-workshop', icon: Layers},
      {id: 'realtime', icon: Mic},
      {id: 'global-settings', icon: SlidersHorizontal},
    ],
  },
];

interface WorkstationShellProps {
  activeSection: WorkspaceSectionId;
  onSelectSection: (section: WorkspaceSectionId) => void;
  activeProfile: SystemProfile;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onTriggerSystemProbe: () => void;
  latestReceipt: BridgeDispatchResult | null;
  onDismissReceipt: () => void;
  dependencyMissingCount: number;
  orbMode: OrbOperationMode;
  children: React.ReactNode;
}

export function WorkstationShell({
  activeSection,
  onSelectSection,
  activeProfile,
  theme,
  onToggleTheme,
  onTriggerSystemProbe,
  latestReceipt,
  onDismissReceipt,
  dependencyMissingCount,
  orbMode,
  children,
}: WorkstationShellProps) {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const {locale, toggleLocale, tr} = useI18n();

  const sidebarContent = (
    <div className="flex flex-col h-full bg-white dark:bg-[#0E0E11] border-e border-zinc-200 dark:border-[#1E1E24]">
      <div className="h-14 px-5 flex items-center justify-between border-b border-zinc-200 dark:border-[#1E1E24] shrink-0">
        <button
          type="button"
          onClick={() => {
            onSelectSection('start');
            setMobileNavOpen(false);
          }}
          className="font-display text-base font-bold tracking-tight text-zinc-900 dark:text-zinc-100 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#DC4433]"
        >
          <span dir="ltr">PeDitX RVC Studio</span>
        </button>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          className="lg:hidden p-1.5 rounded text-zinc-500 hover:text-zinc-900 dark:hover:text-white"
          aria-label={tr('Close navigation', 'بستن منو')}
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <nav
        aria-label={tr('Workstation Sections', 'بخش‌های استودیو')}
        className="flex-1 overflow-y-auto px-3 py-4 space-y-5"
      >
        {NAV_GROUPS.map((group) => (
          <div key={group.groupKey}>
            <div className="px-3 mb-1.5 text-[11px] font-medium text-zinc-400 dark:text-zinc-500">
              {NAV_GROUPS_LOCALE[group.groupKey][locale]}
            </div>
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const isActive = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      onSelectSection(item.id);
                      setMobileNavOpen(false);
                    }}
                    className={`w-full flex items-center justify-between gap-2.5 px-3 rounded-md font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#DC4433] ${
                      group.groupKey === 'advanced' ? 'py-1.5 text-xs opacity-80' : 'py-2 text-[13px]'
                    } ${
                      isActive
                        ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                        : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-[#17171C] hover:text-zinc-900 dark:hover:text-zinc-100'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Icon className="w-4 h-4 shrink-0" />
                      <span className="truncate">{NAV_LABELS_LOCALE[item.id][locale]}</span>
                    </span>
                    {item.id === 'system-dependencies' && dependencyMissingCount > 0 && (
                      <span
                        className={`font-mono text-[11px] tabular-nums ${
                          isActive
                            ? 'text-zinc-300 dark:text-zinc-700'
                            : 'text-zinc-500 dark:text-zinc-500'
                        }`}
                      >
                        {dependencyMissingCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      {activeSection !== 'voice-conversion' && activeSection !== 'realtime' && (
        <div className="px-3 pb-3">
          <AcousticParticleOrb
            mode={orbMode}
            compact
            theme={theme}
            title={tr('Acoustic Field', 'میدان آکوستیک')}
            subtitle={tr('Hover or drag to orbit', 'برای چرخش اشاره یا درگ کنید')}
          />
        </div>
      )}

      <div className="p-4 border-t border-zinc-200 dark:border-[#1E1E24] space-y-2.5">
        <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-500">
          {tr('Runtime Environment', 'محیط اجرا')}
        </div>
        <div className="text-xs text-zinc-800 dark:text-zinc-300 leading-snug">
          {formatSystemSummaryLine(activeProfile)}
        </div>
        <button
          type="button"
          onClick={() => {
            onSelectSection('system-dependencies');
            setMobileNavOpen(false);
          }}
          className="w-full h-8 px-3 inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] bg-zinc-50 dark:bg-[#151519] text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-[#1D1D23] transition-colors whitespace-nowrap"
        >
          <FolderCog className="w-3.5 h-3.5" />
          <span>{tr('Inspect Dependencies', 'بررسی وابستگی‌ها')}</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#F3F3F2] dark:bg-[#09090B] text-zinc-900 dark:text-zinc-100">
      <aside className="hidden lg:block w-64 shrink-0 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/65"
            onClick={() => setMobileNavOpen(false)}
          />
          <div className="relative z-10 w-72 max-w-[85vw] h-full">{sidebarContent}</div>
        </div>
      )}

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 h-14 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4 border-b border-zinc-200 dark:border-[#1E1E24] bg-white/95 dark:bg-[#0E0E11]/95 backdrop-blur-sm">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] text-zinc-600 dark:text-zinc-400"
              aria-label={tr('Open navigation menu', 'باز کردن منو')}
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-2 text-xs sm:text-sm min-w-0 whitespace-nowrap">
              <span dir="ltr" className="text-zinc-400 dark:text-zinc-500 hidden sm:inline">
                PeDitX RVC Studio
              </span>
              <span className="text-zinc-300 dark:text-zinc-700 hidden sm:inline">/</span>
              <span className="font-medium text-zinc-900 dark:text-zinc-100 truncate">
                {SECTION_TITLES_LOCALE[activeSection][locale]}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={toggleLocale}
              aria-label={tr('Switch to Persian (Farsi)', 'تغییر زبان به انگلیسی')}
              className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] bg-white dark:bg-[#151519] text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-[#1D1D23] transition-colors whitespace-nowrap shrink-0"
            >
              <Languages className="w-3.5 h-3.5 text-[#DC4433]" />
              <span>{locale === 'fa' ? 'EN' : 'فارسی'}</span>
            </button>

            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={tr(
                `Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`,
                `تغییر به پوسته ${theme === 'dark' ? 'روشن' : 'تیره'}`
              )}
              className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-200 dark:border-[#26262D] bg-white dark:bg-[#151519] text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-[#1D1D23] transition-colors whitespace-nowrap shrink-0"
            >
              {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">
                {theme === 'dark' ? tr('Light', 'روشن') : tr('Dark', 'تیره')}
              </span>
            </button>

            <button
              type="button"
              onClick={onTriggerSystemProbe}
              className="h-8 px-3.5 inline-flex items-center gap-1.5 rounded-md bg-zinc-900 text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#DC4433]"
            >
              <span>{tr('Probe System', 'بررسی سیستم')}</span>
            </button>
          </div>
        </header>

        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 max-w-[1380px] w-full mx-auto space-y-6">
          <ActionDispatchNotice receipt={latestReceipt} onDismiss={onDismissReceipt} />
          {children}
        </main>
      </div>
    </div>
  );
}
