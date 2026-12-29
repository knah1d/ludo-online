import { CHAT_KEPT, type ChatLine } from '../shared/protocol.ts';
import type { Seat } from '../shared/rules.ts';
import { play } from './sound.ts';

const EMOJI = ['👍', '😂', '😮', '😭', '🎉'];
const LINES = ['Good move!', 'Oh no!', 'Hurry up!', 'Good game!'];
const MUTE_KEY = 'ludo-chat-muted';
const BUBBLE_MS = 5_000;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
/** One to three emoji and nothing else, shown large. */
const ONE = '\\p{Extended_Pictographic}[\\p{Emoji_Modifier}\\uFE0F]*';
const EMOJI_ONLY = new RegExp(`^(?:${ONE}(?:\\u200D${ONE})*\\s*){1,3}$`, 'u');
const isEmoji = (text: string) => EMOJI_ONLY.test(text);

export class Chat {
  private readonly panel = $('chat');
  private readonly log = $('chat-log');
  private readonly input = $<HTMLInputElement>('chat-text');
  private readonly note = $('chat-note');
  private readonly bubble = $<HTMLButtonElement>('bubble');
  private readonly openButton = $('chat-open');
  /** Height of the on-screen keyboard while it covers the page. */
  private keyboard = 0;
  private friend: string | null = null;
  private online = false;
  private unread = 0;
  private lastSent = '';
  private bubbleTimer = 0;
  private noteTimer = 0;
  private readonly hooks: { send(text: string): void; resized(): void };

  constructor(hooks: { send(text: string): void; resized(): void }) {
    this.hooks = hooks;
    this.openButton.onclick = () => (this.panel.hidden ? this.open() : this.close());
    this.bubble.onclick = () => this.open();
    $('chat-close').onclick = () => this.close();
    $('chat-mute').onclick = () => this.setMuted(!this.muted);
    this.panel.onkeydown = (ev) => {
      if (ev.key === 'Escape') this.close();
    };
    $('chat-form').onsubmit = (ev) => {
      ev.preventDefault();
      const text = this.input.value.trim();
      if (text && this.canSend) {
        this.input.value = '';
        this.send(text);
      }
    };
    for (const text of [...EMOJI, ...LINES]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = text;
      button.classList.toggle('emoji', EMOJI.includes(text));
      button.onclick = () => this.send(text);
      $('quick').append(button);
    }
    // The on-screen keyboard covers the page without resizing it, so measure it.
    const view = window.visualViewport;
    const measure = () => {
      if (!view || this.panel.hidden) return;
      const was = this.keyboard;
      const gap = innerHeight - view.height - view.offsetTop;
      this.keyboard = gap > 80 ? gap : 0; // less than that is only the browser's own bars
      this.placeAboveKeyboard(view.height);
      this.scrollDown();
      if (was && !this.keyboard) this.hooks.resized();
    };
    view?.addEventListener('resize', measure);
    view?.addEventListener('scroll', measure);
    this.setMuted(this.muted);
    this.refresh();
  }

  /** The keyboard is up, so the panel is only briefly out of its usual place. */
  get typing(): boolean {
    return this.keyboard > 0;
  }

  /** The area the open panel covers, or null when it is closed. */
  box(): DOMRect | null {
    return this.panel.hidden ? null : this.panel.getBoundingClientRect();
  }

  receive(lines: ChatLine[], mySeat: Seat, history: boolean): void {
    if (history) this.log.replaceChildren();
    for (const line of lines) this.add(line, line.seat === mySeat);
    while (this.log.childElementCount > CHAT_KEPT) this.log.firstElementChild!.remove();
    this.scrollDown();
    const last = lines.at(-1);
    if (history || !last || last.seat === mySeat || this.muted) return;
    play('message');
    if (!this.panel.hidden) return;
    this.unread++;
    this.refresh();
    this.showBubble(last.text);
  }

  /** The server turned the last message down. Put it back so it isn't lost. */
  refused(reason: string): void {
    this.input.value ||= this.lastSent;
    this.say(reason);
  }

  setFriend(name: string | null): void {
    if (name === this.friend) return;
    if (this.friend && !name) this.say(`${this.friend} left the room.`, false);
    else this.say('');
    this.friend = name;
    this.setMuted(this.muted);
    this.refresh();
  }

  setOnline(online: boolean): void {
    this.online = online;
    this.refresh();
  }

  close(): void {
    if (this.panel.hidden) return;
    const hadFocus = this.panel.contains(document.activeElement);
    this.panel.hidden = true;
    document.body.classList.remove('chatting');
    this.keyboard = 0;
    this.placeAboveKeyboard(0);
    this.openButton.setAttribute('aria-expanded', 'false');
    if (hadFocus) this.openButton.focus();
    this.hooks.resized();
  }

  /** Forget everything. Called when we leave the room. */
  reset(): void {
    this.log.replaceChildren();
    this.input.value = '';
    this.friend = null;
    this.unread = 0;
    this.hideBubble();
    this.say('');
    this.setMuted(false);
    this.refresh();
  }

  private open(): void {
    this.panel.hidden = false;
    document.body.classList.add('chatting');
    this.unread = 0;
    this.hideBubble();
    this.openButton.setAttribute('aria-expanded', 'true');
    this.refresh();
    this.scrollDown();
    this.hooks.resized();
    // On a phone this would throw up the keyboard before they have read anything.
    if (matchMedia('(hover: hover)').matches) this.input.focus();
  }

  private placeAboveKeyboard(visible: number): void {
    const { style, classList } = document.body;
    classList.toggle('typing', this.typing);
    if (this.typing) {
      style.setProperty('--keyboard', `${this.keyboard}px`);
      style.setProperty('--visible', `${visible}px`);
    } else {
      style.removeProperty('--keyboard');
      style.removeProperty('--visible');
    }
  }

  private get muted(): boolean {
    return sessionStorage.getItem(MUTE_KEY) === '1';
  }

  private setMuted(muted: boolean): void {
    if (muted) sessionStorage.setItem(MUTE_KEY, '1');
    else sessionStorage.removeItem(MUTE_KEY);
    const button = $('chat-mute');
    button.textContent = muted ? 'Unmute' : 'Mute';
    button.setAttribute('aria-pressed', String(muted));
    button.setAttribute('aria-label', `${muted ? 'Show' : 'Hide'} messages from ${this.friend ?? 'your friend'}`);
    this.panel.classList.toggle('muted', muted);
    if (muted) {
      this.unread = 0;
      this.hideBubble();
      this.refresh();
    }
    if (this.friend) this.say(muted ? `Messages from ${this.friend} are hidden.` : '', false);
  }

  private get canSend(): boolean {
    return this.online && this.friend !== null;
  }

  private send(text: string): void {
    if (!this.canSend) return;
    this.lastSent = text;
    this.hooks.send(text);
  }

  private add(line: ChatLine, mine: boolean): void {
    const item = document.createElement('li');
    item.className = `${mine ? 'mine' : 'theirs'}${isEmoji(line.text) ? ' big' : ''}`;
    item.textContent = line.text;
    this.log.append(item);
  }

  private scrollDown(): void {
    this.log.scrollTop = this.log.scrollHeight;
  }

  private say(text: string, brief = true): void {
    clearTimeout(this.noteTimer);
    this.note.textContent = text;
    if (text && brief) this.noteTimer = window.setTimeout(() => this.setMuted(this.muted), 4_000);
  }

  private showBubble(text: string): void {
    clearTimeout(this.bubbleTimer);
    this.bubble.textContent = text.length > 90 ? `${text.slice(0, 88)}…` : text;
    this.bubble.classList.toggle('big', isEmoji(text));
    this.bubble.setAttribute('aria-label', `${this.friend ?? 'Your friend'} says: ${text}. Open chat`);
    this.bubble.hidden = false;
    this.bubbleTimer = window.setTimeout(() => this.hideBubble(), BUBBLE_MS);
  }

  private hideBubble(): void {
    clearTimeout(this.bubbleTimer);
    this.bubble.hidden = true;
  }

  private refresh(): void {
    const badge = $('unread');
    badge.hidden = this.unread === 0;
    badge.textContent = this.unread > 9 ? '9+' : String(this.unread);
    for (const button of this.panel.querySelectorAll<HTMLButtonElement>('#quick button, #chat-send')) {
      button.disabled = !this.canSend;
    }
  }
}
