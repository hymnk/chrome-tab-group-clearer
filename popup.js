import { colorHex, displayTitle } from "./lib/groups.js";
import {
  DEFAULT_AUTO_UNGROUP_ENABLED,
  readAutoUngroupEnabled,
  ungroupTabIds,
  writeAutoUngroupEnabled,
} from "./lib/auto-ungroup.js";
import {
  buildPopupViewState,
  loadOpenGroups,
  noUngroupTargetsMessage,
} from "./lib/open-groups.js";

const summaryEl = document.getElementById("summary");
const statusEl = document.getElementById("status");
const listEl = document.getElementById("groupList");
const refreshBtn = document.getElementById("refreshBtn");
const ungroupAllBtn = document.getElementById("ungroupAllBtn");
const autoUngroupToggle = document.getElementById("autoUngroupToggle");

/** @type {Array<object>} 開いているグループ一覧（tabIds / tabCount 付き） */
let rows = [];
/** @type {object|null} loadOpenGroups の集計。失敗時は null（0件と区別する） */
let summary = null;
/** @type {Error|null} 直近の取得失敗。0件表示に化けさせないために保持する */
let loadError = null;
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

function hasChromeApi() {
  return (
    typeof chrome !== "undefined" &&
    Boolean(chrome.tabGroups) &&
    Boolean(chrome.tabs) &&
    Boolean(chrome.storage)
  );
}

/**
 * 開いているグループを最新化する。失敗したら一覧を0件に見せず、
 * loadError を立てて理由を表示できる状態にする。
 * @returns {Promise<{ok:true,error:null}|{ok:false,error:Error}>}
 */
async function refreshGroupsState() {
  if (!hasChromeApi()) {
    loadError = new Error(
      "Chrome拡張機能APIが利用できません。このページとして直接開いた場合は利用できません。",
    );
    rows = [];
    summary = null;
    render();
    return { ok: false, error: loadError };
  }
  try {
    const result = await loadOpenGroups(chrome);
    rows = result.rows;
    summary = result.summary;
    loadError = null;
    render();
    return { ok: true, error: null };
  } catch (error) {
    loadError = error instanceof Error ? error : new Error(String(error));
    rows = [];
    summary = null;
    render();
    return { ok: false, error: loadError };
  }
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
  const view = buildPopupViewState({ rows, summary, loadError });
  summaryEl.textContent = view.summaryText;

  listEl.replaceChildren();
  if (view.showList) {
    for (const row of rows) {
      listEl.append(makeGroupRow(row));
    }
    return;
  }
  if (view.listMessage) {
    const item = document.createElement("li");
    item.className = "group-row empty-message";
    item.textContent = view.listMessage;
    listEl.append(item);
  }
  // 0件のときは一覧ボックス自体を描かない。要約文と保存済み案内で足り、
  // 「グループはありません」の重複表示にならない。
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

/** 全ウィンドウの開いているグループを解除する（タブは閉じない）。 */
async function ungroupAll() {
  if (busy) return;

  // 古い一覧で実行しないよう、まず最新を取得し直す。
  const refreshed = await refreshGroupsState();
  if (!refreshed.ok) {
    setStatus(
      `グループの取得に失敗しました: ${errorText(refreshed.error)}`,
      true,
    );
    return;
  }

  // 解除対象は「グループ一覧」ではなく実際にグループに属するタブで決める。
  // 一覧に無いグループのタブ（取得タイミングのずれ等）も取りこぼさない。
  const targetTabIds = summary?.allGroupedTabIds ?? [];
  if (targetTabIds.length === 0) {
    setStatus(noUngroupTargetsMessage(summary));
    return;
  }

  const orphanNote =
    (summary?.orphanGroupedTabCount ?? 0) > 0
      ? `\n一覧に無いグループのタブ ${summary.orphanGroupedTabCount}件も含みます。`
      : "";
  const confirmed = window.confirm(
    `開いているグループ ${summary.groupCount}件のうち、タブのある分について` +
      `グループ内タブ ${targetTabIds.length}件を解除します。${orphanNote}\n` +
      `全ウィンドウが対象で、タブ自体は閉じません。よろしいですか？`,
  );
  if (!confirmed) return;

  setBusy(true);
  try {
    const result = await ungroupTabIds(
      (chunk) => chrome.tabs.ungroup(chunk),
      targetTabIds,
    );
    const before = summary;
    const refreshedAfter = await refreshGroupsState();

    let message =
      `${result.succeeded}件のタブのグループを解除しました` +
      `（タブは閉じていません）。`;
    if (before?.emptyGroupCount > 0) {
      message +=
        `\nタブ0件の開いているグループが${before.emptyGroupCount}件残っています` +
        "（解除するタブがありません）。";
    }
    if (!refreshedAfter.ok) {
      message +=
        `\n解除後の再取得に失敗しました: ${errorText(refreshedAfter.error)}`;
    }
    if (result.failures.length > 0) {
      const detail = result.failures
        .map((failure) => `${failure.message}（タブ: ${failure.tabIds.join(", ")}）`)
        .join("\n");
      message += `\n失敗したタブ:\n${detail}`;
    }
    setStatus(message, result.failures.length > 0 || !refreshedAfter.ok);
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
    const refreshed = await refreshGroupsState();
    if (refreshed.ok) {
      setStatus("一覧を更新しました。");
    } else {
      setStatus(
        `一覧の更新に失敗しました: ${errorText(refreshed.error)}`,
        true,
      );
    }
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
  const messages = [];
  let hasError = false;

  const refreshed = await refreshGroupsState();
  if (!refreshed.ok) {
    hasError = true;
    messages.push(
      `グループの取得に失敗しました: ${errorText(refreshed.error)}\n拡張機能として読み込まれているか確認してください。`,
    );
  }

  try {
    await loadAutoUngroupToggle();
  } catch (error) {
    hasError = true;
    autoUngroupToggle.checked = DEFAULT_AUTO_UNGROUP_ENABLED;
    messages.push(
      `自動解除の設定読み込みに失敗しました（既定の ON として表示しています）: ${errorText(error)}`,
    );
  }

  if (messages.length > 0) {
    setStatus(messages.join("\n"), hasError);
  }
})();
