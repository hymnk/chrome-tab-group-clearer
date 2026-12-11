import assert from "node:assert/strict";
import test from "node:test";

import {
  SAVED_GROUP_DELETE_STEPS,
  buildPopupViewState,
  loadOpenGroups,
  noUngroupTargetsMessage,
  openGroupsSummaryText,
  summarizeOpenGroups,
} from "../lib/open-groups.js";

function group(id, title, windowId = 1, extra = {}) {
  return { id, title, color: "grey", collapsed: false, windowId, ...extra };
}

function tab(id, groupId, windowId = 1) {
  return { id, groupId, windowId };
}

/** chrome.tabGroups.query / chrome.tabs.query のモック（呼び出し引数を記録する）。 */
function fakeChrome({ groups = [], tabs = [], groupsError = null, tabsError = null } = {}) {
  const calls = { tabGroupsQuery: [], tabsQuery: [] };
  return {
    calls,
    tabGroups: {
      async query(queryInfo) {
        calls.tabGroupsQuery.push(queryInfo);
        if (groupsError) throw groupsError;
        return groups;
      },
    },
    tabs: {
      async query(queryInfo) {
        calls.tabsQuery.push(queryInfo);
        if (tabsError) throw tabsError;
        return tabs;
      },
    },
  };
}

// ---------------------------------------------------------------- 取得経路

test("loadOpenGroups: 条件なし {} で全ウィンドウを取得し、複数ウィンドウを合算する", async () => {
  const chrome = fakeChrome({
    groups: [group(1, "amazon", 10), group(2, "google", 20)],
    tabs: [tab(11, 1, 10), tab(12, 1, 10), tab(21, 2, 20), tab(99, -1, 20)],
  });

  const result = await loadOpenGroups(chrome);

  // ウィンドウを絞らず全件を取ることが、検出漏れが起きない根拠になる
  assert.deepEqual(chrome.calls.tabGroupsQuery, [{}]);
  assert.deepEqual(chrome.calls.tabsQuery, [{}]);
  assert.equal(result.rows.length, 2);
  assert.equal(result.summary.groupCount, 2);
  assert.equal(result.summary.groupedTabCount, 3);
  assert.deepEqual(result.summary.allGroupedTabIds, [11, 12, 21]);
  assert.deepEqual(result.summary.windowIds, [10, 20]);
  assert.equal(result.summary.emptyGroupCount, 0);
});

test("loadOpenGroups: 開いているグループ0件は空配列のまま返り、例外にならない", async () => {
  const chrome = fakeChrome({ groups: [], tabs: [tab(1, -1), tab(2, -1)] });
  const result = await loadOpenGroups(chrome);
  assert.deepEqual(result.rows, []);
  assert.equal(result.summary.groupCount, 0);
  assert.equal(result.summary.groupedTabCount, 0);
  assert.deepEqual(result.summary.allGroupedTabIds, []);
});

test("loadOpenGroups: query の失敗は0件に化けず例外として伝播する", async () => {
  const chrome = fakeChrome({ groupsError: new Error("tabGroups が壊れています") });
  await assert.rejects(() => loadOpenGroups(chrome), /tabGroups が壊れています/);

  const chrome2 = fakeChrome({ tabsError: new Error("tabs が壊れています") });
  await assert.rejects(() => loadOpenGroups(chrome2), /tabs が壊れています/);
});

test("loadOpenGroups: API が無ければ理由付きで失敗し、0件として扱わない", async () => {
  await assert.rejects(() => loadOpenGroups({}), /利用できません/);
  await assert.rejects(() => loadOpenGroups(undefined), /利用できません/);
});

// ---------------------------------------------------------------- 集計

test("summarizeOpenGroups: 一覧に無いグループのタブを orphan として数え、解除対象に含める", () => {
  const summary = summarizeOpenGroups(
    [group(1, "amazon")],
    [tab(11, 1), tab(12, 99), tab(13, -1)],
  );
  assert.equal(summary.groupCount, 1);
  assert.equal(summary.groupedTabCount, 2);
  assert.deepEqual(summary.orphanTabIds, [12]);
  assert.equal(summary.orphanGroupedTabCount, 1);
  assert.deepEqual(summary.allGroupedTabIds, [11, 12]);
});

test("summarizeOpenGroups: タブ0件グループと重複タブを正しく数える", () => {
  const summary = summarizeOpenGroups(
    [group(1, "a"), group(2, "b"), group(3, "c")],
    [tab(11, 1), tab(11, 1), tab(12, 1)],
  );
  assert.equal(summary.groupCount, 3);
  assert.equal(summary.groupedTabCount, 2);
  assert.equal(summary.emptyGroupCount, 2);
});

// ---------------------------------------------------------------- 表示文

test("openGroupsSummaryText: 0件は「開いている」に限定し、保存済みとは別だと分かる形にする", () => {
  const zero = summarizeOpenGroups([], [tab(1, -1)]);
  const text = openGroupsSummaryText(zero);
  assert.match(text, /開いているグループはありません/);
  assert.match(text, /全ウィンドウで0件/);
});

test("openGroupsSummaryText: グループ一覧0件でもグループ内タブがあれば「ありません」と言い切らない", () => {
  // 仮説2（検出漏れ）の診断ケース: tabGroups.query は0件だが tabs.query は
  // グループ所属タブを見つけている状態。件数の食い違い自体を表示する。
  const summary = summarizeOpenGroups([], [tab(11, 5), tab(12, 5), tab(13, -1)]);
  const text = openGroupsSummaryText(summary);
  assert.match(text, /グループに属するタブが2件あります/);
  assert.doesNotMatch(text, /開いているグループはありません/);
});

test("openGroupsSummaryText: 件数ありのときはグループ数とタブ数を出す", () => {
  const summary = summarizeOpenGroups(
    [group(1, "amazon", 1), group(2, "google", 2)],
    [tab(11, 1, 1), tab(21, 2, 2)],
  );
  assert.match(openGroupsSummaryText(summary), /開いているグループ 2件（全ウィンドウ）.*グループ内タブ 2件/);
});

test("noUngroupTargetsMessage: 0件のとき保存済みグループは別問題だと明記する", () => {
  const zero = summarizeOpenGroups([], []);
  const message = noUngroupTargetsMessage(zero);
  assert.match(message, /解除する開いているグループはありませんでした/);
  assert.match(message, /別です/);
  assert.match(message, /件数もこの拡張では分かりません/);
});

test("noUngroupTargetsMessage: 全てタブ0件のときは件数を出して区別する", () => {
  const summary = summarizeOpenGroups([group(1, "a"), group(2, "b")], [tab(1, -1)]);
  const message = noUngroupTargetsMessage(summary);
  assert.match(message, /タブ0件の開いているグループが2件/);
  assert.match(message, /別です/);
});

// ---------------------------------------------------------------- 保存済みグループ案内

test("SAVED_GROUP_DELETE_STEPS: 存在しない一括削除手順を案内しない", () => {
  const steps = SAVED_GROUP_DELETE_STEPS.join("\n");
  // デスクトップ版「閲覧履歴データを削除」にタブグループだけを選ぶ項目は無い
  assert.doesNotMatch(steps, /詳細設定で「タブグループ」だけを選び/);
  assert.match(steps, /複数選択・一括削除メニューは無い/);
  assert.match(steps, /同期が ON のまま削除する/);
});

test("SAVED_GROUP_DELETE_STEPS: 同期の独立トグルが無い画面を前提に案内する", () => {
  const steps = SAVED_GROUP_DELETE_STEPS.join("\n");
  // 158 のアカウント画面では保存済みタブグループは「履歴とタブ」統合トグルに
  // 束ねられ、旧画面の独立行には通常辿れない。存在しない行を OFF にする
  // 手順（旧案内の syncSetup 導線）を案内しないよう固定する。
  assert.match(steps, /「保存済みタブグループ」専用トグルはありません/);
  assert.match(steps, /「履歴とタブ」統合トグルに束ねられています/);
  assert.match(steps, /履歴・開いているタブも止まります/);
  assert.doesNotMatch(steps, /syncSetup/);
  assert.doesNotMatch(steps, /Saved tab groupsトグルを OFF|Saved tab groups トグルを OFF/);
});

test("SAVED_GROUP_DELETE_STEPS: ⋮メニューはサブメニュー方式、右クリックはブックマークバー側と区別する", () => {
  const steps = SAVED_GROUP_DELETE_STEPS.join("\n");
  // Chrome 158 の実装では ⋮→「タブグループ」はホバーで開くサブメニューで、
  // 右クリックのコンテキストメニューはブックマークバー側の経路。
  // 旧案内（⋮メニューで右クリック→削除）のように単一の右クリック手順として
  // 案内すると「右クリックしても何も出ない」失敗を招くため、区別を明記する。
  assert.match(steps, /サブメニュー/);
  assert.match(steps, /右クリックのコンテキストメニュー方式ではありません/);
  assert.match(steps, /ブックマークバー.*右クリック/);
  assert.match(steps, /確認ダイアログ/);
  assert.doesNotMatch(steps, /1件ずつ右クリック→「グループを削除」/);
});

// ---------------------------------------------------------------- 表示状態

test("buildPopupViewState: 取得失敗は0件と区別され、失敗文になる", () => {
  const view = buildPopupViewState({
    rows: [],
    summary: null,
    loadError: new Error("取得に失敗"),
  });
  assert.equal(view.kind, "error");
  assert.match(view.summaryText, /取得できませんでした/);
  assert.doesNotMatch(view.summaryText, /0件/);
  assert.equal(view.showList, false);
  assert.match(view.listMessage, /取得に失敗したため一覧は表示できません/);
});

test("buildPopupViewState: 正常な0件では重複する一覧メッセージを出さない", () => {
  const summary = summarizeOpenGroups([], []);
  const view = buildPopupViewState({ rows: [], summary, loadError: null });
  assert.equal(view.kind, "empty");
  assert.match(view.summaryText, /全ウィンドウで0件/);
  assert.equal(view.showList, false);
  assert.equal(view.listMessage, null);
});

test("buildPopupViewState: 一覧に無いグループのタブだけのときは解除可能である旨のメッセージを出す", () => {
  const summary = summarizeOpenGroups([], [tab(11, 5)]);
  const view = buildPopupViewState({ rows: [], summary, loadError: null });
  assert.equal(view.kind, "empty");
  assert.equal(view.showList, false);
  assert.match(view.listMessage, /グループに属するタブが1件あります/);
  assert.match(view.listMessage, /全グループを解除.*解除できます/);
});

test("buildPopupViewState: グループがあるときは一覧を表示する", () => {
  const groups = [group(1, "amazon")];
  const tabs = [tab(11, 1)];
  const summary = summarizeOpenGroups(groups, tabs);
  const view = buildPopupViewState({
    rows: [{ ...groups[0], tabIds: [11], tabCount: 1 }],
    summary,
    loadError: null,
  });
  assert.equal(view.kind, "ready");
  assert.equal(view.showList, true);
  assert.equal(view.listMessage, null);
});
