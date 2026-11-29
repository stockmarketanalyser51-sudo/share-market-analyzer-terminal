// api/clients.js — Cloud Client Registry, Trial/Partial/30-Day Rules & Instant Suspend Sync
let cloudClients = {};

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();

  if (req.method === 'GET') {
    const { phone } = req.query || {};
    if (phone) {
      return res.status(200).json({ client: cloudClients[String(phone).trim()] || null });
    }
    return res.status(200).json({ clients: Object.values(cloudClients) });
  }

  if (req.method === 'POST') {
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
      if (body.passcode !== 'admin2026') {
        return res.status(401).json({ error: 'Unauthorized' });
      }

      if (body.action === 'upsert' && body.client && body.client.phone) {
        cloudClients[String(body.client.phone).trim()] = body.client;
      } else if (body.action === 'syncAll' && Array.isArray(body.clients)) {
        cloudClients = {};
        body.clients.forEach((c) => {
          if (c && c.phone) cloudClients[String(c.phone).trim()] = c;
        });
      } else if (body.action === 'delete' && body.phone) {
        delete cloudClients[String(body.phone).trim()];
      }

      return res.status(200).json({ ok: true, clients: Object.values(cloudClients) });
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
  }

  return res.status(405).json({ error: 'Method not allowed' });
};
