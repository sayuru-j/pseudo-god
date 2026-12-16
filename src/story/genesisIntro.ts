import { gameAudio } from '../audio';
import { createGenesisGift, type StoryGenesis } from './genesis';

/** Fallback if the VO is missing / muted / fails to load. */
const LINE_MS = 3000;
const GIFT_INTERVAL_MS = 1200;
const HOLD_MS = 2000;
const REVEAL_MS = 780;
/** Full-screen fade into gameplay after gifts fly / on skip. */
const EXIT_MS = 1100;

/** Story presentation only. The caller holds the clock and starts the story on completion. */
export class GenesisIntro {
  private root: HTMLElement | null = null;

  get active(): boolean {
    return this.root !== null;
  }

  play(parent: HTMLElement, genesis: StoryGenesis, target: () => HTMLElement | null, complete: () => void): void {
    const root = document.createElement('div');
    root.id = 'genesis-intro';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'Genesis');
    const content = document.createElement('div');
    content.className = 'genesis-content';
    const line = document.createElement('p');
    line.className = 'genesis-line is-pending';
    line.textContent = genesis.line;
    const list = document.createElement('ul');
    list.className = 'genesis-gifts';
    const gifts = genesis.gifts.map(createGenesisGift);
    list.append(...gifts);
    content.append(line, list);
    const skip = document.createElement('button');
    skip.type = 'button';
    skip.className = 'genesis-skip';
    skip.textContent = 'Skip intro';
    root.append(content, skip);

    const previousFocus = document.activeElement;
    let timer: ReturnType<typeof setTimeout>;
    let exiting = false;
    const reduceMotion = (): boolean =>
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const exitMs = (): number => (reduceMotion() ? 1 : EXIT_MS);
    const teardown = (): void => {
      if (this.root !== root) return;
      root.remove();
      this.root = null;
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus({ preventScroll: true });
      }
      complete();
    };
    /** Fade the veil into play, then start the story. */
    const finish = (): void => {
      if (this.root !== root || exiting) return;
      exiting = true;
      clearTimeout(timer);
      gameAudio.stopDialogueClip();
      window.removeEventListener('keydown', keydown, true);
      root.style.pointerEvents = 'none';
      // Natural end already dissolved via is-revealing — just hand off.
      if (root.classList.contains('is-revealing')) {
        timer = setTimeout(teardown, exitMs());
        return;
      }
      // Skip / early exit: fade the black screen into the world.
      root.classList.add('is-exiting');
      timer = setTimeout(teardown, exitMs());
    };
    const keydown = (event: KeyboardEvent): void => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (['Escape', 'Enter', ' '].includes(event.key) && !event.repeat) finish();
    };
    const fly = (): void => {
      if (exiting) return;
      root.classList.add('is-revealing');
      const anchor = target()?.getBoundingClientRect();
      if (anchor?.width && !reduceMotion()) {
        gifts.forEach((gift) => {
          const start = gift.getBoundingClientRect();
          const x = anchor.left + anchor.width / 2 - start.left - start.width / 2;
          const y = anchor.top + anchor.height / 2 - start.top - start.height / 2;
          gift.animate([
            { transform: 'translate(0, 0) scale(1)', opacity: 1 },
            { transform: `translate(${x}px, ${y}px) scale(0.13)`, opacity: 0 },
          ], { duration: REVEAL_MS, easing: 'cubic-bezier(0.52, 0, 0.32, 1)', fill: 'forwards' });
        });
      }
      // Hold until the black veil has faded into gameplay.
      timer = setTimeout(finish, exitMs());
    };
    const revealGift = (index: number): void => {
      if (index === 0) root.classList.add('is-giving');
      const gift = gifts[index];
      if (gift) {
        gift.classList.add('is-revealed');
        gameAudio.playGenesisChime();
      }
      timer = index + 1 < gifts.length
        ? setTimeout(() => revealGift(index + 1), GIFT_INTERVAL_MS)
        : setTimeout(fly, HOLD_MS);
    };

    const startGifts = (): void => {
      if (this.root !== root) return;
      revealGift(0);
    };

    /** Show the line and start VO in the same frame so they land together. */
    const speakLine = (): void => {
      if (this.root !== root) return;
      line.classList.remove('is-pending');
      line.classList.add('is-speaking');
      if (genesis.audio && !gameAudio.muted) {
        void gameAudio
          .playDialogueUrl(genesis.audio)
          .then(startGifts)
          .catch((err) => {
            console.warn('[genesis] VO play failed', genesis.audio, err);
            timer = setTimeout(startGifts, LINE_MS);
          });
      } else {
        timer = setTimeout(startGifts, LINE_MS);
      }
    };

    this.root = root;
    parent.appendChild(root);
    root.addEventListener('click', finish);
    window.addEventListener('keydown', keydown, true);
    skip.focus({ preventScroll: true });

    if (genesis.audio && !gameAudio.muted) {
      void gameAudio
        .preloadDialogueUrl(genesis.audio)
        .catch((err) => {
          console.warn('[genesis] VO preload failed', genesis.audio, err);
        })
        .then(speakLine);
    } else {
      speakLine();
    }
  }
}
