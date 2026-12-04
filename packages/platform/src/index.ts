import { isTauri } from '@tauri-apps/api/core';
import type { Platform } from './types';
import { createWebPlatform } from './web';
export * from './types';
export { createWebPlatform } from './web';

export async function createPlatform(samples: Record<string, string>): Promise<Platform> {
  if (isTauri()) return (await import('./tauri')).createTauriPlatform();
  return createWebPlatform(samples);
}
