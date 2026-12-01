// Main-thread side of the generation worker.

import type { CityData } from './types';
import type { GenOptions } from './generate';

export function generateInWorker(opts: GenOptions, onProgress: (f: number, label: string) => void): Promise<CityData> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') onProgress(m.f, m.label);
      else if (m.type === 'done') {
        worker.terminate();
        resolve(m.city as CityData);
      } else if (m.type === 'error') {
        worker.terminate();
        reject(new Error(m.message));
      }
    };
    worker.onerror = (e) => {
      worker.terminate();
      reject(new Error(e.message || 'worker failed'));
    };
    worker.postMessage(opts);
  });
}
