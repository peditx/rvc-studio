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
import {DependencyProgressPayload, DependencyStatusMap, SystemProfile, VoiceProfile, WorkspaceSectionId} from './types/rvc';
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
import {
  StorageState,
  dismissLegacyMigration,
  getStorageState,
  pickFolder,
  restartBackend,
  setDataDir,
} from './bridges/desktopBridge';

export default function App() {
  const [activeSection, setActiveSection] = useState<WorkspaceSectionId>('start');
  const [recordingProject, setRecordingProject] = useState<'singing' | 'speaking'>('singing');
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
  const [probeState, setProbeState] = useState<'idle' | 'running' | 'done' | 'failed'>('idle');
  const [probeError, setProbeError] = useState('');
  const probeInFlightRef = useRef(false);
  const autoProbeKeyRef = useRef('');
  const [dependencyStatuses, setDependencyStatuses] = useState<DependencyStatusMap>({});
  const [dependencyProgress, setDependencyProgress] = useState<DependencyProgressPayload | null>(null);
  const [dismissedProgressKey, setDismissedProgressKey] = useState('');
  const wasInstallingRef = useRef(false);
  const [latestReceipt, setLatestReceipt] = useState<BridgeDispatchResult | null>(null);
  const [orbMode, setOrbMode] = useState<OrbOperationMode>('standby');
  const [trainingHandoff, setTrainingHandoff] = useState<{expName: string; datasetDir: string; nonce: number} | null>(null);
  const [cloneSelection, setCloneSelection] = useState<{modelPath: string; indexPath: string; nonce: number} | null>(null);
  const [mixHandoff, setMixHandoff] = useState<{vocalPath?: string; instrumentalPath?: string; nonce: number} | null>(null);
  const [storageState, setStorageState] = useState<StorageState | null>(null);
  const [storageChecked, setStorageChecked] = useState(false);
  const [storageBusy, setStorageBusy] = useState(false);
  const [storageError, setStorageError] = useState('');
  const [voiceProfiles, setVoiceProfiles] = useState<VoiceProfile[]>([]);
  const [activeVoiceProfileId, setActiveVoiceProfileId] = useState('');
  const activeVoiceProfile =
    voiceProfiles.find((profile) => profile.id === activeVoiceProfileId) ?? null;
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

  // Hardware detection is automatic: it runs once the backend can answer
  // (after the first-run storage choice, when there is one) and again after
  // installs finish, so CPU/RAM/GPU/runtime fields never sit at "Pending
  // probe" waiting for a button. A failure is kept in state and shown on
  // the dependencies page instead of being swallowed.
  const runSystemProbe = async (force = false) => {
    if (probeInFlightRef.current) return;
    if (!force && probedProfile?.isProbed) return;
    probeInFlightRef.current = true;
    setProbeState('running');
    setProbeError('');
    try {
      const receipt = await rvcBackendBridge.probeSystemEnvironment();
      handleBridgeReceipt(receipt);
      const payload = receipt.payloadPreview as SystemProfile | undefined;
      if (receipt.accepted && payload?.isProbed) {
        setProbedProfile(payload);
        setProbeState('done');
      } else {
        setProbeState('failed');
        setProbeError(receipt.summary || 'System probe failed.');
      }
    } catch (error) {
      setProbeState('failed');
      setProbeError(error instanceof Error ? error.message : String(error));
    } finally {
      probeInFlightRef.current = false;
    }
  };
  const runSystemProbeRef = useRef(runSystemProbe);
  runSystemProbeRef.current = runSystemProbe;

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

  // Install progress is polled at app level so it stays visible at the top
  // of every section, not only on the dependencies page. Values are the
  // backend's real plan/operation state; nothing is estimated here.
  useEffect(() => {
    let stopped = false;
    let pollInFlight = false;
    const poll = async () => {
      // Never stack polls: on a busy backend each queued poll held a
      // webview connection that real fetches (playback) then waited on.
      if (pollInFlight) return;
      pollInFlight = true;
      try {
      const receipt = await rvcBackendBridge.dependencyProgress();
      if (stopped || !receipt.accepted || !receipt.payloadPreview) return;
      const payload = receipt.payloadPreview;
      setDependencyProgress(payload);
      const running =
        payload.installAll.state === 'running' ||
        payload.installAll.state === 'cancelling' ||
        payload.active.length > 0;
      if (wasInstallingRef.current && !running) {
        void refreshDependencyStatuses();
        void runSystemProbeRef.current(true);
      }
      wasInstallingRef.current = running;
      } finally {
        pollInFlight = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1500);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Storage choice comes before any install: on first run the shell does
  // not start the backend (no runtime download, no pip) until the user
  // picks where everything heavy lives. If heavy data still sits in the
  // old default folder after a drive was chosen, offer the migration.
  const refreshStorageState = async () => {
    try {
      setStorageState(await getStorageState());
    } catch {
      setStorageState(null);
    } finally {
      setStorageChecked(true);
    }
  };

  useEffect(() => {
    void refreshStorageState();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-probe as soon as probing is possible: immediately when there is no
  // storage gate (web/dev or an already-chosen folder), otherwise right
  // after the user picks where everything installs. Keyed by the chosen
  // folder so a storage change re-probes against the new backend/data.
  useEffect(() => {
    if (!storageChecked) return;
    if (storageState && !storageState.chosen) return;
    const key = storageState?.currentDir ?? 'default';
    if (autoProbeKeyRef.current === key) return;
    autoProbeKeyRef.current = key;
    void runSystemProbeRef.current(true);
  }, [storageChecked, storageState]);

  const refreshVoiceProfiles = async () => {
    const receipt = await rvcBackendBridge.listProfiles();
    const payload = receipt.payloadPreview as
      | {profiles?: VoiceProfile[]; activeProfileId?: string}
      | undefined;
    if (receipt.accepted && payload?.profiles) {
      setVoiceProfiles(payload.profiles);
      setActiveVoiceProfileId(payload.activeProfileId ?? payload.profiles[0]?.id ?? '');
    }
  };

  useEffect(() => {
    void refreshVoiceProfiles();
    const timer = window.setInterval(() => {
      if (!voiceProfiles.length) void refreshVoiceProfiles();
    }, 3000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceProfiles.length]);

  const handleSelectVoiceProfile = async (id: string) => {
    setActiveVoiceProfileId(id);
    await rvcBackendBridge.setActiveProfile(id);
  };

  const handleCreateVoiceProfile = async () => {
    const name = window.prompt(
      locale === 'fa' ? 'نام پروفایل تازه (مثلاً نام خواننده):' : 'New profile name (e.g. the singer’s name):',
    );
    if (!name?.trim()) return;
    const receipt = await rvcBackendBridge.createProfile(name.trim());
    handleBridgeReceipt(receipt);
    await refreshVoiceProfiles();
  };

  const handleRenameVoiceProfile = async () => {
    if (!activeVoiceProfile) return;
    const name = window.prompt(
      locale === 'fa' ? 'نام تازه‌ی پروفایل:' : 'New profile name:',
      activeVoiceProfile.name,
    );
    if (!name?.trim()) return;
    const receipt = await rvcBackendBridge.renameProfile(activeVoiceProfile.id, name.trim());
    handleBridgeReceipt(receipt);
    await refreshVoiceProfiles();
  };

  const applyStorageChoice = async (path: string, moveExisting: boolean) => {
    setStorageBusy(true);
    setStorageError('');
    try {
      await setDataDir(path, moveExisting);
      await restartBackend();
      await refreshStorageState();
      void refreshDependencyStatuses();
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : String(error));
      // The shell stops the backend before copying; bring it back on the
      // previous location if the change did not complete.
      try {
        await restartBackend();
      } catch {
        /* first run: backend stays waiting for the choice */
      }
      await refreshStorageState();
    } finally {
      setStorageBusy(false);
    }
  };

  const handleChooseStorageFolder = async () => {
    const chosen = await pickFolder();
    if (chosen) await applyStorageChoice(chosen, true);
  };

  useEffect(() => {
    if (activeSection !== 'system-dependencies') return;
    void refreshDependencyStatuses();
    void runSystemProbeRef.current(false);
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
    setActiveSection('system-dependencies');
    await runSystemProbe(true);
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
        {storageState && (!storageState.chosen || storageState.legacyMigrationPending) && (
          <div
            role="alert"
            className="rounded-xl border border-amber-500/50 bg-amber-50 dark:bg-[#171208] p-4 space-y-3 text-sm"
          >
            {!storageState.chosen ? (
              <>
                <p className="font-semibold text-zinc-900 dark:text-zinc-100">
                  {locale === 'fa'
                    ? 'اول بگو همه‌چیز کجا نصب شود'
                    : 'First, choose where everything installs'}
                </p>
                <p className="text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
                  {locale === 'fa'
                    ? `هنوز هیچ چیزی نصب نشده است. ران‌تایم پایتون، موتور، وابستگی‌ها، مدل‌ها، دیتاست و کش‌ها همه در پوشه‌ای می‌روند که انتخاب می‌کنی؛ اگر درایو دیگری می‌خواهی (مثلاً E:) همین حالا انتخابش کن تا هیچ نصب سنگینی روی C: نرود. پوشه‌ی پیش‌فرض فعلی: ${storageState.defaultDir}${storageState.legacyPresent ? ' — داده‌ی قبلی هم در همین پوشه هست و با انتخاب پوشه‌ی تازه به آنجا کپی می‌شود (چیزی حذف نمی‌شود).' : ''}`
                    : `Nothing is installed yet. The Python runtime, engine, dependencies, models, datasets and caches all go into the folder you choose; pick another drive (e.g. E:) now so no heavy install lands on C:. Current default folder: ${storageState.defaultDir}${storageState.legacyPresent ? ' — existing data is in that folder and will be copied to the new one (nothing is deleted).' : ''}`}
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={storageBusy}
                    onClick={() => void handleChooseStorageFolder()}
                    className="h-9 px-4 rounded-md bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold disabled:opacity-50"
                  >
                    {storageBusy
                      ? locale === 'fa' ? 'در حال انجام…' : 'Working…'
                      : locale === 'fa' ? 'انتخاب پوشه (مثلاً روی E:)' : 'Choose a folder (e.g. on E:)'}
                  </button>
                  <button
                    type="button"
                    disabled={storageBusy}
                    onClick={() => void applyStorageChoice(storageState.defaultDir, false)}
                    className="h-9 px-4 rounded-md border border-zinc-300 dark:border-zinc-700 text-xs font-medium text-zinc-800 dark:text-zinc-200 disabled:opacity-50"
                  >
                    {locale === 'fa' ? 'همین پوشه‌ی پیش‌فرض' : 'Use the default folder'}
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="font-semibold text-zinc-900 dark:text-zinc-100">
                  {locale === 'fa'
                    ? 'داده‌ی قبلی هنوز در پوشه‌ی قدیمی است'
                    : 'Existing data is still in the old folder'}
                </p>
                <p className="text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
                  {locale === 'fa'
                    ? `محل انتخابی تو ${storageState.currentDir} است، ولی ران‌تایم/موتور/مدل‌های قبلی در ${storageState.legacyDir} مانده‌اند. آن‌ها را به محل انتخابی کپی کنم تا دوباره دانلود نشوند؟ چیزی از پوشه‌ی قبلی حذف نمی‌شود و از این پس هیچ نصب سنگینی روی درایو قبلی نمی‌رود.`
                    : `Your chosen location is ${storageState.currentDir}, but the previous runtime/engine/models are still in ${storageState.legacyDir}. Copy them to the chosen location so they are not downloaded again? Nothing is deleted from the old folder, and no heavy install will go to the old drive from now on.`}
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={storageBusy}
                    onClick={() => void applyStorageChoice(storageState.currentDir, true)}
                    className="h-9 px-4 rounded-md bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold disabled:opacity-50"
                  >
                    {storageBusy
                      ? locale === 'fa' ? 'در حال کپی…' : 'Copying…'
                      : locale === 'fa' ? 'کپی کن به محل انتخابی' : 'Copy to the chosen location'}
                  </button>
                  <button
                    type="button"
                    disabled={storageBusy}
                    onClick={() => void dismissLegacyMigration().then(refreshStorageState)}
                    className="h-9 px-4 rounded-md border border-zinc-300 dark:border-zinc-700 text-xs font-medium text-zinc-800 dark:text-zinc-200 disabled:opacity-50"
                  >
                    {locale === 'fa' ? 'نه، لازم نیست' : 'No, not needed'}
                  </button>
                </div>
              </>
            )}
            {storageError && (
              <p className="text-xs text-red-600 dark:text-red-400" dir="auto">{storageError}</p>
            )}
          </div>
        )}
        {voiceProfiles.length > 0 && (
          <div className="rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] px-4 py-3 flex flex-wrap items-center gap-3 text-xs">
            <span className="font-semibold text-zinc-900 dark:text-zinc-100">
              {locale === 'fa' ? 'پروفایل صدا:' : 'Voice profile:'}
            </span>
            <select
              value={activeVoiceProfileId}
              onChange={(event) => void handleSelectVoiceProfile(event.target.value)}
              className="h-9 min-w-44 rounded-md border border-zinc-300 dark:border-zinc-700 bg-transparent px-2 text-zinc-900 dark:text-zinc-100"
              aria-label={locale === 'fa' ? 'انتخاب پروفایل صدا' : 'Select voice profile'}
            >
              {voiceProfiles.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void handleCreateVoiceProfile()}
              className="h-9 px-3 rounded-md bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 font-semibold"
            >
              {locale === 'fa' ? 'پروفایل تازه' : 'New profile'}
            </button>
            <button
              type="button"
              onClick={() => void handleRenameVoiceProfile()}
              className="h-9 px-3 rounded-md border border-zinc-300 dark:border-zinc-700 font-medium text-zinc-800 dark:text-zinc-200"
            >
              {locale === 'fa' ? 'تغییر نام' : 'Rename'}
            </button>
            {activeVoiceProfile && (
              <span className="text-zinc-500 dark:text-zinc-400" dir="auto">
                {locale === 'fa'
                  ? `مدل‌های این پروفایل: ${activeVoiceProfile.singingExpName} و ${activeVoiceProfile.speakingExpName} — ضبط، دیتاست و آموزش هر پروفایل جداست.`
                  : `This profile's models: ${activeVoiceProfile.singingExpName} and ${activeVoiceProfile.speakingExpName} — recordings, dataset and training are separate per profile.`}
              </span>
            )}
          </div>
        )}
        {(() => {
          const plan = dependencyProgress?.installAll;
          const activeId = dependencyProgress?.active[0] ?? '';
          const running =
            plan?.state === 'running' || plan?.state === 'cancelling' || Boolean(activeId);
          const terminalKey =
            plan && plan.total > 0 && !running && plan.state !== 'idle'
              ? `${plan.state}:${plan.completed.length}:${plan.failed.length}`
              : '';
          if (!running && (!terminalKey || terminalKey === dismissedProgressKey)) return null;
          const doneCount =
            (plan?.completed.length ?? 0) +
            (plan?.failed.length ?? 0) +
            (plan?.optionalFailed.length ?? 0);
          const currentId = plan?.current || activeId;
          const operation =
            (currentId && dependencyProgress?.operations[currentId]) ||
            Object.values(dependencyProgress?.operations ?? {})[0];
          const currentName =
            DEPENDENCY_CATALOG.find((item) => item.id === currentId)?.name ?? currentId;
          const percent = operation?.percent ?? null;
          const fa = locale === 'fa';
          return (
            <div
              role="status"
              aria-live="polite"
              className="sticky top-16 z-20 rounded-xl border border-[#DC4433]/40 bg-white dark:bg-[#151114] p-3 shadow-sm space-y-2"
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                  {running
                    ? fa
                      ? 'در حال نصب وابستگی‌ها…'
                      : 'Installing dependencies…'
                    : plan?.state === 'succeeded'
                      ? fa
                        ? 'نصب وابستگی‌ها تمام شد.'
                        : 'Dependency installation finished.'
                      : plan?.state === 'cancelled'
                        ? fa
                          ? 'نصب لغو شد؛ نصب‌شده‌ها سر جایشان ماندند.'
                          : 'Installation cancelled; completed packs stay installed.'
                        : fa
                          ? 'بعضی وابستگی‌ها نصب نشدند؛ علت واقعی در صفحه‌ی وابستگی‌هاست.'
                          : 'Some dependencies failed; real causes are on the dependencies page.'}
                </span>
                {running && plan && plan.total > 0 && (
                  <span className="font-mono tabular-nums text-zinc-600 dark:text-zinc-300">
                    {fa ? 'قدم' : 'Step'} {Math.min(doneCount + 1, plan.total)}/{plan.total}
                  </span>
                )}
                {running && currentName && (
                  <span dir="ltr" className="font-medium text-zinc-800 dark:text-zinc-200">
                    {currentName}
                  </span>
                )}
                {running && operation?.file && (
                  <span dir="ltr" className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 truncate max-w-[320px]">
                    {operation.file}
                  </span>
                )}
                {running && percent != null && (
                  <span className="font-mono tabular-nums text-zinc-600 dark:text-zinc-300">{percent}%</span>
                )}
                {running && operation?.totalBytes ? (
                  <span dir="ltr" className="font-mono tabular-nums text-[11px] text-zinc-500 dark:text-zinc-400">
                    {Math.round((operation.downloadedBytes ?? 0) / 1048576)}/
                    {Math.round(operation.totalBytes / 1048576)} MB
                  </span>
                ) : null}
                <span className="ms-auto flex items-center gap-2">
                  {running ? (
                    <button
                      type="button"
                      onClick={() =>
                        void (plan && plan.total > 0
                          ? rvcBackendBridge.cancelInstallAll()
                          : rvcBackendBridge.cancelDependencyOperation(activeId)
                        ).then(handleBridgeReceipt)
                      }
                      className="h-8 px-3 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold"
                    >
                      {plan?.state === 'cancelling'
                        ? fa
                          ? 'در حال لغو…'
                          : 'Cancelling…'
                        : fa
                          ? 'لغو نصب'
                          : 'Cancel installation'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setDismissedProgressKey(terminalKey)}
                      className="h-8 px-3 rounded-md border border-zinc-200 dark:border-[#26262D] text-xs font-semibold"
                    >
                      {fa ? 'بستن' : 'Dismiss'}
                    </button>
                  )}
                </span>
              </div>
              {running && percent != null && (
                <div className="h-1.5 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                  <div
                    className="h-full bg-[#DC4433] transition-[width] duration-500"
                    style={{width: `${Math.min(100, Math.max(0, percent))}%`}}
                  />
                </div>
              )}
              {running && operation?.detail && (
                <p dir="ltr" className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 truncate">
                  {operation.detail}
                </p>
              )}
            </div>
          );
        })()}
        {activeSection === 'start' && (
          <StartView
            key={activeVoiceProfileId || 'no-profile'}
            voiceProfile={activeVoiceProfile}
            dependencyMissingCount={missingDependencyCount}
            dependenciesLoaded={Object.keys(dependencyStatuses).length > 0}
            hasInstrumental={Boolean(mixHandoff?.instrumentalPath)}
            hasConvertedVocal={Boolean(mixHandoff?.vocalPath)}
            onNavigate={setActiveSection}
            onOpenRecording={(project) => {
              setRecordingProject(project);
              setActiveSection('recording-studio');
            }}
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
            key={activeVoiceProfileId || 'no-profile'}
            voiceProfile={activeVoiceProfile}
            initialProject={recordingProject}
            onBridgeReceipt={handleBridgeReceipt}
            onContinueToTraining={(expName, datasetDir) => {
              setTrainingHandoff({expName, datasetDir, nonce: Date.now()});
              setActiveSection('training-pipeline');
            }}
          />
        )}
        {activeSection === 'training-pipeline' && (
          <TrainingPipelineView
            key={activeVoiceProfileId || 'no-profile'}
            voiceProfile={activeVoiceProfile}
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
            probeState={probeState}
            probeError={probeError}
            onProbe={() => runSystemProbe(true)}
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
