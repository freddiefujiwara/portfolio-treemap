import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchStockData, parseChart } from '../src/utils/yahooFinance';

const chartContent = (meta) => JSON.stringify({ chart: { result: [{ meta }] } });

describe('yahooFinance', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should fetch and parse Japanese stock data', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      json: () => Promise.resolve({
        content: chartContent({
          longName: 'Rakuten Group, Inc.',
          regularMarketPrice: 565.4,
          chartPreviousClose: 574.6,
          currency: 'JPY'
        })
      })
    });

    const data = await fetchStockData('4755.T');

    expect(data.symbol).toBe('4755.T');
    expect(data.name).toBe('楽天グループ(株)');
    expect(data.price).toBe(565.4);
    expect(data.changePercent).toBeCloseTo(-1.601, 2);
    expect(data.updatedAt).toBeTypeOf('string');
    expect(global.fetch.mock.calls[0][0]).toContain(encodeURIComponent('https://query1.finance.yahoo.com/v8/finance/chart/4755.T'));
  });

  it('should convert USD prices to JPY for US ETFs', async () => {
    global.fetch = vi.fn()
      .mockResolvedValueOnce({
        json: () => Promise.resolve({
          content: chartContent({
            longName: 'Vanguard High Dividend Yield Index Fund ETF Shares',
            regularMarketPrice: 150,
            chartPreviousClose: 152,
            currency: 'USD'
          })
        })
      })
      .mockResolvedValueOnce({
        json: () => Promise.resolve({
          content: chartContent({
            shortName: 'USD/JPY',
            regularMarketPrice: 160,
            chartPreviousClose: 159,
            currency: 'JPY'
          })
        })
      });

    const data = await fetchStockData('VYM');

    expect(data.symbol).toBe('VYM');
    expect(data.price).toBe(24000);
    expect(data.changePercent).toBeCloseTo(-1.316, 2);
  });

  it('should retry when the proxy returns no content', async () => {
    global.fetch = vi.fn()
      .mockResolvedValueOnce({
        json: () => Promise.resolve({ content: null, error: 'Error: Target URL returned HTTP 429' })
      })
      .mockResolvedValueOnce({
        json: () => Promise.resolve({
          content: chartContent({
            shortName: 'Toyota Motor Corporation',
            regularMarketPrice: 3000,
            chartPreviousClose: 2950,
            currency: 'JPY'
          })
        })
      });

    const data = await fetchStockData('7203.T');

    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(data.price).toBe(3000);
  });

  it('should return error object after retries are exhausted', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      json: () => Promise.resolve({})
    });

    const data = await fetchStockData('7203.T');

    expect(global.fetch).toHaveBeenCalledTimes(3);
    expect(data).toEqual({ symbol: '7203.T', error: 'No content found in response' });
  });

  it('should include the proxy token in the request URL when configured', async () => {
    vi.stubEnv('VITE_URL_FETCH_TOKEN', 'test-token');
    vi.resetModules();
    try {
      const { fetchStockData: fetchWithToken } = await import('../src/utils/yahooFinance');

      global.fetch = vi.fn().mockResolvedValue({
        json: () => Promise.resolve({
          content: chartContent({
            shortName: 'Rakuten Group, Inc.',
            regularMarketPrice: 565.4,
            chartPreviousClose: 574.6,
            currency: 'JPY'
          })
        })
      });

      await fetchWithToken('4755.T');

      expect(global.fetch.mock.calls[0][0]).toContain('&token=test-token');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('should return error object when fetch fails', async () => {
    global.fetch = vi.fn().mockRejectedValue(new Error('Network down'));

    const data = await fetchStockData('9984.T');

    expect(data).toEqual({ symbol: '9984.T', error: 'Network down' });
  });

  it('should throw when chart response has no price', () => {
    expect(() => parseChart('{"chart":{"result":null}}', '8306.T'))
      .toThrow('No price found in response');
  });

  it('should fall back to symbol as name and zero change', () => {
    const parsed = parseChart(chartContent({ regularMarketPrice: 1000, currency: 'JPY' }), '1111.T');

    expect(parsed.name).toBe('1111.T');
    expect(parsed.price).toBe(1000);
    expect(parsed.changePercent).toBe(0);
  });

  it('should fall back to the spare proxy when the main proxy fails', async () => {
    vi.stubEnv('VITE_FETCH_PROXY_TOKEN', 'fallback-token');
    vi.resetModules();
    try {
      const { fetchStockData: fetchWithFallback } = await import('../src/utils/yahooFinance');
      global.fetch = vi.fn()
        .mockResolvedValue({ json: () => Promise.resolve({ content: null, error: 'Exception: Service invoked too many times for one day: urlfetch.' }) })
        .mockResolvedValueOnce({ json: () => Promise.resolve({ content: null, error: 'quota' }) })
        .mockResolvedValueOnce({ json: () => Promise.resolve({ content: null, error: 'quota' }) })
        .mockResolvedValueOnce({ json: () => Promise.resolve({ content: null, error: 'quota' }) })
        .mockResolvedValueOnce({ json: () => Promise.resolve({ ok: true, status: 200, content: chartContent({ shortName: 'Rakuten Group, Inc.', regularMarketPrice: 565.4, chartPreviousClose: 574.6, currency: 'JPY' }) }) });
      const data = await fetchWithFallback('4755.T');
      expect(data.price).toBe(565.4);
      expect(global.fetch.mock.calls[3][0]).toContain('token=fallback-token');
      expect(global.fetch.mock.calls[3][0]).toContain('&url=');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
