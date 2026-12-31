import React, {useEffect, useState} from 'react';
import {FolderOpen, Save} from 'lucide-react';
import {GlobalConfigParams} from '../../types/rvc';
import {BridgeDispatchResult, rvcBackendBridge} from '../../bridges/rvcBackendBridge';
import {getDataDir, openPath, pickFile, pickFolder, restartBackend, setDataDir} from '../../bridges/desktopBridge';
import {
  PathInputField,
  Phase1ReadinessNote,
  SectionHeader,
  SelectField,
  SliderParameter,
  ToggleParameter,
} from '../shared/AudioControls';
import {useI18n} from '../../i18n/translations';

interface GlobalSettingsViewProps {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onBridgeReceipt: (receipt: BridgeDispatchResult) => void;
}

export function GlobalSettingsView({
  theme,
  onToggleTheme,
  onBridgeReceipt,
}: GlobalSettingsViewProps) {
  const {locale, setLocale, tr} = useI18n();
  const [config, setConfig] = useState<GlobalConfigParams>({
    device: 'auto',
    isHalf: true,
    xPad: 3,
    xQuery: 10,
    xCenter: 60,
    xMax: 65,
    weightRoot: 'assets/weights',
    weightUvr5Root: 'assets/pymss_weights',
    indexRoot: 'logs',
    downloadRoot: '',
    recordingsRoot: '',
    assetsRoot: '',
    ffmpegBinaryPath: 'ffmpeg',
    language: locale === 'fa' ? 'fa_IR' : 'en_US',
  });

  const [dataDir, setDataDirState] = useState('');
  const [storageBusy, setStorageBusy] = useState(false);

  useEffect(() => {
    let mounted = true;
    void rvcBackendBridge.loadGlobalConfig().then((res) => {
      if (!mounted || !res.accepted) return;
      const payload = res.payloadPreview as GlobalConfigParams & {config?: GlobalConfigParams};
      const loaded = payload.config ?? payload;
      if (loaded?.device) setConfig((current) => ({...current, ...loaded}));
    });
    void getDataDir().then((dir) => {
      if (mounted) setDataDirState(dir);
    });
    return () => {
      mounted = false;
    };
  }, []);

  const storageReceipt = (accepted: boolean, summary: string): BridgeDispatchResult => ({
    accepted,
    implementedInPhase: 1,
    actionId: 'storage.dataDir',
    endpointContract: 'tauri storage.set_data_dir',
    summary,
    timestampIso: new Date().toISOString(),
  });

  const handleChangeDataDir = async () => {
    const chosen = await pickFolder();
    if (!chosen) return;
    const moveExisting = window.confirm(
      locale === 'fa'
        ? 'فایل‌های موجود (ران‌تایم، موتور، مدل‌ها و وابستگی‌ها) از محل فعلی به محل تازه کپی شوند؟ چیزی از محل قبلی حذف نمی‌شود.'
        : 'Copy existing files (runtime, engine, models and dependencies) from the current location to the new one? Nothing is deleted from the old location.',
    );
    setStorageBusy(true);
    try {
      const result = await setDataDir(chosen, moveExisting);
      const [saved, report] = result.split('|');
      setDataDirState(saved);
      await restartBackend();
      onBridgeReceipt(
        storageReceipt(
          true,
          locale === 'fa'
            ? `محل ذخیره‌سازی داده‌ها از این پس ${saved} است و بک‌اند دوباره راه‌اندازی شد.${report ? ` گزارش انتقال: ${report}` : ' فایل‌های قبلی در پوشه‌ی قبلی مانده‌اند.'}`
            : `Data storage now points at ${saved} and the backend restarted.${report ? ` Migration report: ${report}` : ' Existing files stayed in the old folder.'}`,
        ),
      );
    } catch (error) {
      // The shell stops the backend before copying so no locked runtime
      // files are skipped; if the change failed, bring the backend back
      // on the previous location instead of leaving the app dead.
      try {
        await restartBackend();
      } catch {
        /* backend may still be waiting for a first-run choice */
      }
      onBridgeReceipt(
        storageReceipt(
          false,
          error instanceof Error ? error.message : String(error),
        ),
      );
    } finally {
      setStorageBusy(false);
    }
  };

  const handleSave = async () => {
    const res = await rvcBackendBridge.saveGlobalConfig({
      ...config,
      language: locale === 'fa' ? 'fa_IR' : 'en_US',
    });
    onBridgeReceipt(res);
  };

  const selectedLanguageValue = locale === 'fa' ? 'fa_IR' : 'en_US';

  return (
    <div className="space-y-6">
      <SectionHeader
        title={tr('Audio & Engine Config', 'تنظیمات صدا و موتور')}
        subtitle={tr(
          'Configure RVC compute precision (config.py), VRAM audio chunking thresholds, asset directory roots, and workstation appearance.',
          'پیکربندی دقت محاسبات RVC (فایل config.py)، آستانه‌های بخش‌بندی حافظه گرافیکی، مسیرهای ریشه مدل‌ها و ظاهر استودیو.'
        )}
        actions={
          <button
            type="button"
            onClick={handleSave}
            className="h-9 px-4 inline-flex items-center gap-2 rounded-md bg-zinc-900 text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white text-xs font-semibold whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{tr('Save Configuration', 'ذخیره پیکربندی')}</span>
          </button>
        }
      />

      <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-4">
        <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
          {tr('Storage & Data Location', 'محل ذخیره‌سازی داده‌ها')}
        </h2>

        <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
          {tr(
            'Python runtime, RVC engine, models, indexes, outputs and logs are all stored in the folder below. Models and weights you download yourself can be placed in this folder (e.g. under assets/weights) and will be picked up by the engine.',
            'موتور پایتون، موتور RVC، مدل‌ها، ایندکس‌ها، خروجی‌ها و لاگ‌ها همگی در پوشه زیر ذخیره می‌شوند. مدل‌ها و وزن‌هایی که خودتان دانلود می‌کنید را می‌توانید در همین پوشه (مثلاً زیر assets/weights) بگذارید تا موتور از آن‌ها استفاده کند.'
          )}
        </p>

        <div className="flex flex-col sm:flex-row gap-3 sm:items-center">
          <code
            className="flex-1 min-w-0 truncate rounded-md border border-zinc-200 dark:border-[#26262D] bg-zinc-50 dark:bg-[#16161B] px-3 py-2 text-xs text-zinc-800 dark:text-zinc-200"
            title={dataDir}
          >
            {dataDir || '…'}
          </code>
          <div className="flex gap-2 shrink-0">
            <button
              type="button"
              disabled={!dataDir || storageBusy}
              onClick={() => void openPath(dataDir)}
              className="h-9 px-3 inline-flex items-center gap-2 rounded-md border border-zinc-200 dark:border-[#26262D] bg-zinc-50 dark:bg-[#16161B] text-xs font-medium text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-[#1E1E24] transition-colors disabled:opacity-50"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>{tr('Open Folder', 'باز کردن پوشه')}</span>
            </button>
            <button
              type="button"
              disabled={storageBusy}
              onClick={() => void handleChangeDataDir()}
              className="h-9 px-3 inline-flex items-center gap-2 rounded-md bg-zinc-900 text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white text-xs font-semibold transition-colors disabled:opacity-50"
            >
              <span>
                {storageBusy
                  ? tr('Moving…', 'در حال انتقال…')
                  : tr('Change Location', 'تغییر محل')}
              </span>
            </button>
          </div>
        </div>

        <Phase1ReadinessNote
          message={tr(
            'Everything heavy follows this folder: Python runtime, engine and assets, dependencies and models, datasets, recordings, outputs, plus pip/Hugging Face/torch caches and temp files. Changing it restarts the backend and asks whether to copy existing files over (nothing is deleted from the old folder). Note the installer folder and this data folder are different choices.',
            'همه‌ی چیزهای سنگین از همین پوشه پیروی می‌کنند: ران‌تایم پایتون، موتور و assets، وابستگی‌ها و مدل‌ها، دیتاست و ضبط‌ها و خروجی‌ها، و کش‌های pip و Hugging Face و torch و فایل‌های موقت. با تغییر محل، بک‌اند دوباره راه‌اندازی می‌شود و می‌پرسد فایل‌های موجود کپی شوند یا نه (چیزی از پوشه‌ی قبلی حذف نمی‌شود). توجه: پوشه‌ی نصب برنامه و این پوشه‌ی دیتا دو انتخاب جدا هستند.'
          )}
        />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-6 studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-5">
          <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
            {tr('Compute Device & Memory Segmentation', 'دستگاه پردازشی و بخش‌بندی حافظه')}
          </h2>

          <SelectField
            id="cfg-device"
            label={tr('Inference / Training Compute Device', 'سخت‌افزار پردازش برای تبدیل و آموزش')}
            value={config.device}
            options={[
              {value: 'auto', label: tr('Auto-Detect Best Accelerator', 'انتخاب خودکار بهترین شتاب‌دهنده')},
              {value: 'cuda:0', label: 'CUDA GPU 0 (cuda:0)'},
              {value: 'cuda:1', label: 'CUDA GPU 1 (cuda:1)'},
              {value: 'dml', label: 'DirectML (dml)'},
              {value: 'cpu', label: tr('CPU Only (cpu)', 'فقط پردازنده مرکزی (cpu)')},
            ]}
            onChange={(v) =>
              setConfig((c) => ({...c, device: v as GlobalConfigParams['device']}))
            }
          />

          <ToggleParameter
            id="cfg-fp16"
            label={tr(
              'Half-Precision Floating Point (is_half / FP16)',
              'محاسبات نیم‌دقت (is_half / FP16)'
            )}
            description={tr(
              'Reduces VRAM usage and accelerates inference on RTX GPUs. Disable (FP32) on GTX 16xx, DirectML, or CPU-only systems.',
              'مصرف VRAM را کاهش داده و سرعت پردازش را در کارت‌های RTX افزایش می‌دهد. در GTX 16xx، DirectML یا CPU غیرفعال (FP32) شود.'
            )}
            checked={config.isHalf}
            onChange={(checked) => setConfig((c) => ({...c, isHalf: checked}))}
          />

          <div className="pt-2 border-t border-zinc-100 dark:border-[#1E1E24] grid grid-cols-1 sm:grid-cols-2 gap-5">
            <SliderParameter
              id="cfg-xpad"
              label={tr('x_pad (Context Padding)', 'x_pad (حاشیه کانتکست)')}
              value={config.xPad}
              min={1}
              max={6}
              step={1}
              defaultValue={3}
              unit="s"
              onChange={(v) => setConfig((c) => ({...c, xPad: v}))}
            />
            <SliderParameter
              id="cfg-xquery"
              label={tr('x_query (Silence Search)', 'x_query (جستجوی سکوت)')}
              value={config.xQuery}
              min={4}
              max={15}
              step={1}
              defaultValue={10}
              unit="s"
              onChange={(v) => setConfig((c) => ({...c, xQuery: v}))}
            />
            <SliderParameter
              id="cfg-xcenter"
              label={tr('x_center (Split Trigger)', 'x_center (آستانه برش)')}
              value={config.xCenter}
              min={20}
              max={90}
              step={2}
              defaultValue={60}
              unit="s"
              onChange={(v) => setConfig((c) => ({...c, xCenter: v}))}
            />
            <SliderParameter
              id="cfg-xmax"
              label={tr('x_max (Max Segment)', 'x_max (حداکثر طول قطعه)')}
              value={config.xMax}
              min={25}
              max={95}
              step={2}
              defaultValue={65}
              unit="s"
              onChange={(v) => setConfig((c) => ({...c, xMax: v}))}
            />
          </div>
        </div>

        <div className="xl:col-span-6 space-y-5">
          <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-4">
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
              {tr('Asset & Binary Paths', 'مسیر فایل‌های پایه و ابزارها')}
            </h2>

            <PathInputField
              id="cfg-weight-root"
              label={tr('Voice Weights Directory (weight_root)', 'پوشه مدل‌های صدا (weight_root)')}
              value={config.weightRoot}
              placeholder="assets/weights"
              onChange={(v) => setConfig((c) => ({...c, weightRoot: v}))}
              onBrowseRequest={async () => {
                const path = await pickFolder();
                if (path) setConfig((c) => ({...c, weightRoot: path}));
              }}
            />

            <PathInputField
              id="cfg-uvr-root"
              label={tr('PyMSS Weights Directory (weight_pymss_root)', 'پوشه مدل‌های PyMSS (weight_pymss_root)')}
              value={config.weightUvr5Root}
              placeholder="assets/pymss_weights"
              onChange={(v) => setConfig((c) => ({...c, weightUvr5Root: v}))}
              onBrowseRequest={async () => {
                const path = await pickFolder();
                if (path) setConfig((c) => ({...c, weightUvr5Root: path}));
              }}
            />

            <PathInputField
              id="cfg-index-root"
              label={tr('Index Search Root (index_root)', 'مسیر جستجوی فایل‌های ایندکس (index_root)')}
              value={config.indexRoot}
              placeholder="logs"
              onChange={(v) => setConfig((c) => ({...c, indexRoot: v}))}
              onBrowseRequest={async () => {
                const path = await pickFolder();
                if (path) setConfig((c) => ({...c, indexRoot: path}));
              }}
            />

            <PathInputField
              id="cfg-download-root"
              label={tr('Download Folder (download_root)', 'پوشه‌ی دانلودها (download_root)')}
              value={config.downloadRoot ?? ''}
              placeholder="downloads"
              onChange={(v) => setConfig((c) => ({...c, downloadRoot: v}))}
              onBrowseRequest={async () => {
                const path = await pickFolder();
                if (path) setConfig((c) => ({...c, downloadRoot: path}));
              }}
            />
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {tr(
                'Downloaded staging files go here; voice models download into the Voice Weights Directory above and are recognised from there. The choice is saved and used for later downloads.',
                'فایل‌های دانلودشده اینجا ذخیره می‌شوند؛ مدل‌های صدا در پوشه‌ی مدل‌های صدا (بالا) دانلود و از همان‌جا شناسایی می‌شوند. این انتخاب ذخیره می‌شود و برای دانلودهای بعدی هم استفاده می‌شود.'
              )}
            </p>

            <PathInputField
              id="cfg-recordings-root"
              label={tr('Samples & Recordings Folder (recordings_root)', 'پوشه‌ی سمپل‌ها و ضبط‌ها (recordings_root)')}
              value={config.recordingsRoot ?? ''}
              placeholder={tr('Empty = data folder / recordings', 'خالی = پوشه‌ی داده / recordings')}
              onChange={(v) => setConfig((c) => ({...c, recordingsRoot: v}))}
              onBrowseRequest={async () => {
                const path = await pickFolder();
                if (path) setConfig((c) => ({...c, recordingsRoot: path}));
              }}
            />
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {tr(
                'Changing it here only points new recordings at the new folder; existing takes are not moved. In the Recording Studio you can change the folder and explicitly choose to move existing takes there too.',
                'تغییر اینجا فقط ضبط‌های تازه را به پوشه‌ی جدید می‌برد و ضبط‌های قبلی منتقل نمی‌شوند. در استودیو ضبط می‌توانی پوشه را عوض کنی و صریحاً انتخاب کنی ضبط‌های قبلی هم منتقل شوند.'
              )}
            </p>

            <PathInputField
              id="cfg-assets-root"
              label={tr('Official RVC Assets Folder (assets_root)', 'پوشه‌ی assets پکیج رسمی RVC (assets_root)')}
              value={config.assetsRoot ?? ''}
              placeholder="E:\AI\RVC-Standalone\assets"
              onChange={(v) => setConfig((c) => ({...c, assetsRoot: v}))}
              onBrowseRequest={async () => {
                const path = await pickFolder();
                if (path) setConfig((c) => ({...c, assetsRoot: path}));
              }}
            />
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {tr(
                'Point this at the assets folder of an existing official RVC package: its pretrained weights, HuBERT, voice models, indices and PyMSS weights are recognised and used in place, with no copying and no re-download. The package root or its pretrained folder work too (Model Workshop > Use existing RVC assets).',
                'این را به پوشه‌ی assets یک پکیج رسمی موجود RVC اشاره بده: وزن‌های آماده، HuBERT، مدل‌های صدا، ایندکس‌ها و وزن‌های PyMSS آن درجا شناخته و استفاده می‌شوند، بدون کپی و بدون دانلود دوباره. ریشه‌ی پکیج یا پوشه‌ی pretrained آن هم کار می‌کند (کارگاه مدل > استفاده از assets موجود RVC).'
              )}
            </p>

            <PathInputField
              id="cfg-ffmpeg"
              label={tr('FFmpeg Executable Path', 'مسیر فایل اجرایی FFmpeg')}
              value={config.ffmpegBinaryPath}
              placeholder="ffmpeg"
              onChange={(v) => setConfig((c) => ({...c, ffmpegBinaryPath: v}))}
              onBrowseRequest={async () => {
                const path = await pickFile();
                if (path) setConfig((c) => ({...c, ffmpegBinaryPath: path}));
              }}
            />
          </div>

          <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-5 space-y-4">
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 pb-3 border-b border-zinc-100 dark:border-[#1E1E24]">
              {tr('Interface Preferences', 'تنظیمات رابط کاربری')}
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
              <SelectField
                id="cfg-lang"
                label={tr('Locale / Language', 'زبان رابط کاربری')}
                value={selectedLanguageValue}
                options={[
                  {value: 'en_US', label: 'English (en_US)'},
                  {value: 'fa_IR', label: 'فارسی (fa_IR)'},
                ]}
                onChange={(v) => {
                  const nextLang = v as GlobalConfigParams['language'];
                  setConfig((c) => ({...c, language: nextLang}));
                  setLocale(nextLang === 'fa_IR' ? 'fa' : 'en');
                }}
              />

              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  {tr('Workstation Theme', 'پوسته استودیو')}
                </span>
                <button
                  type="button"
                  onClick={onToggleTheme}
                  className="w-full h-9 px-3 rounded-md border border-zinc-200 dark:border-[#26262D] bg-zinc-50 dark:bg-[#16161B] text-xs font-medium text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-[#1E1E24] transition-colors"
                >
                  {tr('Active:', 'فعال:')}{' '}
                  {theme === 'dark'
                    ? tr('Studio Carbon Dark', 'کربن تیره استودیویی')
                    : tr('Studio Aluminum Light', 'آلومینیوم روشن استودیویی')}{' '}
                  ({tr('Switch', 'تغییر')})
                </button>
              </div>
            </div>

            <Phase1ReadinessNote
              message={tr(
                'Saved locally and applied to new engine processes. Restart the backend after changing device or paths.',
                'تنظیمات به‌صورت محلی ذخیره و روی پردازش‌های جدید اعمال می‌شود؛ پس از تغییر دستگاه یا مسیرها Backend را دوباره راه‌اندازی کنید.'
              )}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
