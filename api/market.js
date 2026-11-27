// api/market.js — Angel One SmartAPI Live Market Bridge (Zero External Dependencies)
const crypto = require('crypto');

let cachedSession = {
  jwtToken: null,
  expiresAt: 0
};

// Base32 TOTP Generator (6-digit code every 30s)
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
  const code = ((hmac.readUInt32BE(offset) & 0x7fffffff) % 1000000).toString().padStart(6, '0');
  return code;
}

async function getAngelJwtToken(apiKey, clientId, mpin, totpSecret) {
  if (cachedSession.jwtToken && Date.now() < cachedSession.expiresAt) {
    return cachedSession.jwtToken;
  }

  const totp = generateTOTP(totpSecret);
  const loginRes = await fetch('https://apiconnect.angelone.in/rest/auth/angelbroking/user/v1/loginByPassword', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'X-UserType': 'USER',
      'X-SourceID': 'WEB',
      'X-ClientLocalIP': '127.0.0.1',
      'X-ClientPublicIP': '127.0.0.1',
      'X-MACAddress': '00:00:00:00:00:00',
      'X-PrivateKey': apiKey
    },
    body: JSON.stringify({
      clientcode: clientId,
      password: mpin,
      totp: totp
    })
  });

  const loginData = await loginRes.json();
  if (!loginData.status || !loginData.data?.jwtToken) {
    throw new Error(loginData.message || 'Angel One Login Failed');
  }

  cachedSession.jwtToken = loginData.data.jwtToken;
  cachedSession.expiresAt = Date.now() + (6 * 60 * 60 * 1000); // Cache 6 hours
  return cachedSession.jwtToken;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');

  const apiKey = process.env.ANGEL_API_KEY;
  const clientId = process.env.ANGEL_CLIENT_ID;
  const mpin = process.env.ANGEL_MPIN;
  const totpSecret = process.env.ANGEL_TOTP_SECRET;

  if (!apiKey || !clientId || !mpin || !totpSecret) {
    return res.status(200).json({
      connected: false,
      error: 'Missing Vercel Environment Variables'
    });
  }

  try {
    const jwt = await getAngelJwtToken(apiKey, clientId, mpin, totpSecret);

    // Fetch Live Index Spot Quotes via SmartAPI Market Data Quote API
    const quoteRes = await fetch('https://apiconnect.angelone.in/rest/secure/angelbroking/market/v1/quote/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'Authorization': `Bearer ${jwt}`,
        'X-UserType': 'USER',
        'X-SourceID': 'WEB',
        'X-ClientLocalIP': '127.0.0.1',
        'X-ClientPublicIP': '127.0.0.1',
        'X-MACAddress': '00:00:00:00:00:00',
        'X-PrivateKey': apiKey
      },
      body: JSON.stringify({
        mode: 'FULL',
        exchangeTokens: {
          NSE: ['99926000', '99926009', '99926037', '99926074'],
          BSE: ['99919000']
        }
      })
    });

    const quoteData = await quoteRes.json();
    if (!quoteData.status && quoteData.errorcode === 'AG8001') {
      cachedSession.jwtToken = null;
      return res.status(200).json({ connected: false, error: 'Session refreshed, retrying...' });
    }

    const fetched = quoteData?.data?.fetched || [];
    const tokenMap = {
      '99926000': 'NIFTY 50',
      '99926009': 'BANK NIFTY',
      '99926037': 'FINNIFTY',
      '99926074': 'MIDCAP NIFTY',
      '99919000': 'SENSEX'
    };

    const indices = {};
    fetched.forEach(item => {
      const name = tokenMap[String(item.symbolToken)];
      if (name) {
        const ltp = Number(item.ltp) || 0;
        const close = Number(item.close) || ltp;
        const changePct = close > 0 ? Number((((ltp - close) / close) * 100).toFixed(2)) : 0;
        indices[name] = { spot: ltp, changePct };
      }
    });

    return res.status(200).json({
      connected: true,
      timestamp: new Date().toISOString(),
      indices
    });
  } catch (err) {
    cachedSession.jwtToken = null;
    return res.status(200).json({
      connected: false,
      error: err.message || 'SmartAPI Connection Error'
    });
  }
};
