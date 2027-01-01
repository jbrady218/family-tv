// Decides when to put our home screen back on the TV.
//
// The Home button always opens Vizio's own home and that can't be changed, so we watch for it and
// open our page over it. Everything here is about not doing that at the wrong moment.

export const DEFAULTS = {
  pollMs: 120, // while an app is open; the TV answers in about 15 ms
  slowPollMs: 1000, // while the TV is off or not answering
  powerMs: 1000, // between checks that the TV is still on
  watchMs: 300, // between looks while something is opening, so a quick press of Home isn't missed
  confirmMs: 40, // look twice, in case the TV is only passing through its home
  settleMs: 5000, // time for our page to appear before trying again
  launchGraceMs: 8000, // the TV can pass through its home while opening an app
  pauseMs: 15 * 60_000, // after choosing "Vizio Home"
  castWaitMs: 1500, // AirPlay started from our home passes through Vizio's: give it time to say so
  castPollMs: 1000, // while someone is using AirPlay
  loopLimit: 5, // this many takeovers...
  loopWindowMs: 60_000, // ...in this long means something is wrong...
  loopPauseMs: 5 * 60_000, // ...so stop fighting for a while
};

/** @returns {'ours'|'vizio-home'|'other'|'unknown'} */
export function classify(app, homeUrl) {
  if (!app) return 'unknown';
  if (app.nameSpace !== 4) return 'other';
  if (app.message?.startsWith(homeUrl)) return 'ours';
  if (app.appId !== '1') return 'other';
  // Other parts of Vizio's home bundle share its app id but name a different screen.
  try {
    const screen = JSON.parse(app.message)?.app;
    return screen === undefined || screen === 'home' ? 'vizio-home' : 'other';
  } catch {
    return 'vizio-home';
  }
}

/** Whether the TV is on and answering. */
export const isAwake = (tvState) => !['off', 'unreachable', 'unknown'].includes(tvState);

export class Takeover {
  constructor({ tv, homeUrl, settings = {}, now = Date.now, log = () => {} }) {
    this.tv = tv;
    this.homeUrl = homeUrl;
    this.settings = { ...DEFAULTS, ...settings };
    this.now = now;
    this.log = log;
    this.tvState = 'unknown'; // off | unreachable | needs-pairing | ours | vizio-home | other | unknown
    this.homeSeenAt = null;
    this.powerSeenAt = -Infinity; // when the TV last said it was on
    this.awaiting = null; // { screen, until }: something was just launched, so ignore the home until then
    this.pause = null; // { until, byUser, homeShown }
    this.launches = [];
    this.timer = null;
    this.running = false;
    this.onWake = async () => {}; // finishes before the first takeover after the TV turns on
    this.onTakeover = () => {};
    this.casting = async () => false; // whether someone is using AirPlay
    this.lastScreen = null; // 'ours' or 'other', whichever was on last
    this.held = false;
    this.waking = null;
  }

  start() {
    this.running = true;
    this.#loop();
  }

  async #loop() {
    this.timer = null;
    const delay = await this.tick();
    if (this.running) this.timer = setTimeout(() => this.#loop(), delay);
  }

  stop() {
    this.running = false;
    clearTimeout(this.timer);
  }

  /** Call just before opening an app on the user's behalf. */
  appLaunching() {
    this.awaiting = { screen: 'other', until: this.now() + this.settings.launchGraceMs };
    this.homeSeenAt = null;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.#loop(), this.settings.watchMs);
    }
  }

  /** The user asked for Vizio's home: leave it alone until they open an app or turn the TV off. */
  allowVizioHome() {
    this.standAside(this.settings.pauseMs, 'Vizio Home was opened on purpose');
  }

  /** Leaves Vizio's home alone until an app is opened from it, the TV turns off, or time runs out. */
  standAside(ms, reason) {
    this.pause = { until: this.now() + ms, byUser: true, homeShown: false };
    this.log('paused', reason);
  }

  /** Something is wrong: do nothing until the TV is next turned on. */
  giveUp(reason) {
    this.pause = { until: Infinity, byUser: false };
    this.log('paused', reason);
  }

  resume(reason) {
    if (!this.pause) return;
    this.pause = null;
    this.log('resumed', reason);
  }

  /** One look at the TV. Returns the delay before the next one. */
  async tick() {
    const { settings } = this;
    let showing;
    try {
      showing = await this.#look();
    } catch (error) {
      showing = error.code === 'AUTH' ? 'needs-pairing' : 'unreachable';
    }
    const woke = isAwake(showing) && !isAwake(this.tvState);
    if (showing !== this.tvState) {
      this.tvState = showing;
      this.log('tv', showing);
    }

    if (showing === 'ours' || showing === 'other') { this.lastScreen = showing; this.held = false; }
    if (showing === 'off') {
      this.lastScreen = null;
      this.held = false;
      this.awaiting = null;
      this.launches = [];
      this.resume('TV turned off');
    }
    if (woke) {
      if (this.pause?.until === Infinity) this.resume('TV turned on');
      this.waking = this.onWake();
    }
    this.#updatePause(showing);
    if (this.awaiting && (showing === this.awaiting.screen || this.now() >= this.awaiting.until)) this.awaiting = null;

    if (showing !== 'vizio-home' || this.pause || this.awaiting) {
      this.homeSeenAt = null;
      if (this.awaiting) return settings.watchMs;
      return isAwake(showing) ? settings.pollMs : settings.slowPollMs;
    }
    if (this.homeSeenAt === null) {
      this.homeSeenAt = this.now();
      return settings.confirmMs;
    }
    await this.waking;
    if (this.pause) return settings.watchMs;
    if (await this.#someoneIsCasting()) return settings.castPollMs;
    if (!this.pause && this.homeSeenAt !== null) await this.#takeOver();
    return settings.watchMs;
  }

  async #someoneIsCasting() {
    const until = this.homeSeenAt + (this.lastScreen === 'ours' ? this.settings.castWaitMs : 0);
    for (let waited = false; ; waited = true) {
      if (await this.casting()) { this.held = true; return true; }
      if (this.held) { this.held = false; return true; } // look once more before coming back
      if (this.now() >= until) {
        if (waited && (await this.#look().catch(() => 'unknown')) !== 'vizio-home') this.homeSeenAt = null;
        return false;
      }
      await new Promise((ok) => setTimeout(ok, 200));
    }
  }

  async #look() {
    if (this.now() - this.powerSeenAt < this.settings.powerMs) {
      const showing = classify(await this.tv.currentApp(), this.homeUrl);
      // The TV also reports its home while turning off, so never act on that without checking the power.
      if (showing !== 'vizio-home') return showing;
    }
    this.powerSeenAt = -Infinity;
    if (!(await this.tv.isOn())) return 'off';
    this.powerSeenAt = this.now();
    return classify(await this.tv.currentApp(), this.homeUrl);
  }

  #updatePause(showing) {
    if (!this.pause) return;
    if (this.now() >= this.pause.until) return this.resume('pause ended');
    if (!this.pause.byUser) return;
    if (showing === 'vizio-home') this.pause.homeShown = true;
    else if (showing === 'other' && this.pause.homeShown) this.resume('an app was opened from Vizio Home');
  }

  async #takeOver() {
    const { settings } = this;
    const now = this.now();
    this.launches = this.launches.filter((at) => now - at < settings.loopWindowMs);
    if (this.launches.length >= settings.loopLimit) {
      this.launches = [];
      this.pause = { until: now + settings.loopPauseMs, byUser: false };
      this.log('paused', `took over ${settings.loopLimit} times in a row; something keeps closing the page`);
      return;
    }
    this.launches.push(now);
    this.awaiting = { screen: 'ours', until: now + settings.settleMs };
    this.homeSeenAt = null;
    this.log('takeover', 'opening our home');
    this.onTakeover();
    try {
      await this.tv.launchPage(this.homeUrl);
    } catch (error) {
      this.log('error', error.message);
    }
  }
}
