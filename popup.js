import {
  colorHex,
  displayTitle,
  enrichGroupsWithTabs,
  summarizeGroups,
} from "./lib/groups.js";
import {
  DEFAULT_AUTO_UNGROUP_ENABLED,
  readAutoUngroupEnabled,
  ungroupTabIds,
  writeAutoUngroupEnabled,
} from "./lib/auto-ungroup.js";

const summaryEl = document.getElementById("summary");
const statusEl = document.getElementById("status");
const listEl = document.getElementById("groupList");
const refreshBtn = document.getElementById("refreshBtn");
const ungroupAllBtn = document.getElementById("ungroupAllBtn");
const autoUngroupToggle = document.getElementById("autoUngroupToggle");

/** @type {Array<object>} グループ一覧（tabIds / tabCount 付き） */
let rows = [];
let busy = false;

const SAVED_GROUP_HINT =
  "閉じた「保存済みグループ」は Chrome API では取得・削除できないため、" +
  "タブストリップの「タブグループ」メニューから手動で削除してください。";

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

function hasChromeApi() {
  return (
    typeof chrome !== "undefined" &&
    Boolean(chrome.tabGroups) &&
    Boolean(chrome.tabs) &&
    Boolean(chrome.storage)
  );
}

async function loadGroups() {
  if (!hasChromeApi()) {
    throw new Error(
      "Chrome拡張機能APIが利用できません。このページとして直接開いた場合は利用できません。",
    );
  }
  const groups = await chrome.tabGroups.query({});
  const tabs = await chrome.tabs.query({});
  rows = enrichGroupsWithTabs(groups, tabs);
  render();
}

async function loadAutoUngroupToggle() {
  if (!hasChromeApi()) {
    autoUngroupToggle.checked = DEFAULT_AUTO_UNGROUP_ENABLED;
    return;
  }
  autoUngroupToggle.checked = await readAutoUngroupEnabled(
    chrome.storage.local,
  );
}

function render() {
  const { groupCount, tabCount } = summarizeGroups(rows);
  summaryEl.textContent =
    groupCount === 0
      ? "グループはありません"
      : `${groupCount}グループ / グループ内タブ ${tabCount}件`;

  listEl.replaceChildren();
  if (rows.length === 0) {
    const item = document.createElement("li");
    item.className = "group-row empty-message";
    item.textContent = "グループはありません。";
    listEl.append(item);
    return;
  }
  for (const row of rows) {
    listEl.append(makeGroupRow(row));
  }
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
  item.append(dot, info);
  return item;
}

/** 全ウィンドウの全グループを解除する（タブは閉じない）。 */
async function ungroupAll() {
  if (busy) return;

  // 古い一覧で実行しないよう、まず最新を取得し直す。
  try {
    await loadGroups();
  } catch (error) {
    setStatus(`グループの取得に失敗しました: ${errorText(error)}`, true);
    return;
  }

  const targets = rows.filter((row) => row.tabCount > 0);
  if (targets.length === 0) {
    setStatus(
      rows.length === 0
        ? `解除するグループはありません。${SAVED_GROUP_HINT}`
        : `タブを持つグループはありません（タブ0件のグループが${rows.length}件あります）。${SAVED_GROUP_HINT}`,
    );
    return;
  }

  const targetTabIds = targets.flatMap((row) => row.tabIds);
  const confirmed = window.confirm(
    `全 ${rows.length}グループのうち、タブのある ${targets.length}グループ` +
      `（グループ内タブ ${targetTabIds.length}件）を解除します。\n` +
      `全ウィンドウが対象で、タブ自体は閉じません。よろしいですか？`,
  );
  if (!confirmed) return;

  setBusy(true);
  try {
    const result = await ungroupTabIds(
      (chunk) => chrome.tabs.ungroup(chunk),
      targetTabIds,
    );
    const emptyCount = rows.length - targets.length;
    await loadGroups();

    let message =
      `${result.succeeded}件のタブのグループを解除しました` +
      `（${targets.length}グループ分、タブは閉じていません）。`;
    if (emptyCount > 0) {
      message += `\nタブ0件の${emptyCount}グループは解除するタブがないため残っています。${SAVED_GROUP_HINT}`;
    }
    if (result.failures.length > 0) {
      const detail = result.failures
        .map((failure) => `${failure.message}（タブ: ${failure.tabIds.join(", ")}）`)
        .join("\n");
      message += `\n失敗したタブ:\n${detail}`;
    }
    setStatus(message, result.failures.length > 0);
  } catch (error) {
    setStatus(`全グループの解除に失敗しました: ${errorText(error)}`, true);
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

autoUngroupToggle.addEventListener("change", async () => {
  if (busy) return;
  const enabled = autoUngroupToggle.checked;
  try {
    await writeAutoUngroupEnabled(chrome.storage.local, enabled);
    setStatus(
      enabled
        ? "自動解除を ON にしました。今後グループが作られても即解除されます。" +
            "既存のグループも消すには「全グループを解除」を押してください。"
        : "自動解除を OFF にしました。グループがそのまま残るようになります。",
    );
  } catch (error) {
    autoUngroupToggle.checked = !enabled;
    setStatus(
      `自動解除の設定保存に失敗しました: ${errorText(error)}`,
      true,
    );
  }
});

(async () => {
  try {
    await loadGroups();
  } catch (error) {
    rows = [];
    render();
    setStatus(
      `グループの取得に失敗しました: ${errorText(error)}\n拡張機能として読み込まれているか確認してください。`,
      true,
    );
  }
  try {
    await loadAutoUngroupToggle();
  } catch (error) {
    autoUngroupToggle.checked = DEFAULT_AUTO_UNGROUP_ENABLED;
    setStatus(
      `自動解除の設定読み込みに失敗しました（既定の ON として表示しています）: ${errorText(error)}`,
      true,
    );
  }
})();
