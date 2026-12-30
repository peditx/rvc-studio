/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  DEPENDENCY_CATALOG,
  UNPROBED_PROFILE,
  evaluateDependencyForProfile,
} from './data/dependencyCatalog';
import {BridgeDispatchResult, rvcBackendBridge} from './bridges/rvcBackendBridge';
import {DependencyStatusMap, SystemProfile, WorkspaceSectionId} from './types/rvc';
import {WorkstationShell} from './components/layout/WorkstationShell';
import {VoiceConversionView} from './components/sections/VoiceConversionView';
import {RealtimeView} from './components/sections/RealtimeView';
import {AudioSeparationView} from './components/sections/AudioSeparationView';
import {FinalMixView} from './components/sections/FinalMixView';
import {StartView} from './components/sections/StartView';
import {TrainingPipelineView} from './components/sections/TrainingPipelineView';
import {RecordingStudioView} from './components/sections/RecordingStudioView';
import {ModelWorkshopView} from './components/sections/ModelWorkshopView';
import {SystemDependenciesView} from './components/sections/SystemDependenciesView';
import {GlobalSettingsView} from './components/sections/GlobalSettingsView';
import {OrbOperationMode} from './components/shared/AcousticParticleOrb';
import {AppLocale, LanguageProvider, setGlobalLocaleSnapshot} from './i18n/translations';

export default function App() {
  const [activeSection, setActiveSection] = useState<WorkspaceSectionId>('start');
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem('rvc-studio-theme');
      if (saved === 'light' || saved === 'dark') return saved;
    }
    return 'dark';
  });
  const [locale, setLocale] = useState<AppLocale>(() => {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem('rvc-studio-locale');
      if (saved === 'fa' || saved === 'en') return saved;
    }
    return 'en';
  });
  const [probedProfile, setProbedProfile] = useState<SystemProfile | null>(null);
  const [dependencyStatuses, setDependencyStatuses] = useState<DependencyStatusMap>({});
  const [latestReceipt, setLatestReceipt] = useState<BridgeDispatchResult | null>(null);
  const [orbMode, setOrbMode] = useState<OrbOperationMode>('standby');
  const [trainingHandoff, setTrainingHandoff] = useState<{expName: string; datasetDir: string; nonce: number} | null>(null);
  const [cloneSelection, setCloneSelection] = useState<{modelPath: string; indexPath: string; nonce: number} | null>(null);
  const [mixHandoff, setMixHandoff] = useState<{vocalPath?: string; instrumentalPath?: string; nonce: number} | null>(null);
  const pulseTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    window.localStorage.setItem('rvc-studio-theme', theme);
  }, [theme]);

  useEffect(() => {
    const root = document.documentElement;
    root.dir = locale === 'fa' ? 'rtl' : 'ltr';
    root.lang = locale;
    document.title =
      locale === 'fa'
        ? 'PeDitX RVC Studio — استودیوی تبدیل صدا و مدیریت وابستگی‌ها'
        : 'PeDitX RVC Studio — Voice Conversion Workstation & Dependency Center';
    setGlobalLocaleSnapshot(locale);
    window.localStorage.setItem('rvc-studio-locale', locale);
  }, [locale]);

  useEffect(() => {
    return () => {
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current);
      }
    };
  }, []);

  const handleBridgeReceipt = (receipt: BridgeDispatchResult) => {
    setLatestReceipt(receipt);
    if (receipt.actionId === 'system.probe' && receipt.accepted) {
      setProbedProfile(receipt.payloadPreview as SystemProfile);
    }
    if (receipt.actionId.startsWith('dependency.')) {
      void refreshDependencyStatuses();
    }
    if (!receipt.accepted) {
      setOrbMode('standby');
      return;
    }
    if (pulseTimerRef.current !== null) {
      window.clearTimeout(pulseTimerRef.current);
      pulseTimerRef.current = null;
    }

    if (receipt.actionId === 'realtime.start') {
      setOrbMode('realtime');
      return;
    }
    if (receipt.actionId === 'realtime.stop') {
      setOrbMode('standby');
      return;
    }

    // Pulse the 3D spatial particle field during studio operation dispatches
    setOrbMode('processing');
    pulseTimerRef.current = window.setTimeout(() => {
      setOrbMode('standby');
      pulseTimerRef.current = null;
    }, 4200);
  };

  const refreshDependencyStatuses = async () => {
    const receipt = await rvcBackendBridge.dependencyStatuses();
    if (receipt.accepted && receipt.payloadPreview) {
      setDependencyStatuses(receipt.payloadPreview);
    }
  };

  useEffect(() => {
    void refreshDependencyStatuses();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (activeSection !== 'system-dependencies') return;
    void refreshDependencyStatuses();
    // Poll while the section is open so long installs update the table live.
    const timer = window.setInterval(() => void refreshDependencyStatuses(), 5000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSection]);

  const activeProfile = probedProfile ?? UNPROBED_PROFILE;

  const missingDependencyCount = useMemo(() => {
    return DEPENDENCY_CATALOG.filter((item) => !dependencyStatuses[item.id]?.verified).filter(
      (item) => evaluateDependencyForProfile(item, activeProfile).isRelevantToHardware
    ).length;
  }, [activeProfile, dependencyStatuses]);

  const handleTriggerSystemProbe = async () => {
    const receipt = await rvcBackendBridge.probeSystemEnvironment();
    handleBridgeReceipt(receipt);
    setActiveSection('system-dependencies');
  };

  return (
    <LanguageProvider locale={locale} setLocale={setLocale}>
      <WorkstationShell
        activeSection={activeSection}
        onSelectSection={(sec) => {
          setActiveSection(sec);
        }}
        activeProfile={activeProfile}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onTriggerSystemProbe={handleTriggerSystemProbe}
        latestReceipt={latestReceipt}
        onDismissReceipt={() => setLatestReceipt(null)}
        dependencyMissingCount={missingDependencyCount}
        orbMode={orbMode}
      >
        {activeSection === 'start' && (
          <StartView
            dependencyMissingCount={missingDependencyCount}
            dependenciesLoaded={Object.keys(dependencyStatuses).length > 0}
            hasInstrumental={Boolean(mixHandoff?.instrumentalPath)}
            hasConvertedVocal={Boolean(mixHandoff?.vocalPath)}
            onNavigate={setActiveSection}
          />
        )}
        {activeSection === 'voice-conversion' && (
          <VoiceConversionView
            initialModelPath={cloneSelection?.modelPath}
            initialIndexPath={cloneSelection?.indexPath}
            selectionNonce={cloneSelection?.nonce}
            onBridgeReceipt={handleBridgeReceipt}
            orbMode={orbMode}
            onOrbModeChange={setOrbMode}
            theme={theme}
            onSendToMix={(vocalPath) => {
              setMixHandoff((current) => ({
                vocalPath,
                instrumentalPath: current?.instrumentalPath,
                nonce: Date.now(),
              }));
              setActiveSection('final-mix');
            }}
          />
        )}
        {activeSection === 'realtime' && (
          <RealtimeView
            onBridgeReceipt={handleBridgeReceipt}
            orbMode={orbMode}
            onOrbModeChange={setOrbMode}
            theme={theme}
          />
        )}
        {activeSection === 'audio-separation' && (
          <AudioSeparationView
            onBridgeReceipt={handleBridgeReceipt}
            onSendToMix={(instrumentalPath) => {
              setMixHandoff((current) => ({
                vocalPath: current?.vocalPath,
                instrumentalPath,
                nonce: Date.now(),
              }));
              setActiveSection('final-mix');
            }}
          />
        )}
        {activeSection === 'final-mix' && (
          <FinalMixView
            initialVocalPath={mixHandoff?.vocalPath}
            initialInstrumentalPath={mixHandoff?.instrumentalPath}
            handoffNonce={mixHandoff?.nonce}
            onBridgeReceipt={handleBridgeReceipt}
          />
        )}
        {activeSection === 'recording-studio' && (
          <RecordingStudioView
            onBridgeReceipt={handleBridgeReceipt}
            onContinueToTraining={(expName, datasetDir) => {
              setTrainingHandoff({expName, datasetDir, nonce: Date.now()});
              setActiveSection('training-pipeline');
            }}
          />
        )}
        {activeSection === 'training-pipeline' && (
          <TrainingPipelineView
            onBridgeReceipt={handleBridgeReceipt}
            initialExpName={trainingHandoff?.expName}
            initialDatasetDir={trainingHandoff?.datasetDir}
            handoffNonce={trainingHandoff?.nonce}
            onUseClone={(modelPath, indexPath) => {
              setCloneSelection({modelPath, indexPath, nonce: Date.now()});
              setActiveSection('voice-conversion');
            }}
          />
        )}
        {activeSection === 'model-workshop' && (
          <ModelWorkshopView onBridgeReceipt={handleBridgeReceipt} />
        )}
        {activeSection === 'system-dependencies' && (
          <SystemDependenciesView
            activeProfile={activeProfile}
            dependencyStatuses={dependencyStatuses}
            onBridgeReceipt={handleBridgeReceipt}
          />
        )}
        {activeSection === 'global-settings' && (
          <GlobalSettingsView
            theme={theme}
            onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            onBridgeReceipt={handleBridgeReceipt}
          />
        )}
        {(() => {
          // One clear next step at the bottom of every section, following
          // the clone-training path first and the song path after it.
          // Data handoffs themselves live in the sections (recordings ->
          // training, clone -> conversion, stems -> final mix).
          const nextStep: Partial<
            Record<WorkspaceSectionId, {target: WorkspaceSectionId; en: string; fa: string}>
          > = {
            'system-dependencies': {
              target: 'model-workshop',
              en: 'Next step: download / choose the base model',
              fa: 'قدم بعدی: دانلود / انتخاب مدل پایه',
            },
            'model-workshop': {
              target: 'recording-studio',
              en: 'Next step: record your voice',
              fa: 'قدم بعدی: ضبط صدای خودت',
            },
            'recording-studio': {
              target: 'training-pipeline',
              en: 'Next step: train your clone (or use “continue to training” above to hand the dataset over)',
              fa: 'قدم بعدی: آموزش کلون تو (یا با دکمه‌ی ادامه به آموزش در بالا دیتاست را تحویل بده)',
            },
            'training-pipeline': {
              target: 'audio-separation',
              en: 'Next step: separate a song',
              fa: 'قدم بعدی: جداسازی یک آهنگ',
            },
            'audio-separation': {
              target: 'voice-conversion',
              en: 'Next step: convert the vocal with your clone',
              fa: 'قدم بعدی: تبدیل وکال با کلون خودت',
            },
            'voice-conversion': {
              target: 'final-mix',
              en: 'Next step: final mix',
              fa: 'قدم بعدی: میکس نهایی',
            },
            realtime: {
              target: 'start',
              en: 'Back to the guided path',
              fa: 'برگرد به مسیر قدم‌به‌قدم',
            },
            'global-settings': {
              target: 'start',
              en: 'Back to the guided path',
              fa: 'برگرد به مسیر قدم‌به‌قدم',
            },
          };
          const next = nextStep[activeSection];
          if (!next) return null;
          return (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-4">
              <p className="text-xs text-zinc-600 dark:text-zinc-300">
                {locale === 'fa'
                  ? 'تمام شد؟ قدم بعدی مسیر همین است:'
                  : 'Done here? This is the next step on the path:'}
              </p>
              <button
                type="button"
                onClick={() => setActiveSection(next.target)}
                className="h-9 px-4 inline-flex items-center gap-2 rounded-md bg-[#DC4433] hover:bg-[#C63A2A] text-white text-xs font-semibold whitespace-nowrap"
              >
                <span>{locale === 'fa' ? next.fa : next.en}</span>
              </button>
            </div>
          );
        })()}
      </WorkstationShell>
    </LanguageProvider>
  );
}
