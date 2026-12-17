// Generation worker: runs the deterministic pipeline off the main thread and transfers typed arrays back.

import { generateCity, type GenOptions } from './generate';

self.onmessage = (e: MessageEvent<GenOptions>) => {
  try {
    const city = generateCity(e.data, (f, label) => self.postMessage({ type: 'progress', f, label }));
    const transfer: Transferable[] = [city.collider.buffer, city.water.buffer, city.backdrop.boxes.buffer, city.objects.buffer];
    if (city.aoVolume) transfer.push(city.aoVolume.data.buffer);
    for (const c of city.chunks) transfer.push(c.position.buffer, c.normal.buffer, c.surf.buffer, c.fac.buffer, c.win.buffer, c.wab.buffer, c.index.buffer);
    (self as unknown as Worker).postMessage({ type: 'done', city }, transfer);
  } catch (err) {
    self.postMessage({ type: 'error', message: err instanceof Error ? `${err.message}\n${err.stack}` : String(err) });
  }
};
