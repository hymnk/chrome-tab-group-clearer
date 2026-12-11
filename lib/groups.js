/**
 * タブグループ整理のための純粋ロジック。
 *
 * このモジュールは Chrome API (`chrome.*`) に一切依存しない。
 * 入力は `chrome.tabGroups.TabGroup` / `chrome.tabs.Tab` の必要なプロパティだけを持つ
 * プレーンなオブジェクトで、Node.js のテストからそのまま検証できる。
 *
 * 主なデータ形:
 * - group: { id, title?, color?, collapsed?, windowId? }
 * - tab:   { id?, groupId? }
 * - row:   group に tabIds / tabCount を付けたもの (enrichGroupsWithTabs の戻り値)
 */

/** グループに属していないタブの groupId (`chrome.tabGroups.TAB_GROUP_ID_NONE`)。 */
export const TAB_GROUP_ID_NONE = -1;

/** タイトルが空白のグループを一覧で表示するときの呼び方。 */
export const UNTITLED_LABEL = "(名なしグループ)";

/**
 * Chrome のタブグループ色名 (`tabGroups.Color`) に対応する表示色。
 * 公式ドキュメントの enum: grey, blue, red, yellow, green, pink, purple, cyan, orange。
 */
export const GROUP_COLOR_HEX = Object.freeze({
  grey: "#80868b",
  blue: "#1a73e8",
  red: "#d93025",
  yellow: "#f9ab00",
  green: "#188038",
  pink: "#d01884",
  purple: "#9334e6",
  cyan: "#12a5af",
  orange: "#e8710a",
});

const FALLBACK_COLOR_HEX = GROUP_COLOR_HEX.grey;

/** グループの色名から表示用16進カラー文字列を得る。不明な色は grey に寄せる。 */
export function colorHex(color) {
  if (typeof color === "string" && Object.hasOwn(GROUP_COLOR_HEX, color)) {
    return GROUP_COLOR_HEX[color];
  }
  return FALLBACK_COLOR_HEX;
}

/**
 * グループタイトルの比較・検索用キーに正規化する。
 *
 * - Unicode NFKC 正規化（全角英数字などを半角に寄せる）
 * - 前後の空白を除去し、連続する空白を1つにまとめる
 * - 英字を小文字化する（大文字小文字を区別しない比較のため）
 *
 * null / undefined / 文字列以外は空文字として扱う。
 */
export function normalizeGroupTitle(title) {
  if (title == null) {
    return "";
  }
  return String(title).normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

/** 一覧表示用のタイトル。空白だけのタイトルは「(名なしグループ)」と表示する。 */
export function displayTitle(group) {
  const trimmed = String(group?.title ?? "").normalize("NFKC").trim();
  return trimmed === "" ? UNTITLED_LABEL : trimmed;
}

/** タイトルが空白（無題）のグループかどうか。 */
export function isUntitledGroup(group) {
  return normalizeGroupTitle(group?.title) === "";
}

/**
 * 2つのタイトルが「同名」かどうか。
 * どちらかが空白の場合は同名とみなさない（無題グループ同士を統合しないため）。
 */
export function isSameGroupTitle(a, b) {
  const left = normalizeGroupTitle(a);
  const right = normalizeGroupTitle(b);
  return left !== "" && left === right;
}

/**
 * 検索ボックスの文字列でグループを絞り込む。
 * 空文字（空白のみ含む）の検索では全件を返す。
 * タイトル（正規化後）と表示用タイトル（無題グループの「(名なしグループ)」を含む）の
 * どちらかに対する部分一致（大文字小文字を区別しない）で判定する。
 */
export function filterGroupsBySearch(groups, searchText) {
  const query = normalizeGroupTitle(searchText);
  if (query === "") {
    return [...groups];
  }
  return groups.filter((group) => {
    const titleKey = normalizeGroupTitle(group?.title);
    const displayKey = displayTitle(group).toLowerCase();
    return titleKey.includes(query) || displayKey.includes(query);
  });
}

/**
 * タブ配列から groupId → tabIds[] のマップを作る。
 * グループに属していないタブ (groupId === TAB_GROUP_ID_NONE) と、
 * id を持たないタブは含めない。
 */
export function groupTabIdsByGroupId(tabs) {
  const byGroupId = new Map();
  for (const tab of tabs ?? []) {
    if (tab == null || tab.id == null) {
      continue;
    }
    const groupId = tab.groupId;
    if (groupId == null || groupId === TAB_GROUP_ID_NONE) {
      continue;
    }
    const existing = byGroupId.get(groupId);
    if (existing) {
      existing.push(tab.id);
    } else {
      byGroupId.set(groupId, [tab.id]);
    }
  }
  return byGroupId;
}

/**
 * グループ配列に所属タブの id 一覧と件数を付ける（row 配列を返す）。
 * 元のオブジェクトは変更しない。tabIds の順序は tabs の出現順を保つ。
 */
export function enrichGroupsWithTabs(groups, tabs) {
  const byGroupId = groupTabIdsByGroupId(tabs);
  return (groups ?? []).map((group) => {
    const tabIds = byGroupId.get(group.id) ?? [];
    return {
      ...group,
      tabIds: [...tabIds],
      tabCount: tabIds.length,
    };
  });
}

/** row 配列の合計件数（グループ数と、グループに属するタブ数の合計）。 */
export function summarizeGroups(rows) {
  const list = rows ?? [];
  let tabCount = 0;
  for (const row of list) {
    tabCount += row?.tabCount ?? row?.tabIds?.length ?? 0;
  }
  return { groupCount: list.length, tabCount };
}

/**
 * 同名グループの統合計画を作る（純粋ロジック。実行は呼び出し側＝popup.js が行う）。
 *
 * ルール:
 * - 正規化タイトルが空白のグループは対象外（無題グループは統合しない）。
 * - 同じウィンドウ (windowId) 内でのみ統合する。タブはウィンドウをまたいで
 *   グループへ移動できないため、別ウィンドウの同名グループは別々に残す。
 * - 同名クラスタの先頭グループ（入力順で最初に現れたもの）を移動先とし、
 *   他のグループのタブをそこへ移す。タブが全部移動した元のグループは
 *   Chrome 側で自動的に削除される（タブ0件のグループは自動削除される仕様）。
 * - タブ0件の同名グループもソースとして数えるが、移動するタブはない。
 *   その削除は Chrome API の制限があるため、実行時に別途扱う（popup.js 参照）。
 *
 * @param {Array} rows enrichGroupsWithTabs の結果（tabIds / tabCount を持つこと）
 * @returns {{
 *   clusters: Array<{
 *     normalizedTitle: string,
 *     title: string,
 *     windowId: *,
 *     targetGroupId: *,
 *     sourceGroupIds: Array<*>,
 *     movedTabIds: Array<*>,
 *     movedTabCount: number,
 *   }>,
 *   totalGroupsBefore: number,
 *   totalGroupsAfter: number,
 *   removedGroupCount: number,
 *   movedTabCount: number,
 * }}
 */
export function buildMergePlan(rows) {
  const list = rows ?? [];
  const clustersByKey = new Map();

  for (const row of list) {
    const normalizedTitle = normalizeGroupTitle(row?.title);
    if (normalizedTitle === "") {
      continue;
    }
    if (row == null || row.id == null) {
      continue;
    }
    const windowKey = row.windowId == null ? "" : String(row.windowId);
    const key = `${windowKey}::${normalizedTitle}`;
    let cluster = clustersByKey.get(key);
    if (!cluster) {
      cluster = {
        normalizedTitle,
        title: displayTitle(row),
        windowId: row.windowId,
        targetGroupId: row.id,
        sourceGroupIds: [],
        movedTabIds: [],
        movedTabCount: 0,
      };
      clustersByKey.set(key, cluster);
    } else {
      cluster.sourceGroupIds.push(row.id);
      const tabIds = Array.isArray(row.tabIds) ? row.tabIds : [];
      cluster.movedTabIds.push(...tabIds);
      cluster.movedTabCount += tabIds.length;
    }
  }

  const clusters = [...clustersByKey.values()].filter(
    (cluster) => cluster.sourceGroupIds.length > 0,
  );
  const removedGroupCount = clusters.reduce(
    (sum, cluster) => sum + cluster.sourceGroupIds.length,
    0,
  );
  const movedTabCount = clusters.reduce(
    (sum, cluster) => sum + cluster.movedTabCount,
    0,
  );

  return {
    clusters,
    totalGroupsBefore: list.length,
    totalGroupsAfter: list.length - removedGroupCount,
    removedGroupCount,
    movedTabCount,
  };
}

/**
 * タブ0件のグループだけを削除対象として抜き出す計画。
 * ※ `chrome.tabGroups.query()` が返すのは主に開いているグループであり、
 *   閉じた「保存済みグループ」は取得できない。実行時の扱いは popup.js と README を参照。
 */
export function planEmptyGroupRemoval(rows) {
  const emptyGroups = (rows ?? []).filter((row) => {
    const count = row?.tabCount ?? row?.tabIds?.length ?? 0;
    return count === 0;
  });
  return {
    emptyGroupIds: emptyGroups.map((row) => row.id),
    emptyGroups,
    count: emptyGroups.length,
  };
}
