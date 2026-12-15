// 日本語銘柄名辞書（src/utils/japaneseNames.js）を定期更新するスクリプト。
// 日本株（.T）はYahoo!ファイナンス日本版の銘柄ページから現在の日本語名を取得して
// 差し替える。米国ETFは日本版ページが404のため対象外（手動管理）。
// 取得に失敗した銘柄は既存の名前を維持する。
import { readFile, writeFile } from "node:fs/promises";
import { JAPANESE_NAMES } from "../src/utils/japaneseNames.js";

const TARGET = new URL("../src/utils/japaneseNames.js", import.meta.url);

const fetchJapaneseName = async (symbol) => {
  const response = await fetch(`https://finance.yahoo.co.jp/quote/${symbol}`, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
      "Accept-Language": "ja",
      Accept: "text/html",
    },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const html = await response.text();
  const match = html.match(/_BasePriceBoard__name_[^"]*">([^<]+)</);
  if (!match) throw new Error("name not found in page");
  return match[1].trim();
};

const updated = { ...JAPANESE_NAMES };
let changed = 0;

for (const symbol of Object.keys(JAPANESE_NAMES)) {
  await new Promise((resolve) => setTimeout(resolve, 500));
  if (!symbol.endsWith(".T")) continue;
  try {
    const name = await fetchJapaneseName(symbol);
    if (name && name !== updated[symbol]) {
      console.log(`${symbol}: ${updated[symbol]} -> ${name}`);
      updated[symbol] = name;
      changed += 1;
    }
  } catch (error) {
    console.warn(`${symbol}: 取得失敗のため現状維持 (${error.message})`);
  }
}

if (changed === 0) {
  console.log("変更なし");
  process.exit(0);
}

const entries = Object.entries(updated)
  .map(([symbol, name]) => `  ${JSON.stringify(symbol)}: ${JSON.stringify(name)},`)
  .join("\n");
const content = `// chart APIの銘柄名は英語表記のため、保有銘柄は日本語名で表示する。
// 辞書にない銘柄はAPIの英語名をそのまま使う。
// 日本株の名前は scripts/update-japanese-names.mjs が週次で更新する。
export const JAPANESE_NAMES = {
${entries}
};
`;

const before = await readFile(TARGET, "utf8");
if (before !== content) {
  await writeFile(TARGET, content);
  console.log(`${changed}件更新しました`);
}
