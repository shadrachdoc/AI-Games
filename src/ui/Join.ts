import { CARS, CHOICES } from '../cars/models.ts';
import { cleanName, NAME_LONGEST } from '../net/protocol.ts';

const SAVED = 'gta7-player';
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface Choice { name: string; model: number }

/** The first screen: a name and a car. It is there while the game loads behind it. */
export class Join {
  private readonly screen = $('join');
  private readonly form = $<HTMLFormElement>('join-form');
  private readonly button = this.form.querySelector('button')!;
  private readonly note = $('join-note');
  private readonly name = this.form.querySelector<HTMLInputElement>('input[name=name]')!;
  private answer: ((c: Choice) => void) | null = null;
  private pressed = false;

  constructor() {
    this.name.maxLength = NAME_LONGEST;
    const cars = $('join-cars');
    CARS.slice(0, CHOICES).forEach((c, i) => {
      const label = document.createElement('label');
      const radio = Object.assign(document.createElement('input'), { type: 'radio', name: 'car', value: String(i), checked: i === 0 });
      label.append(radio, c.name);
      cars.append(label);
    });
    try {
      const saved = JSON.parse(localStorage.getItem(SAVED) ?? '{}') as Partial<Choice>;
      if (typeof saved.name === 'string') this.name.value = saved.name;
      const radio = cars.querySelector<HTMLInputElement>(`input[value="${Number(saved.model)}"]`);
      if (radio) radio.checked = true;
    } catch {
      // Nothing saved, or saving is switched off.
    }
    // What is typed here is not for driving.
    this.screen.addEventListener('keydown', (e) => e.stopPropagation());
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.pressed = true;
      this.button.disabled = true;
      this.button.textContent = this.answer ? 'Joining…' : 'Loading the world…';
      this.note.textContent = '';
      this.reply();
    });
    this.name.focus();
  }

  private reply(): void {
    if (!this.pressed || !this.answer) return;
    this.pressed = false;
    this.button.textContent = 'Joining…';
    const model = Number(new FormData(this.form).get('car') ?? 0);
    const choice = { name: cleanName(this.name.value), model };
    try {
      localStorage.setItem(SAVED, JSON.stringify(choice));
    } catch {
      // Then it has to be typed again next time.
    }
    this.answer(choice);
    this.answer = null;
  }

  /** Waits until the player has chosen. */
  choice(problem = ''): Promise<Choice> {
    if (problem) {
      this.note.textContent = problem;
      this.button.disabled = false;
      this.button.textContent = 'Play';
    }
    return new Promise((resolve) => {
      this.answer = resolve;
      this.reply();
    });
  }

  /** Whether the first screen is still there. */
  get open(): boolean {
    return this.screen.isConnected;
  }

  close(): void {
    this.screen.remove();
    (document.activeElement as HTMLElement | null)?.blur();
  }
}
