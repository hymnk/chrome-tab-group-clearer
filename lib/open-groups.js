/**
 * 「今開いているグループ」の取得とポップアップ表示文の純粋ロジック。
 *
 * Chrome API への依存は注入式（`chromeLike`）にし、Node.js のテストでは
 * フェイクでそのまま検証できる。popup.js は DOM の描画だけを担当する。
 *
 * 重要な区別:
 * - ここで扱うのは `chrome.tabGroups.query({})` / `chrome.tabs.query({})`
 *   が返せる「開いているグループ」だけである（引数 `{}` は全ウィンドウ対象）。
 * - 閉じた「保存済みグループ」は公式 tabGroups API では列挙・削除できず、
 *   件数も取得できない。そのため表示文では「開いているグループ0件」と
 *   「保存済みグループが無いこと」を混同させない表現にする。
 */
import { TAB_GROUP_ID_NONE, enrichGroupsWithTabs } from "./groups.js";

/** 閉じた保存済みグループが拡張から扱えない旨の共通文。 */
export const SAVED_GROUP_NOTICE =
  "閉じた「保存済みグループ」は Chrome API では取得・削除できず、件数もこの拡張では分かりません。";

/**
 * 保存済みグループを Chrome UI から消す手順（ポップアップ・README 共通の要旨）。
 * 複数選択・一括削除メニューは公式手順に無く、「閲覧履歴データを削除」の
 * デスクトップ版ダイアログにもタブグループだけを選ぶ項目は無い
 * （Chromium の BrowsingDataType 一覧と公式ヘルプで確認。詳細は README）。
 * ⋮ メニュー側はホバーで開くサブメニュー方式で（STGEverythingMenu /
 * TabGroupDynamicMenu）、右クリックのコンテキストメニューはブックマークバー側。
 * 同期設定のアカウント画面には「保存済みタブグループ」専用トグルが無く、
 * 「履歴とタブ」統合トグルに束ねられている（158 の sync_controls）。
 * そのため旧画面の独立トグルを OFF にする手順は案内しない。
 */
export const SAVED_GROUP_DELETE_STEPS = [
  "Chrome の「その他」アイコン（⋮）→「タブグループ」では、グループ名をクリックせず（クリックするとグループが開きます）、ホバー／展開してサブメニューを開き、その中の「グループを削除」を選ぶ。このメニュー側は右クリックのコンテキストメニュー方式ではありません。",
  "ブックマークバーにタブグループを表示している場合は、左端のグリッドアイコンかグループチップを右クリックして「グループを削除」を選ぶ（こちらは右クリックのコンテキストメニューです）。",
  "確認ダイアログが出たら「グループを削除」で確定する（「今後表示しない」を以前に選んだ場合はダイアログなしで削除されます）。キャンセルすると削除されません。複数選択・一括削除メニューは無い。",
  "同期が ON のまま削除する。同じ Google アカウントの他デバイスからも消える。同期 OFF の間に消したものはサーバー側の写しが残り、再 ON 時に戻ることがあります。",
  "同期設定のアカウント画面に「保存済みタブグループ」専用トグルはありません（「履歴とタブ」統合トグルに束ねられています。OFF にすると履歴・開いているタブも止まります）。再発防止は自動解除が主です。",
  "削除後はメニューを開き直して空になったか確認する。「閲覧履歴データを削除」でタブグループだけを消す項目は現在のデスクトップ版には無い。",
];

function isGroupedGroupId(groupId) {
  return (
    typeof groupId === "number" &&
    Number.isFinite(groupId) &&
    groupId !== TAB_GROUP_ID_NONE
  );
}

function uniqueIds(values) {
  const seen = new Set();
  const ids = [];
  for (const value of values ?? []) {
    if (value != null && !seen.has(value)) {
      seen.add(value);
      ids.push(value);
    }
  }
  return ids;
}

/**
 * 開いているグループの集計。
 *
 * - `groupCount`: `tabGroups.query` が返したグループ数（タブ0件を含む）
 * - `groupedTabCount`: `tabs.query` で実際にグループに属していたタブ数
 *   （一覧に無かったグループのタブを含む。これを解除対象の正とする）
 * - `emptyGroupCount`: タブ0件の開いているグループ数（解除対象なし）
 * - `orphanTabIds`: グループ一覧に無い groupId を持つタブ。
 *   2つの query の間でグループが作られる等、取得タイミングのずれで
 *   生じうる。このタブを取りこぼすと「0件」と誤表示するため、別に数える。
 * - `windowIds`: グループ／グループ内タブが居たウィンドウ id 一覧
 */
export function summarizeOpenGroups(groups, tabs) {
  const groupList = [...(groups ?? [])];
  const tabList = [...(tabs ?? [])];
  const rows = enrichGroupsWithTabs(groupList, tabList);
  const knownGroupIds = new Set(groupList.map((group) => group?.id));

  const allGroupedTabIds = [];
  const orphanTabIds = [];
  const seenTabIds = new Set();
  const windowIdSet = new Set();

  for (const group of groupList) {
    if (group?.windowId != null) windowIdSet.add(group.windowId);
  }
  for (const tab of tabList) {
    if (tab == null || tab.id == null || !isGroupedGroupId(tab.groupId)) {
      continue;
    }
    if (tab.windowId != null) windowIdSet.add(tab.windowId);
    if (seenTabIds.has(tab.id)) continue;
    seenTabIds.add(tab.id);
    allGroupedTabIds.push(tab.id);
    if (!knownGroupIds.has(tab.groupId)) {
      orphanTabIds.push(tab.id);
    }
  }

  const emptyGroupCount = rows.filter((row) => row.tabCount === 0).length;

  return {
    groupCount: groupList.length,
    groupedTabCount: allGroupedTabIds.length,
    allGroupedTabIds,
    emptyGroupCount,
    orphanTabIds,
    orphanGroupedTabCount: orphanTabIds.length,
    // 数値idは数値順、それ以外は出現順を保つ
    windowIds: [...windowIdSet].sort((a, b) =>
      typeof a === "number" && typeof b === "number" ? a - b : 0,
    ),
  };
}

/**
 * 全ウィンドウ対象で開いているグループを取得する。
 * `queryInfo` は意図的に `{}`（条件なし＝全ウィンドウ・全グループ）。
 * どちらかが失敗したら例外をそのまま伝播する（0件と混同させない）。
 */
export async function loadOpenGroups(chromeLike) {
  if (!chromeLike?.tabGroups?.query || !chromeLike?.tabs?.query) {
    throw new Error(
      "Chrome拡張機能API（tabGroups.query / tabs.query）が利用できません。" +
        "このページとして直接開いた場合は利用できません。",
    );
  }
  const [groups, tabs] = await Promise.all([
    chromeLike.tabGroups.query({}),
    chromeLike.tabs.query({}),
  ]);
  if (!Array.isArray(groups) || !Array.isArray(tabs)) {
    throw new Error(
      "Chrome APIから想定外の戻り値が返りました（グループ／タブの一覧が配列ではありません）。",
    );
  }
  return {
    groups,
    tabs,
    rows: enrichGroupsWithTabs(groups, tabs),
    summary: summarizeOpenGroups(groups, tabs),
  };
}

/** ヘッダーに表示する「開いているグループ」の要約文（保存済みとは別問題であることを明示）。 */
export function openGroupsSummaryText(summary) {
  if (summary == null) {
    return "開いているグループはまだ取得していません";
  }
  // グループ数とグループ内タブ数を常に併記する。2つの query が食い違う
  // （=仮説2の検出漏れが起きている）場合は、件数の差自体が診断情報になる。
  if (summary.groupCount === 0 && summary.orphanGroupedTabCount > 0) {
    return (
      `開いているグループ一覧は0件ですが、グループに属するタブが${summary.orphanGroupedTabCount}件あります` +
      "（一覧に無いグループのタブ。取得タイミングのずれ等の可能性があり、解除対象には含めます）。"
    );
  }
  const base =
    summary.groupCount === 0
      ? "開いているグループはありません（全ウィンドウで0件）／グループ内タブ 0件"
      : `開いているグループ ${summary.groupCount}件（全ウィンドウ）／グループ内タブ ${summary.groupedTabCount}件`;
  if (summary.orphanGroupedTabCount > 0) {
    return (
      `${base}。一覧に無いグループのタブが${summary.orphanGroupedTabCount}件あります` +
      "（取得タイミングのずれの可能性があり、解除対象には含めます）。"
    );
  }
  return base;
}

/**
 * 「全グループを解除」を押したが解除対象が無かったときの文。
 * 開いているグループが0件であることと、保存済みグループの有無は別である
 * ことを必ず付ける（スクリーンショットで混同されていた点）。
 */
export function noUngroupTargetsMessage(summary) {
  if (summary == null || summary.groupCount === 0) {
    return (
      "解除する開いているグループはありませんでした（全ウィンドウで0件）。" +
      `${SAVED_GROUP_NOTICE}` +
      "タブストリップの「タブグループ」メニューに保存済みグループが残っていても、この結果とは別です。"
    );
  }
  return (
    `タブを持つ開いているグループはありません（タブ0件の開いているグループが${summary.emptyGroupCount}件あります）。` +
    `${SAVED_GROUP_NOTICE}` +
    "タブストリップの「タブグループ」メニューに保存済みグループが残っていても、この結果とは別です。"
  );
}

/**
 * ポップアップ描画用の状態。取得失敗を「0件」と表示しないための分岐をここに集める。
 * - loadError があるとき: 要約は「取得できませんでした」、一覧にはその旨だけを出す
 * - 正常に0件のとき: 要約は「開いているグループはありません（全ウィンドウで0件）」、
 *   一覧の重複メッセージは出さない（要約＋保存済み案内で足りる）
 */
export function buildPopupViewState({ rows = [], summary = null, loadError = null } = {}) {
  if (loadError != null) {
    return {
      kind: "error",
      summaryText: "開いているグループを取得できませんでした",
      showList: false,
      listMessage: "取得に失敗したため一覧は表示できません。「更新」で再試行してください。",
    };
  }
  if (summary == null) {
    return {
      kind: "loading",
      summaryText: "開いているグループを読み込み中…",
      showList: false,
      listMessage: null,
    };
  }
  // 一覧に無いグループのタブだけがある場合は、一覧に行が無くても
  // 「解除対象がある」ことが分かるよう、専用のメッセージを出す。
  const orphanOnlyMessage =
    rows.length === 0 && summary.orphanGroupedTabCount > 0
      ? `一覧に表示できるグループはありませんが、グループに属するタブが${summary.orphanGroupedTabCount}件あります。「全グループを解除」で解除できます。`
      : null;
  return {
    kind: rows.length === 0 ? "empty" : "ready",
    summaryText: openGroupsSummaryText(summary),
    showList: rows.length > 0,
    listMessage: orphanOnlyMessage,
  };
}
