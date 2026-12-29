// Reads the book aloud with the voices the browser offers, sentence by sentence.
const synth = globalThis.speechSynthesis;
export const canSpeak = Boolean(synth && globalThis.SpeechSynthesisUtterance);

export class Speaker {
  /** `reader` gives the sentences and shows them, `changed` runs when the state does, `spoke` with every sentence. */
  constructor(reader, { changed, spoke, rate = 1 }) {
    Object.assign(this, { reader, changed, spoke, rate });
    this.playing = false;
    this.open = true;
    this.token = 0;
    this.load();
  }

  load(from = this.reader.firstOn(this.reader.page)) {
    this.sentences = this.reader.sentences(from);
    this.at = 0;
  }

  play() { this.playing = true; this.changed(); this.speak(); }

  // Pausing is stopping: iOS does not reliably resume. Playing starts the sentence again.
  pause() { this.playing = false; this.token++; synth.cancel(); this.changed(); }

  close() { this.open = false; this.pause(); this.reader.mark('spoken', []); }

  setRate(rate) { this.rate = rate; if (this.playing) this.speak(); this.changed(); }

  skip(step) {
    this.at = Math.min(Math.max(0, this.at + step), this.sentences.length - 1);
    if (this.playing) this.speak(); else this.show();
  }

  /** After a page was turned by hand, go on from there. */
  follow() {
    if (this.turning) return;
    this.load();
    if (this.playing) this.speak(); else this.reader.mark('spoken', []);
  }

  /** iOS may stop speech while the app is in the background. */
  wake() { if (this.playing && !synth.speaking) this.speak(); }

  show() {
    const range = this.sentences[this.at];
    if (!range) return;
    const page = this.reader.pageOf({ node: range.startContainer, offset: range.startOffset });
    this.turning = true;
    if (page !== this.reader.page) this.reader.turnTo(page);
    this.turning = false;
    this.reader.mark('spoken', [range]);
  }

  async speak() {
    const token = ++this.token;
    synth.cancel();
    if (this.at >= this.sentences.length) {
      this.turning = true;
      const more = await this.reader.nextSection();
      this.turning = false;
      if (token !== this.token) return;
      if (!more) { this.pause(); return; }
      this.load();
      if (!this.sentences.length) { this.speak(); return; }
    }
    this.show();
    this.spoke();
    const utterance = new SpeechSynthesisUtterance(this.sentences[this.at].toString().replace(/\s+/g, ' ').trim());
    utterance.lang = this.reader.book.language || 'en';
    utterance.rate = this.rate;
    const next = () => { if (token === this.token && this.playing) { this.at++; this.speak(); } };
    utterance.onend = next;
    utterance.onerror = (event) => { if (token === this.token && !/^(canceled|interrupted)$/.test(event.error)) this.pause(); };
    this.utterance = utterance; // kept, or the browser may drop it before it ends
    synth.speak(utterance);
  }
}
