import assert from "node:assert/strict";
import test from "node:test";

import {
  AUTO_UNGROUP_STORAGE_KEY,
  DEFAULT_AUTO_UNGROUP_ENABLED,
  chunkIds,
  groupedTabIds,
  isGroupedGroupId,
  normalizeAutoUngroupSetting,
  readAutoUngroupEnabled,
  shouldUngroupCreatedTab,
  shouldUngroupUpdatedTab,
  tabIdsInGroup,
  ungroupAllGroupedTabs,
  ungroupCreatedGroupIfEnabled,
  ungroupCreatedTabIfEnabled,
  ungroupGroup,
  ungroupTabIds,
  ungroupUpdatedTabIfEnabled,
  writeAutoUngroupEnabled,
} from "../lib/auto-ungroup.js";

function fakeStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    async get(key) {
      return key in data ? { [key]: data[key] } : {};
    },
    async set(values) {
      Object.assign(data, values);
    },
  };
}

function fakeChrome(tabs) {
  const calls = { query: [], ungroup: [] };
  return {
    calls,
    tabs: {
      async query(queryInfo = {}) {
        calls.query.push({ ...queryInfo });
        if (queryInfo.groupId != null) {
          return tabs.filter((tab) => tab.groupId === queryInfo.groupId);
        }
        return [...tabs];
      },
      async ungroup(tabIds) {
        calls.ungroup.push([...tabIds]);
      },
    },
  };
}

const MIXED_TABS = [
  { id: 11, groupId: 1 },
  { id: 12, groupId: 1 },
  { id: 13, groupId: -1 },
  { id: 14, groupId: 2 },
  { groupId: 2 },
  { id: 15 },
  { id: 11, groupId: 1 },
];

// ---------------------------------------------------------------- 設定値

test("normalizeAutoUngroupSetting: 未設定・想定外の値は既定値（ON）に寄せる", () => {
  assert.equal(DEFAULT_AUTO_UNGROUP_ENABLED, true);
  assert.equal(normalizeAutoUngroupSetting(undefined), true);
  assert.equal(normalizeAutoUngroupSetting(null), true);
  assert.equal(normalizeAutoUngroupSetting("false"), true);
  assert.equal(normalizeAutoUngroupSetting(0), true);
});

test("normalizeAutoUngroupSetting: boolean はそのまま使う", () => {
  assert.equal(normalizeAutoUngroupSetting(true), true);
  assert.equal(normalizeAutoUngroupSetting(false), false);
});

test("read/writeAutoUngroupEnabled: storage への読み書き", async () => {
  const storage = fakeStorage();
  assert.equal(await readAutoUngroupEnabled(storage), true);

  assert.equal(await writeAutoUngroupEnabled(storage, false), false);
  assert.equal(storage.data[AUTO_UNGROUP_STORAGE_KEY], false);
  assert.equal(await readAutoUngroupEnabled(storage), false);

  assert.equal(await writeAutoUngroupEnabled(storage, true), true);
  assert.equal(await readAutoUngroupEnabled(storage), true);
});

// ---------------------------------------------------------------- 判定

test("isGroupedGroupId: -1 と非数値はグループなし、それ以外はグループあり", () => {
  assert.equal(isGroupedGroupId(-1), false);
  assert.equal(isGroupedGroupId(undefined), false);
  assert.equal(isGroupedGroupId(null), false);
  assert.equal(isGroupedGroupId("1"), false);
  assert.equal(isGroupedGroupId(1), true);
});

test("groupedTabIds: グループ所属タブだけを重複なく取り出す", () => {
  assert.deepEqual(groupedTabIds(MIXED_TABS), [11, 12, 14]);
  assert.deepEqual(groupedTabIds([]), []);
  assert.deepEqual(groupedTabIds(undefined), []);
});

test("tabIdsInGroup: 指定グループのタブだけを取り出す", () => {
  assert.deepEqual(tabIdsInGroup(MIXED_TABS, 1), [11, 12, 11]);
  assert.deepEqual(tabIdsInGroup(MIXED_TABS, 2), [14]);
  assert.deepEqual(tabIdsInGroup(MIXED_TABS, -1), []);
  assert.deepEqual(tabIdsInGroup(MIXED_TABS, 99), []);
});

test("shouldUngroupCreatedTab: 作成時点でグループ所属のタブだけ対象", () => {
  assert.equal(shouldUngroupCreatedTab({ id: 1, groupId: 5 }), true);
  assert.equal(shouldUngroupCreatedTab({ id: 1, groupId: -1 }), false);
  assert.equal(shouldUngroupCreatedTab({ id: 1 }), false);
  assert.equal(shouldUngroupCreatedTab({ groupId: 5 }), false);
  assert.equal(shouldUngroupCreatedTab(undefined), false);
});

test("shouldUngroupUpdatedTab: groupId がグループを示す変化だけ対象", () => {
  assert.equal(shouldUngroupUpdatedTab({ groupId: 3 }), true);
  // 解除結果の通知（-1）では対象にならない＝ループしない
  assert.equal(shouldUngroupUpdatedTab({ groupId: -1 }), false);
  assert.equal(shouldUngroupUpdatedTab({ title: "x" }), false);
  assert.equal(shouldUngroupUpdatedTab({}), false);
  assert.equal(shouldUngroupUpdatedTab(undefined), false);
});

// ---------------------------------------------------------------- 解除実行

test("chunkIds: 指定件数で分割し、不正な件数ではエラーになる", () => {
  assert.deepEqual(chunkIds([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(chunkIds([], 2), []);
  assert.throws(() => chunkIds([1], 0), TypeError);
  assert.throws(() => chunkIds([1], 1.5), TypeError);
});

test("ungroupTabIds: チャンクごとに解除し、重複と null を取り除く", async () => {
  const calls = [];
  const result = await ungroupTabIds(
    async (chunk) => {
      calls.push([...chunk]);
    },
    [1, 2, 2, null, 3, undefined, 4],
    2,
  );
  assert.deepEqual(calls, [
    [1, 2],
    [3, 4],
  ]);
  assert.deepEqual(result, { attempted: 4, succeeded: 4, failures: [] });
});

test("ungroupTabIds: 失敗したチャンクを数えて残りを続行する", async () => {
  const result = await ungroupTabIds(
    async (chunk) => {
      if (chunk.includes(3)) {
        throw new Error("そのタブは編集できません");
      }
    },
    [1, 2, 3, 4],
    2,
  );
  assert.equal(result.attempted, 4);
  assert.equal(result.succeeded, 2);
  assert.equal(result.failures.length, 1);
  assert.deepEqual(result.failures[0].tabIds, [3, 4]);
  assert.match(result.failures[0].message, /編集できません/);
});

test("ungroupAllGroupedTabs: 全ウィンドウ分のグループ所属タブを解除する", async () => {
  const chrome = fakeChrome(MIXED_TABS);
  const result = await ungroupAllGroupedTabs(chrome);
  assert.deepEqual(chrome.calls.query, [{}]);
  assert.deepEqual(chrome.calls.ungroup, [[11, 12, 14]]);
  assert.equal(result.attempted, 3);
  assert.equal(result.succeeded, 3);
  assert.deepEqual(result.tabIds, [11, 12, 14]);
});

test("ungroupGroup: 指定グループのタブだけを解除する", async () => {
  const chrome = fakeChrome(MIXED_TABS);
  const result = await ungroupGroup(chrome, 1);
  assert.deepEqual(chrome.calls.query, [{ groupId: 1 }]);
  assert.deepEqual(chrome.calls.ungroup, [[11, 12]]);
  assert.equal(result.succeeded, 2);

  const none = fakeChrome(MIXED_TABS);
  const empty = await ungroupGroup(none, -1);
  assert.deepEqual(empty, {
    attempted: 0,
    succeeded: 0,
    failures: [],
    tabIds: [],
  });
  assert.deepEqual(none.calls.query, []);
  assert.deepEqual(none.calls.ungroup, []);
});

// ---------------------------------------------------------------- 自動解除

test("ungroupCreatedGroupIfEnabled: ON のとき作成されたグループを即解除する", async () => {
  const chrome = fakeChrome(MIXED_TABS);
  const result = await ungroupCreatedGroupIfEnabled(chrome, fakeStorage(), 2);
  assert.equal(result.enabled, true);
  assert.equal(result.succeeded, 1);
  assert.deepEqual(chrome.calls.ungroup, [[14]]);
});

test("ungroupCreatedGroupIfEnabled: OFF のとき何もしない", async () => {
  const chrome = fakeChrome(MIXED_TABS);
  const storage = fakeStorage({ [AUTO_UNGROUP_STORAGE_KEY]: false });
  const result = await ungroupCreatedGroupIfEnabled(chrome, storage, 1);
  assert.equal(result.enabled, false);
  assert.deepEqual(chrome.calls.query, []);
  assert.deepEqual(chrome.calls.ungroup, []);
});

test("ungroupCreatedTabIfEnabled: グループ所属で作られたタブを解除する", async () => {
  const chrome = fakeChrome(MIXED_TABS);
  const on = await ungroupCreatedTabIfEnabled(chrome, fakeStorage(), {
    id: 21,
    groupId: 7,
  });
  assert.equal(on.succeeded, 1);
  assert.deepEqual(chrome.calls.ungroup, [[21]]);

  const ungrouped = fakeChrome(MIXED_TABS);
  const off = await ungroupCreatedTabIfEnabled(ungrouped, fakeStorage(), {
    id: 22,
    groupId: -1,
  });
  assert.equal(off.attempted, 0);
  assert.deepEqual(ungrouped.calls.ungroup, []);
});

test("ungroupUpdatedTabIfEnabled: groupId 変化のときだけ解除し、OFF では何もしない", async () => {
  const chrome = fakeChrome(MIXED_TABS);
  const joined = await ungroupUpdatedTabIfEnabled(
    chrome,
    fakeStorage(),
    31,
    { groupId: 9 },
  );
  assert.equal(joined.succeeded, 1);
  assert.deepEqual(chrome.calls.ungroup, [[31]]);

  const left = await ungroupUpdatedTabIfEnabled(
    chrome,
    fakeStorage(),
    31,
    { groupId: -1 },
  );
  assert.equal(left.attempted, 0);

  const unrelated = await ungroupUpdatedTabIfEnabled(
    chrome,
    fakeStorage(),
    31,
    { title: "新しいタイトル" },
  );
  assert.equal(unrelated.attempted, 0);
  assert.deepEqual(chrome.calls.ungroup, [[31]]);

  const disabled = fakeChrome(MIXED_TABS);
  const storage = fakeStorage({ [AUTO_UNGROUP_STORAGE_KEY]: false });
  const off = await ungroupUpdatedTabIfEnabled(disabled, storage, 31, {
    groupId: 9,
  });
  assert.equal(off.enabled, false);
  assert.deepEqual(disabled.calls.ungroup, []);
});
