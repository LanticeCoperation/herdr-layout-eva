// 待決定: what still waits for the person's decision in the focused terminal's project, read
// from its 待決定清單.md on every checked-out branch. A click shows an item's details and
// documents, or hands it to a new Claude or AGY. Four roles:
//  - props.watch: an invisible copy in the layout; reads the lists.
//  - props.confirm: the dialog before an agent starts.
//  - props.file: a reader pane for one document.
//  - otherwise: the list.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { theme, props, checking, readTextFile, focused, spaces, window, run, nextCommand, openOverlay, closeOverlay, shared } from "herdr";
import { C, mincho } from "./eva.js";
import { AGENTS, store, publish, load, folderOf, folded, fold, ran, markRun, busyIn, installed } from "./core.js";
import { baseName, nameOf, promptFor, resolveLink } from "./parse.js";

const TICK_MS = 1000, SCAN_MS = 10000;
const DOT = [C.green, "#e8c547", C.orange, C.red]; // 🟢 🟡 🟠 🔴
const EMPTY = { root: null, groups: [], count: 0, error: null };

const when = (ms) => {
  const d = new Date(ms), two = (x) => String(x).padStart(2, "0"), time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString() ? `今天 ${time}` : `${d.getMonth() + 1}/${d.getDate()} ${time}`;
};

export default class Decisions extends View {
  init(_p, cx) {
    const p = props() ?? {};
    this.role = p.watch ? "watch" : p.confirm ? "confirm" : p.file ? "file" : "list";
    this.open = null;
    if (this.role === "watch" && !checking()) this.startWatch(cx);
    if (this.role === "file") this.read(cx);
    if (this.role === "confirm") {
      this.handle = cx.focus_handle();
      this.handle.focus();
    }
  }

  // ---------------- watcher ----------------

  startWatch(cx) {
    let terminal = null, scannedAt = 0;
    // "eva-decisions.open" (a key in keys.json) shows the side panel.
    cx.spawn(async () => {
      for (;;) {
        if ((await nextCommand()) !== "open") continue;
        run("layout.select", { stack: "panel-body", child: "decisions" });
        run("layout.show", { id: "panel" });
      }
    });
    cx.spawn(async (cx) => {
      for (;;) {
        await cx.sleep(TICK_MS);
        if (!window()?.platform || window().visible === false) continue;
        const t = focused()?.terminal ?? terminal; // a mod pane has the keyboard: stay on the last terminal
        if (!t || (t === terminal && Date.now() - scannedAt < SCAN_MS)) continue;
        terminal = t; scannedAt = Date.now();
        try {
          if (t.includes("/")) { publish({ ...EMPTY, error: "遠端機器上的清單目前不支援" }); continue; }
          const folder = await folderOf(t);
          publish((folder && await load(folder)) || EMPTY);
        } catch (e) {
          publish({ ...(store.data ?? EMPTY), error: String(e?.message ?? e) });
        }
      }
    });
  }

  // ---------------- confirm ----------------

  go(agent) {
    const p = props(), { item } = p.confirm;
    closeOverlay(p.overlay);
    const space = spaces().find((s) => s.active);
    markRun(item, agent.name);
    run("tab.new", {
      name: `${nameOf(item)} ${item.title}`.trim().slice(0, 40),
      // A space on another machine cannot open this folder: its own new space then.
      ...(space && !space.machine ? { space: space.id } : {}),
      folder: item.root,
      ...agent.start(promptFor(item)),
    });
  }

  confirm() {
    const t = theme(), p = props(), { item, busy, agents } = p.confirm, again = ran(item);
    const row = (k, v) => h_flex().gap(10).items_start()
      .child(div().w(56).flex_none().text_color(t.dim).child(k))
      .child(div().flex_1().min_w(0).text_color(t.foreground).child(v));
    const button = (id, label, main, act) => h_flex().id(id).h(32).px(16).items_center().border(1).cursor_pointer()
      .border_color(main ? C.orange : C.purple).bg(main ? C.orange : "#00000000").text_color(main ? C.ink : t.foreground).font_weight(700)
      .hover((s) => s.opacity(0.85)).on_click(act).child(label);
    return v_flex().id("decision-confirm").track_focus(this.handle).size_full().min_h(0).p(18).gap(12).bg("#0a0a0af5").text_size(13)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        closeOverlay(p.overlay);
        cx.stop_propagation();
      })
      .child(div().text_size(16).font_weight(700).text_color(C.white).child(`把${item.id ? ` ${nameOf(item)} ` : "這一項"}交給 agent？`))
      .child(v_flex().id("decision-confirm-body").flex_1().min_h(0).gap(8).overflow_y_scrollbar()
        .child(row("項目", item.title))
        .child(row("資料夾", item.root))
        .when(Boolean(item.branch), (d) => d.child(row("分支", item.branch)))
        .child(row("方式", "在新分頁啟動。agent 先找出資料位置並回報現況與建議，等你決定後才修改"))
        .when(Boolean(again), (d) => d.child(div().text_color(C.orange).child(`已經在 ${when(again?.at ?? 0)} 交給 ${again?.agent} 一次`)))
        .when(busy.length > 0, (d) => d.child(div().text_color(C.orange).child(`這個專案現在有 ${busy.length} 個 agent 在工作（${busy.join("、")}）`))))
      .child(h_flex().justify_end().gap(8)
        .child(button("decision-no", "取消", false, () => closeOverlay(p.overlay)))
        .children(AGENTS.filter((a) => agents.includes(a.id)).map((a) => button(`decision-${a.id}`, a.name, true, () => this.go(a)))));
  }

  ask(cx, item) {
    if (this.asking) return;
    this.asking = true;
    cx.spawn(async (_cx) => {
      const [busy, agents] = await Promise.all([busyIn([item.root, store.data?.root ?? item.root]).catch(() => []), installed()]);
      this.asking = false;
      openOverlay({ mod: "eva-decisions", kind: "dialog", width: 480, height: 320, props: { confirm: { item, busy, agents } } });
    });
  }

  // ---------------- reader ----------------

  read(cx) {
    cx.spawn(async (cx) => {
      this.text = await readTextFile(props().file).catch(() => null);
      this.loaded = (this.loaded ?? 0) + 1; // a new id below: a Markdown view keeps its first text
      cx.notify();
    });
  }

  reader() {
    const t = theme(), file = props().file;
    return v_flex().id("decision-reader").size_full().min_h(0).bg("#0a0a0af0").text_color(t.foreground)
      .child(h_flex().h(34).flex_none().px(14).gap(10).items_center().border_b(1).border_color("#ff6a0059").text_size(12).text_color(t.dim)
        .child(div().flex_1().min_w(0).truncate().child(file))
        .child(div().id("decision-reload").flex_none().cursor_pointer().text_color(C.orange).on_click((_e, cx) => this.read(cx)).child("重新讀取")))
      .child(v_flex().id("decision-reader-body").flex_1().min_h(0).overflow_y_scrollbar().p(16).text_size(14)
        .child(this.text ? TextView.markdown(`decision-md-${this.loaded}`, this.text).raw_html(false).selectable(true)
          : div().text_color(t.dim).child(this.loaded ? "讀不到這個檔案（可能已被刪除或搬走，或超過 1 MB）" : "讀取中…")));
  }

  // ---------------- list ----------------

  item(item, key, t) {
    const on = this.open === key, done = ran(item);
    const small = (id, label, act, main) => h_flex().id(id).h(22).px(8).max_w(220).min_w(0).items_center().border(1).cursor_pointer().text_size(11).font_weight(700)
      .border_color(main ? C.orange : C.purple).text_color(main ? C.orange : t.muted).hover((s) => s.bg(main ? "#ff6a0033" : "#6b3fa033"))
      .on_click((_e, cx) => { cx.stop_propagation(); act(cx); }).child(div().min_w(0).truncate().child(label));
    const view = (file) => run("pane.split", { direction: "right", mod: "eva-decisions", props: { file } });
    const docs = item.links.map((l) => ({ label: l.label, file: resolveLink(item.file, l.href) })).filter((l) => l.file);
    const tag = (color, text) => div().text_size(11).text_color(color).child(text);
    return v_flex().id(`d-${key}`).flex_none().border_b(1).border_color("#6b3fa055").when(on, (el) => el.bg("#6b3fa022"))
      .child(h_flex().id(`d-head-${key}`).relative().px(12).py(7).gap(8).items_start().cursor_pointer().hover((s) => s.bg("#6b3fa033"))
        .on_click((_e, cx) => { this.open = on ? null : key; cx.notify(); })
        .when(on, (el) => el.child(div().absolute().left(0).top(0).bottom(0).w(3).bg(C.orange)))
        .child(div().mt(6).size(7).flex_none().bg(item.level === null ? "#00000000" : DOT[item.level]))
        .child(div().w(34).flex_none().text_size(12).font_weight(700).text_color(C.orange).child(item.id ?? "—"))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().when(!on, (el) => el.truncate()).text_color(on ? C.white : t.foreground).font_weight(on ? 700 : 500).child(item.title))
          .when(item.only, (el) => el.child(tag("#b48ae0", `只在 ${item.branch}`)))
          .when(Boolean(item.note), (el) => el.child(tag(C.orange, item.note ?? "")))
          .when(Boolean(done), (el) => el.child(tag(C.green, `已交給 ${done?.agent}，${when(done?.at ?? 0)}`)))))
      .when(on, (el) => el
        .child(v_flex().pl(69).pr(12).gap(6).text_size(12).children(item.fields.map((f) => v_flex()
          .child(div().text_size(11).text_color(t.dim).child(f.name))
          .child(div().text_color(t.muted).child(f.text)))))
        .child(h_flex().flex_wrap().pl(69).pr(12).pt(8).pb(10).gap(6)
          .children(docs.map((d, n) => small(`doc-${key}-${n}`, d.label || baseName(d.file), () => view(d.file))))
          .child(small(`list-${key}`, `清單第 ${item.line} 行`, () => view(item.file)))
          .child(small(`go-${key}`, "交給 agent", (cx) => this.ask(cx, item), true))));
  }

  list() {
    const t = theme(), d = store.data, groups = d?.groups ?? [];
    shared("eva-decisions.tick"); // redraw when the watcher has read something new
    return v_flex().id("decisions").size_full().min_h(0).overflow_hidden().bg("#0a0a0ae0").border_1().border_color("#6b3fa0aa").text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color("#ff6a0059")
        .child(h_flex().flex_none().gap(8).items_end()
          .child(div().font_family(mincho()).font_weight(700).text_size(20).line_height(1).mb(-2).text_color(C.white).child("待決"))
          .child(div().text_size(10).line_height(1).font_weight(700).text_color(C.orange).child(d?.count ? `PENDING ${d.count}` : "PENDING")))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(12).text_color(t.dim)
          .child(d?.root ? `${baseName(d.root)}${d.branch ? ` · ${d.branch}` : ""}` : "")))
      .child(v_flex().id("decisions-body").flex_1().min_h(0).overflow_y_scrollbar()
        .when(Boolean(d?.error), (el) => el.child(div().p(12).text_size(12).text_color(C.orange).child(d?.error ?? "")))
        .when(!groups.length && !d?.error, (el) => el.child(div().p(12).text_size(12).text_color(t.dim)
          .child(!d ? "讀取中…" : d.root ? "這個專案目前沒有待決定的項目" : "這個終端機的專案裡沒有 待決定清單.md（根目錄或 00-專案管理/）")))
        .children(groups.map((g, n) => {
          const shut = folded(d.root, g.name);
          return v_flex().flex_none()
            .child(h_flex().id(`g-${n}`).h(28).px(12).gap(8).items_center().cursor_pointer().bg("#6b3fa033").border_b(1).border_color("#6b3fa055").hover((s) => s.bg("#6b3fa055"))
              .on_click(() => fold(d.root, g.name))
              .child(div().w(10).flex_none().text_size(11).text_color(C.orange).child(shut ? "▸" : "▾"))
              .child(div().flex_1().min_w(0).truncate().text_size(12).font_weight(700).text_color(C.lilac).child(g.name))
              .child(div().flex_none().text_size(11).text_color(t.dim).child(String(g.items.length))))
            .when(!shut, (el) => el.children(g.items.map((item) => this.item(item, `${g.name}|${item.title}`, t))));
        })));
  }

  render() {
    if (this.role === "watch") return div();
    if (this.role === "confirm") return this.confirm();
    if (this.role === "file") return this.reader();
    return this.list();
  }
}
