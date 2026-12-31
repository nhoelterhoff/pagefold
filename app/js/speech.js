// Reads the book aloud with the voices the browser offers, sentence by sentence.
import { plain } from './epub.js';

const synth = globalThis.speechSynthesis;
export const canSpeak = Boolean(synth && globalThis.SpeechSynthesisUtterance);

const PAUSE = 250;
let stoppedAt = -Infinity;

/** Stops the voice, if there is anything to stop. */
function hush() {
  if (!synth.speaking && !synth.pending) return;
  synth.cancel();
  stoppedAt = performance.now();
}

/** A voice in the book's language: the exact region, then the reader's own, then any. */
function voiceFor(language) {
  const plain = (tag) => (tag || '').replace('_', '-').toLowerCase();
  const wanted = plain(language) || 'en';
  const base = wanted.split('-')[0];
  const voices = synth.getVoices().filter((v) => plain(v.lang).split('-')[0] === base);
  const own = navigator.languages.map(plain).find((l) => l.split('-')[0] === base && l.includes('-'));
  // Apple also lists joke and robot voices, which nobody wants a book read in.
  const good = voices.filter((v) => !/eloquence|speech\.synthesis\.voice/i.test(v.voiceURI));
  for (const tag of [wanted, own, `${base}-us`]) {
    const match = good.find((v) => plain(v.lang) === tag);
    if (match) return match;
  }
  return good[0] ?? voices[0];
}

/** Without this, the switch for silent mode can mute the voice. */
function playAloud(on) {
  try { if (navigator.audioSession) navigator.audioSession.type = on ? 'playback' : 'auto'; } catch { /* older iOS */ }
}

export class Speaker {
  /** `reader` gives the sentences and shows them, `changed` runs when the state does, `spoke` with every sentence,
      `silent` if no voice starts. */
  constructor(reader, { changed, spoke, silent, rate = 1 }) {
    Object.assign(this, { reader, changed, spoke, silent, rate });
    this.playing = false;
    this.open = true;
    this.token = 0;
    this.load();
  }

  load(from = this.reader.firstOn(this.reader.page)) {
    this.sentences = this.reader.sentences(from);
    this.at = 0;
  }

  play() { playAloud(true); this.playing = true; this.changed(); this.speak(); }

  // Pausing is stopping: iOS does not reliably resume. Playing starts the sentence again.
  pause() { this.playing = false; this.token++; clearTimeout(this.timer); hush(); this.changed(); }

  close() { this.open = false; this.pause(); playAloud(false); this.reader.mark('spoken', []); }

  setRate(rate) { this.rate = rate; if (this.playing) this.speak(); this.changed(); }

  skip(step) {
    this.at = Math.max(0, Math.min(this.at + step, this.sentences.length - 1));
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
    clearTimeout(this.timer);
    hush();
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
    this.say(token);
  }

  /** iOS drops, without any event, whatever is spoken right after cancel(). So wait then, but only then:
      the first sentence has to come straight from the tap. */
  say(token, again = false) {
    clearTimeout(this.timer);
    const wait = stoppedAt + PAUSE - performance.now();
    if (wait > 0) { this.timer = setTimeout(() => { if (token === this.token) this.say(token, again); }, wait); return; }
    const utterance = new SpeechSynthesisUtterance(plain(this.sentences[this.at].toString()).replace(/\s+/g, ' ').trim());
    const voice = voiceFor(this.reader.book.language);
    if (voice) utterance.voice = voice;
    utterance.lang = voice?.lang ?? (this.reader.book.language || 'en-US');
    utterance.rate = this.rate;
    const mine = () => token === this.token && this.playing;
    const begun = () => clearTimeout(this.timer);
    const failed = () => {
      if (!mine()) return;
      begun();
      hush();
      if (again) { this.pause(); this.silent(); } else this.say(token, true);
    };
    utterance.onstart = begun;
    utterance.onend = () => { begun(); if (mine()) { this.at++; this.speak(); } };
    utterance.onerror = failed;
    this.utterance = utterance; // kept, or the browser may drop it before it ends
    synth.speak(utterance);
    if (synth.paused) synth.resume(); // left over from a call or the background
    this.timer = setTimeout(() => { if (mine() && !synth.speaking) failed(); else if (mine()) this.timer = setTimeout(failed, 2500); }, 2500);
  }
}
