/**
 * Background service worker。
 *
 * Chrome 側でタブグループ機能そのものを無効化する正規APIは無いため
 * （公式 tabGroups API に disable/remove 相当のメソッドは存在しない）、
 * 「グループが勝手に作られたら即解除する」ことで予防する。
 *
 * - chrome.tabGroups.onCreated: グループが作られたら、そのグループの
 *   タブをすべて解除する。
 * - chrome.tabs.onCreated: 作成時点でグループに属するタブを解除する。
 * - chrome.tabs.onUpdated: タブの groupId がグループを示す値に変わったら
 *   そのタブを解除する。
 *
 * 自動解除は chrome.storage.local の "autoUngroupEnabled"（既定 ON）で
 * 制御する。イベントごとにストレージを読み直すため、service worker が
 * 再起動してもポップアップのトグル状態がそのまま効く。
 *
 * 「解除」は chrome.tabs.ungroup で行い、タブ自体は閉じない。
 */
import {
  AUTO_UNGROUP_STORAGE_KEY,
  DEFAULT_AUTO_UNGROUP_ENABLED,
  readAutoUngroupEnabled,
  ungroupAllGroupedTabs,
  ungroupCreatedGroupIfEnabled,
  ungroupCreatedTabIfEnabled,
  ungroupUpdatedTabIfEnabled,
} from "./lib/auto-ungroup.js";

function reportFailures(context, result) {
  if (result?.failures?.length > 0) {
    console.error(
      `[tab-group-clearer] ${context}: 一部のタブを解除できませんでした`,
      result.failures,
    );
  }
}

// インストール時に既定値を保存するだけにする（既存グループは無確認で
// まとめて変えない）。未設定の場合だけ書き込むので、ユーザーが OFF に
// していた設定を更新時に上書きしない。
chrome.runtime.onInstalled.addListener(async () => {
  try {
    const stored = await chrome.storage.local.get(
      AUTO_UNGROUP_STORAGE_KEY,
    );
    if (stored[AUTO_UNGROUP_STORAGE_KEY] === undefined) {
      await chrome.storage.local.set({
        [AUTO_UNGROUP_STORAGE_KEY]: DEFAULT_AUTO_UNGROUP_ENABLED,
      });
    }
  } catch (error) {
    console.error("[tab-group-clearer] 初期設定の保存に失敗しました", error);
  }
});

// ブラウザ（プロファイル）起動時、自動解除が ON なら、その時点で
// 既にグループに属しているタブを一度だけすべて解除する。
// 起動後に復元されるタブ／グループは onCreated 系リスナーで拾う。
chrome.runtime.onStartup.addListener(async () => {
  try {
    const enabled = await readAutoUngroupEnabled(chrome.storage.local);
    if (!enabled) {
      return;
    }
    reportFailures("起動時の自動解除", await ungroupAllGroupedTabs(chrome));
  } catch (error) {
    console.error("[tab-group-clearer] 起動時の自動解除に失敗しました", error);
  }
});

chrome.tabGroups.onCreated.addListener((group) => {
  void ungroupCreatedGroupIfEnabled(
    chrome,
    chrome.storage.local,
    group?.id,
  )
    .then((result) => reportFailures("グループ作成時の自動解除", result))
    .catch((error) =>
      console.error(
        "[tab-group-clearer] グループ作成時の自動解除に失敗しました",
        error,
      ),
    );
});

chrome.tabs.onCreated.addListener((tab) => {
  void ungroupCreatedTabIfEnabled(chrome, chrome.storage.local, tab)
    .then((result) => reportFailures("タブ作成時の自動解除", result))
    .catch((error) =>
      console.error(
        "[tab-group-clearer] タブ作成時の自動解除に失敗しました",
        error,
      ),
    );
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  void ungroupUpdatedTabIfEnabled(
    chrome,
    chrome.storage.local,
    tabId,
    changeInfo,
  )
    .then((result) => reportFailures("タブ更新時の自動解除", result))
    .catch((error) =>
      console.error(
        "[tab-group-clearer] タブ更新時の自動解除に失敗しました",
        error,
      ),
    );
});
