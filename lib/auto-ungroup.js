/**
 * グループ自動解除のためのロジック。
 *
 * Chrome API (`chrome.*`) には直接依存せず、storage / tabs API は
 * 呼び出し側から注入される。background service worker と popup の両方から
 * 使え、Node.js のテストではフェイクオブジェクトでそのまま検証できる。
 */
import { TAB_GROUP_ID_NONE } from "./groups.js";

export { TAB_GROUP_ID_NONE };

/** 自動解除ON/OFFの設定を保存する `chrome.storage.local` のキー。 */
export const AUTO_UNGROUP_STORAGE_KEY = "autoUngroupEnabled";

/**
 * 自動解除の既定値。
 * オーナーはタブグループを一切使わないため既定は ON。
 * OFF にすれば、グループがそのまま残る従来の動作に戻せる。
 */
export const DEFAULT_AUTO_UNGROUP_ENABLED = true;

/**
 * 保存済みの設定値を自動解除が有効かどうか（boolean）に正規化する。
 * 未設定（undefined / null）や想定外の型の場合は既定値（ON）に寄せる。
 */
export function normalizeAutoUngroupSetting(storedValue) {
  return typeof storedValue === "boolean"
    ? storedValue
    : DEFAULT_AUTO_UNGROUP_ENABLED;
}

/** `chrome.storage.local.get(key)` の戻り値（オブジェクト）から設定を読む。 */
export async function readAutoUngroupEnabled(storageArea) {
  const stored = await storageArea.get(AUTO_UNGROUP_STORAGE_KEY);
  return normalizeAutoUngroupSetting(stored?.[AUTO_UNGROUP_STORAGE_KEY]);
}

/** 自動解除のON/OFFを保存する。実際に保存した boolean を返す。 */
export async function writeAutoUngroupEnabled(storageArea, enabled) {
  const value = Boolean(enabled);
  await storageArea.set({ [AUTO_UNGROUP_STORAGE_KEY]: value });
  return value;
}

/** groupId が「グループに属している」とみなせる値かどうか。 */
export function isGroupedGroupId(groupId) {
  return (
    typeof groupId === "number" &&
    Number.isFinite(groupId) &&
    groupId !== TAB_GROUP_ID_NONE
  );
}

/**
 * タブ配列からグループに属するタブの id 一覧を取り出す。
 * id を持たないタブと groupId === TAB_GROUP_ID_NONE (-1) のタブは除く。
 * 重複する id は最初の出現だけを残す。
 */
export function groupedTabIds(tabs) {
  const seen = new Set();
  const ids = [];
  for (const tab of tabs ?? []) {
    if (tab == null || tab.id == null || !isGroupedGroupId(tab.groupId)) {
      continue;
    }
    if (!seen.has(tab.id)) {
      seen.add(tab.id);
      ids.push(tab.id);
    }
  }
  return ids;
}

/** タブ配列から指定グループに属するタブの id 一覧を取り出す。 */
export function tabIdsInGroup(tabs, groupId) {
  if (!isGroupedGroupId(groupId)) {
    return [];
  }
  return (tabs ?? [])
    .filter((tab) => tab != null && tab.id != null && tab.groupId === groupId)
    .map((tab) => tab.id);
}

/**
 * `chrome.tabs.onCreated` で受けたタブが、作成時点で既にグループに
 * 属しているかどうか。なお公式ドキュメントによれば、作成時点では
 * groupId がまだ設定されていないことがあるため、onUpdated 側でも
 * 同じ判定を行う（shouldUngroupUpdatedTab を参照）。
 */
export function shouldUngroupCreatedTab(tab) {
  return tab?.id != null && isGroupedGroupId(tab?.groupId);
}

/**
 * `chrome.tabs.onUpdated` の changeInfo が「タブがグループに入った」
 * 変化を含んでいるかどうか。こちらの解除で groupId が -1 に戻った
 * 通知では false になるため、解除処理がループすることはない。
 */
export function shouldUngroupUpdatedTab(changeInfo) {
  return isGroupedGroupId(changeInfo?.groupId);
}

/** id 配列を指定件数ずつのチャンクに割る。 */
export function chunkIds(ids, chunkSize = 100) {
  if (!Number.isInteger(chunkSize) || chunkSize <= 0) {
    throw new TypeError("chunkSize は正の整数で指定してください");
  }
  const list = [...(ids ?? [])];
  const chunks = [];
  for (let i = 0; i < list.length; i += chunkSize) {
    chunks.push(list.slice(i, i + chunkSize));
  }
  return chunks;
}

/**
 * タブ id 一覧をチャンクごとに `ungroupFn` で解除する。
 * 1チャンクが失敗しても残りを続行し、成功件数と失敗内容を返す。
 * id の重複と null/undefined は取り除く。
 */
export async function ungroupTabIds(ungroupFn, tabIds, chunkSize = 100) {
  const seen = new Set();
  const ids = [];
  for (const id of tabIds ?? []) {
    if (id != null && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }

  let succeeded = 0;
  const failures = [];
  for (const chunk of chunkIds(ids, chunkSize)) {
    try {
      await ungroupFn(chunk);
      succeeded += chunk.length;
    } catch (error) {
      failures.push({
        tabIds: chunk,
        message: error?.message ? String(error.message) : String(error),
      });
    }
  }
  return { attempted: ids.length, succeeded, failures };
}

/**
 * 全ウィンドウの全グループを解除する（タブ自体は閉じない）。
 * `chromeLike` は `{ tabs: { query, ungroup } }` 形式の API オブジェクト。
 */
export async function ungroupAllGroupedTabs(chromeLike) {
  const tabs = await chromeLike.tabs.query({});
  const tabIds = groupedTabIds(tabs);
  const result = await ungroupTabIds(
    (chunk) => chromeLike.tabs.ungroup(chunk),
    tabIds,
  );
  return { ...result, tabIds };
}

/** 指定グループに属するタブをすべて解除する（タブ自体は閉じない）。 */
export async function ungroupGroup(chromeLike, groupId) {
  if (!isGroupedGroupId(groupId)) {
    return { attempted: 0, succeeded: 0, failures: [], tabIds: [] };
  }
  const tabs = await chromeLike.tabs.query({ groupId });
  const tabIds = tabIdsInGroup(tabs, groupId);
  const result = await ungroupTabIds(
    (chunk) => chromeLike.tabs.ungroup(chunk),
    tabIds,
  );
  return { ...result, tabIds };
}

/**
 * グループが作成された直後の自動解除。
 * 設定が OFF の場合は何もせず、chromeLike への呼び出しも行わない。
 */
export async function ungroupCreatedGroupIfEnabled(
  chromeLike,
  storageArea,
  groupId,
) {
  if (!isGroupedGroupId(groupId)) {
    return { enabled: false, attempted: 0, succeeded: 0, failures: [] };
  }
  const enabled = await readAutoUngroupEnabled(storageArea);
  if (!enabled) {
    return { enabled: false, attempted: 0, succeeded: 0, failures: [] };
  }
  const result = await ungroupGroup(chromeLike, groupId);
  return { enabled: true, ...result };
}

/** タブが作成された直後の自動解除（作成時点でグループ所属の場合）。 */
export async function ungroupCreatedTabIfEnabled(
  chromeLike,
  storageArea,
  tab,
) {
  if (!shouldUngroupCreatedTab(tab)) {
    return { enabled: false, attempted: 0, succeeded: 0, failures: [] };
  }
  const enabled = await readAutoUngroupEnabled(storageArea);
  if (!enabled) {
    return { enabled: false, attempted: 0, succeeded: 0, failures: [] };
  }
  const result = await ungroupTabIds(
    (chunk) => chromeLike.tabs.ungroup(chunk),
    [tab.id],
  );
  return { enabled: true, ...result };
}

/**
 * タブがグループに入った直後の自動解除（tabs.onUpdated の groupId 変化）。
 * groupId の変化を含まない更新では何もしない。
 */
export async function ungroupUpdatedTabIfEnabled(
  chromeLike,
  storageArea,
  tabId,
  changeInfo,
) {
  if (!shouldUngroupUpdatedTab(changeInfo) || tabId == null) {
    return { enabled: false, attempted: 0, succeeded: 0, failures: [] };
  }
  const enabled = await readAutoUngroupEnabled(storageArea);
  if (!enabled) {
    return { enabled: false, attempted: 0, succeeded: 0, failures: [] };
  }
  const result = await ungroupTabIds(
    (chunk) => chromeLike.tabs.ungroup(chunk),
    [tabId],
  );
  return { enabled: true, ...result };
}
