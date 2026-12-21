# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- A plan file can say how far it got itself: a `> 狀態：✅ 完成（2026-01-06）` line under its title (also 🔄 進行中, 🔄 待實測, ⏸ 暫緩 and the like) comes before the tracker rows on its card, and a plan started from the Plans panel is asked to keep that line current.
- The Plans panel shows how far each plan got, from the project's `執行計畫.md`: tags with its step ids and their state (完成, 進行中, 待實測, 待驗證, 部分, 未開始, 暫緩), also for plans a design document maps to steps, or `☑ done/total` for plans with ticked check boxes. Finished plans are dimmed, the newest unfinished one is unfolded first, and the header counts 未完 and 完成.
- A click on the 作業区画 SPACES title folds the spaces list down to its title row, which then names the active space, so the agents list gets the room. Another click unfolds it to its earlier size; the fold is kept across restarts.
- A Pending panel (`eva-decisions`, the `PENDING` button between `PLANS` and `SHOTS`, with the number of items) lists what a project's `待決定清單.md` still leaves for the person to decide, grouped by the file's own headings. It reads the list on every checked-out git worktree and marks items that only another branch has, or that another branch decided or changed. An item unfolds to its columns and buttons for the documents it links to; `交給 agent` starts a new Claude Code or Antigravity in that worktree, which reports where things are and waits for a decision before changing anything.
- A Shots panel (`eva-shots`, the `SHOTS` button beside `PLANS`) on Windows and Linux shows the images the focused Claude Code agent and its sub-agents got from their tools as thumbnails: browser screenshots (Claude in Chrome and others) and image files they read. A click opens one large, with newer / older and 100%. The button counts new ones while the panel is closed. ✕ on a thumbnail (刪除 or Delete in the large view) deletes one, and 清除, clicked twice, all of that agent's; they stay away after a restart.
- A Plans panel (`eva-plans`, the `PLANS` button beside `CHANGES`) lists the dated plan files (`specs/YYYY-MM-DD-*.md` and the superpowers folders) of the project the focused agent works in, with their tasks. After a confirmation, `執行` starts a new Claude Code in a new tab with one task or the whole plan as its first message; `看內容` opens the plan beside the terminal. A new plan posts a toast that opens the panel. Tried in Herdr on Windows; on macOS and Linux only the tests for finding plans were run.
- On Windows, agent cards of local Claude Code and Antigravity agents show their task list as `任務 done/total` (orange while a task is in progress, green when all are done, `任務 --` when the session has none) and their sub-agents as `代理 running/total`. A big card of a working agent names the task in progress, or the running sub-agent, on a `▶` line. Claude Code's come from `~/.claude/tasks/<session>/` and the transcript's `subagents/*.meta.json`; Antigravity's from its last `update_steps` call and `brain/<id>/.system_generated/subagents/`.
- The HOST panel shows 外部 and 内部 power plates that light the supply in use, with hazard stripes on battery and red under 20% (from upstream v0.13.0; its sync-rate history on the agent cards is left out).

### Changed
- The records (`任務`, `代理`, `圧縮`, `記録`) sit on a line of their own under the tab name, which no longer gets cut to a few letters. The card grows by that line; the 使用率 number keeps its size.
- Agent cards show 使用率 CONTEXT, the percent of the context window already used, instead of SYNC RATE (the percent still free). The number has no leading zeros (`8.5%`, not `008.5`), and the colour turns orange from 50% used and red from 80%.

### Fixed
- On Windows, agent cards no longer freeze when herdr-core doesn't answer: its `hc get` now gives up after 10 seconds, where one call that never returned used to stop every card's 使用率 for good.
- On Windows, Claude Code cards show their context again instead of `---.-`: Herdr 0.1.21 gives mods no terminal pid, so it now comes from `hc get`, and Claude Code sessions that run as daemon background jobs are found by the terminal's title.

## [0.12.3] - 2026-12-05

_tracks tag `v0.12.3`_

### Fixed
- The HOST panel no longer stays blank on Windows, because the platform is now rechecked until the mod window has finished loading.

## [0.12.2] - 2026-12-04

_tracks tag `v0.12.2`_

### Added
- Files and Changes now track Herdr 0.1.20. On Windows, Files lists OneDrive folders and names with curly quotes, works on remote Windows machines without sh, and lists folders through Linux when Herdr runs terminals in WSL.

### Fixed
- Files shows its git marks and opens previews when the repository's folder path ends in `/`.

## [0.12.1] - 2026-12-02

_tracks tag `v0.12.1`_

### Added
- Merged Herdr 0.1.18 default mod changes into eva-files, eva-changes and eva-spaces: git status scans are now shared per repo and pause while the window is unfocused, and a main or master branch no longer shows on a space row.

## [0.12.0] - 2026-12-02

_tracks tag `v0.12.0`_

### Added
- The update toast now stays up until you close it, instead of vanishing after Herdr's 5 second timeout, so the daily update notice is hard to miss.
- Every EVA toast has a × in its top right corner that closes it without running its action.
- The command deck's top strip shows the layout version (such as `v0.12.0`) at its far right, turning orange as `v0.12.0 → v0.13.0` once a newer release is out, and clicking it then opens the releases page.

## [0.11.0] - 2026-12-02

_tracks tag `v0.11.0`_

### Added
- The HOST panel now shows CPU, memory, network, throttling and battery on Windows instead of staying empty (#8, #10, thanks @linmasaki).
- Claude Code and Codex agent cards now show SYNC RATE on Windows instead of `---.-`, and Claude Code also shows its compaction count, transcript size and version (#10, thanks @linmasaki).
- Titles now use a bundled Shippori Mincho off macOS, so Windows and Linux no longer fall back to an arbitrary font; macOS keeps Hiragino Mincho (#10, thanks @linmasaki).

### Fixed
- Clicking the update toast on Windows now opens the releases page in your default browser instead of doing nothing (#10, thanks @linmasaki).

## [0.10.2] - 2026-11-26

_tracks tag `v0.10.2`_

### Fixed
- OpenCode agent cards show their context window again instead of `---.-`, because the models.dev catalog lookup now matches the cache key of any version (as in opencode 2.4.1's `models-dev:v3:catalog`).

## [0.10.1] - 2026-11-25

_tracks tag `v0.10.1`_

### Fixed
- OpenCode agent cards show their sync rate again: current OpenCode no longer writes models.json, so the context window is now read from the model catalog in OpenCode's own database, and older versions still use the cache file.
