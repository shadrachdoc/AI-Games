import { unable } from './encode.ts';

/** What the button controls. */
export interface Studio {
  /** Seconds driven since recording began, or null when not recording. */
  recorded(): number | null;
  start(): void;
  /** Makes the film and saves it; tells how far it is, from 0 to 1, and gives the file's name, or null when cancelled. */
  make(progress: (part: number) => void): Promise<{ name: string; size: number } | null>;
  cancel(): void;
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** The record button. */
export class FilmBar {
  private readonly studio: Studio;
  private readonly bar = document.getElementById('film')!;
  private readonly record = document.getElementById('film-record') as HTMLButtonElement;
  private readonly cancel = document.getElementById('film-cancel') as HTMLButtonElement;
  private readonly note = document.getElementById('film-note')!;
  private busy = false;
  private shown = '';

  constructor(studio: Studio) {
    this.studio = studio;
    this.record.addEventListener('click', () => {
      this.record.blur();
      void this.toggle();
    });
    this.cancel.addEventListener('click', () => {
      this.cancel.blur();
      studio.cancel();
    });
    window.addEventListener('keydown', (e) => {
      if (e.repeat || e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.ctrlKey || e.metaKey || e.altKey || this.bar.hidden) return;
      if (e.code === 'KeyK') void this.toggle();
    });
    window.addEventListener('beforeunload', (e) => { if (this.busy || studio.recorded() !== null) e.preventDefault(); });
    void unable().then((why) => {
      this.record.disabled = why !== '';
      this.note.textContent = why;
    });
  }

  open(): void {
    this.bar.hidden = false;
  }

  /** Every frame while playing: keeps the clock on the button going. */
  update(): void {
    const s = this.studio.recorded();
    this.label(s === null ? 'Record' : `Stop ${clock(s)}`, s !== null);
  }

  private label(text: string, on: boolean): void {
    if (text === this.shown) return;
    this.record.textContent = this.shown = text;
    this.record.classList.toggle('on', on);
  }

  /** Starts recording, or ends it and makes the film. */
  async toggle(): Promise<void> {
    if (this.busy || this.record.disabled) return;
    if (this.studio.recorded() === null) {
      this.note.textContent = '';
      this.studio.start();
      return;
    }
    this.busy = this.record.disabled = true;
    this.cancel.hidden = false;
    const began = performance.now();
    try {
      const made = await this.studio.make((part) => {
        const left = part > 0.03 ? ((performance.now() - began) / 1000 / part) * (1 - part) : 0;
        this.label(`Making the film ${Math.floor(part * 100)}%`, false);
        this.note.textContent = left ? `The game waits meanwhile. About ${clock(left)} left.` : 'The game waits meanwhile.';
      });
      this.note.textContent = made ? `Film ready: ${made.name} (${(made.size / 1e6).toFixed(1)} MB). The browser is putting it in your Downloads folder; keep this page open until it is there.` : 'Cancelled. No film was saved.';
    } catch (e) {
      console.error('No film:', e);
      this.note.textContent = `The film could not be made: ${e instanceof Error ? e.message : e}`;
    }
    this.busy = this.record.disabled = false;
    this.cancel.hidden = true;
  }
}
