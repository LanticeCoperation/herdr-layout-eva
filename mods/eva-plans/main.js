// 計劃書: the dated plan files (specs/YYYY-MM-DD-*.md …) of the project in the focused
// terminal, and a click to have a new Claude, in a new tab, carry one out. Four roles:
//  - props.watch: an invisible copy in the layout; finds the plans, announces new ones.
//  - props.confirm: the dialog before anything runs.
//  - props.file: a reader pane for one plan.
//  - otherwise: the list.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { theme, props, checking, watchFolder, readTextFile, focused, spaces, window, run, notify, nextCommand, openOverlay, closeOverlay, setShared } from "herdr";
import { C, mincho } from "./eva.js";
import { DATA, data, runs, runKey, markRun, foldersOf, scan, describe, progress, busyIn } from "./core.js";
import { promptFor, when, baseName, STATE_LABEL } from "./parse.js";

const TICK_MS = 1000, FOLDER_MS = 10000, SCAN_MS = 30000;

// A plan's progress as small tags: its own state line ("完成 12/21"), else its steps by state ("W-44 待實測", "1-31、W-29 完成"), or its boxes ("☑ 3/5").
// Waiting on the person (待實測) is filled; other unfinished states are outlined orange; done and paused ones grey.
const WAIT = new Set(["doing", "test", "check", "part"]);
function chip(id, text, state) {
  const wait = WAIT.has(state), fill = state === "test";
  return div().id(id).h(18).px(6).flex().items_center().border(1).text_size(10.5).font_weight(700)
    .border_color(wait ? C.orange : C.dim).bg(fill ? C.orange : "#00000000")
    .text_color(fill ? C.ink : wait ? C.orange : state === "done" ? C.lilac : C.dim)
    .when(state === "drop", (el) => el.line_through())
    .child(text);
}
function chips(p, i) {
  if (p.line) return [chip(`plan-line-${i}`, `${STATE_LABEL[p.line.state] ?? p.line.state}${p.line.date ? ` ${p.line.date}` : ""}`, p.line.state)];
  if (p.boxes) return [chip(`plan-box-${i}`, `☑ ${p.boxes.done}/${p.boxes.total}`, p.finished ? "done" : "doing")];
  const by = new Map();
  for (const r of p.rows) by.set(r.state, [...(by.get(r.state) ?? []), r.id]);
  return [...by].map(([state, ids], n) => chip(`plan-st-${i}-${n}`, `${ids.join("、")} ${STATE_LABEL[state] ?? state}`, state));
}

export default class PlanList extends View {
  init(_p, cx) {
    // Layout blocks hand their props through props(), not init's argument.
    const p = props() ?? {};
    this.role = p.watch ? "watch" : p.confirm ? "confirm" : p.file ? "file" : "list";
    this.open = null; // the unfolded plan; null: the newest
    if (this.role === "watch" && !checking()) this.startWatch(cx);
    if (this.role === "confirm") {
      this.handle = cx.focus_handle();
      this.handle.focus();
    }
  }

  // ---------------- watcher ----------------

  startWatch(cx) {
    const known = new Map(); // root -> Set of paths seen
    const began = Date.now(); // on the first look at a project, only plans made since then are new
    let terminal = null, folders = [], foldersAt = 0, scannedAt = 0, scanned = "", dirty = false, last = "";
    let watches = [];
    const arm = (dirs) => {
      const want = dirs.join("|");
      if (want === watches.want && watches.every((w) => w.live)) return;
      for (const w of watches) w.task.cancel?.();
      watches = dirs.map((dir) => {
        const w = { live: true, task: watchFolder(dir) };
        w.task.then(() => { w.live = false; dirty = true; }, () => { w.live = false; });
        return w;
      });
      watches.want = want;
    };
    const publish = (next) => {
      const text = JSON.stringify(next);
      if (text === last) return;
      last = text;
      setShared(DATA, next);
    };
    // "eva-plans.open" (a new plan's toast, or a key in keys.json) shows the side panel.
    cx.spawn(async () => {
      for (;;) {
        if ((await nextCommand()) !== "open") continue;
        run("layout.select", { stack: "panel-body", child: "plans" });
        run("layout.show", { id: "panel" });
      }
    });
    cx.spawn(async (cx) => {
      for (;;) {
        await cx.sleep(TICK_MS);
        // No window yet just after a start: the platform is unknown until there is one.
        if (!window()?.platform || window().visible === false) continue;
        try {
          const now = Date.now(), f = focused();
          const t = f?.terminal ?? terminal; // a mod pane has the keyboard: stay on the last terminal
          if (!t) continue;
          if (t !== terminal || now - foldersAt > FOLDER_MS) {
            terminal = t; foldersAt = now;
            folders = t.includes("/") ? [] : await foldersOf(t);
          }
          if (t.includes("/")) { publish({ root: null, plans: [], error: "遠端機器上的計劃書目前不支援" }); continue; }
          const key = folders.join("|");
          if (key === scanned && !dirty && now - scannedAt < SCAN_MS) continue;
          if (dirty) await cx.sleep(600); // let a burst of writes settle
          dirty = false; scanned = key; scannedAt = Date.now();
          const found = folders.length ? await scan(folders) : null;
          if (!found) { arm([]); publish({ root: null, plans: [], error: null }); continue; }
          // The tracker's folder too, so marking a step done shows at once; not when it is the project
          // itself (a watch there fires on every save in the project): the 30 s rescan covers that.
          const { plans, dir } = await progress(found.root, await describe(found.root, found.files));
          const own = dir && dir.replace(/[\\/]$/, "").toLowerCase() !== found.root.replace(/[\\/]$/, "").toLowerCase();
          arm(own && !found.dirs.includes(dir) ? [...found.dirs, dir] : found.dirs);
          const before = known.get(found.root);
          known.set(found.root, new Set([...(before ?? []), ...plans.map((p) => p.path)]));
          publish({ root: found.root, plans, error: null });
          const fresh = plans.filter((p) => (before ? !before.has(p.path) : p.born > began));
          if (fresh.length) notify({
            title: fresh.length > 1 ? `${fresh.length} 份新的計劃書` : "新的計劃書",
            body: fresh[0].title, level: "info", timeout: 10000, action: { name: "eva-plans.open" },
          });
        } catch (e) {
          publish({ ...(data() ?? { root: null, plans: [] }), error: String(e?.message ?? e) });
        }
      }
    });
  }

  // ---------------- confirm ----------------

  go() {
    const p = props();
    const { root, plan, task } = p.confirm;
    closeOverlay(p.overlay);
    const space = spaces().find((s) => s.active);
    markRun(plan.path, task);
    run("tab.new", {
      name: `${task ? task.id + " " : ""}${plan.title}`.slice(0, 40),
      // A space on another machine cannot open this folder: its own new space then.
      ...(space && !space.machine ? { space: space.id } : {}),
      folder: root,
      argv: ["claude"],
      task: promptFor(plan.rel, task),
    });
  }

  confirm() {
    const t = theme(), p = props(), { root, plan, task, busy } = p.confirm;
    const again = runs()[runKey(plan.path, task)];
    const row = (k, v) => h_flex().gap(10).items_start()
      .child(div().w(56).flex_none().text_color(t.dim).child(k))
      .child(div().flex_1().min_w(0).text_color(t.foreground).child(v));
    const button = (id, label, main, act) => h_flex().id(id).h(32).px(16).items_center().border(1).cursor_pointer()
      .border_color(main ? C.orange : C.purple).bg(main ? C.orange : "#00000000").text_color(main ? C.ink : t.foreground).font_weight(700)
      .hover((s) => s.opacity(0.85)).on_click(act).child(label);
    return v_flex().id("plan-confirm").track_focus(this.handle).size_full().min_h(0).p(18).gap(12).bg("#0a0a0af5").text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "enter") this.go();
        else if (e.key === "escape") closeOverlay(p.overlay);
        else return;
        cx.stop_propagation();
      })
      .child(div().text_size(16).font_weight(700).text_color(C.white).child(task ? `執行任務 ${task.id}？` : "執行整份計劃書？"))
      .child(v_flex().id("plan-confirm-body").flex_1().min_h(0).gap(8).overflow_y_scrollbar()
        .child(row("計劃書", plan.title))
        .when(Boolean(task), (d) => d.child(row("任務", task.title)))
        .child(row("資料夾", root))
        .child(row("方式", "在新分頁啟動新的 Claude，送出執行指令"))
        .when(Boolean(again), (d) => d.child(div().text_color(C.orange).child(`已經在 ${when(again ?? 0)} 啟動過一次`)))
        .when(busy.length > 0, (d) => d.child(div().text_color(C.orange).child(`這個專案現在有 ${busy.length} 個 agent 在工作（${busy.join("、")}），同時修改可能互相衝突`)))
        .child(div().text_color(t.dim).child("計劃書若寫明要 commit 或 push，Claude 會照做。")))
      .child(h_flex().justify_end().gap(8)
        .child(button("plan-no", "取消", false, () => closeOverlay(p.overlay)))
        .child(button("plan-yes", "執行", true, () => this.go())));
  }

  ask(cx, root, plan, task) {
    if (this.asking) return;
    this.asking = true;
    cx.spawn(async (_cx) => {
      let busy = [];
      try { busy = await busyIn(root); } catch { /* only a warning */ }
      this.asking = false;
      openOverlay({ mod: "eva-plans", kind: "dialog", width: 480, height: 330, props: { confirm: { root, plan, task: task ?? null, busy } } });
    });
  }

  // ---------------- reader ----------------

  reader(cx) {
    const t = theme(), file = props().file;
    const mtime = data()?.plans?.find((p) => p.path === file)?.mtime ?? 0;
    if (this.shown !== mtime && !this.reading) {
      this.reading = true;
      cx.spawn(async (cx) => {
        this.text = await readTextFile(file).catch(() => null);
        this.shown = mtime; this.reading = false;
        cx.notify();
      });
    }
    return v_flex().id("plan-reader").size_full().min_h(0).bg("#0a0a0af0").text_color(t.foreground)
      .child(h_flex().h(34).flex_none().px(14).items_center().border_b(1).border_color("#ff6a0059").text_size(12).text_color(t.dim)
        .child(div().flex_1().min_w(0).truncate().child(baseName(file))))
      .child(v_flex().id("plan-reader-body").flex_1().min_h(0).overflow_y_scrollbar().p(16).text_size(14)
        .child(this.text ? TextView.markdown(`plan-md-${this.shown}`, this.text).raw_html(false).selectable(true)
          : div().text_color(t.dim).child(this.shown === undefined ? "讀取中…" : "讀不到這份計劃書（可能已被刪除或搬走）")));
  }

  // ---------------- list ----------------

  list() {
    const t = theme(), d = data(), plans = d?.plans ?? [], started = runs();
    // Unfolded at first: the newest plan not yet finished; none when all are (an unfolded card isn't dimmed).
    const open = this.open ?? plans.find((p) => !p.progress?.finished)?.path;
    const finished = plans.filter((p) => p.progress?.finished).length;
    const going = plans.filter((p) => p.progress && !p.progress.finished).length;
    const small = (id, label, act, main) => h_flex().id(id).h(22).px(8).flex_none().items_center().border(1).cursor_pointer().text_size(11).font_weight(700)
      .border_color(main ? C.orange : C.purple).text_color(main ? C.orange : t.muted).hover((s) => s.bg(main ? "#ff6a0033" : "#6b3fa033"))
      .on_click((_e, cx) => { cx.stop_propagation(); act(cx); }).child(label);
    const ran = (plan, task) => started[runKey(plan.path, task)];
    const card = (plan, i) => {
      const on = plan.path === open, finished = Boolean(plan.progress?.finished);
      return v_flex().id(`plan-${i}`).flex_none().border_b(1).border_color("#6b3fa055").when(on, (el) => el.bg("#6b3fa022"))
        .when(finished && !on, (el) => el.opacity(0.5))
        .child(h_flex().id(`plan-head-${i}`).relative().px(12).py(8).gap(8).items_start().cursor_pointer().hover((s) => s.bg("#6b3fa033"))
          .on_click((_e, cx) => { this.open = on ? "" : plan.path; cx.notify(); })
          .when(on, (el) => el.child(div().absolute().left(0).top(0).bottom(0).w(3).bg(C.orange)))
          .child(v_flex().flex_1().min_w(0).gap(3)
            .child(div().when(!on, (el) => el.truncate()).text_color(on ? C.white : t.foreground).font_weight(on ? 700 : 500).child(plan.title))
            .when(Boolean(plan.progress), (el) => el.child(h_flex().flex_wrap().gap(4).children(chips(plan.progress, i))))
            .child(h_flex().gap(8).text_size(11).text_color(t.dim)
              .child(when(plan.mtime))
              .child(plan.tasks.length ? `${plan.tasks.length} 項任務` : "沒有任務清單")
              .when(Boolean(ran(plan)), (el) => el.child(div().text_color(C.green).child(`已啟動 ${when(ran(plan) ?? 0)}`))))))
        .when(on, (el) => el
          .child(v_flex().pl(16).pr(12).children(plan.tasks.map((task) => h_flex().min_h(28).py(3).gap(8).items_center()
            .child(div().w(task.id.length > 3 ? 48 : 24).flex_none().text_size(12).font_weight(700).text_color(C.orange).child(task.id))
            .child(v_flex().flex_1().min_w(0).text_size(12).text_color(t.muted).child(task.title)
              .when(Boolean(ran(plan, task)), (x) => x.child(div().text_size(11).text_color(C.green).child(`已啟動 ${when(ran(plan, task) ?? 0)}`))))
            .child(small(`run-${i}-${task.id}`, "執行", (cx) => this.ask(cx, d.root, plan, task), true)))))
          .child(h_flex().px(12).pt(6).pb(10).gap(8).justify_end()
            .child(small(`view-${i}`, "看內容", () => run("pane.split", { direction: "right", mod: "eva-plans", props: { file: plan.path } })))
            .child(small(`run-${i}`, "執行整份", (cx) => this.ask(cx, d.root, plan, null), true))));
    };
    return v_flex().id("plans").size_full().min_h(0).overflow_hidden().bg("#0a0a0ae0").border_1().border_color("#6b3fa0aa").text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color("#ff6a0059")
        .child(h_flex().gap(8).items_end()
          .child(div().font_family(mincho()).font_weight(700).text_size(20).line_height(1).mb(-2).text_color(C.white).child("計畫"))
          .child(div().text_size(10).line_height(1).font_weight(700).text_color(C.orange).child("PLANS")))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(12).text_color(t.dim).child(d?.root ? baseName(d.root) : ""))
        .when(finished + going > 0, (el) => el.child(h_flex().flex_none().gap(6).text_size(11).font_weight(700)
          .child(div().text_color(C.orange).child(`未完 ${going}`))
          .child(div().text_color(C.dim).child(`完成 ${finished}`)))))
      .child(v_flex().id("plans-body").flex_1().min_h(0).overflow_y_scrollbar()
        .when(Boolean(d?.error), (el) => el.child(div().p(12).text_size(12).text_color(C.orange).child(d?.error ?? "")))
        .when(!plans.length && !d?.error, (el) => el.child(div().p(12).text_size(12).text_color(t.dim)
          .child(d ? "這個終端機的專案裡沒有計劃書（specs/ 或 docs/superpowers/ 下，檔名以日期開頭的 .md）" : "讀取中…")))
        .children(plans.map(card)));
  }

  render(cx) {
    if (this.role === "watch") return div();
    if (this.role === "confirm") return this.confirm();
    if (this.role === "file") return this.reader(cx);
    return this.list();
  }
}
