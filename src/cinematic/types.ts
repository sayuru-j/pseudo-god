export type CineMode = 'cinematic' | 'still';
export type CineSource = 'manual' | 'ai' | 'menu';
export type CineCaptureKind = 'timed' | 'dayRange';

export type CineFps = 60 | 120 | 144;

export type CineResolution = '1080p' | '2k' | '4k';

export interface CineResolutionSize {
  width: number;
  height: number;
  label: CineResolution;
}

export const CINE_RESOLUTIONS: Record<CineResolution, CineResolutionSize> = {
  '1080p': { width: 1920, height: 1080, label: '1080p' },
  '2k': { width: 2560, height: 1440, label: '2k' },
  '4k': { width: 3840, height: 2160, label: '4k' },
};

export interface CineRecordOptions {
  mode: CineMode;
  fps: CineFps;
  resolution: CineResolution;
  /** Duration in seconds (cinematic only). */
  durationSec: number;
  captureKind?: CineCaptureKind;
  includeHudAndAudio?: boolean;
  fromDay?: number;
  toDay?: number;
  simSpeed?: number;
  /** World seed — also seeds the shot picker. */
  seed: number;
}

export interface CineProgress {
  frame: number;
  totalFrames: number;
  /** 0..1 */
  ratio: number;
  gameHours: number;
  seeking?: boolean;
}

export type CineCancelCheck = () => boolean;
