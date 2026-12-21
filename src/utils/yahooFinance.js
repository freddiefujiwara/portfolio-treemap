import { JAPANESE_NAMES } from "./japaneseNames.js";

const PROXY_URL = "https://script.google.com/macros/s/AKfycbx6iFGnB5EaSVedN5mk8F1L0iO9orwZZiOz_2m6wIRzHA1XsU555ib0Ex2LMCR1nLOvhw/exec";
const PROXY_TOKEN = import.meta.env.VITE_URL_FETCH_TOKEN;

// Yahoo!ファイナンス日本版の銘柄ページは米国ETF（VYM等）が404になるため、
// 日本株・米国株の両方に対応するchart APIを使う。
const chartUrl = (symbol) =>
  `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=1d`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 予備アカウント側のプロキシ。メイン側の UrlFetch 日次上限事故
// (2026-12-22) の逃がし先。応答形式が違う: { ok, status, content }。
const FALLBACK_PROXY_URL = "https://script.google.com/macros/s/AKfycbzx_Bua75TNp2nbHO10TPHh71tK6hc_soA01j37XWqnGgGpnapEljLXE9S7lkYAloJw/exec";
const FALLBACK_PROXY_TOKEN = import.meta.env?.VITE_FETCH_PROXY_TOKEN || "";

const fetchViaFallbackProxy = async (targetUrl) => {
  if (!FALLBACK_PROXY_TOKEN) throw new Error("fallback proxy token not configured");
  const fetchUrl = `${FALLBACK_PROXY_URL}?token=${encodeURIComponent(FALLBACK_PROXY_TOKEN)}&url=${encodeURIComponent(targetUrl)}`;
  const response = await fetch(fetchUrl);
  const data = await response.json();
  if (!data.ok || !data.content) throw new Error(data.error || "No content found in fallback response");
  return data.content;
};

// url-fetch-gas経由の取得は間欠的に失敗することがあるため、
// 間隔を空けて最大3回まで再試行する。
const fetchViaProxy = async (targetUrl, attempts = 3) => {
  const tokenParam = PROXY_TOKEN ? `&token=${encodeURIComponent(PROXY_TOKEN)}` : "";
  const fetchUrl = `${PROXY_URL}?u=${encodeURIComponent(targetUrl)}${tokenParam}`;

  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(fetchUrl);
      const data = await response.json();
      if (!data.content) throw new Error(data.error || "No content found in response");
      return data.content;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await sleep(500 * attempt);
    }
  }
  // メイン側が全滅したら予備プロキシへ落とす。
  try {
    return await fetchViaFallbackProxy(targetUrl);
  } catch {
    throw lastError;
  }
};

// 米国株はUSD建てのため、円換算用にUSD/JPYレートを1回だけ取得して使い回す。
let usdJpyPromise = null;
const fetchUsdJpyRate = () => {
  if (!usdJpyPromise) {
    usdJpyPromise = fetchViaProxy(chartUrl("USDJPY=X"))
      .then((content) => parseChart(content, "USDJPY=X").price)
      .catch((error) => {
        usdJpyPromise = null;
        throw error;
      });
  }
  return usdJpyPromise;
};

export const fetchStockData = async (symbol) => {
  try {
    const content = await fetchViaProxy(chartUrl(symbol));
    const data = parseChart(content, symbol);

    if (data.currency === "USD") {
      const rate = await fetchUsdJpyRate();
      data.price = data.price * rate;
    }
    delete data.currency;

    return data;
  } catch (error) {
    console.error(`Error fetching data for ${symbol}:`, error);
    return { symbol, error: error.message };
  }
};

export const parseChart = (content, symbol) => {
  const meta = JSON.parse(content)?.chart?.result?.[0]?.meta;
  if (!meta || typeof meta.regularMarketPrice !== "number") {
    throw new Error("No price found in response");
  }

  const price = meta.regularMarketPrice;
  const previousClose = meta.chartPreviousClose ?? meta.previousClose;
  const changePercent = previousClose
    ? ((price - previousClose) / previousClose) * 100
    : 0;

  return {
    symbol,
    name: JAPANESE_NAMES[symbol] || meta.longName || meta.shortName || symbol,
    price,
    changePercent,
    currency: meta.currency,
    updatedAt: new Date().toISOString()
  };
};
