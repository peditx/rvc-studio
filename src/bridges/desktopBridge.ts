import {open, save} from '@tauri-apps/plugin-dialog';

const isDesktop = '__TAURI_INTERNALS__' in window;

export async function pickFile(extensions?: string[]): Promise<string | null> {
  if (!isDesktop) return null;
  return open({
    multiple: false,
    directory: false,
    filters: extensions?.length ? [{name: 'Supported files', extensions}] : undefined,
  });
}

export async function pickFolder(): Promise<string | null> {
  if (!isDesktop) return null;
  return open({multiple: false, directory: true});
}

export async function pickSaveFile(extension: string): Promise<string | null> {
  if (!isDesktop) return null;
  return save({filters: [{name: extension.toUpperCase(), extensions: [extension]}]});
}
