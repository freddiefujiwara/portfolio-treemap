import { createApp, nextTick } from 'vue'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import App from '../src/App.vue'
import Treemap from '../src/components/Treemap.vue'
import { usePortfolioManager } from '../src/composables/usePortfolioManager'
import {
  buildDisplayData,
  calculateSummary,
  getPriceChangeClass,
  getValuation,
} from '../src/domain/portfolioView'
import { normalizeQuantity, parsePortfolioCsv } from '../src/domain/portfolioRules'
import { decode, encode, getPortfolioFromUrl, updateUrlWithPortfolio } from '../src/utils/urlState'
import { fetchStockData, parseChart } from '../src/utils/yahooFinance'
import LZString from 'lz-string'

const flush = async () => {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve()
    await nextTick()
  }
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

let resizeCallback
class FakeResizeObserver {
  constructor(callback) {
    resizeCallback = callback
  }
  observe() {}
  disconnect() {}
}

const chartContent = (meta) => JSON.stringify({ chart: { result: [{ meta }] } })

// Dummy symbols only; prices chosen to cover positive / negative / zero change.
const PRICES = {
  AAA: { regularMarketPrice: 110, chartPreviousClose: 100, currency: 'JPY', shortName: 'Alpha' },
  BBB: { regularMarketPrice: 90, chartPreviousClose: 100, currency: 'JPY', shortName: 'Beta' },
  CCC: { regularMarketPrice: 100, chartPreviousClose: 100, currency: 'JPY', shortName: 'Gamma' },
}

const mockFetchOk = () => {
  global.fetch = vi.fn(async (url) => {
    const target = decodeURIComponent(new URL(url).searchParams.get('u') || '')
    const symbol = target.split('/chart/')[1]?.split('?')[0]
    const meta = PRICES[symbol]
    if (!meta) return { json: async () => ({ content: null, error: 'unknown symbol' }) }
    return { json: async () => ({ content: chartContent(meta) }) }
  })
}

const mount = (component, props) => {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp(component, props)
  app.mount(host)
  return { host, app }
}

const buttonByText = (host, text) =>
  [...host.querySelectorAll('button')].find((b) => b.textContent.includes(text))

const setValue = async (input, value) => {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}

beforeEach(() => {
  document.body.innerHTML = ''
  localStorage.clear()
  window.history.replaceState(null, '', '/portfolio-treemap/')
  window.matchMedia = vi.fn(() => ({ matches: false }))
  global.ResizeObserver = FakeResizeObserver
  delete navigator.share
  mockFetchOk()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Treemap component', () => {
  it('renders empty state for empty and all-invalid data', async () => {
    const empty = mount(Treemap, { data: [] })
    await flush()
    expect(empty.host.textContent).toContain('有効な銘柄データがありません')
    empty.app.unmount()

    const invalid = mount(Treemap, {
      data: [{ symbol: 'AAA', name: 'Alpha', valuation: 0, change: 1 }],
    })
    await flush()
    expect(invalid.host.textContent).toContain('有効な銘柄データがありません')
    invalid.app.unmount()
  })

  it('renders tiles, tooltip for each change sign, and resize handling', async () => {
    const data = [
      { symbol: 'AAA', name: 'Alpha', valuation: 1000000, change: 6 },
      { symbol: 'BBB', name: 'Beta', valuation: 500000, change: -6 },
      { symbol: 'CCC', name: 'Gamma', valuation: 250000, change: 0 },
      { symbol: 'DDD', name: 'Delta', valuation: 1, change: 0.5 },
    ]
    const { host, app } = mount(Treemap, { data, isMosaic: true })
    await flush()
    const tiles = host.querySelectorAll('.stock-tile')
    expect(tiles.length).toBe(4)
    expect(host.textContent).toContain('Alpha')
    expect(host.textContent).toContain('+6.00%')
    expect(host.textContent).toContain('-6.00%')

    for (const tile of tiles) {
      tile.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 5, clientY: 7 }))
      await nextTick()
      expect(host.querySelector('.stock-tile-tooltip')).not.toBeNull()
      tile.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }))
      await nextTick()
      expect(host.querySelector('.stock-tile-tooltip')).toBeNull()
    }

    // ResizeObserver callback: clientWidth 0 keeps width, positive updates it.
    const container = host.querySelector('.treemap-container')
    Object.defineProperty(container, 'clientWidth', { value: 0, configurable: true })
    resizeCallback()
    await nextTick()
    Object.defineProperty(container, 'clientWidth', { value: 640, configurable: true })
    resizeCallback()
    await flush()
    expect(host.querySelectorAll('.stock-tile').length).toBe(4)
    app.unmount()
  })
})

describe('App component', () => {
  it('renders empty state and toggles theme / mosaic / import', async () => {
    const { host, app } = mount(App)
    await flush()
    expect(host.textContent).toContain('銘柄を追加してポートフォリオを可視化しましょう')
    expect(buttonByText(host, 'ライト')).toBeTruthy()

    buttonByText(host, 'ライト').click()
    await nextTick()
    expect(buttonByText(host, 'ダーク')).toBeTruthy()
    expect(localStorage.getItem('portfolio-treemap-theme')).toBe('light')
    buttonByText(host, 'ダーク').click()
    await nextTick()
    expect(buttonByText(host, 'ライト')).toBeTruthy()

    buttonByText(host, '金額モザイク').click()
    await nextTick()
    expect(buttonByText(host, '金額表示')).toBeTruthy()
    buttonByText(host, '金額表示').click()
    await nextTick()

    buttonByText(host, 'CSVインポート').click()
    await nextTick()
    expect(host.textContent).toContain('既存のデータは上書きされます')
    buttonByText(host, 'キャンセル').click()
    await nextTick()
    expect(host.textContent).not.toContain('既存のデータは上書きされます')

    // Refresh with no portfolio is a no-op.
    buttonByText(host, 'データを更新').click()
    await flush()
    app.unmount()
  })

  it('validates, adds, updates, duplicates and removes items', async () => {
    const { host, app } = mount(App)
    await flush()
    const symbolInput = host.querySelector('input[placeholder="e.g. 4755.T"]')
    const quantityInput = host.querySelector('input[placeholder="保有数"]')

    await setValue(symbolInput, 'bad!')
    await setValue(quantityInput, '0')
    buttonByText(host, '追加').click()
    await flush()
    expect(host.textContent).toContain('無効な銘柄コードです')
    expect(host.textContent).toContain('1以上の整数を入力してください')

    await setValue(symbolInput, 'aaa')
    await setValue(quantityInput, '10')
    quantityInput.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }))
    await flush()
    expect(host.textContent).toContain('AAA')
    expect(host.textContent).toContain('Alpha')
    expect(host.textContent).toContain('総評価額')
    expect(host.textContent).toContain('+')

    // Duplicate add via Enter on the symbol field does not add a second row.
    await setValue(symbolInput, 'AAA')
    await setValue(quantityInput, '5')
    symbolInput.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }))
    await flush()
    expect(host.querySelectorAll('tbody tr').length).toBe(1)

    // Quantity change: valid value, then invalid value normalized to 1.
    const rowQuantity = host.querySelector('.quantity-input')
    await setValue(rowQuantity, '20')
    rowQuantity.dispatchEvent(new Event('change', { bubbles: true }))
    await flush()
    await setValue(rowQuantity, '0')
    rowQuantity.dispatchEvent(new Event('change', { bubbles: true }))
    await flush()
    expect(host.querySelector('.quantity-input').value).toBe('1')

    buttonByText(host, 'データを更新').click()
    await flush()

    buttonByText(host, '削除').click()
    await flush()
    expect(host.querySelectorAll('tbody tr').length).toBe(0)
    app.unmount()
  })

  it('imports CSV and shows negative summary', async () => {
    const { host, app } = mount(App)
    await flush()
    buttonByText(host, 'CSVインポート').click()
    await nextTick()
    const textarea = host.querySelector('textarea')
    await setValue(textarea, 'BBB,10\nCCC,10')
    buttonByText(host, 'インポート実行').click()
    await flush()
    expect(host.querySelectorAll('tbody tr').length).toBe(2)
    expect(host.textContent).toContain('Beta')
    expect(host.textContent).toContain('-5.00%')
    app.unmount()
  })

  it('shows rows without stock data and loading overlay', async () => {
    let resolveFetch
    global.fetch = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveFetch = () => resolve({ json: async () => ({ content: null, error: 'down' }) })
        }),
    )
    window.history.replaceState(
      null,
      '',
      `/portfolio-treemap/${encode([{ symbol: 'ZZZ', quantity: 3 }])}`,
    )
    const { host, app } = mount(App)
    await flush()
    expect(host.textContent).toContain('データを取得しています')
    expect(buttonByText(host, '更新中...')).toBeTruthy()
    resolveFetch()
    // fetchStockData retries with sleeps; wait until loading clears.
    for (let i = 0; i < 40 && host.textContent.includes('データを取得しています'); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250))
      await nextTick()
    }
    expect(host.textContent).toContain('ZZZ')
    expect(host.textContent).toContain('---')
    app.unmount()
  }, 20000)

  it('share dialog: cancel, backdrop, share success and failure, clipboard paths', async () => {
    const { host, app } = mount(App)
    await flush()

    buttonByText(host, '共有する').click()
    await nextTick()
    expect(host.textContent).toContain('共有前の確認')
    buttonByText(host, 'キャンセル').click()
    await nextTick()
    expect(host.textContent).not.toContain('共有前の確認')

    buttonByText(host, '共有する').click()
    await nextTick()
    host.querySelector('.share-dialog-backdrop').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    expect(host.textContent).not.toContain('共有前の確認')

    navigator.share = vi.fn(async () => {})
    buttonByText(host, '共有する').click()
    await nextTick()
    buttonByText(host, '共有を続ける').click()
    await flush()
    expect(host.textContent).toContain('共有ダイアログを開きました')

    navigator.share = vi.fn(async () => {
      throw new Error('cancelled')
    })
    buttonByText(host, '共有する').click()
    await nextTick()
    buttonByText(host, '共有を続ける').click()
    await flush()
    expect(host.textContent).toContain('共有またはコピーに失敗しました')

    delete navigator.share
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn(async () => {}) },
      configurable: true,
    })
    buttonByText(host, '共有する').click()
    await nextTick()
    buttonByText(host, '共有を続ける').click()
    await flush()
    expect(host.textContent).toContain('共有URLをコピーしました')

    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: vi.fn(async () => {
          throw new Error('denied')
        }),
      },
      configurable: true,
    })
    buttonByText(host, '共有する').click()
    await nextTick()
    buttonByText(host, '共有を続ける').click()
    await flush()
    expect(host.textContent).toContain('共有またはコピーに失敗しました')
    app.unmount()
  })

  it('initializes from saved theme and preferred color scheme', async () => {
    localStorage.setItem('portfolio-treemap-theme', 'light')
    const first = mount(App)
    await flush()
    expect(buttonByText(first.host, 'ダーク')).toBeTruthy()
    first.app.unmount()

    localStorage.clear()
    window.matchMedia = vi.fn(() => ({ matches: true }))
    const second = mount(App)
    await flush()
    expect(buttonByText(second.host, 'ダーク')).toBeTruthy()
    second.app.unmount()
  })
})

describe('branch coverage for domain and utils', () => {
  it('portfolioView handles missing data and zero totals', () => {
    const portfolio = [
      { symbol: 'AAA', quantity: 1 },
      { symbol: 'BBB', quantity: 1 },
      { symbol: 'CCC', quantity: 1 },
    ]
    const stockData = {
      AAA: { name: 'Alpha', price: 0, changePercent: 1 },
      CCC: { name: 'Gamma', price: 100 },
    }
    expect(calculateSummary(portfolio, stockData).totalValuation).toBe(100)
    expect(calculateSummary([], {}).totalChangePercent).toBe(0)
    expect(buildDisplayData(portfolio, stockData)).toEqual([
      { symbol: 'CCC', name: 'Gamma', valuation: 100, change: undefined },
    ])
    expect(getValuation(portfolio[0], stockData)).toBeNull()
    expect(getValuation(portfolio[1], stockData)).toBeNull()
    expect(getPriceChangeClass(undefined)).toBe('')
    expect(getPriceChangeClass(null)).toBe('')
  })

  it('portfolioRules skips empty symbol / NaN quantity rows', () => {
    expect(parsePortfolioCsv(',100\nAAA,xyz\nAAA,2')).toEqual([{ symbol: 'AAA', quantity: 2 }])
    expect(normalizeQuantity(null)).toBe(1)
    expect(normalizeQuantity(undefined)).toBe(1)
  })

  it('urlState decode failure and empty query param', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    // Encoded form of a non-JSON string makes JSON.parse throw.
    const notJson = LZString.compressToEncodedURIComponent('not json')
    expect(decode(notJson)).toBeNull()
    expect(spy).toHaveBeenCalled()
    window.history.replaceState(null, '', '/portfolio-treemap/?p=invalid!!!')
    expect(getPortfolioFromUrl()).toBeNull()
    updateUrlWithPortfolio(null)
    expect(window.location.pathname).toBe('/portfolio-treemap/')
    spy.mockRestore()
  })

  it('yahooFinance parseChart fallbacks and USD rate failure', async () => {
    expect(
      parseChart(chartContent({ regularMarketPrice: 10, previousClose: 5, longName: 'Long' }), 'ZZZ')
        .name,
    ).toBe('Long')
    expect(
      parseChart(chartContent({ regularMarketPrice: 10, shortName: 'Short' }), 'ZZZ').name,
    ).toBe('Short')
    expect(() => parseChart('{}', 'ZZZ')).toThrow('No price found in response')
    expect(() => parseChart(chartContent({ regularMarketPrice: '10' }), 'ZZZ')).toThrow(
      'No price found in response',
    )

    vi.resetModules()
    const fresh = await import('../src/utils/yahooFinance')
    global.fetch = vi.fn(async (url) => {
      const target = decodeURIComponent(new URL(url).searchParams.get('u') || '')
      if (target.includes('USDJPY')) {
        return { json: async () => ({ content: null, error: 'rate down' }) }
      }
      return {
        json: async () => ({
          content: chartContent({ regularMarketPrice: 10, currency: 'USD', shortName: 'US' }),
        }),
      }
    })
    const result = await fresh.fetchStockData('ZZZ')
    expect(result.error).toBeTruthy()

    // Fallback proxy failure without an error message.
    vi.stubEnv('VITE_FETCH_PROXY_TOKEN', 'fallback-token')
    vi.resetModules()
    try {
      const withFallback = await import('../src/utils/yahooFinance')
      global.fetch = vi.fn()
        .mockResolvedValue({ json: async () => ({}) })
        .mockResolvedValueOnce({ json: async () => ({ content: null, error: 'quota' }) })
        .mockResolvedValueOnce({ json: async () => ({ content: null, error: 'quota' }) })
        .mockResolvedValueOnce({ json: async () => ({ content: null, error: 'quota' }) })
      const fallbackResult = await withFallback.fetchStockData('ZZZ')
      expect(fallbackResult.error).toBe('quota')
    } finally {
      vi.unstubAllEnvs()
    }
  }, 20000)

  it('usePortfolioManager remaining branches', async () => {
    const deps = {
      fetchStockData: vi.fn(async (symbol) => ({ symbol, error: 'down' })),
      getPortfolioFromUrl: vi.fn(() => [{ symbol: 'AAA', quantity: 1 }]),
      updateUrlWithPortfolio: vi.fn(),
    }
    const manager = usePortfolioManager({ deps })
    await manager.initialize()
    expect(manager.portfolio.value).toEqual([{ symbol: 'AAA', quantity: 1 }])
    expect(manager.stockData.AAA).toBeUndefined()

    manager.toggleMosaic()
    expect(manager.isMosaic.value).toBe(true)
    manager.toggleTheme()
    expect(manager.theme.value).toBe('light')
    manager.toggleTheme()
    expect(manager.theme.value).toBe('dark')

    manager.toggleImport()
    expect(manager.csvInput.value).toBe('AAA,1')
    manager.toggleImport()
    expect(manager.showImport.value).toBe(false)

    const item = { symbol: 'AAA', quantity: 5 }
    manager.onQuantityChange(item)
    expect(item.quantity).toBe(5)
    item.quantity = 0
    manager.onQuantityChange(item)
    expect(item.quantity).toBe(1)

    manager.removeItem(0)
    await manager.refreshData()
    expect(manager.isLoading.value).toBe(false)
    expect(manager.getValuation({ symbol: 'AAA', quantity: 1 })).toBeNull()
  })
})
