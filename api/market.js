// api/market.js — Real-Time Index + Smart Weekly/Monthly Option LTP Resolver (Angel One SmartAPI)
const crypto = require('crypto');

let cachedSession = { jwtToken: null, expiresAt: 0 };
let optionTokenCache = {};

function generateTOTP(secret) {
  const cleanSecret = (secret || '').replace(/\s+/g, '').toUpperCase();
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (let i = 0; i < cleanSecret.length; i++) {
    const val = alphabet.indexOf(cleanSecret[i]);
    if (val >= 0) bits += val.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  }
  const key = Buffer.from(bytes);
  const epoch = Math.floor(Date.now() / 1000 / 30);
  const timeBuf = Buffer.alloc(8);
  timeBuf.writeBigInt64BE(BigInt(epoch));
  const hmac = crypto.createHmac('sha1', key).update(timeBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    (((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff)) %
    1000000;
  return code.toString().padStart(6, '0');
}

async function getSmartApiSession() {
  if (cachedSession.jwtToken && Date.now() < cachedSession.expiresAt) {
    return cachedSession.jwtToken;
  }
  const apiKey = process.env.ANGEL_API_KEY;
  const clientCode = process.env.ANGEL_CLIENT_ID;
  const password = process.env.ANGEL_MPIN;
  const totpSecret = process.env.ANGEL_TOTP_SECRET;

  if (!apiKey || !clientCode || !password || !totpSecret) {
    throw new Error('Missing Vercel Environment Variables');
  }

  const totp = generateTOTP(totpSecret);
  const loginRes = await fetch(
    'https://apiconnect.angelone.in/rest/auth/angelbroking/user/v1/loginByPassword',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-UserType': 'USER',
        'X-SourceID': 'WEB',
        'X-ClientLocalIP': '127.0.0.1',
        'X-ClientPublicIP': '127.0.0.1',
        'X-MACAddress': '00:00:00:00:00:00',
        'X-PrivateKey': apiKey
      },
      body: JSON.stringify({ clientcode: clientCode, password, totp })
    }
  );

  const loginData = await loginRes.json();
  if (!loginData.status || !loginData.data || !loginData.data.jwtToken) {
    throw new Error(loginData.message || 'SmartAPI Login Failed');
  }

  cachedSession = {
    jwtToken: loginData.data.jwtToken,
    expiresAt: Date.now() + 6 * 60 * 60 * 1000
  };
  return cachedSession.jwtToken;
}

async function resolveOptionContract(jwtToken, apiKey, indexName, strike, optType) {
  const cacheKey = `${indexName}_${strike}_${optType}`;
  if (optionTokenCache[cacheKey] && Date.now() < optionTokenCache[cacheKey].expiresAt) {
    return optionTokenCache[cacheKey];
  }

  const symbolPrefixMap = {
    'NIFTY 50': 'NIFTY',
    'BANK NIFTY': 'BANKNIFTY',
    'SENSEX': 'SENSEX',
    'FINNIFTY': 'FINNIFTY',
    'MIDCAP NIFTY': 'MIDCPNIFTY'
  };

  const prefix = symbolPrefixMap[indexName] || 'NIFTY';
  const exchange = indexName === 'SENSEX' ? 'BFO' : 'NFO';

  // Try exact strike query first, then broader prefix+strike query
  const queries = [`${prefix} ${strike} ${optType}`, `${prefix}${strike}${optType}`];
  let chosen = null;

  for (const q of queries) {
    const searchRes = await fetch(
      'https://apiconnect.angelone.in/rest/secure/angelbroking/order/v1/searchScrip',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${jwtToken}`,
          'X-UserType': 'USER',
          'X-SourceID': 'WEB',
          'X-ClientLocalIP': '127.0.0.1',
          'X-ClientPublicIP': '127.0.0.1',
          'X-MACAddress': '00:00:00:00:00:00',
          'X-PrivateKey': apiKey
        },
        body: JSON.stringify({ exchange, searchscrip: q })
      }
    );

    const searchData = await searchRes.json();
    const list = Array.isArray(searchData.data) ? searchData.data : [];
    const exactMatches = list.filter((item) => {
      const sym = (item.tradingsymbol || '').toUpperCase();
      return sym.startsWith(prefix) && sym.endsWith(`${strike}${optType}`);
    });

    if (exactMatches.length > 0) {
      exactMatches.sort((a, b) => (a.tradingsymbol || '').localeCompare(b.tradingsymbol || ''));
      chosen = exactMatches[0];
      break;
    }

    const partialMatches = list.filter((item) => {
      const sym = (item.tradingsymbol || '').toUpperCase();
      return sym.startsWith(prefix) && sym.endsWith(optType);
    });
    if (partialMatches.length > 0) {
      chosen = partialMatches[0];
      break;
    }
  }

  if (!chosen) return null;

  const resolved = {
    exchange,
    symboltoken: chosen.symboltoken,
    tradingsymbol: chosen.tradingsymbol,
    expiresAt: Date.now() + 30 * 60 * 1000
  };
  optionTokenCache[cacheKey] = resolved;
  return resolved;
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();

  try {
    const jwtToken = await getSmartApiSession();
    const apiKey = process.env.ANGEL_API_KEY;
    const { index, strike, type, recIndex, recStrike, recType } = req.query || {};

    let activeOptionContract = null;
    if (index && strike && type) {
      activeOptionContract = await resolveOptionContract(
        jwtToken,
        apiKey,
        String(index).toUpperCase(),
        String(strike).trim(),
        String(type).toUpperCase()
      );
    }

    let recOptionContract = null;
    if (recIndex && recStrike && recType) {
      recOptionContract = await resolveOptionContract(
        jwtToken,
        apiKey,
        String(recIndex).toUpperCase(),
        String(recStrike).trim(),
        String(recType).toUpperCase()
      );
    }

    const exchangeTokens = {
      NSE: ['99926000', '99926009', '99926037', '99926074'],
      BSE: ['99919000']
    };

    const addToken = (contract) => {
      if (!contract) return;
      if (!exchangeTokens[contract.exchange]) exchangeTokens[contract.exchange] = [];
      if (!exchangeTokens[contract.exchange].includes(contract.symboltoken)) {
        exchangeTokens[contract.exchange].push(contract.symboltoken);
      }
    };

    addToken(activeOptionContract);
    addToken(recOptionContract);

    const quoteRes = await fetch(
      'https://apiconnect.angelone.in/rest/secure/angelbroking/market/v1/quote/',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${jwtToken}`,
          'X-UserType': 'USER',
          'X-SourceID': 'WEB',
          'X-ClientLocalIP': '127.0.0.1',
          'X-ClientPublicIP': '127.0.0.1',
          'X-MACAddress': '00:00:00:00:00:00',
          'X-PrivateKey': apiKey
        },
        body: JSON.stringify({ mode: 'FULL', exchangeTokens })
      }
    );

    const quoteData = await quoteRes.json();
    if (!quoteData.status || !quoteData.data || !quoteData.data.fetched) {
      throw new Error(quoteData.message || 'Quote Fetch Failed');
    }

    const tokenMap = {
      '99926000': 'NIFTY 50',
      '99926009': 'BANK NIFTY',
      '99926037': 'FINNIFTY',
      '99926074': 'MIDCAP NIFTY',
      '99919000': 'SENSEX'
    };

    const indices = {};
    let optionQuote = null;
    let recOptionQuote = null;

    for (const item of quoteData.data.fetched) {
      const idxName = tokenMap[item.symbolToken];
      if (idxName) {
        const ltp = Number(item.ltp || 0);
        const close = Number(item.close || ltp);
        const open = Number(item.open || close);
        const high = Number(item.high || ltp);
        const low = Number(item.low || ltp);
        const changePct = close > 0 ? Number((((ltp - close) / close) * 100).toFixed(2)) : 0;
        const range = Math.max(high - low, 1);
        const rangePos = Number((((ltp - low) / range) * 100).toFixed(0));
        indices[idxName] = { ltp, close, open, high, low, changePct, rangePos };
      }

      if (activeOptionContract && item.symbolToken === activeOptionContract.symboltoken) {
        const ltp = Number(item.ltp || item.close || 0);
        optionQuote = {
          tradingsymbol: activeOptionContract.tradingsymbol,
          exchange: activeOptionContract.exchange,
          ltp,
          avgPrice: Number(item.avgPrice || ltp),
          oi: Number(item.opnInterest || 0),
          buyQty: Number(item.totBuyQuan || 0),
          sellQty: Number(item.totSellQuan || 0),
          close: Number(item.close || ltp)
        };
      }

      if (recOptionContract && item.symbolToken === recOptionContract.symboltoken) {
        const ltp = Number(item.ltp || item.close || 0);
        recOptionQuote = {
          tradingsymbol: recOptionContract.tradingsymbol,
          exchange: recOptionContract.exchange,
          ltp,
          close: Number(item.close || ltp)
        };
      }
    }

    return res.status(200).json({
      connected: true,
      timestamp: Date.now(),
      indices,
      option: optionQuote,
      recOption: recOptionQuote
    });
  } catch (err) {
    cachedSession = { jwtToken: null, expiresAt: 0 };
    return res.status(200).json({ connected: false, error: err.message });
  }
};
