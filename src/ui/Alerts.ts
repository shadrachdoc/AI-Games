const $ = (id: string) => document.getElementById(id)!;

/** Big words over the game, short hints, and whether the police are after the player. */
export class Alerts {
  private readonly banner = $('banner');
  private readonly hint = $('hint');
  private readonly police = $('police');
  private until = 0;

  /** One word across the screen, such as BUSTED, with a line below; an empty one takes it away. */
  shout(word: string, line = ''): void {
    this.banner.hidden = !word;
    $('banner-word').textContent = word;
    $('banner-line').textContent = line;
  }

  /** A line that goes away by itself. */
  say(text: string, seconds = 3): void {
    this.hint.textContent = text;
    this.until = performance.now() + seconds * 1000;
  }

  update(now: number, wanted: boolean, unseen: number, arrest: number): void {
    if (this.until && now > this.until) {
      this.hint.textContent = '';
      this.until = 0;
    }
    this.police.hidden = !wanted;
    if (!wanted) return;
    const text = arrest > 0 ? 'Police: you are being arrested. Drive off!' : unseen > 3 ? 'Police are searching for you' : 'Police are after you';
    if (this.police.textContent !== text) this.police.textContent = text;
    this.police.style.setProperty('--arrest', `${Math.round(Math.min(1, arrest) * 100)}%`);
  }
}
