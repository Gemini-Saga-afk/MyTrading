import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer } from 'ws';
import { rsi, ema, macd, bollinger, atr, adx, vwap, volumeStats, score, round } from './indicators.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const app = express();
app.use(cors());
app.use(express.json());
const PORT = process.env.PORT || 3001;
const API = 'https://api.bybit.com';
const TTL = 18_000;
const cache = new Map();
const sleep = (ms)=>new Promise(r=>setTimeout(r,ms));

async function bybit(endpoint, params={}){
  const url = new URL(API + endpoint);
  Object.entries(params).forEach(([k,v])=> v!==undefined && v!==null && url.searchParams.set(k,v));
  const key = url.toString();
  const hit = cache.get(key);
  if(hit && Date.now()-hit.t<TTL) return hit.v;
  const res = await fetch(key, {headers:{'User-Agent':'BybitFuturesProScanner/2.0'}});
  if(!res.ok) throw new Error(`Bybit ${res.status} ${endpoint}`);
  const json = await res.json();
  if(json.retCode !== 0) throw new Error(json.retMsg || 'Bybit API error');
  cache.set(key,{t:Date.now(),v:json.result});
  return json.result;
}

async function getInstruments(){
  let cursor, list=[];
  do{
    const r = await bybit('/v5/market/instruments-info', {category:'linear', status:'Trading', limit:1000, cursor});
    list = list.concat(r.list || []); cursor = r.nextPageCursor;
  } while(cursor);
  return list.filter(x=>x.quoteCoin==='USDT' && x.contractType?.includes('Perpetual')).map(x=>({
    symbol:x.symbol, baseCoin:x.baseCoin, quoteCoin:x.quoteCoin, tickSize:x.priceFilter?.tickSize, minOrderQty:x.lotSizeFilter?.minOrderQty, launchTime:x.launchTime
  })).sort((a,b)=>a.symbol.localeCompare(b.symbol));
}
async function getTickers(){ const r = await bybit('/v5/market/tickers', {category:'linear'}); return Object.fromEntries((r.list||[]).map(t=>[t.symbol,t])); }
async function getCandles(symbol, interval='15', limit=220){
  const r = await bybit('/v5/market/kline', {category:'linear', symbol, interval, limit});
  return (r.list||[]).map(k=>({start:Number(k[0]), open:+k[1], high:+k[2], low:+k[3], close:+k[4], volume:+k[5], turnover:+k[6]})).reverse();
}
async function getOpenInterest(symbol, interval='15min'){ try{ const r=await bybit('/v5/market/open-interest',{category:'linear',symbol,intervalTime:interval,limit:2}); return +(r.list?.[0]?.openInterest || 0); }catch(e){ return null; } }
async function getLongShort(symbol, period='15min'){ try{ const r=await bybit('/v5/market/account-ratio',{category:'linear',symbol,period,limit:1}); const x=r.list?.[0]; return x?{buyRatio:+x.buyRatio,sellRatio:+x.sellRatio}:null; }catch(e){ return null; } }

function calc(symbol, candles, ticker, oi=null, ls=null){
  const closes = candles.map(c=>c.close); const vols=volumeStats(candles); const m=macd(closes); const bb=bollinger(closes); const last=candles.at(-1); const vw=vwap(candles.slice(-96));
  // buy/sell volume estimate from candle direction. True trade-side volume requires public trade stream, used by live details.
  let buyVol=0, sellVol=0, cvd=0; for(const c of candles.slice(-96)){ const v=c.volume; if(c.close>=c.open) buyVol+=v; else sellVol+=v; cvd += c.close>=c.open ? v : -v; }
  const total=buyVol+sellVol; const row={
    symbol, price:+(ticker?.lastPrice || last.close), change24h:+(ticker?.price24hPcnt||0)*100, turnover24h:+(ticker?.turnover24h||0), fundingRate:+(ticker?.fundingRate||0), nextFundingTime:ticker?.nextFundingTime,
    rsi2:rsi(closes,2), rsi7:rsi(closes,7), rsi14:rsi(closes,14), rsi21:rsi(closes,21), ema20:ema(closes,20), ema50:ema(closes,50), ema200:ema(closes,200), macd:m.macd, macdSignal:m.signal, macdHist:m.hist,
    bollUpper:bb.upper, bollMid:bb.mid, bollLower:bb.lower, bollWidth:bb.width, atr:atr(candles), adx:adx(candles), vwap:vw, ...vols, buyVolume:buyVol, sellVolume:sellVol, cvd, cvdPct: total ? (cvd/total)*100 : null, openInterest:oi, longShort:ls
  };
  row.bias = row.rsi14<30 ? 'Oversold' : row.rsi14>70 ? 'Overbought' : row.price>row.ema200 ? 'Bullish' : 'Neutral';
  row.alerts = [row.rsi2<5?'RSI2 extremo baixo':null,row.rsi2>95?'RSI2 extremo alto':null,row.rsi14<30?'RSI14 oversold':null,row.rsi14>70?'RSI14 overbought':null,row.volumeSpike>2?'Volume spike':null,row.adx>25?'Tendência forte':null].filter(Boolean);
  row.score = score(row);
  Object.keys(row).forEach(k=> typeof row[k] === 'number' && (row[k]=round(row[k], k.includes('Rate')?6: k.includes('Pct')||k.includes('rsi')||k.includes('adx')||k.includes('change')?2:4)));
  return row;
}

app.get('/api/symbols', async (req,res)=>{ try{ res.json(await getInstruments()); }catch(e){ res.status(500).json({error:e.message}); }});
app.get('/api/scan', async (req,res)=>{
  try{
    const interval=req.query.interval||'15'; const limit=Math.min(Number(req.query.limit||80), 200); const symbols=(await getInstruments()).slice(0, limit); const tickers=await getTickers(); const out=[];
    for(const s of symbols){ try{ const candles=await getCandles(s.symbol,interval,220); out.push(calc(s.symbol,candles,tickers[s.symbol])); }catch(e){} await sleep(45); }
    out.sort((a,b)=>b.score-a.score || Math.abs(b.cvdPct||0)-Math.abs(a.cvdPct||0)); res.json({updatedAt:Date.now(), count:out.length, rows:out});
  }catch(e){res.status(500).json({error:e.message});}
});
app.get('/api/detail/:symbol', async (req,res)=>{ try{ const symbol=req.params.symbol.toUpperCase(); const interval=req.query.interval||'15'; const [tickers,candles,oi,ls]= await Promise.all([getTickers(),getCandles(symbol,interval,240),getOpenInterest(symbol),getLongShort(symbol)]); res.json({updatedAt:Date.now(), row:calc(symbol,candles,tickers[symbol],oi,ls), candles}); }catch(e){res.status(500).json({error:e.message});} });

if(process.env.NODE_ENV==='production'){ app.use(express.static(path.join(__dirname,'../dist'))); app.get('*',(req,res)=>res.sendFile(path.join(__dirname,'../dist/index.html'))); }
const server=app.listen(PORT,()=>console.log(`Bybit scanner running on ${PORT}`));
const wss = new WebSocketServer({ server, path:'/stream' });
wss.on('connection', (client)=>{ let upstream; client.on('message',(msg)=>{ const {symbol='BTCUSDT', interval='15'} = JSON.parse(msg.toString()||'{}'); if(upstream) upstream.close(); upstream = new WebSocket('wss://stream.bybit.com/v5/public/linear'); upstream.onopen=()=> upstream.send(JSON.stringify({op:'subscribe', args:[`tickers.${symbol}`,`publicTrade.${symbol}`,`kline.${interval}.${symbol}`]})); upstream.onmessage=(ev)=> client.readyState===1 && client.send(ev.data); upstream.onerror=()=>{}; }); client.on('close',()=> upstream?.close()); });
