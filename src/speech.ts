/**
 * Web Speech API dialogue (browser / OS voices). Prefers a local male English voice.
 * Volume/mute follow {@link gameAudio} prefs (SpeechSynthesis is outside WebAudio).
 *
 * Chromium: speak() needs sticky user activation (any prior click/key on the page).
 * Call {@link unlockDialogueSpeech} from pointer/key handlers. Prefer speaking
 * synchronously inside the click that triggers dialogue when possible.
 */

import { gameAudio } from './audio';

const MALE_NAME_RE =
  /\b(male|david|mark|guy|ryan|daniel|james|george|thomas|microsoft david|microsoft mark|google uk english male)\b/i;
const FEMALE_NAME_RE =
  /\b(female|zira|susan|samantha|karen|moira|tessa|fiona|victoria|hazel|linda|microsoft zira|google uk english female)\b/i;

let cachedMaleVoice: SpeechSynthesisVoice | null = null;
let voicesHooked = false;
let speakToken = 0;
let resumeTimer: ReturnType<typeof setInterval> | null = null;

function canSpeak(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

function scoreVoice(v: SpeechSynthesisVoice): number {
  let score = 0;
  const lang = v.lang.toLowerCase();
  const name = v.name;
  if (lang.startsWith('en')) score += 40;
  if (lang.startsWith('en-us') || lang.startsWith('en_us')) score += 12;
  if (lang.startsWith('en-gb') || lang.startsWith('en_gb')) score += 8;
  // Local OS voices (Microsoft on Windows) are far more reliable than cloud ones.
  if (v.localService) score += 60;
  if (/microsoft/i.test(name)) score += 20;
  if (MALE_NAME_RE.test(name)) score += 50;
  if (FEMALE_NAME_RE.test(name)) score -= 50;
  if (v.default) score += 2;
  return score;
}

function pickMaleVoice(): SpeechSynthesisVoice | null {
  if (!canSpeak()) return null;
  const voices = window.speechSynthesis.getVoices();
  if (voices.length === 0) return null;
  let best: SpeechSynthesisVoice | null = null;
  let bestScore = -Infinity;
  for (const v of voices) {
    const s = scoreVoice(v);
    if (s > bestScore) {
      bestScore = s;
      best = v;
    }
  }
  return best;
}

function refreshVoices(): void {
  cachedMaleVoice = pickMaleVoice();
}

function ensureVoicesHook(): void {
  if (!canSpeak() || voicesHooked) return;
  voicesHooked = true;
  refreshVoices();
  window.speechSynthesis.addEventListener('voiceschanged', refreshVoices);
  void window.speechSynthesis.getVoices();
}

function stopResumeWatch(): void {
  if (resumeTimer !== null) {
    clearInterval(resumeTimer);
    resumeTimer = null;
  }
}

function startResumeWatch(): void {
  stopResumeWatch();
  if (!canSpeak()) return;
  resumeTimer = setInterval(() => {
    if (!window.speechSynthesis.speaking) {
      stopResumeWatch();
      return;
    }
    if (window.speechSynthesis.paused) window.speechSynthesis.resume();
  }, 250);
}

function buildUtterance(line: string): SpeechSynthesisUtterance {
  const utter = new SpeechSynthesisUtterance(line);
  const voice = cachedMaleVoice ?? pickMaleVoice();
  if (voice) {
    cachedMaleVoice = voice;
    utter.voice = voice;
    utter.lang = voice.lang || 'en-US';
  } else {
    utter.lang = 'en-US';
  }
  utter.pitch = 0.9;
  utter.rate = 1;
  utter.volume = Math.min(1, Math.max(0.35, gameAudio.userVolume));
  utter.onstart = () => startResumeWatch();
  utter.onend = () => stopResumeWatch();
  utter.onerror = (ev) => {
    stopResumeWatch();
    // not-allowed = no user activation yet; interrupted = we cancelled.
    if (ev.error !== 'interrupted' && ev.error !== 'canceled') {
      console.warn('[speech]', ev.error, 'voice=', utter.voice?.name ?? '(default)');
    }
  };
  return utter;
}

function speakNow(line: string): void {
  if (!canSpeak()) return;
  ensureVoicesHook();
  refreshVoices();
  window.speechSynthesis.resume();
  if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
    window.speechSynthesis.cancel();
  }
  const utter = buildUtterance(line);
  try {
    window.speechSynthesis.speak(utter);
    window.speechSynthesis.resume();
    startResumeWatch();
  } catch (err) {
    console.warn('[speech] speak failed', err);
    stopResumeWatch();
  }
}

/** Call from pointer/key handlers so later dialogue can speak. */
export function unlockDialogueSpeech(): void {
  if (!canSpeak()) return;
  ensureVoicesHook();
  refreshVoices();
  try {
    window.speechSynthesis.resume();
    void window.speechSynthesis.getVoices();
  } catch {
    /* ignore */
  }
}

/** Stop any in-flight dialogue utterance. */
export function cancelDialogueSpeech(): void {
  if (!canSpeak()) return;
  speakToken += 1;
  stopResumeWatch();
  window.speechSynthesis.cancel();
}

/** Browser TTS — off until we want OS voices again (authored MP3s preferred). */
const ENABLE_BROWSER_TTS = false;

/**
 * Speak a short dialogue line (Web Speech TTS).
 * Prefer calling this directly inside a click/key handler when possible.
 */
export function speakDialogue(text: string): void {
  if (!ENABLE_BROWSER_TTS) return;
  const line = text.trim();
  if (!line || !canSpeak()) return;
  if (gameAudio.muted) return;

  const token = ++speakToken;
  if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
    window.speechSynthesis.cancel();
    window.setTimeout(() => {
      if (token !== speakToken || gameAudio.muted) return;
      speakNow(line);
    }, 0);
    return;
  }
  speakNow(line);
}

ensureVoicesHook();
