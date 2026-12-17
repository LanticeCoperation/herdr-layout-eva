// 截圖 SHOTS: the images the focused Claude Code agent got back from its tools (browser
// screenshots, image files it read), as thumbnails; a click opens one large. Three roles:
//  - props.watch: an invisible copy in the layout; finds the images.
//  - props.shot: the large view, a dialog.
//  - otherwise: the panel.
import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, props, checking, watchFolder, focused, layout, window, run, shared, setShared, nextCommand, openOverlay, closeOverlay } from "herdr";
import { C, mincho, MONO, unzoom } from "./eva.js";
import { store, current, publish, start, stop, sessionOf, look, remove, clear, FRESH } from "./core.js";
import { fit } from "./parse.js";

const TICK_MS = 1000, SESSION_MS = 5000, OPEN_MS = 3000, CLOSED_MS = 12000, ANYWAY_MS = 60000;
const PAGE = 12, SURE_MS = 4000;
const ONLY_WEB = "eva-shots.web"; // shared: show browser screenshots only

const find = (n, id) => (n?.id === id ? n : (n?.children ?? []).reduce((r, c) => r ?? find(c, id), null));
const onScreen = () => {
  const root = layout(), panel = find(root, "panel");
  return Boolean(panel) && !panel.hidden && find(root, "panel-body")?.active === "shots";
};
const two = (n) => String(n).padStart(2, "0");
const clock = (at) => {
  const d = new Date(at), day = d.toDateString() === new Date().toDateString() ? "" : `${d.getMonth() + 1}/${d.getDate()} `;
  return `${day}${two(d.getHours())}:${two(d.getMinutes())}`;
};
const listed = () => {
  const shots = current()?.shots ?? [];
  return shared(ONLY_WEB) === true ? shots.filter((s) => s.kind === "web") : shots;
};
const SOURCE = { web: "瀏覽器", file: "圖片檔", tool: "工具" };
const source = (s) => `${s.sub ? "子代理 · " : ""}${SOURCE[s.kind]}`;

export default class Shots extends View {
  init(_p, cx) {
    // Layout blocks hand their props through props(), not init's argument.
    const p = props() ?? {};
    this.role = p.watch ? "watch" : p.shot ? "large" : "panel";
    this.width = 350;
    this.shown = PAGE;
    this.sure = null; // the session whose 清除 was clicked once
    if (this.role === "watch" && !checking()) this.startWatch(cx);
    if (this.role === "large") {
      this.id = p.shot;
      this.box = null;
      this.actual = false;
      this.handle = cx.focus_handle();
      this.handle.focus();
    }
  }

  async close() {
    if (this.role === "watch") await stop();
  }

  // ---------------- watcher ----------------

  startWatch(cx) {
    // "eva-shots.open" (a key in keys.json) shows the side panel.
    cx.spawn(async () => {
      for (;;) {
        if ((await nextCommand()) !== "open") continue;
        run("layout.select", { stack: "panel-body", child: "shots" });
        run("layout.show", { id: "panel" });
      }
    });
    cx.spawn(async (cx) => {
      await start();
      setShared(FRESH, 0);
      let terminal = null, found = null, foundAt = 0, lookedAt = 0, dirty = true, watch = null, watched = null;
      for (;;) {
        await cx.sleep(TICK_MS);
        // No window yet just after a start: the platform is unknown until there is one.
        if (!window()?.platform || window().visible === false) continue;
        const open = onScreen();
        if (open && shared(FRESH)) setShared(FRESH, 0);
        try {
          const now = Date.now(), t = focused()?.terminal ?? terminal; // a mod pane has the keyboard: stay
          if (!t) continue;
          if (t !== terminal || now - foundAt > SESSION_MS) {
            const next = t.includes("/") ? null : await sessionOf(t);
            if (t !== terminal || next?.id !== found?.id) {
              dirty = true; lookedAt = 0;
              store.current = next?.id ?? null;
              store.state = next ? "reading" : "none";
              setShared(FRESH, 0);
              publish();
            }
            terminal = t; found = next; foundAt = now;
          }
          if (!found) continue;
          const dir = found.main.replace(/[\\/][^\\/]+$/, "");
          if (dir !== watched || !watch) {
            watch?.cancel();
            watched = dir;
            const mine = watch = watchFolder(dir);
            const over = () => { if (watch === mine) { watch = null; dirty = true; } };
            mine.then(over, () => { if (watch === mine) watch = null; });
          }
          const wait = Date.now() - lookedAt;
          if (!(dirty && wait > (open ? OPEN_MS : CLOSED_MS)) && wait < ANYWAY_MS) continue;
          dirty = false;
          const added = await look(cx, found), was = store.state + store.error;
          store.state = "ready"; store.error = null;
          if (added && !onScreen()) setShared(FRESH, (Number(shared(FRESH)) || 0) + added);
          if (added || was !== "readynull") publish();
          lookedAt = Date.now();
        } catch (e) {
          lookedAt = Date.now();
          const error = String(e?.message ?? e);
          if (store.error !== error) { store.error = error; publish(); }
        }
      }
    });
  }

  // ---------------- large view ----------------

  large() {
    const t = theme(), list = listed(), at = list.findIndex((s) => s.id === this.id);
    const shot = list[at] ?? current()?.shots.find((s) => s.id === this.id);
    const go = (by, cx) => { const next = list[at + by]; if (at >= 0 && next) { this.id = next.id; cx.notify(); } };
    // The next older one takes its place, else the next newer; after the last the view closes.
    const del = (cx) => {
      if (!shot) return;
      const next = at < 0 ? null : list[at + 1] ?? list[at - 1];
      remove(shot.id);
      if (!next) return closeOverlay(props().overlay);
      this.id = next.id;
      cx.notify();
    };
    const button = (id, label, act, { on = false, off = false } = {}) => h_flex().id(id).h(26).px(10).flex_none().items_center().border(1).text_size(12).font_weight(700)
      .border_color(on ? C.orange : off ? C.dim + "66" : C.purple).text_color(off ? C.dim : on ? C.orange : t.foreground)
      .when(!off, (el) => el.cursor_pointer().hover((s) => s.bg("#6b3fa033")).on_click((_e, cx) => act(cx))).child(label);
    const actual = (cx) => { this.actual = !this.actual; cx.notify(); };
    // Small shots may grow to twice their size; more only blurs them.
    const size = shot && this.box && (this.actual ? shot : fit(shot, this.box.w - 16, this.box.h - 16, 2));
    return v_flex().id("shot-large").track_focus(this.handle).size_full().min_h(0).bg("#0a0a0af5").text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "left" || e.key === "up") go(-1, cx);
        else if (e.key === "right" || e.key === "down" || e.key === "space") go(1, cx);
        else if (e.key === "enter") actual(cx);
        else if (e.key === "delete") del(cx);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.stop_propagation();
      })
      .child(h_flex().h(44).flex_none().px(14).gap(8).items_center().border_b(1).border_color("#ff6a0059")
        .child(div().flex_none().font_family(mincho()).font_weight(700).text_size(18).text_color(C.white).child("截圖"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted)
          .child(shot ? [clock(shot.at), source(shot), shot.caption || shot.tool, `${shot.w}×${shot.h}`].filter(Boolean).join("  ·  ") : "這張圖已經不在清單裡"))
        .when(at >= 0, (el) => el.child(div().flex_none().font_family(MONO).text_size(12).text_color(C.orange).child(`${at + 1} / ${list.length}`)))
        .child(button("shot-newer", "◀ 較新", (cx) => go(-1, cx), { off: at <= 0 }))
        .child(button("shot-older", "較舊 ▶", (cx) => go(1, cx), { off: at < 0 || at >= list.length - 1 }))
        .child(button("shot-actual", "100%", actual, { on: this.actual, off: !shot }))
        .child(button("shot-delete", "刪除", del, { off: !shot }))
        .child(button("shot-close", "關閉", () => closeOverlay(props().overlay))))
      .child(div().id("shot-box").flex_1().min_h(0).w_full()
        .on_size_change((s, cx) => { this.box = { w: unzoom(s.width), h: unzoom(s.height) }; cx.notify(); })
        .when(this.actual, (el) => el.overflow_scrollbar())
        .when(!this.actual, (el) => el.flex().items_center().justify_center())
        .when(Boolean(size), (el) => el.child(image(shot.file).w(size.w).h(size.h).flex_none())));
  }

  // ---------------- panel ----------------

  panel() {
    const t = theme(), s = current(), list = listed(), web = shared(ONLY_WEB) === true;
    const w = Math.max(90, Math.floor((this.width - 2 - 20 - 10) / 2)), h = Math.round(w * 0.62);
    const chip = (id, label, on, value) => h_flex().id(id).h(22).px(8).items_center().border(1).cursor_pointer().text_size(11).font_weight(700)
      .border_color(on ? C.orange : C.purple).text_color(on ? C.orange : t.muted).hover((x) => x.bg("#6b3fa033"))
      .on_click(() => setShared(ONLY_WEB, value)).child(label);
    const all = s?.shots.length ?? 0, sure = all > 0 && this.sure === s.id;
    // The first click asks, a second within four seconds clears.
    const wipe = (cx) => {
      if (sure) { this.sure = null; clear(s.id); return cx.notify(); }
      const mine = this.asked = {};
      this.sure = s.id;
      cx.notify();
      cx.spawn(async (cx) => {
        await cx.sleep(SURE_MS);
        if (this.asked === mine && this.sure) { this.sure = null; cx.notify(); }
      });
    };
    const card = (shot) => {
      const size = fit(shot, w - 2, h - 2);
      return v_flex().id(`shot-${shot.id}`).w(w).flex_none().gap(3).cursor_pointer()
        .on_click(() => openOverlay({ mod: "eva-shots", kind: "dialog", width: 0.92, height: 0.92, props: { shot: shot.id } }))
        .child(div().id(`thumb-${shot.id}`).relative().w(w).h(h).flex().items_center().justify_center().overflow_hidden().bg("#000000").border(1).border_color("#6b3fa0aa").hover((x) => x.border_color(C.orange))
          .child(image(shot.file).w(size.w).h(size.h).flex_none())
          .child(h_flex().id(`del-${shot.id}`).absolute().top(3).right(3).size(20).items_center().justify_center().bg("#0a0a0acc").border(1).border_color(C.purple)
            .text_size(11).line_height(1).text_color(C.text).cursor_pointer().hover((x) => x.bg(C.red).border_color(C.red).text_color(C.white))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); remove(shot.id); }).child("✕")))
        .child(div().w(w).truncate().text_size(11).text_color(t.muted).child(shot.caption || shot.tool || source(shot)))
        .child(div().w(w).truncate().text_size(10).text_color(t.dim).child(`${clock(shot.at)} · ${source(shot)}`));
    };
    const note = store.error ? store.error
      : store.state === "none" ? "這個終端機裡沒有本機的 Claude Code。"
      : store.state !== "ready" ? "讀取中…"
      : !list.length ? (web && s?.shots.length ? "還沒有瀏覽器截圖。切到「全部」可以看其他圖片。" : "這個 agent 還沒有截圖。") : null;
    return v_flex().id("shots").size_full().min_h(0).overflow_hidden().bg("#0a0a0ae0").border_1().border_color("#6b3fa0aa").text_color(t.foreground).text_size(13)
      .on_size_change((size, cx) => { const next = unzoom(size.width); if (Math.abs(next - this.width) > 1) { this.width = next; cx.notify(); } })
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color("#ff6a0059")
        .child(h_flex().gap(8).items_end()
          .child(div().font_family(mincho()).font_weight(700).text_size(20).line_height(1).mb(-2).text_color(C.white).child("截圖"))
          .child(div().text_size(10).line_height(1).font_weight(700).text_color(C.orange).child("SHOTS")))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(12).text_color(t.dim).child(s?.title ?? "")))
      .child(h_flex().flex_none().px(10).pt(8).gap(6).items_center()
        .child(chip("shots-all", "全部", !web, false)).child(chip("shots-web", "只看瀏覽器", web, true))
        .child(div().flex_1().text_right().text_size(11).text_color(t.dim).child(list.length && !sure ? `${list.length} 張` : ""))
        .when(all > 0, (el) => el.child(h_flex().id("shots-clear").h(22).px(8).flex_none().items_center().border(1).cursor_pointer().text_size(11).font_weight(700)
          .border_color(sure ? C.red : C.purple).text_color(sure ? C.white : t.muted).when(sure, (x) => x.bg(C.red))
          .when(!sure, (x) => x.hover((y) => y.bg("#6b3fa033"))).on_click((_e, cx) => wipe(cx)).child(sure ? `確定清除 ${all} 張？` : "清除"))))
      .child(v_flex().id("shots-body").flex_1().min_h(0).overflow_y_scrollbar().p(10).gap(10)
        .when(Boolean(note), (el) => el.child(div().text_size(12).text_color(store.error ? C.orange : t.dim).child(note ?? "")))
        .child(h_flex().flex_wrap().gap(10).items_start().children(list.slice(0, this.shown).map(card)))
        .when(list.length > this.shown, (el) => el.child(h_flex().id("shots-more").h(28).justify_center().items_center().border(1).border_color(C.purple).text_size(12).text_color(t.muted)
          .cursor_pointer().hover((x) => x.bg("#6b3fa033")).on_click((_e, cx) => { this.shown += PAGE; cx.notify(); }).child(`再顯示 ${Math.min(PAGE, list.length - this.shown)} 張`))));
  }

  render() {
    if (this.role === "watch") return div();
    return this.role === "large" ? this.large() : this.panel();
  }
}
