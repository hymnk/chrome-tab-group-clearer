import {
  buildMergePlan,
  colorHex,
  displayTitle,
  enrichGroupsWithTabs,
  filterGroupsBySearch,
  planEmptyGroupRemoval,
  summarizeGroups,
} from "./lib/groups.js";

const searchInput = document.getElementById("searchInput");
const summaryEl = document.getElementById("summary");
const statusEl = document.getElementById("status");
const listEl = document.getElementById("groupList");
const refreshBtn = document.getElementById("refreshBtn");
const ungroupAllBtn = document.getElementById("ungroupAllBtn");
const removeEmptyBtn = document.getElementById("removeEmptyBtn");
const mergeBtn = document.getElementById("mergeBtn");
const closeAllGroupedTabsBtn = document.getElementById("closeAllGroupedTabsBtn");

/** @type {Array<object>} グループ一覧（tabIds / tabCount 付き） */
let rows = [];
let busy = false;

function errorText(error) {
  return error?.message ? String(error.message) : String(error);
}

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.classList.toggle("is-error", isError);
}

function setBusy(next) {
  busy = next;
  for (const el of document.querySelectorAll("button, input")) {
    el.disabled = next;
  }
}

/** 配列を指定件数ずつ順に処理する（Chrome API への一度の投入を小さく保つ）。 */
async function forEachChunk(items, chunkSize, fn) {
  for (let i = 0; i < items.length; i += chunkSize) {
    await fn(items.slice(i, i + chunkSize));
  }
}

async function loadGroups() {
  if (typeof chrome === "undefined" || !chrome.tabGroups || !chrome.tabs) {
    throw new Error(
      "Chrome拡張機能APIが利用できません。このページとして直接開いた場合は利用できません。",
    );
  }
  const groups = await chrome.tabGroups.query({});
  const tabs = await chrome.tabs.query({});
  rows = enrichGroupsWithTabs(groups, tabs);
  render();
}

function render() {
  const { groupCount, tabCount } = summarizeGroups(rows);
  summaryEl.textContent =
    groupCount === 0
      ? "グループはありません"
      : `${groupCount}グループ / グループ内タブ ${tabCount}件`;

  const filtered = filterGroupsBySearch(rows, searchInput.value);
  listEl.replaceChildren();

  if (rows.length === 0) {
    listEl.append(makeEmptyMessage("グループはありません。"));
    return;
  }
  if (filtered.length === 0) {
    listEl.append(makeEmptyMessage("検索条件に一致するグループはありません。"));
    return;
  }

  for (const row of filtered) {
    listEl.append(makeGroupRow(row));
  }
}

function makeEmptyMessage(text) {
  const item = document.createElement("li");
  item.className = "group-row empty-message";
  item.textContent = text;
  return item;
}

function makeGroupRow(row) {
  const item = document.createElement("li");
  item.className = "group-row";

  const dot = document.createElement("span");
  dot.className = "color-dot";
  dot.style.backgroundColor = colorHex(row.color);
  dot.title = row.color ?? "";
  dot.setAttribute("aria-hidden", "true");

  const info = document.createElement("span");
  info.className = "group-info";

  const title = document.createElement("span");
  title.className = "group-title";
  title.textContent = displayTitle(row);

  const meta = document.createElement("span");
  meta.className = "group-meta";
  const state = row.collapsed ? "折りたたみ中" : "展開中";
  meta.textContent = `タブ ${row.tabCount}件 · ${state} · ウィンドウ ${row.windowId}`;

  info.append(title, meta);

  const actions = document.createElement("span");
  actions.className = "row-actions";

  const ungroupBtn = document.createElement("button");
  ungroupBtn.type = "button";
  ungroupBtn.textContent = "解除";
  ungroupBtn.title = "タブは閉じず、グループだけを外します";
  ungroupBtn.addEventListener("click", () => ungroupGroup(row.id));

  const closeTabsBtn = document.createElement("button");
  closeTabsBtn.type = "button";
  closeTabsBtn.textContent = "タブをすべて閉じる";
  closeTabsBtn.addEventListener("click", () => closeGroupTabs(row.id));

  actions.append(ungroupBtn, closeTabsBtn);
  item.append(dot, info, actions);
  return item;
}

function findRow(id) {
  return rows.find((row) => row.id === id);
}

/** 1グループを解除する。`chrome.tabGroups.remove` は存在しないため `chrome.tabs.ungroup` を使う。 */
async function ungroupGroup(id) {
  if (busy) return;
  const row = findRow(id);
  if (!row) return;
  if (row.tabCount === 0) {
    setStatus("このグループに開いているタブがないため、解除するタブがありません。");
    return;
  }

  setBusy(true);
  try {
    await chrome.tabs.ungroup(row.tabIds);
    await loadGroups();
    setStatus(`「${displayTitle(row)}」を解除しました（タブは閉じていません）。`);
  } catch (error) {
    setStatus(`解除に失敗しました: ${errorText(error)}`, true);
  } finally {
    setBusy(false);
  }
}

/** 1グループのタブをすべて閉じる（件数付きの確認を必須とする）。 */
async function closeGroupTabs(id) {
  if (busy) return;
  const row = findRow(id);
  if (!row) return;
  if (row.tabCount === 0) {
    setStatus("このグループに開いているタブがないため、閉じるタブがありません。");
    return;
  }

  const label = displayTitle(row);
  const confirmed = window.confirm(
    `「${label}」のタブ ${row.tabCount}件をすべて閉じます。\nタブは復元できません。よろしいですか？`,
  );
  if (!confirmed) return;

  setBusy(true);
  try {
    await forEachChunk(row.tabIds, 100, (chunk) => chrome.tabs.remove(chunk));
    await loadGroups();
    setStatus(`「${label}」のタブ ${row.tabCount}件を閉じました。`);
  } catch (error) {
    await loadGroups().catch(() => undefined);
    setStatus(
      `タブを閉じる途中でエラーになりました（一部だけ閉じた可能性があります）: ${errorText(error)}`,
      true,
    );
  } finally {
    setBusy(false);
  }
}

/** 全グループを解除する（検索条件ではなく全グループが対象。タブは保持する）。 */
async function ungroupAll() {
  if (busy) return;
  if (rows.length === 0) {
    setStatus("解除するグループはありません。");
    return;
  }
  const targets = rows.filter((row) => row.tabCount > 0);
  if (targets.length === 0) {
    setStatus("解除できるタブを持つグループはありません。");
    return;
  }

  const confirmed = window.confirm(
    `全 ${rows.length}グループのうち、タブのある ${targets.length}グループを解除します。\nタブ自体は閉じません。よろしいですか？`,
  );
  if (!confirmed) return;

  setBusy(true);
  let succeeded = 0;
  const failures = [];
  try {
    for (const row of targets) {
      try {
        await chrome.tabs.ungroup(row.tabIds);
        succeeded += 1;
      } catch (error) {
        failures.push(`「${displayTitle(row)}」: ${errorText(error)}`);
      }
    }
    const emptyCount = rows.length - targets.length;
    await loadGroups();
    let message = `${succeeded}グループを解除しました（タブは保持しています）。`;
    if (emptyCount > 0) {
      message += `\nタブ0件の${emptyCount}グループは解除するタブがないため残っています。`;
    }
    if (failures.length > 0) {
      message += `\n失敗したグループ:\n${failures.join("\n")}`;
    }
    setStatus(message, failures.length > 0);
  } finally {
    setBusy(false);
  }
}

/**
 * グループIDを直接削除する試み。
 * 現在の Chrome API に `chrome.tabGroups.remove` 相当のメソッドは存在しないため、
 * 将来の Chrome で利用可能になった場合だけそれを使い、そうでなければ未対応として数える。
 */
async function attemptDeleteGroups(groupIds) {
  let removed = 0;
  let unsupported = 0;
  const failures = [];
  const removeFn =
    typeof chrome !== "undefined" ? chrome.tabGroups?.remove : undefined;
  for (const id of groupIds) {
    if (typeof removeFn !== "function") {
      unsupported += 1;
      continue;
    }
    try {
      await removeFn.call(chrome.tabGroups, id);
      removed += 1;
    } catch (error) {
      failures.push(`${id}: ${errorText(error)}`);
    }
  }
  return { removed, unsupported, failures };
}

const SAVED_GROUP_HINT =
  "閉じた「保存済みグループ」は Chrome API では取得・削除できないため、タブストリップの「タブグループ」メニューから手動で削除してください。";

/** タブ0件のグループだけを削除する。 */
async function removeEmptyGroups() {
  if (busy) return;
  const plan = planEmptyGroupRemoval(rows);
  if (plan.count === 0) {
    setStatus(`タブ0件のグループは見つかりませんでした。${SAVED_GROUP_HINT}`);
    return;
  }

  const confirmed = window.confirm(
    `タブ0件のグループ ${plan.count}件を削除します。よろしいですか？`,
  );
  if (!confirmed) return;

  setBusy(true);
  try {
    const result = await attemptDeleteGroups(plan.emptyGroupIds);
    await loadGroups();
    if (result.removed > 0 && result.failures.length === 0) {
      setStatus(`${result.removed}件の空グループを削除しました。`);
    } else if (result.removed === 0 && result.unsupported > 0) {
      setStatus(
        `${plan.count}件の空グループを確認しましたが、現在のChrome APIには空グループを直接削除するメソッドがなく削除できませんでした。${SAVED_GROUP_HINT}`,
      );
    } else {
      let message = `${result.removed}件を削除しました。`;
      if (result.unsupported > 0) {
        message += `\n${result.unsupported}件はAPIの制限で削除できませんでした。${SAVED_GROUP_HINT}`;
      }
      if (result.failures.length > 0) {
        message += `\n失敗:\n${result.failures.join("\n")}`;
      }
      setStatus(message, result.failures.length > 0);
    }
  } finally {
    setBusy(false);
  }
}

/** 同名グループを先頭グループへ統合する。 */
async function mergeSameTitleGroups() {
  if (busy) return;
  const plan = buildMergePlan(rows);
  if (plan.clusters.length === 0) {
    setStatus(
      "統合できる同名グループはありませんでした。無題のグループと、別ウィンドウにある同名グループは統合対象外です。",
    );
    return;
  }

  const confirmed = window.confirm(
    `同名グループを統合します。\n` +
      `${plan.totalGroupsBefore}グループ → ${plan.totalGroupsAfter}グループ` +
      `（${plan.removedGroupCount}グループをまとめます）\n` +
      `移動するタブ: ${plan.movedTabCount}タブ\n\n` +
      `タブ自体は閉じません。よろしいですか？`,
  );
  if (!confirmed) return;

  setBusy(true);
  let movedTabs = 0;
  let mergedClusters = 0;
  const failures = [];
  const emptySourceIds = [];
  try {
    for (const cluster of plan.clusters) {
      try {
        await forEachChunk(cluster.movedTabIds, 100, (chunk) =>
          chrome.tabs.group({ groupId: cluster.targetGroupId, tabIds: chunk }),
        );
        mergedClusters += 1;
        movedTabs += cluster.movedTabCount;
      } catch (error) {
        failures.push(`「${cluster.title}」: ${errorText(error)}`);
      }
      // タブ0件だったソースは移動しても消えないため、削除可否を別に数える。
      for (const sourceId of cluster.sourceGroupIds) {
        const source = findRow(sourceId);
        if (source && source.tabCount === 0) {
          emptySourceIds.push(sourceId);
        }
      }
    }

    let unsupportedEmpty = 0;
    if (emptySourceIds.length > 0) {
      unsupportedEmpty = (await attemptDeleteGroups(emptySourceIds)).unsupported;
    }
    await loadGroups();

    let message =
      `${mergedClusters}組の同名グループを統合しました` +
      `（${plan.totalGroupsBefore}グループ → ${rows.length}グループ）。` +
      `\n${movedTabs}タブを移動しました。`;
    if (failures.length > 0) {
      message += `\n失敗した統合:\n${failures.join("\n")}`;
    }
    if (unsupportedEmpty > 0) {
      message += `\nタブ0件だったソースグループ ${unsupportedEmpty}件はAPIの制限で残っている可能性があります。${SAVED_GROUP_HINT}`;
    }
    setStatus(message, failures.length > 0);
  } finally {
    setBusy(false);
  }
}

/** グループ内のタブをすべて閉じる（一括。危険ゾーン専用の強い確認）。 */
async function closeAllGroupedTabs() {
  if (busy) return;
  const allTabIds = rows.flatMap((row) => row.tabIds);
  if (allTabIds.length === 0) {
    setStatus("グループ内のタブはありません。");
    return;
  }

  const total = allTabIds.length;
  const first = window.confirm(
    `危険です: グループ内のタブ全 ${total}件をすべて閉じます。\n` +
      `この操作は取り消せません（タブは復元できません）。本当に閉じますか？`,
  );
  if (!first) return;
  const second = window.confirm(
    `最終確認: グループ内のタブ ${total}件を閉じます。よろしいですか？`,
  );
  if (!second) return;

  setBusy(true);
  try {
    await forEachChunk(allTabIds, 100, (chunk) => chrome.tabs.remove(chunk));
    await loadGroups();
    setStatus(`グループ内のタブ ${total}件を閉じました。`);
  } catch (error) {
    await loadGroups().catch(() => undefined);
    setStatus(
      `タブを閉じる途中でエラーになりました（一部だけ閉じた可能性があります）: ${errorText(error)}`,
      true,
    );
  } finally {
    setBusy(false);
  }
}

refreshBtn.addEventListener("click", async () => {
  if (busy) return;
  setBusy(true);
  try {
    await loadGroups();
    setStatus("一覧を更新しました。");
  } catch (error) {
    setStatus(`一覧の更新に失敗しました: ${errorText(error)}`, true);
  } finally {
    setBusy(false);
  }
});

ungroupAllBtn.addEventListener("click", ungroupAll);
removeEmptyBtn.addEventListener("click", removeEmptyGroups);
mergeBtn.addEventListener("click", mergeSameTitleGroups);
closeAllGroupedTabsBtn.addEventListener("click", closeAllGroupedTabs);
searchInput.addEventListener("input", render);

loadGroups().catch((error) => {
  rows = [];
  render();
  setStatus(
    `グループの取得に失敗しました: ${errorText(error)}\n拡張機能として読み込まれているか確認してください。`,
    true,
  );
});
