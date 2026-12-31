import {invoke} from '@tauri-apps/api/core';
import {open, save} from '@tauri-apps/plugin-dialog';

const isDesktop = '__TAURI_INTERNALS__' in window;

export async function pickFile(extensions?: string[]): Promise<string | null> {
  if (!isDesktop) return null;
  return open({
    multiple: false,
    directory: false,
    filters: extensions?.length
      ? [{name: 'Supported files', extensions}, {name: 'All files', extensions: ['*']}]
      : undefined,
  });
}

export async function pickFiles(extensions?: string[]): Promise<string[]> {
  if (!isDesktop) return [];
  const chosen = await open({
    multiple: true,
    directory: false,
    filters: extensions?.length
      ? [{name: 'Supported files', extensions}, {name: 'All files', extensions: ['*']}]
      : undefined,
  });
  return Array.isArray(chosen) ? chosen : chosen ? [chosen] : [];
}

export async function pickFolder(): Promise<string | null> {
  if (!isDesktop) return null;
  return open({multiple: false, directory: true});
}

export async function pickSaveFile(extension: string): Promise<string | null> {
  if (!isDesktop) return null;
  return save({filters: [{name: extension.toUpperCase(), extensions: [extension]}]});
}

export async function getDataDir(): Promise<string> {
  if (!isDesktop) return '';
  return invoke<string>('get_data_dir');
}

export async function setDataDir(path: string, moveExisting: boolean): Promise<string> {
  if (!isDesktop) throw new Error('Storage settings require the desktop app.');
  return invoke<string>('set_data_dir', {path, moveExisting});
}

export async function openPath(path: string): Promise<void> {
  if (!isDesktop) return;
  await invoke<void>('open_path', {path});
}

export interface StorageState {
  /** False on first run: nothing installs until the user picks a folder. */
  chosen: boolean;
  currentDir: string;
  defaultDir: string;
  legacyDir: string;
  legacyPresent: boolean;
  legacyMigrationPending: boolean;
}

export async function getStorageState(): Promise<StorageState | null> {
  if (!isDesktop) return null;
  return invoke<StorageState>('get_storage_state');
}

export async function dismissLegacyMigration(): Promise<void> {
  if (!isDesktop) return;
  await invoke<void>('dismiss_legacy_migration');
}

export async function restartBackend(): Promise<unknown> {
  if (!isDesktop) return null;
  return invoke<unknown>('restart_backend');
}