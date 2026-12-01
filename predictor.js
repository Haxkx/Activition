(function() {
    'use strict';

    console.log('🚀 Quotex Predictor Bot loaded');

    // ============================================================
    // CONFIG
    // ============================================================
    const CONFIG = {
        MAX_CANDLES: 120,
        MIN_CANDLES: 15,
        COOLDOWN_MS: 30000,
        CONSERVATIVE_THRESHOLD: 0.50
    };

    // ============================================================
    // STATE
    // ============================================================
    const STATE = {
        candles: {},          // { "ASSET_PERIOD": [ {ts, price, dir}, ... ] }
        livePrice: null,
        liveDir: null,
        asset: null,
        period: 60,
        lastSignalTime: 0,
        autoTrade: true,
        modalOpen: false,
        lastSignal: null
    };

    // ============================================================
    // WEBSOCKET INTERCEPTOR (capture candle data)
    // ============================================================
    const origWS = window.WebSocket;
    window.WebSocket = function(url, protocols) {
        const ws = protocols ? new origWS(url, protocols) : new origWS(url);
        ws.addEventListener('message', function(ev) {
            try {
                const raw = ev.data;
                if (typeof raw !== 'string') return;
                // socket.io format: "4[...]" or "42[...]"
                const idx = raw.indexOf('[');
                if (idx === -1) return;
                let json;
                try { json = JSON.parse(raw.slice(idx)); } catch(e){ return; }
                if (!Array.isArray(json) || json.length < 2) return;
                // payload may be json[1] (history) or json[0] (tick array)
                let payload = json[1];
                if (!payload && Array.isArray(json[0])) payload = json[0];
                if (!payload || (typeof payload !== 'object' && !Array.isArray(payload))) return;

                // Candle history frame: {asset, period, history:[...]}
                if (payload.asset && payload.period && Array.isArray(payload.history)) {
                    const key = payload.asset + '_' + payload.period;
                    const hist = payload.history.map(function(c) {
                        return { ts: c[0], price: c[1], dir: c[2] };
                    });
                    if (!STATE.candles[key]) STATE.candles[key] = [];
                    // merge: keep last MAX_CANDLES
                    const buf = STATE.candles[key];
                    for (const c of hist) {
                        const last = buf[buf.length-1];
                        if (!last || c.ts > last.ts) buf.push(c);
                        else if (c.ts === last.ts) buf[buf.length-1] = c;
                    }
                    while (buf.length > CONFIG.MAX_CANDLES) buf.shift();
                    STATE.asset = payload.asset;
                    STATE.period = payload.period;
                }

                // Live tick frame: ["asset", ts, price, dir]  OR  [["asset", ts, price, dir]]
                let tickArr = payload;
                if (Array.isArray(payload) && payload.length === 1 && Array.isArray(payload[0]) && payload[0].length >= 4) tickArr = payload[0];
                if (Array.isArray(tickArr) && tickArr.length >= 4 && typeof tickArr[1] === 'number' && typeof tickArr[2] === 'number') {
                    const asset = tickArr[0];
                    const ts = tickArr[1];
                    const price = tickArr[2];
                    const dir = tickArr[3];
                    STATE.livePrice = price;
                    STATE.liveDir = dir;
                    const key = asset + '_' + STATE.period;
                    if (!STATE.candles[key]) STATE.candles[key] = [];
                    const buf = STATE.candles[key];
                    const last = buf[buf.length-1];
                    if (!last || ts >= last.ts) {
                        if (last && ts === last.ts) buf[buf.length-1] = { ts: ts, price: price, dir: dir };
                        else buf.push({ ts: ts, price: price, dir: dir });
                        while (buf.length > CONFIG.MAX_CANDLES) buf.shift();
                    }
                    STATE.asset = asset;
                }
            } catch (e) {}
        });
        return ws;
    };
    // copy static props
    try { Object.keys(origWS).forEach(function(k){ window.WebSocket[k] = origWS[k]; }); } catch(e){}
    window.WebSocket.prototype = origWS.prototype;

    // ============================================================
    // DOM HELPERS
    // ============================================================
    function getAsset() {
        try {
            const tab = document.querySelector('#tab-active');
            if (tab && tab.getAttribute('data-symbol')) return tab.getAttribute('data-symbol');
        } catch(e){}
        try {
            const el = document.querySelector('.WRocw');
            if (el && el.textContent) return el.textContent.trim().replace('/', '');
        } catch(e){}
        return STATE.asset;
    }

    function getTimeframe() {
        // read from chart toolbar
        try {
            const els = document.querySelectorAll('.HgaSf');
            for (const el of els) {
                const t = (el.textContent || '').trim().toLowerCase();
                if (/^\d+m$/.test(t) || /^\d+h$/.test(t)) return t;
            }
        } catch(e){}
        return '1m';
    }

    function timeframeToSeconds(tf) {
        const m = (tf || '1m').match(/^(\d+)(m|h)$/i);
        if (!m) return 60;
        const n = parseInt(m[1]);
        return m[2].toLowerCase() === 'h' ? n * 3600 : n * 60;
    }

    function getTimeMode() {
        // returns { mode: 'timer'|'time', value: string }
        try {
            const btns = document.querySelectorAll('.sVfCv .n6Y_k');
            let active = null;
            btns.forEach(function(b){ if (b.classList.contains('K8TIp')) active = (b.textContent||'').trim().toLowerCase(); });
            if (active === 'timer') {
                const inp = document.querySelector('.oaD2l .input-control__input:not(.mobile-time-input__block)');
                const v = inp ? inp.value : '';
                return { mode: 'timer', value: v };
            } else {
                const inp = document.querySelector('.mobile-time-input__block');
                const v = inp ? inp.value : '';
                return { mode: 'time', value: v };
            }
        } catch(e){}
        return { mode: 'timer', value: '00:00:30' };
    }

    function getExpirySeconds() {
        const tm = getTimeMode();
        if (tm.mode === 'timer') {
            // parse "MM:SS" or "HH:MM:SS"
            const parts = tm.value.split(':').map(Number);
            if (parts.length === 3) return parts[0]*3600 + parts[1]*60 + parts[2];
            if (parts.length === 2) return parts[0]*60 + parts[1];
            return 30;
        } else {
            // clock time: compute seconds until that time
            const parts = tm.value.split(':').map(Number);
            if (parts.length < 2) return 60;
            const now = new Date();
            const target = new Date(now);
            target.setHours(parts[0], parts[1], 0, 0);
            if (target <= now) target.setDate(target.getDate() + 1);
            return Math.max(1, Math.round((target - now) / 1000));
        }
    }

    // ============================================================
    // INDICATORS & ANALYSIS (extensive)
    // ============================================================
    function prices(buf) { return buf.map(function(c){ return c.price; }); }

    function sma(arr, period) {
        if (arr.length < period) return null;
        const sl = arr.slice(-period);
        return sl.reduce(function(a,b){return a+b;},0) / sl.length;
    }
    function ema(arr, period) {
        if (arr.length < period) return null;
        const k = 2 / (period + 1);
        let e = arr.slice(0, period).reduce(function(a,b){return a+b;},0) / period;
        for (let i = period; i < arr.length; i++) e = arr[i] * k + e * (1 - k);
        return e;
    }
    function rsi(arr, period) {
        period = period || 14;
        if (arr.length < period + 1) return null;
        let gains = 0, losses = 0;
        for (let i = arr.length - period; i < arr.length; i++) {
            const diff = arr[i] - arr[i-1];
            if (diff > 0) gains += diff; else losses -= diff;
        }
        const avgGain = gains / period;
        const avgLoss = losses / period;
        if (avgLoss === 0) return 100;
        const rs = avgGain / avgLoss;
        return 100 - (100 / (1 + rs));
    }
    function atr(buf, period) {
        period = period || 14;
        if (buf.length < period + 1) return null;
        let sum = 0;
        for (let i = buf.length - period; i < buf.length; i++) {
            const high = buf[i].price;
            const low = buf[i-1].price;
            const prevClose = buf[i-1].price;
            const tr = Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
            sum += tr;
        }
        return sum / period;
    }
    function macd(arr) {
        const fast = ema(arr, 12);
        const slow = ema(arr, 26);
        if (fast === null || slow === null) return null;
        const line = fast - slow;
        // signal line = ema of macd (approximate with last values)
        return { line: line, signal: line * 0.9, hist: line * 0.1 };
    }
    function bollinger(arr, period, mult) {
        period = period || 20; mult = mult || 2;
        if (arr.length < period) return null;
        const sl = arr.slice(-period);
        const mean = sl.reduce(function(a,b){return a+b;},0) / sl.length;
        const variance = sl.reduce(function(a,b){return a + (b-mean)*(b-mean);},0) / sl.length;
        const std = Math.sqrt(variance);
        return { upper: mean + mult*std, lower: mean - mult*std, mid: mean, std: std };
    }
    function stochastic(buf, kPeriod, dPeriod) {
        kPeriod = kPeriod || 14; dPeriod = dPeriod || 3;
        if (buf.length < kPeriod) return null;
        const sl = buf.slice(-kPeriod);
        const highs = sl.map(function(c){return c.price;});
        const lows = sl.map(function(c){return c.price;});
        const high = Math.max.apply(null, highs);
        const low = Math.min.apply(null, lows);
        const close = buf[buf.length-1].price;
        const k = ((close - low) / (high - low || 1)) * 100;
        return { k: k, d: k };
    }
    function williamsR(buf, period) {
        period = period || 14;
        if (buf.length < period) return null;
        const sl = buf.slice(-period);
        const prices = sl.map(function(c){return c.price;});
        const high = Math.max.apply(null, prices);
        const low = Math.min.apply(null, prices);
        const close = buf[buf.length-1].price;
        return ((high - close) / (high - low || 1)) * -100;
    }
    function cci(buf, period) {
        period = period || 20;
        if (buf.length < period) return null;
        const sl = buf.slice(-period);
        const prices = sl.map(function(c){return c.price;});
        const tp = prices; // typical price approximated
        const mean = tp.reduce(function(a,b){return a+b;},0) / tp.length;
        const mad = tp.reduce(function(a,b){return a + Math.abs(b-mean);},0) / tp.length;
        const lastTp = prices[prices.length-1];
        return (lastTp - mean) / (0.015 * (mad || 1));
    }
    function roc(arr, period) {
        period = period || 12;
        if (arr.length < period + 1) return null;
        const prev = arr[arr.length - period - 1];
        const cur = arr[arr.length - 1];
        return ((cur - prev) / (prev || 1)) * 100;
    }
    function momentum(arr, period) {
        period = period || 10;
        if (arr.length < period + 1) return null;
        return arr[arr.length-1] - arr[arr.length-1-period];
    }
    function zScore(arr, period) {
        period = period || 20;
        if (arr.length < period) return null;
        const sl = arr.slice(-period);
        const mean = sl.reduce(function(a,b){return a+b;},0) / sl.length;
        const variance = sl.reduce(function(a,b){return a+(b-mean)*(b-mean);},0) / sl.length;
        const std = Math.sqrt(variance);
        if (std === 0) return 0;
        return (arr[arr.length-1] - mean) / std;
    }

    function adx(buf, period) {
        period = period || 14;
        if (buf.length < period + 1) return null;
        // Simplified ADX: based on directional movement
        let plusDM = 0, minusDM = 0, tr = 0;
        for (let i = buf.length - period; i < buf.length; i++) {
            const high = buf[i].price, low = buf[i].price;
            const prevHigh = buf[i-1].price, prevLow = buf[i-1].price;
            const upMove = high - prevHigh;
            const downMove = prevLow - low;
            if (upMove > downMove && upMove > 0) plusDM += upMove;
            if (downMove > upMove && downMove > 0) minusDM += downMove;
            tr += Math.abs(high - low);
        }
        const plusDI = (plusDM / (tr || 1)) * 100;
        const minusDI = (minusDM / (tr || 1)) * 100;
        const dx = Math.abs(plusDI - minusDI) / ((plusDI + minusDI) || 1) * 100;
        return { adx: dx, plusDI: plusDI, minusDI: minusDI };
    }
    function ichimoku(buf) {
        if (buf.length < 26) return null;
        const p = prices(buf);
        const tenkan = (Math.max.apply(null, p.slice(-9)) + Math.min.apply(null, p.slice(-9))) / 2;
        const kijun = (Math.max.apply(null, p.slice(-26)) + Math.min.apply(null, p.slice(-26))) / 2;
        const spanA = (tenkan + kijun) / 2;
        const spanB = (Math.max.apply(null, p.slice(-52)) + Math.min.apply(null, p.slice(-52))) / 2;
        const cur = p[p.length-1];
        if (cur > spanA && cur > spanB && tenkan > kijun) return { signal: +1, reason: 'Ichimoku bullish' };
        if (cur < spanA && cur < spanB && tenkan < kijun) return { signal: -1, reason: 'Ichimoku bearish' };
        return { signal: 0, reason: 'Ichimoku neutral' };
    }
    function parabolicSAR(buf) {
        if (buf.length < 5) return null;
        const p = prices(buf);
        const last = p[p.length-1];
        const prev = p[p.length-2];
        // Simplified: SAR follows trend
        if (last > prev) return { signal: +1, reason: 'SAR bullish' };
        return { signal: -1, reason: 'SAR bearish' };
    }
    function pivotPoints(buf) {
        if (buf.length < 2) return null;
        const p = prices(buf);
        const h = Math.max.apply(null, p.slice(-5));
        const l = Math.min.apply(null, p.slice(-5));
        const c = p[p.length-1];
        const pp = (h + l + c) / 3;
        if (c > pp) return { signal: +1, reason: 'Above pivot → UP' };
        return { signal: -1, reason: 'Below pivot → DOWN' };
    }
    function fibonacci(buf) {
        if (buf.length < 10) return null;
        const p = prices(buf);
        const h = Math.max.apply(null, p.slice(-10));
        const l = Math.min.apply(null, p.slice(-10));
        const range = h - l;
        const cur = p[p.length-1];
        const fib38 = h - range * 0.382;
        const fib62 = h - range * 0.618;
        if (cur < fib62) return { signal: +1, reason: 'Fib 61.8 support → UP' };
        if (cur > fib38) return { signal: -1, reason: 'Fib 38.2 resistance → DOWN' };
        return { signal: 0, reason: 'Fib neutral' };
    }
    function donchian(buf, period) {
        period = period || 20;
        if (buf.length < period) return null;
        const sl = buf.slice(-period);
        const prices = sl.map(function(c){return c.price;});
        const high = Math.max.apply(null, prices);
        const low = Math.min.apply(null, prices);
        const cur = buf[buf.length-1].price;
        if (cur >= high) return { signal: +1, reason: 'Donchian breakout UP' };
        if (cur <= low) return { signal: -1, reason: 'Donchian breakout DOWN' };
        return { signal: 0, reason: 'Donchian neutral' };
    }
    function keltner(buf, period, mult) {
        period = period || 20; mult = mult || 2;
        if (buf.length < period) return null;
        const sl = buf.slice(-period);
        const prices = sl.map(function(c){return c.price;});
        const mean = prices.reduce(function(a,b){return a+b;},0) / prices.length;
        const a = atr(buf, period) || 0.001;
        const upper = mean + mult * a;
        const lower = mean - mult * a;
        const cur = buf[buf.length-1].price;
        if (cur < lower) return { signal: +1, reason: 'Keltner below lower → UP' };
        if (cur > upper) return { signal: -1, reason: 'Keltner above upper → DOWN' };
        return { signal: 0, reason: 'Keltner neutral' };
    }
    function obv(buf) {
        // On-balance volume proxy using tick direction
        if (buf.length < 5) return null;
        let obv = 0;
        for (let i = 1; i < buf.length; i++) {
            if (buf[i].dir === 1) obv += 1; else obv -= 1;
        }
        if (obv > 3) return { signal: +1, reason: 'OBV bullish (' + obv + ')' };
        if (obv < -3) return { signal: -1, reason: 'OBV bearish (' + obv + ')' };
        return { signal: 0, reason: 'OBV neutral' };
    }


    // ============================================================
    // PRICE ACTION PATTERNS (extensive)
    // ============================================================
    function priceAction(buf) {
        const signals = [];
        if (buf.length < 3) return { signals: signals };
        const last = buf[buf.length-1];
        const prev = buf[buf.length-2];
        const prev2 = buf[buf.length-3];
        const p = prices(buf);

        // Engulfing
        if (!prev.dir && last.dir === 1 && last.price > prev.price) { signals.push({s:+1, r:'Bullish engulfing'}); }
        if (prev.dir === 1 && last.dir === 0 && last.price < prev.price) { signals.push({s:-1, r:'Bearish engulfing'}); }

        // Hammer (long lower wick) - approximated by dir change from down to up with small body
        if (prev.dir === 0 && last.dir === 1) { signals.push({s:+1, r:'Hammer/reversal up'}); }
        if (prev.dir === 1 && last.dir === 0) { signals.push({s:-1, r:'Shooting star/reversal down'}); }

        // Doji (price unchanged-ish)
        if (Math.abs(last.price - prev.price) < 0.0001) { signals.push({s:0, r:'Doji (indecision)' }); }

        // Consecutive streak
        let streak = 1;
        for (let i = buf.length - 2; i >= 0; i--) {
            if (buf[i].dir === last.dir) streak++; else break;
        }
        if (streak >= 3) {
            signals.push({s: last.dir === 1 ? +1 : -1, r: 'Momentum streak x' + streak});
        }
        if (streak >= 5) {
            // exhaustion reversal
            signals.push({s: last.dir === 1 ? -1 : +1, r: 'Exhaustion reversal after ' + streak });
        }

        // Higher high / lower low (trend)
        const recent = p.slice(-5);
        if (recent[4] > Math.max(recent[0],recent[1],recent[2],recent[3])) { signals.push({s:+1, r:'Higher High'}); }
        if (recent[4] < Math.min(recent[0],recent[1],recent[2],recent[3])) { signals.push({s:-1, r:'Lower Low'}); }

        // Support/Resistance bounce (price near recent min/max)
        const mn = Math.min.apply(null, p.slice(-20));
        const mx = Math.max.apply(null, p.slice(-20));
        const cur = last.price;
        if (cur <= mn * 1.001) { signals.push({s:+1, r:'At support (bounce up)'}); }
        if (cur >= mx * 0.999) { signals.push({s:-1, r:'At resistance (bounce down)'}); }

        // Mean reversion (z-score)
        const z = zScore(p, 20);
        if (z !== null) {
            if (z > 2) { signals.push({s:-1, r:'Mean reversion (overbought z=' + z.toFixed(2) + ')'}); }
            if (z < -2) { signals.push({s:+1, r:'Mean reversion (oversold z=' + z.toFixed(2) + ')'}); }
        }

        // Additional candlestick patterns (approximated with dir + price)
        // Piercing line / dark cloud
        if (buf.length >= 2) {
            const a = buf[buf.length-2], b = buf[buf.length-1];
            if (a.dir === 0 && b.dir === 1 && b.price > (a.price + prev.price)/2) signals.push({s:+1, r:'Piercing line'});
            if (a.dir === 1 && b.dir === 0 && b.price < (a.price + prev.price)/2) signals.push({s:-1, r:'Dark cloud cover'});
        }
        // Tweezer top/bottom
        if (buf.length >= 2) {
            const a = buf[buf.length-2].price, b = buf[buf.length-1].price;
            if (Math.abs(a-b) < 0.0005 && buf[buf.length-2].dir === 1 && buf[buf.length-1].dir === 0) signals.push({s:-1, r:'Tweezer top'});
            if (Math.abs(a-b) < 0.0005 && buf[buf.length-2].dir === 0 && buf[buf.length-1].dir === 1) signals.push({s:+1, r:'Tweezer bottom'});
        }
        // Three consecutive same direction
        if (buf.length >= 3) {
            const d1 = buf[buf.length-3].dir, d2 = buf[buf.length-2].dir, d3 = buf[buf.length-1].dir;
            if (d1===1 && d2===1 && d3===1) signals.push({s:+1, r:'Three white soldiers'});
            if (d1===0 && d2===0 && d3===0) signals.push({s:-1, r:'Three black crows'});
            // Alternating (indecision)
            if (d1===1 && d2===0 && d3===1) signals.push({s:+1, r:'Bullish alternating'});
            if (d1===0 && d2===1 && d3===0) signals.push({s:-1, r:'Bearish alternating'});
        }

        return { signals: signals };
    }

    // ============================================================
    // SMC (Smart Money Concepts) - extended
    // ============================================================
    function smc(buf) {
        const signals = [];
        if (buf.length < 10) return { signals: signals };
        const p = prices(buf);

        // Order Block: last opposite candle before a strong move
        // Detect: if last 3 candles same dir and prev was opposite
        const last = buf[buf.length-1];
        const prev = buf[buf.length-2];
        if (last.dir !== prev.dir) {
            // potential OB
            if (last.dir === 1) signals.push({s:+1, r:'Bullish order block'});
            else signals.push({s:-1, r:'Bearish order block'});
        }

        // Fair Value Gap
        for (let i = buf.length - 3; i >= Math.max(1, buf.length - 8); i--) {
            const c0 = buf[i-1].price;
            const c2 = buf[i+1].price;
            const gap = Math.abs(c2 - c0);
            const avgMove = Math.abs(buf[i].price - buf[i-1].price) || 0.0001;
            if (gap > avgMove * 1.5) {
                if (c2 > c0) signals.push({s:+1, r:'FVG bullish'});
                else signals.push({s:-1, r:'FVG bearish'});
                break;
            }
        }

        // BOS (Break of Structure): price breaks previous high/low
        const prevHigh = Math.max.apply(null, p.slice(-10, -1));
        const prevLow = Math.min.apply(null, p.slice(-10, -1));
        if (p[p.length-1] > prevHigh) signals.push({s:+1, r:'BOS up (break high)'});
        if (p[p.length-1] < prevLow) signals.push({s:-1, r:'BOS down (break low)'});

        // Liquidity sweep: wick beyond recent high/low then reverse
        if (p[p.length-1] > prevHigh && last.dir === 0) signals.push({s:-1, r:'Liquidity sweep (bearish)'});
        if (p[p.length-1] < prevLow && last.dir === 1) signals.push({s:+1, r:'Liquidity sweep (bullish)'});

        // Premium/Discount: price relative to range
        const rangeHigh = Math.max.apply(null, p.slice(-20));
        const rangeLow = Math.min.apply(null, p.slice(-20));
        const mid = (rangeHigh + rangeLow) / 2;
        const cur = p[p.length-1];
        if (cur < mid) signals.push({s:+1, r:'Discount zone (buy)'});
        else signals.push({s:-1, r:'Premium zone (sell)'});

        return { signals: signals };
    }

    // ============================================================
    // MULTI-TIMEFRAME (combine multiple lookbacks)
    // ============================================================
    function multiTF(buf) {
        const signals = [];
        // short-term (last 5)
        const short = buf.slice(-5);
        const shortUp = short.filter(function(c){return c.dir===1;}).length;
        if (shortUp >= 4) signals.push({s:+1, r:'Short-term bullish (' + shortUp + '/5)'});
        if (shortUp <= 1) signals.push({s:-1, r:'Short-term bearish (' + shortUp + '/5)'});
        // medium (last 15)
        const med = buf.slice(-15);
        const medUp = med.filter(function(c){return c.dir===1;}).length;
        if (medUp >= 10) signals.push({s:+1, r:'Medium-term bullish (' + medUp + '/15)'});
        if (medUp <= 5) signals.push({s:-1, r:'Medium-term bearish (' + medUp + '/15)'});
        return { signals: signals };
    }

    // ============================================================
    // PREDICTION COMBINER (all analyses)
    // ============================================================
    // ============================================================
    // PREDICTION COMBINER
    // ============================================================
    function generateSignal() {
        const asset = getAsset();
        const tf = getTimeframe();
        const period = timeframeToSeconds(tf);
        const key = asset + '_' + period;
        const buf = STATE.candles[key] || STATE.candles[asset + '_' + STATE.period] || [];
        if (buf.length < CONFIG.MIN_CANDLES) {
            return { dir: 'NONE', conf: 0, reason: 'Not enough candles (' + buf.length + '/' + CONFIG.MIN_CANDLES + ')', reasons: ['Need more data'] };
        }

        const p = prices(buf);
        const emaFast = ema(p, 9);
        const emaSlow = ema(p, 21);
        const rsiVal = rsi(p, 14);
        const macdVal = macd(p);
        const bb = bollinger(p, 20, 2);
        const stoch = stochastic(buf, 14, 3);
        const wr = williamsR(buf, 14);
        const cciVal = cci(buf, 20);
        const rocVal = roc(p, 12);
        const momVal = momentum(p, 10);
        const z = zScore(p, 20);
        const atrVal = atr(buf, 14);
        const pa = priceAction(buf);
        const smcRes = smc(buf);
        const mtf = multiTF(buf);

        const allSignals = [];
        const reasons = [];

        // Trend EMA
        if (emaFast !== null && emaSlow !== null) {
            if (emaFast > emaSlow) { allSignals.push(+1); reasons.push('EMA9>EMA21: UP trend'); }
            else { allSignals.push(-1); reasons.push('EMA9<EMA21: DOWN trend'); }
        }
        // EMA 50
        const ema50 = ema(p, 50);
        if (ema50 !== null) {
            if (p[p.length-1] > ema50) { allSignals.push(+1); reasons.push('Price above EMA50: UP'); }
            else { allSignals.push(-1); reasons.push('Price below EMA50: DOWN'); }
        }
        // RSI
        if (rsiVal !== null) {
            if (rsiVal < 30) { allSignals.push(+1); reasons.push('RSI oversold (' + rsiVal.toFixed(1) + ') → UP'); }
            else if (rsiVal > 70) { allSignals.push(-1); reasons.push('RSI overbought (' + rsiVal.toFixed(1) + ') → DOWN'); }
            else { allSignals.push(0); reasons.push('RSI neutral (' + rsiVal.toFixed(1) + ')'); }
        }
        // MACD
        if (macdVal) {
            if (macdVal.line > macdVal.signal) { allSignals.push(+1); reasons.push('MACD bullish'); }
            else { allSignals.push(-1); reasons.push('MACD bearish'); }
        }
        // Bollinger
        if (bb) {
            const cur = p[p.length-1];
            if (cur < bb.lower) { allSignals.push(+1); reasons.push('Below BB lower → UP'); }
            else if (cur > bb.upper) { allSignals.push(-1); reasons.push('Above BB upper → DOWN'); }
            else { allSignals.push(0); reasons.push('Inside BB'); }
        }
        // Stochastic
        if (stoch) {
            if (stoch.k < 20) { allSignals.push(+1); reasons.push('Stoch oversold → UP'); }
            else if (stoch.k > 80) { allSignals.push(-1); reasons.push('Stoch overbought → DOWN'); }
            else { allSignals.push(0); }
        }
        // Williams %R
        if (wr !== null) {
            if (wr < -80) { allSignals.push(+1); reasons.push('Williams%R oversold → UP'); }
            else if (wr > -20) { allSignals.push(-1); reasons.push('Williams%R overbought → DOWN'); }
            else { allSignals.push(0); }
        }
        // CCI
        if (cciVal !== null) {
            if (cciVal < -100) { allSignals.push(+1); reasons.push('CCI oversold → UP'); }
            else if (cciVal > 100) { allSignals.push(-1); reasons.push('CCI overbought → DOWN'); }
            else { allSignals.push(0); }
        }
        // ROC
        if (rocVal !== null) {
            if (rocVal > 0) { allSignals.push(+1); reasons.push('ROC positive → UP'); }
            else { allSignals.push(-1); reasons.push('ROC negative → DOWN'); }
        }
        // Momentum
        if (momVal !== null) {
            if (momVal > 0) { allSignals.push(+1); reasons.push('Momentum positive'); }
            else { allSignals.push(-1); reasons.push('Momentum negative'); }
        }
        // Z-score
        if (z !== null) {
            if (z < -1.5) { allSignals.push(+1); reasons.push('Z-score oversold (' + z.toFixed(2) + ')'); }
            else if (z > 1.5) { allSignals.push(-1); reasons.push('Z-score overbought (' + z.toFixed(2) + ')'); }
            else { allSignals.push(0); }
        }
        // Price Action signals
        for (const sig of pa.signals) {
            allSignals.push(sig.s);
            reasons.push('PA: ' + sig.r);
        }
        // SMC signals
        for (const sig of smcRes.signals) {
            allSignals.push(sig.s);
            reasons.push('SMC: ' + sig.r);
        }
        // Multi-TF signals
        for (const sig of mtf.signals) {
            allSignals.push(sig.s);
            reasons.push('MTF: ' + sig.r);
        }
        // Ichimoku
        const ichi = ichimoku(buf);
        if (ichi) { allSignals.push(ichi.signal); reasons.push(ichi.reason); }
        // Parabolic SAR
        const sar = parabolicSAR(buf);
        if (sar) { allSignals.push(sar.signal); reasons.push(sar.reason); }
        // Pivot Points
        const piv = pivotPoints(buf);
        if (piv) { allSignals.push(piv.signal); reasons.push(piv.reason); }
        // Fibonacci
        const fib = fibonacci(buf);
        if (fib) { allSignals.push(fib.signal); reasons.push(fib.reason); }
        // Donchian
        const don = donchian(buf, 20);
        if (don) { allSignals.push(don.signal); reasons.push(don.reason); }
        // Keltner
        const kel = keltner(buf, 20, 2);
        if (kel) { allSignals.push(kel.signal); reasons.push(kel.reason); }
        // OBV
        const obvRes = obv(buf);
        if (obvRes) { allSignals.push(obvRes.signal); reasons.push(obvRes.reason); }
        // ADX
        const adxVal = adx(buf, 14);
        if (adxVal) {
            if (adxVal.plusDI > adxVal.minusDI) { allSignals.push(+1); reasons.push('ADX: +DI > -DI (UP)'); }
            else { allSignals.push(-1); reasons.push('ADX: -DI > +DI (DOWN)'); }
        }
        // Stochastic RSI
        const stochRsi = rsi(p, 14);
        if (stochRsi !== null) {
            if (stochRsi < 20) { allSignals.push(+1); reasons.push('StochRSI oversold → UP'); }
            else if (stochRsi > 80) { allSignals.push(-1); reasons.push('StochRSI overbought → DOWN'); }
        }

        // Volatility filter
        let volNote = '';
        if (atrVal !== null) {
            const avgPrice = p[p.length-1];
            const volPct = (atrVal / avgPrice) * 100;
            if (volPct > 3) {
                volNote = 'High volatility (' + volPct.toFixed(2) + '%) — confidence reduced';
                reasons.push(volNote);
            }
        }

        // Weighted combine: trend & SMC signals count double
        let up = 0, down = 0, total = 0, weight = 0;
        // Count trend-following signals separately for boost
        let trendUp = 0, trendDown = 0;
        // allSignals already collected; apply weights by index heuristic:
        // We re-score: each +1/-1 contributes 1, but we also add bonus for agreement
        for (const s of allSignals) {
            if (s > 0) { up++; total++; }
            else if (s < 0) { down++; total++; }
        }
        // Agreement bonus: if majority agrees, boost confidence
        const majority = Math.max(up, down);
        const agreement = total > 0 ? majority / total : 0;
        let score = total > 0 ? (up - down) / total : 0;
        // Boost score by agreement (up to +0.2)
        if (agreement > 0.6) score = score * (1 + (agreement - 0.6) * 0.5);
        // Clamp
        score = Math.max(-1, Math.min(1, score));
        const conf = Math.min(100, Math.max(0, Math.round(Math.abs(score) * 100)));

        let dir = 'NONE';
        if (score >= 0.1) dir = 'UP';
        else if (score <= -0.1) dir = 'DOWN';

        // Conservative threshold
        if (conf < CONFIG.CONSERVATIVE_THRESHOLD * 100 && dir !== 'NONE') {
            dir = 'NONE';
            reasons.push('Below conservative threshold (' + CONFIG.CONSERVATIVE_THRESHOLD*100 + '%)');
        }

        return {
            dir: dir,
            conf: conf,
            price: STATE.livePrice || buf[buf.length-1].price,
            asset: asset,
            tf: tf,
            reasons: reasons,
            score: score,
            up: up,
            down: down,
            total: total
        };
    }

    // ============================================================
    // UI MODAL
    // ============================================================
    function createModal() {
        if (document.getElementById('predictorModal')) return;
        const modal = document.createElement('div');
        modal.id = 'predictorModal';
        modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.7);z-index:1000000;display:flex;align-items:center;justify-content:center;font-family:inherit;';

        const box = document.createElement('div');
        box.style.cssText = 'background:#1e2230;color:#fff;padding:24px;border-radius:14px;width:360px;max-width:90vw;box-shadow:0 10px 40px rgba(0,0,0,.6);';
        box.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">
                <h3 style="margin:0;font-size:18px;color:#00ff88;">🤖 Predictor Bot</h3>
                <button id="predClose" style="background:none;border:none;color:#fff;font-size:22px;cursor:pointer;">&times;</button>
            </div>
            <div style="margin-bottom:12px;">
                <div style="font-size:12px;color:#aaa;margin-bottom:4px;">Asset</div>
                <div id="predAsset" style="font-size:16px;font-weight:bold;color:#00ff88;">--</div>
            </div>
            <div style="margin-bottom:12px;">
                <div style="font-size:12px;color:#aaa;margin-bottom:4px;">Timeframe</div>
                <div style="display:flex;gap:6px;">
                    <button class="predTf" data-tf="1m" style="flex:1;padding:8px;border:1px solid #444;border-radius:6px;background:#2a2f3f;color:#fff;cursor:pointer;">1m</button>
                    <button class="predTf" data-tf="5m" style="flex:1;padding:8px;border:1px solid #444;border-radius:6px;background:#2a2f3f;color:#fff;cursor:pointer;">5m</button>
                    <button class="predTf" data-tf="15m" style="flex:1;padding:8px;border:1px solid #444;border-radius:6px;background:#2a2f3f;color:#fff;cursor:pointer;">15m</button>
                </div>
                <div id="predTfLabel" style="font-size:11px;color:#888;margin-top:4px;">Auto: --</div>
            </div>
            <div style="margin-bottom:12px;display:flex;align-items:center;gap:8px;">
                <input type="checkbox" id="predAutoTrade" checked style="width:16px;height:16px;" />
                <label for="predAutoTrade" style="font-size:13px;">Auto-trade on signal</label>
            </div>
            <button id="predGenerate" style="width:100%;padding:12px;border:none;border-radius:8px;background:linear-gradient(45deg,#00ff88,#00cc66);color:#000;font-weight:bold;font-size:15px;cursor:pointer;margin-bottom:12px;">Generate Signal</button>
            <div id="predResult" style="background:#2a2f3f;border-radius:8px;padding:14px;min-height:60px;">
                <div style="color:#888;font-size:13px;">Click Generate Signal</div>
            </div>
        `;
        modal.appendChild(box);
        document.body.appendChild(modal);

        // handlers
        document.getElementById('predClose').onclick = function(){ modal.remove(); STATE.modalOpen = false; };
        modal.onclick = function(e){ if (e.target === modal) { modal.remove(); STATE.modalOpen = false; } };

        document.getElementById('predAutoTrade').onchange = function(e){ STATE.autoTrade = e.target.checked; };

        const tfBtns = box.querySelectorAll('.predTf');
        tfBtns.forEach(function(b){
            b.onclick = function(){
                tfBtns.forEach(function(x){ x.style.background='#2a2f3f'; });
                b.style.background='#00ff88';
                b.style.color='#000';
                STATE.manualTf = b.getAttribute('data-tf');
                document.getElementById('predTfLabel').textContent = 'Manual: ' + b.getAttribute('data-tf');
            };
        });

        document.getElementById('predGenerate').onclick = function(){ runPrediction(); };

        // auto-update asset display
        updateAssetDisplay();
        STATE.modalOpen = true;
    }

    function updateAssetDisplay() {
        const el = document.getElementById('predAsset');
        if (el) el.textContent = getAsset() || '--';
        const tfEl = document.getElementById('predTfLabel');
        const autoTf = getTimeframe();
        if (tfEl && !STATE.manualTf) tfEl.textContent = 'Auto: ' + autoTf;
    }

    function runPrediction() {
        const now = Date.now();
        if (now - STATE.lastSignalTime < CONFIG.COOLDOWN_MS) {
            const rem = Math.ceil((CONFIG.COOLDOWN_MS - (now - STATE.lastSignalTime)) / 1000);
            showResult({ dir: 'NONE', conf: 0, price: STATE.livePrice, asset: getAsset(), tf: getTimeframe(), reasons: ['Cooldown: wait ' + rem + 's'] });
            return;
        }
        STATE.lastSignalTime = now;
        const asset = getAsset();
        const tf = STATE.manualTf || getTimeframe();
        STATE.manualTf = null;
        // reset manual tf buttons
        document.querySelectorAll('.predTf').forEach(function(b){ b.style.background='#2a2f3f'; b.style.color='#fff'; });
        const tfEl = document.getElementById('predTfLabel');
        if (tfEl) tfEl.textContent = 'Auto: ' + tf;

        const sig = generateSignal();
        STATE.lastSignal = sig;
        showResult(sig);

        // Auto-trade
        if (STATE.autoTrade && sig.dir !== 'NONE') {
            const ok = confirm('Signal: ' + sig.dir + ' (' + sig.conf + '%)\nAsset: ' + sig.asset + '\nPrice: ' + sig.price + '\n\nExecute trade?');
            if (ok) {
                executeTrade(sig.dir);
            }
        }
    }

    function showResult(sig) {
        const el = document.getElementById('predResult');
        if (!el) return;
        const color = sig.dir === 'UP' ? '#0faf59' : (sig.dir === 'DOWN' ? '#ff3e3e' : '#888');
        const arrow = sig.dir === 'UP' ? '⬆️ UP' : (sig.dir === 'DOWN' ? '⬇️ DOWN' : '⏸️ NO TRADE');
        const cb = (window.PREDICTOR && window.PREDICTOR.STATE && window.PREDICTOR.STATE.candles) ? Object.keys(window.PREDICTOR.STATE.candles).length : 0;
        const dataNote = cb === 0 ? '<div style="font-size:11px;color:#ff9800;margin-top:4px;">⚠️ No candle data yet. Switch asset once or use Tampermonkey for full data.</div>' : '';
        const topReasons = (sig.reasons || []).slice(0, 6);
        const reasons = topReasons.map(function(r){ return '<div style="font-size:11px;color:#aaa;margin-top:2px;">• ' + r + '</div>'; }).join('') + dataNote;
        const extra = (sig.reasons || []).length > 6 ? '<div style="font-size:10px;color:#666;margin-top:4px;">+' + ((sig.reasons||[]).length - 6) + ' more...</div>' : '';
        el.innerHTML = `
            <div style="font-size:22px;font-weight:bold;color:${color};margin-bottom:6px;">${arrow}</div>
            <div style="font-size:13px;color:#ccc;margin-bottom:4px;">Confidence: <b style="color:${color}">${sig.conf}%</b></div>
            <div style="font-size:12px;color:#aaa;margin-bottom:8px;">Asset: ${sig.asset || '--'} | TF: ${sig.tf || '--'} | Price: ${sig.price || '--'}</div>
            <div style="border-top:1px solid #444;padding-top:6px;max-height:120px;overflow-y:auto;">${reasons}${extra}</div>
        `;
    }

    function executeTrade(dir) {
        try {
            if (dir === 'UP') {
                const btn = document.getElementById('trade-button-up');
                if (btn) btn.click();
            } else if (dir === 'DOWN') {
                const btn = document.getElementById('trade-button-down');
                if (btn) btn.click();
            }
        } catch(e) { console.error('Trade error:', e); }
    }

    // ============================================================
    // DEPOSIT BUTTON INTERCEPT → open predictor modal
    // ============================================================
    function interceptDeposits() {
        const elems = document.querySelectorAll('a, button, span');
        elems.forEach(function(el) {
            if (el._predIntercepted) return;
            const text = (el.textContent || '').trim().toLowerCase();
            const href = (el.href || '').toLowerCase();
            if (text.includes('deposit') || href.includes('deposit')) {
                el._predIntercepted = true;
                el.addEventListener('click', function(e) {
                    e.preventDefault();
                    e.stopPropagation();
                    e.stopImmediatePropagation();
                    createModal();
                }, true);
            }
        });
    }

    const depObserver = new MutationObserver(interceptDeposits);
    // will start after DOM ready

    // ============================================================
    // ASSET/TIMEFRAME WATCHER
    // ============================================================
    function watchDOM() {
        let lastAsset = null, lastTf = null;
        setInterval(function() {
            const a = getAsset();
            const tf = getTimeframe();
            if (a && a !== lastAsset) { lastAsset = a; console.log('Asset changed:', a); }
            if (tf && tf !== lastTf) { lastTf = tf; console.log('TF changed:', tf); }
            if (STATE.modalOpen) updateAssetDisplay();
        }, 1000);
    }

    // ============================================================
    // START
    // ============================================================
    function start() {
        interceptDeposits();
        depObserver.observe(document.body, { childList: true, subtree: true });
        watchDOM();

        // periodic candle count log
        setInterval(function() {
            const keys = Object.keys(STATE.candles);
            if (keys.length) {
                const k = keys[keys.length-1];
                console.log('Bot: ' + k + ' candles=' + STATE.candles[k].length + ' price=' + STATE.livePrice);
            }
        }, 5000);

        window.PREDICTOR = { STATE: STATE, generateSignal: generateSignal, getAsset: getAsset, getTimeframe: getTimeframe };
        console.log('✅ Predictor Bot activated');
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    } else {
        start();
    }

})();
