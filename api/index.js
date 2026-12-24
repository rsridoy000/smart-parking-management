const http = require('http');
const fs = require('fs');
const path = require('path');
const PORT = 3001;
let ready = null;
async function ensureSchema() {
  if (!process.env.DATABASE_URL) return;
    const { Pool } = require('pg');
      const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 1, connectionTimeoutMillis: 20000, keepAlive: true });
          const client = await pool.connect();
  try {
    // Normal cold start: marker present means schema already healed, so run
    // no DDL at all (plain SELECT, no write). Parallel cold starts then
    // cannot race DDL ('tuple concurrently updated').
    const markerSql = "SELECT to_regclass('public.schema_heal_v1') AS ok";
    const marker = await client.query(markerSql);
    if (marker.rows[0] && marker.rows[0].ok) { client.release(); return; }
    const sql = fs.readFileSync(path.join(process.cwd(), 'apps', 'backend', 'database', 'schema.sql'), 'utf8');
                await client.query('BEGIN');
    try {
      await client.query('SELECT pg_advisory_xact_lock(727272)');
      const again = await client.query(markerSql);
      if (!again.rows[0] || !again.rows[0].ok) {
        await client.query(sql);
        await client.query('CREATE TABLE IF NOT EXISTS schema_heal_v1 (id int)');
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      const msg = String((err && err.message) || err);
      const race = /tuple concurrently updated|already exists|duplicate/i.test(msg);
      const check = race ? await client.query(markerSql) : null;
      client.release();
      if (!race || !check.rows[0] || !check.rows[0].ok) throw err;
      return;
    }
    client.release();
                  } finally {
                      await pool.end().catch(() => {});
                        }
                        }
                        function waitForServer() {
                          return new Promise((resolve, reject) => {
                              const started = Date.now();
                                  const retry = () => {
                                        if (Date.now() - started > 55000) reject(new Error('Backend did not start in time'));
                                              else setTimeout(attempt, 250);
                                                  };
                                                      const attempt = () => {
                                                            const req = http.get({ host: '127.0.0.1', port: PORT, path: '/api/health', timeout: 3000 }, (res) => { res.resume(); resolve(); });
                                                                  req.on('error', retry);
                                                                        req.on('timeout', () => { req.destroy(); retry(); });
                                                                            };
                                                                                attempt();
                                                                                  });
                                                                                  }
                                                                                  async function start() {
                                                                                    const schemaReady = ensureSchema(); // parallel with Nest bootstrap below
                                                                                      process.env.PORT = String(PORT);
                                                                                        require('../apps/backend/dist/main.js');
                                                                                          schemaReady.catch(() => undefined); await waitForServer();
                                                                                          }
                                                                                          function targetPath(req) {
                                                                                            try {
                                                                                                const u = new URL(req.url, 'http://localhost');
                                                                                                    const p = u.searchParams.get('__path');
                                                                                                        if (p !== null) {
                                                                                                              u.searchParams.delete('__path');
                                                                                                                    const qs = u.searchParams.toString();
                                                                                                                          return '/api/' + p + (qs ? '?' + qs : '');
                                                                                                                              }
                                                                                                                                } catch (e) {}
                                                                                                                                  return req.url;
                                                                                                                                  }
                                                                                                                                  module.exports = async (req, res) => {
                                                                                                                                    try {
                                                                                                                                        if (!ready) ready = start();
                                                                                                                                            await ready;
                                                                                                                                              } catch (e) {
                                                                                                                                                  ready = null;
                                                                                                                                                      res.statusCode = 500;
                                                                                                                                                          res.setHeader('content-type', 'application/json');
                                                                                                                                                              res.end(JSON.stringify({ statusCode: 500, message: 'Backend failed to start: ' + (e && e.message ? e.message : String(e)) }));
                                                                                                                                                                  return;
                                                                                                                                                                    }
                                                                                                                                                                      const proxyReq = http.request({ host: '127.0.0.1', port: PORT, path: targetPath(req), method: req.method, headers: { ...req.headers, host: '127.0.0.1:' + PORT } }, (proxyRes) => {
                                                                                                                                                                          res.writeHead(proxyRes.statusCode, proxyRes.headers);
                                                                                                                                                                              proxyRes.pipe(res);
                                                                                                                                                                                });
                                                                                                                                                                                  proxyReq.on('error', (e) => {
                                                                                                                                                                                      if (!res.headersSent) { res.statusCode = 502; res.setHeader('content-type', 'application/json'); }
                                                                                                                                                                                          res.end(JSON.stringify({ statusCode: 502, message: 'Backend proxy error: ' + e.message }));
                                                                                                                                                                                            });
                                                                                                                                                                                              req.pipe(proxyReq);
                                                                                                                                                                                              };
                                                                                                                                                                                              