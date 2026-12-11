// EVA SFX: plays a sound when an agent starts (and, if asked, when one starts working).
// Lives in a 0px layout block; draws nothing. The sounds in sounds/ are synthesized for this mod.
//
// Layout props (all optional):
//   sounds:  { claude, antigravity, codex, ..., default, working }  MP3 paths, absolute or relative
//            to ~/.config/herdr-app; keys are program keys (or the agent's reported app). Merged over
//            the defaults below; "" or null silences that one.
//   working: true   also play `working` when an agent goes from idle/done/blocked to working
//   helpers: true   also play for sub-agents (agents without a pane)
//   enabled: false  silence everything
// Herdr's own sound switch (settings.json sounds.enabled: false) silences it too.

import { View, div } from "gpui-kit";
import { agents, playSound, props, settings, checking } from "herdr";

const DIR = "mods/eva-sfx/sounds";
const DEFAULTS = {
  claude: `${DIR}/sync-start.mp3`,
  antigravity: `${DIR}/launch.mp3`,
  agy: `${DIR}/launch.mp3`,
  default: `${DIR}/beep.mp3`,
  working: `${DIR}/blip.mp3`,
};
const GRACE = 5000; // ms after this copy starts: agents already running are only remembered
const FRESH = 20000; // a new address counts as a start only if its state changed this recently
const GAP = 1500; // at most one sound in this many ms (a swarm starting at once plays once)

export default class EvaSfx extends View {
  init() {
    this.started = Date.now();
    this.known = new Map(); // address -> last status
    this.last = 0;
  }

  soundFor(a, sounds) {
    for (const key of [a.program?.key, a.app]) if (key && key in sounds) return sounds[key];
    return sounds.default;
  }

  check() {
    const p = props() ?? {};
    const sounds = { ...DEFAULTS, ...(p.sounds ?? {}) };
    const now = Date.now();
    const settling = now - this.started < GRACE;
    const list = agents();
    let pick = null;
    for (const a of list) {
      const before = this.known.get(a.address);
      if (before === undefined) {
        const fresh = a.since == null || now - a.since < FRESH;
        const helper = !a.pane;
        if (!settling && fresh && (p.helpers || !helper)) pick ??= this.soundFor(a, sounds);
      } else if (p.working && a.status === "working" && before !== "working") {
        pick ??= sounds.working;
      }
      this.known.set(a.address, a.status);
    }
    const alive = new Set(list.map((a) => a.address));
    for (const address of this.known.keys()) if (!alive.has(address)) this.known.delete(address);

    const muted = p.enabled === false || settings()?.sounds?.enabled === false || checking();
    if (pick && !muted && now - this.last >= GAP) {
      this.last = now;
      playSound(pick);
    }
  }

  // render runs whenever agents() changes: that is the only signal needed, no timer.
  render() {
    this.check();
    return div().id("eva-sfx");
  }
}
