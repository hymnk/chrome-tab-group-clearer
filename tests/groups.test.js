import assert from "node:assert/strict";
import test from "node:test";

import {
  TAB_GROUP_ID_NONE,
  UNTITLED_LABEL,
  buildMergePlan,
  colorHex,
  displayTitle,
  enrichGroupsWithTabs,
  filterGroupsBySearch,
  groupTabIdsByGroupId,
  isSameGroupTitle,
  isUntitledGroup,
  normalizeGroupTitle,
  planEmptyGroupRemoval,
  summarizeGroups,
} from "../lib/groups.js";

function group(id, title, extra = {}) {
  return {
    id,
    title,
    color: "grey",
    collapsed: false,
    windowId: 1,
    ...extra,
  };
}

function row(id, title, tabIds, extra = {}) {
  return {
    ...group(id, title, extra),
    tabIds,
    tabCount: tabIds.length,
  };
}

// ---------------------------------------------------------------- 正規化

test("normalizeGroupTitle: 前後の空白を取り除き小文字化する", () => {
  assert.equal(normalizeGroupTitle("  Amazon  "), "amazon");
  assert.equal(normalizeGroupTitle("GOOGLE"), "google");
  assert.equal(normalizeGroupTitle("\tKaKaku\t"), "kakaku");
});

test("normalizeGroupTitle: null / undefined / 空文字は空文字になる", () => {
  assert.equal(normalizeGroupTitle(null), "");
  assert.equal(normalizeGroupTitle(undefined), "");
  assert.equal(normalizeGroupTitle(""), "");
  assert.equal(normalizeGroupTitle("   "), "");
});

test("normalizeGroupTitle: 連続する空白を1つにまとめ、全角英数字を寄せる", () => {
  assert.equal(normalizeGroupTitle("my   group"), "my group");
  assert.equal(normalizeGroupTitle("Ａｍａｚｏｎ"), "amazon");
});

test("displayTitle / isUntitledGroup: 無題グループの表示", () => {
  assert.equal(displayTitle(group(1, "  Amazon ")), "Amazon");
  assert.equal(displayTitle(group(2, undefined)), UNTITLED_LABEL);
  assert.equal(displayTitle(group(3, "   ")), UNTITLED_LABEL);
  assert.equal(displayTitle(null), UNTITLED_LABEL);
  assert.equal(isUntitledGroup(group(4, "")), true);
  assert.equal(isUntitledGroup(group(5, "google")), false);
});

test("isSameGroupTitle: 大文字小文字と前後空白を区別しない", () => {
  assert.equal(isSameGroupTitle("Amazon", " amazon "), true);
  assert.equal(isSameGroupTitle("amazon", "google"), false);
  // 無題同士は同名として扱わない（統合対象から外すため）
  assert.equal(isSameGroupTitle("", ""), false);
  assert.equal(isSameGroupTitle(" ", undefined), false);
  assert.equal(isSameGroupTitle("amazon", ""), false);
});

test("colorHex: 既知の色は対応する16進値を返し、不明な色は grey に寄せる", () => {
  assert.equal(colorHex("blue"), "#1a73e8");
  assert.equal(colorHex("orange"), "#e8710a");
  assert.equal(colorHex("unknown"), "#80868b");
  assert.equal(colorHex(undefined), "#80868b");
  assert.equal(colorHex(null), "#80868b");
});

// ---------------------------------------------------------------- 検索

test("filterGroupsBySearch: 空の検索では全件を返し、元配列を変更しない", () => {
  const groups = [group(1, "amazon"), group(2, "google")];
  const result = filterGroupsBySearch(groups, "  ");
  assert.deepEqual(result, groups);
  assert.notEqual(result, groups);
});

test("filterGroupsBySearch: 大文字小文字を区別しない部分一致", () => {
  const groups = [group(1, "Amazon"), group(2, "google"), group(3, "kakaku")];
  assert.deepEqual(
    filterGroupsBySearch(groups, "ama").map((g) => g.id),
    [1],
  );
  assert.deepEqual(
    filterGroupsBySearch(groups, "GOO").map((g) => g.id),
    [2],
  );
  assert.deepEqual(filterGroupsBySearch(groups, "yahoo"), []);
});

test("filterGroupsBySearch: 無題グループは表示名でも検索できる", () => {
  const groups = [group(1, undefined), group(2, "google")];
  assert.deepEqual(
    filterGroupsBySearch(groups, "名なし").map((g) => g.id),
    [1],
  );
});

// ---------------------------------------------------------------- タブ集計

test("groupTabIdsByGroupId: グループなしタブと id なしタブを除外する", () => {
  const tabs = [
    { id: 11, groupId: 1 },
    { id: 12, groupId: 1 },
    { id: 13, groupId: TAB_GROUP_ID_NONE },
    { id: 14, groupId: 2 },
    { groupId: 2 },
    { id: 15 },
  ];
  const map = groupTabIdsByGroupId(tabs);
  assert.deepEqual(map.get(1), [11, 12]);
  assert.deepEqual(map.get(2), [14]);
  assert.equal(map.has(TAB_GROUP_ID_NONE), false);
  assert.equal(map.size, 2);
});

test("enrichGroupsWithTabs: タブ件数と id 一覧を付け、元のオブジェクトを変更しない", () => {
  const groups = [group(1, "amazon"), group(2, "google"), group(3, "empty")];
  const tabs = [
    { id: 11, groupId: 1 },
    { id: 12, groupId: 1 },
    { id: 13, groupId: TAB_GROUP_ID_NONE },
  ];
  const rows = enrichGroupsWithTabs(groups, tabs);
  assert.deepEqual(
    rows.map((r) => [r.id, r.tabCount, r.tabIds]),
    [
      [1, 2, [11, 12]],
      [2, 0, []],
      [3, 0, []],
    ],
  );
  assert.equal("tabCount" in groups[0], false);
});

test("summarizeGroups: グループ数とグループ内タブ数の合計", () => {
  const rows = [row(1, "a", [11, 12]), row(2, "b", []), row(3, "c", [13])];
  assert.deepEqual(summarizeGroups(rows), { groupCount: 3, tabCount: 3 });
  assert.deepEqual(summarizeGroups([]), { groupCount: 0, tabCount: 0 });
});

// ---------------------------------------------------------------- 統合計画

test("buildMergePlan: 同名グループを先頭グループへ統合する計画を作る", () => {
  const plan = buildMergePlan([
    row(1, "amazon", [11, 12]),
    row(2, "google", [21]),
    row(3, " Amazon ", [31]),
    row(4, "AMAZON", [41, 42]),
  ]);

  assert.equal(plan.clusters.length, 1);
  const [cluster] = plan.clusters;
  assert.equal(cluster.targetGroupId, 1);
  assert.deepEqual(cluster.sourceGroupIds, [3, 4]);
  assert.deepEqual(cluster.movedTabIds, [31, 41, 42]);
  assert.equal(cluster.movedTabCount, 3);
  assert.equal(cluster.normalizedTitle, "amazon");
  assert.equal(plan.totalGroupsBefore, 4);
  assert.equal(plan.totalGroupsAfter, 2);
  assert.equal(plan.removedGroupCount, 2);
  assert.equal(plan.movedTabCount, 3);
  // google は重複していないので計画に含まれない
  assert.equal(plan.clusters.some((c) => c.targetGroupId === 2), false);
});

test("buildMergePlan: 重複がなければクラスタなしで件数は変わらない", () => {
  const plan = buildMergePlan([row(1, "amazon", [11]), row(2, "google", [21])]);
  assert.deepEqual(plan.clusters, []);
  assert.equal(plan.totalGroupsBefore, 2);
  assert.equal(plan.totalGroupsAfter, 2);
  assert.equal(plan.movedTabCount, 0);
});

test("buildMergePlan: 無題（空白）グループは統合対象から外す", () => {
  const plan = buildMergePlan([
    row(1, undefined, [11]),
    row(2, "", [21]),
    row(3, "   ", [31]),
    row(4, "amazon", [41]),
  ]);
  assert.deepEqual(plan.clusters, []);
  assert.equal(plan.removedGroupCount, 0);
});

test("buildMergePlan: 別ウィンドウの同名グループは統合しない", () => {
  const plan = buildMergePlan([
    row(1, "amazon", [11], { windowId: 10 }),
    row(2, "amazon", [21], { windowId: 20 }),
    row(3, "Amazon", [31], { windowId: 10 }),
  ]);

  assert.equal(plan.clusters.length, 1);
  assert.equal(plan.clusters[0].targetGroupId, 1);
  assert.deepEqual(plan.clusters[0].sourceGroupIds, [3]);
  assert.deepEqual(plan.clusters[0].movedTabIds, [31]);
  assert.equal(plan.totalGroupsBefore, 3);
  assert.equal(plan.totalGroupsAfter, 2);
});

test("buildMergePlan: 複数の同名クラスタをそれぞれ計画する", () => {
  const plan = buildMergePlan([
    row(1, "amazon", [11]),
    row(2, "google", [21]),
    row(3, "amazon", [31]),
    row(4, "Google", [41]),
  ]);
  assert.equal(plan.clusters.length, 2);
  assert.equal(plan.totalGroupsAfter, 2);
  assert.equal(plan.movedTabCount, 2);
});

test("buildMergePlan: タブ0件の同名ソースも数えるが、移動タブには含めない", () => {
  const plan = buildMergePlan([
    row(1, "amazon", [11]),
    row(2, "amazon", []),
    row(3, "amazon", [31]),
  ]);
  assert.equal(plan.clusters.length, 1);
  assert.deepEqual(plan.clusters[0].sourceGroupIds, [2, 3]);
  assert.deepEqual(plan.clusters[0].movedTabIds, [31]);
  assert.equal(plan.clusters[0].movedTabCount, 1);
  assert.equal(plan.removedGroupCount, 2);
});

test("buildMergePlan: 空配列では全件0の計画になる", () => {
  const plan = buildMergePlan([]);
  assert.deepEqual(plan.clusters, []);
  assert.equal(plan.totalGroupsBefore, 0);
  assert.equal(plan.totalGroupsAfter, 0);
  assert.equal(plan.movedTabCount, 0);
});

// ---------------------------------------------------------------- 空グループ

test("planEmptyGroupRemoval: タブ0件のグループだけを抜き出す", () => {
  const plan = planEmptyGroupRemoval([
    row(1, "amazon", [11]),
    row(2, "empty-a", []),
    row(3, "google", [31, 32]),
    row(4, "empty-b", []),
  ]);
  assert.deepEqual(plan.emptyGroupIds, [2, 4]);
  assert.equal(plan.count, 2);
  assert.deepEqual(
    plan.emptyGroups.map((g) => g.id),
    [2, 4],
  );
});

test("planEmptyGroupRemoval: 空グループがなければ0件になる", () => {
  const plan = planEmptyGroupRemoval([row(1, "amazon", [11])]);
  assert.equal(plan.count, 0);
  assert.deepEqual(plan.emptyGroupIds, []);
});
