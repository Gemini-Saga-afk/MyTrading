# Bybit Futures Pro Scanner

Dashboard online para futuros USDT da Bybit com RSI 2/7/14/21, volume, CVD estimado, Open Interest, Funding Rate, Long/Short Ratio, EMA 20/50/200, MACD, Bollinger Bands, ATR, ADX, VWAP, heatmap, pesquisa, alertas sonoros, modo escuro e layout responsivo.

## Como abrir localmente

```bash
npm install
npm run dev
```

Depois abre o endereço mostrado no terminal, normalmente:

```text
http://localhost:5173
```

## Deploy online rápido

### Render

- Build command: `npm install && npm run build`
- Start command: `npm start`
- Environment: Node

### Railway

- Start command: `npm start`
- Build command: `npm install && npm run build`

## Notas técnicas

- Usa apenas endpoints públicos da Bybit, não precisa de API key.
- Lista pares com `/v5/market/instruments-info`.
- Usa candles com `/v5/market/kline`.
- Usa tickers para preço/funding.
- Usa `/v5/market/open-interest` e `/v5/market/account-ratio` quando disponíveis.
- Usa WebSocket público para trades/ticker/kline do par selecionado.

## Aviso

Ferramenta de análise, não é aconselhamento financeiro.
