const STAT_LABELS = {
  energy: 'Energy',
  thirst: 'Thirst',
  hunger: 'Hunger',
  warmth: 'Warmth',
  health: 'Health',
  sickness: 'Sickness remaining',
};

export function statMeterMarkup(kind: keyof typeof STAT_LABELS, initial = 0): string {
  const label = STAT_LABELS[kind];
  return `
    <div class="stat-meter"${kind === 'sickness' || kind === 'warmth' || kind === 'health' ? ' hidden' : ''}>
      <span class="stat-meter-label" aria-hidden="true">${kind === 'sickness' ? 'Sickness' : label}</span>
      <div class="stat-track" role="meter" aria-label="${label}" aria-valuemin="0" aria-valuemax="100"
        aria-valuenow="${initial}" data-stat-meter="${kind}" style="--stat-value: ${initial}%"></div>
    </div>
  `;
}

export function setStatMeter(meter: HTMLElement, value: number, max = 100): void {
  const percent = Math.max(0, Math.min(100, (value / max) * 100));
  meter.style.setProperty('--stat-value', `${percent}%`);
  meter.setAttribute('aria-valuenow', String(Math.round(percent)));
}
