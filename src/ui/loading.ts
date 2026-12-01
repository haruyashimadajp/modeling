// Loading screen with progress bar (generation runs in a worker and reports progress here).

export function setProgress(fraction: number, label: string): void {
  const fill = document.querySelector<HTMLDivElement>('#loading .fill');
  const lab = document.querySelector<HTMLDivElement>('#loading .label');
  if (fill) fill.style.width = `${Math.round(Math.min(1, Math.max(0, fraction)) * 100)}%`;
  if (lab) lab.textContent = label;
}

export function finishLoading(): void {
  document.getElementById('loading')?.classList.add('done');
}

export function failLoading(message: string): void {
  const lab = document.querySelector<HTMLDivElement>('#loading .label');
  if (lab) {
    lab.textContent = `error: ${message}`;
    lab.style.color = '#ff6070';
  }
}
