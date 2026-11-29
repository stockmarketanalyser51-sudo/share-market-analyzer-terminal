// api/signal.js — Cloud Sync for Live Trade Signals, Radar & History across all Client Devices
let cloudState = {
  activeSignal: null,
  history: [],
  radarCues: { global: 'BULLISH', fii: 'NET_BUY', event: 'CLEAR' },
  updatedAt: Date.now()
};

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();

  if (req.method === 'GET') {
    return res.status(200).json(cloudState);
  }

  if (req.method === 'POST') {
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
      if (body.passcode !== 'sam@4879') {
        return res.status(401).json({ error: 'Unauthorized' });
      }
      if ('activeSignal' in body) cloudState.activeSignal = body.activeSignal;
      if (Array.isArray(body.history)) cloudState.history = body.history;
      if (body.radarCues) cloudState.radarCues = body.radarCues;
      cloudState.updatedAt = Date.now();
      return res.status(200).json({ ok: true, cloudState });
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
  }

  return res.status(405).json({ error: 'Method not allowed' });
};
