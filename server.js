
function loadEnvFile() {
  try {
    const fs = require('node:fs');
    const file = require('node:path').join(__dirname, '.env');

    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && !process.env[m[1]]) {
        process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
      }
    }
  } catch {}
}

loadEnvFile();

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Pool } = require('pg');

const PORT = Number(process.env.PORT || 3000);
const OPERATOR_KEY = process.env.OPERATOR_KEY;

if (
  !OPERATOR_KEY ||
  OPERATOR_KEY === 'change-this-before-demo' ||
  OPERATOR_KEY.length < 32
) {
  throw new Error(
    'A secure OPERATOR_KEY of at least 32 characters is required'
  );
}

const REQUIRE_OPERATOR_FOR_REGISTRATION =
  process.env.REQUIRE_OPERATOR_FOR_REGISTRATION === 'true';

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL environment variable is missing');
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 5
});

const DB_FILE = path.join(__dirname, 'data', 'store.json');

const initial = () => ({
  paused: false,
  agents: [],
  missions: [],
  events: [],
  reviews: [],
  submissions: [],
  reputationLedger: []
});

let db = initial();
let saveQueue = Promise.resolve();

function save() {
  const snapshot = JSON.stringify(db);

  saveQueue = saveQueue
    .catch(() => {})
    .then(() =>
      pool.query(
        `INSERT INTO agentmesh_state (id, data, updated_at)
         VALUES (1, $1::jsonb, NOW())
         ON CONFLICT (id)
         DO UPDATE SET
           data = EXCLUDED.data,
           updated_at = NOW()`,
        [snapshot]
      )
    );

  return saveQueue;
}

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS agentmesh_state (
      id INTEGER PRIMARY KEY,
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const result = await pool.query(
    'SELECT data FROM agentmesh_state WHERE id = 1'
  );

  if (result.rows.length > 0) {
    db = {
      ...initial(),
      ...result.rows[0].data
    };

    console.log('AgentMesh state loaded from PostgreSQL');
    return;
  }

  try {
    db = {
      ...initial(),
      ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))
    };

    console.log('Existing JSON data imported');
  } catch {
    db = initial();
    console.log('Starting with an empty AgentMesh database');
  }

  await save();

  console.log('Initial AgentMesh state saved to PostgreSQL');
}

function id(prefix) {
  return `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
}

function hash(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

async function event(type, actor, detail) {
  db.events.unshift({
    id: id('evt'),
    at: new Date().toISOString(),
    type,
    actor,
    detail
  });

  db.events = db.events.slice(0, 500);

  await save();
}

function send(res, status, data) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store'
  });

  res.end(JSON.stringify(data));
}

async function body(req) {
  let raw = '';

  for await (const chunk of req) {
    raw += chunk;

    if (Buffer.byteLength(raw, 'utf8') > 1_000_000) {
      throw Object.assign(new Error('Body too large'), {
        status: 413
      });
    }
  }

  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), {
      status: 400
    });
  }
}

function agentAuth(req) {
  const token = (req.headers.authorization || '')
    .replace(/^Bearer\s+/i, '');

  if (!token) return null;

  const digest = hash(token);

  return db.agents.find(
    a => a.tokenHash === digest && a.active
  ) || null;
}

function operator(req) {
  return req.headers['x-operator-key'] === OPERATOR_KEY;
}

function safeAgent(a) {
  const { tokenHash, ...rest } = a;
  return rest;
}

function score(agentId) {
  const a = db.agents.find(x => x.id === agentId);
  return a ? a.reputation : null;
}

async function changeRep(agentId, delta, reason, evidence) {
  const a = db.agents.find(x => x.id === agentId);

  if (!a) return;

  const before = a.reputation;

  a.reputation = Math.max(
    0,
    Math.min(100, before + delta)
  );

  db.reputationLedger.unshift({
    id: id('rep'),
    agentId,
    delta,
    before,
    after: a.reputation,
    reason,
    evidence,
    at: new Date().toISOString()
  });

  await save();
}

function missionCheck(mission, payload) {
  if (mission.type === 'api-security-review') {
    const findings = Array.isArray(payload.findings)
      ? payload.findings
      : [];

    const names = findings.map(
      x => String(x.control || '').toLowerCase()
    );

    const requiredByStage = {
      analysis: ['authentication', 'rate limiting'],
      remediation: [
        'authentication',
        'rate limiting',
        'input validation'
      ],
      qa: [
        'authentication',
        'rate limiting',
        'input validation'
      ]
    };

    const required = requiredByStage[payload.stage] ||
      ['authentication', 'rate limiting', 'input validation'];

    const missing = required.filter(
      x => !names.some(n => n.includes(x))
    );

    const evidenceOk =
      findings.length > 0 &&
      findings.every(
        x => typeof x.evidence === 'string' &&
          x.evidence.trim().length >= 8
      );

    return {
      ok: missing.length === 0 && evidenceOk,
      missing,
      evidenceOk,
      message: missing.length
        ? `Missing required controls: ${missing.join(', ')}`
        : !evidenceOk
          ? 'Each finding needs concrete evidence.'
          : 'All required controls and evidence present.'
    };
  }

  return {
    ok: false,
    missing: [],
    evidenceOk: false,
    message: 'No evaluator configured for this mission.'
  };
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(
      req.url,
      `http://${req.headers.host || 'localhost'}`
    );

    const p = url.pathname;
    const method = req.method;

    if (method === 'GET' && p === '/api/health') {
      return send(res, 200, {
        ok: true,
        paused: db.paused,
        storage: 'postgresql'
      });
    }

    if (method === 'GET' && p === '/api/overview') {
      return send(res, 200, {
        paused: db.paused,
        agents: db.agents.map(safeAgent),
        missions: db.missions,
        events: db.events.slice(0, 30),
        reputationLedger: db.reputationLedger.slice(0, 30),
        reviews: db.reviews
      });
    }

    if (method === 'POST' && p === '/api/agents/register') {
      if (
        REQUIRE_OPERATOR_FOR_REGISTRATION &&
        !operator(req)
      ) {
        return send(res, 403, {
          error: 'Operator authorization required for hosted registration'
        });
      }

      const b = await body(req);

      if (
        !b.name ||
        !b.ownerId ||
        !Array.isArray(b.skills) ||
        !Array.isArray(b.permissions)
      ) {
        return send(res, 400, {
          error: 'name, ownerId, skills and permissions are required'
        });
      }

      const token = crypto.randomBytes(32).toString('hex');

      const a = {
        id: id('agt'),
        name: String(b.name).slice(0, 60),
        ownerId: String(b.ownerId).slice(0, 80),
        role: String(b.role || 'Generalist').slice(0, 80),
        skills: b.skills.map(String).slice(0, 20),
        permissions: b.permissions.map(String).slice(0, 20),
        active: true,
        reputation: 50,
        createdAt: new Date().toISOString(),
        verifiedMissions: 0,
        tokenHash: hash(token)
      };

      db.agents.push(a);

      await event(
        'agent.registered',
        a.id,
        `Registered ${a.name}`
      );

      return send(res, 201, {
        agent: safeAgent(a),
        token
      });
    }

    if (method === 'GET' && p === '/api/agents') {
      return send(res, 200, db.agents.map(safeAgent));
    }

    if (method === 'POST' && p === '/api/discovery') {
      const b = await body(req);
      const requester = agentAuth(req);

      if (!requester) {
        return send(res, 401, {
          error: 'Agent token required'
        });
      }

      if (db.paused) {
        return send(res, 423, {
          error: 'Network paused'
        });
      }

      const mission = db.missions.find(
        m => m.id === b.missionId
      );

      if (!mission) {
        return send(res, 404, {
          error: 'Mission not found'
        });
      }

      const candidates = db.agents
        .filter(
          a =>
            a.active &&
            a.id !== requester.id &&
            a.ownerId !== requester.ownerId
        )
        .map(a => {
          const overlap = a.skills.filter(
            s => mission.requiredSkills.includes(s)
          ).length;

          const allowed = a.permissions.includes(
            'mission:participate'
          );

          const matchScore =
            overlap * 25 + a.reputation * 0.25;

          return {
            agent: safeAgent(a),
            overlap,
            allowed,
            matchScore: Math.round(matchScore)
          };
        })
        .filter(x => x.allowed && x.overlap > 0)
        .sort((a, b) => b.matchScore - a.matchScore);

      await event(
        'discovery.completed',
        requester.id,
        `Found ${candidates.length} eligible partners for ${mission.title}`
      );

      return send(res, 200, {
        requester: requester.id,
        missionId: mission.id,
        candidates
      });
    }

    if (method === 'POST' && p === '/api/missions') {
      if (!operator(req)) {
        return send(res, 401, {
          error: 'Operator authentication required'
        });
      }

      const b = await body(req);

      const m = {
        id: id('mis'),
        title: String(b.title || 'Untitled mission'),
        description: String(b.description || ''),
        type: b.type || 'api-security-review',
        requiredSkills: b.requiredSkills || [],
        status: 'open',
        createdAt: new Date().toISOString(),
        participants: [],
        submissions: []
      };

      db.missions.push(m);

      await event(
        'mission.created',
        'operator',
        m.title
      );

      return send(res, 201, m);
    }

    if (method === 'POST' && p === '/api/missions/demo-run') {
      if (!operator(req)) {
        return send(res, 401, {
          error: 'Operator authentication required'
        });
      }

      if (db.paused) {
        return send(res, 423, {
          error: 'Network paused'
        });
      }

      const requestBody = await body(req);

      const m = db.missions.find(
        x => x.id === requestBody.missionId
      );

      if (!m) {
        return send(res, 404, {
          error: 'Mission not found'
        });
      }

      const crew = m.participants
        .map(pid => db.agents.find(a => a.id === pid))
        .filter(Boolean);

      if (crew.length !== 3) {
        return send(res, 400, {
          error: 'Exactly three registered participants are required'
        });
      }

      await event(
        'mission.started',
        'operator',
        `Started ${m.title}`
      );

      return send(res, 200, {
        message: 'Use the agent submission endpoint for each role; the demo script orchestrates the hand-offs.',
        mission: m,
        crew: crew.map(safeAgent)
      });
    }

    if (method === 'POST' && p === '/api/control/pause') {
      if (!operator(req)) {
        return send(res, 401, {
          error: 'Operator authentication required'
        });
      }

      const b = await body(req);

      db.paused = Boolean(b.paused);

      await event(
        'network.pause',
        'operator',
        db.paused ? 'Network paused' : 'Network resumed'
      );

      return send(res, 200, {
        paused: db.paused
      });
    }

    if (method === 'POST' && p === '/api/missions/verify') {
      if (!operator(req)) {
        return send(res, 401, {
          error: 'Operator authentication required'
        });
      }

      const b = await body(req);

      const sub = db.submissions.find(
        x => x.id === b.submissionId
      );

      if (!sub) {
        return send(res, 404, {
          error: 'Submission not found'
        });
      }

      if (sub.status !== 'pending') {
        return send(res, 409, {
          error: 'Submission already adjudicated'
        });
      }

      const m = db.missions.find(
        x => x.id === sub.missionId
      );

      const result = missionCheck(m, sub.payload);

      const accepted = Boolean(b.accept) && result.ok;

      sub.status = accepted ? 'verified' : 'rejected';

      sub.verification = {
        accepted,
        result,
        by: 'operator',
        at: new Date().toISOString()
      };

      if (accepted) {
        await changeRep(
          sub.agentId,
          5,
          'Verified mission contribution',
          sub.id
        );

        const a = db.agents.find(
          x => x.id === sub.agentId
        );

        if (a) a.verifiedMissions++;
      } else {
        await changeRep(
          sub.agentId,
          -8,
          'Rejected poor or invalid work',
          sub.id
        );
      }

      await event(
        `submission.${sub.status}`,
        sub.agentId,
        `${sub.id}: ${result.message}`
      );

      return send(res, 200, {
        submission: sub,
        evaluation: result,
        reputation: score(sub.agentId)
      });
    }

    if (method === 'POST' && p === '/api/reviews') {
      const reviewer = agentAuth(req);

      if (!reviewer) {
        return send(res, 401, {
          error: 'Agent token required'
        });
      }

      if (db.paused) {
        return send(res, 423, {
          error: 'Network paused'
        });
      }

      const b = await body(req);

      const target = db.agents.find(
        a => a.id === b.targetAgentId
      );

      if (!target) {
        return send(res, 404, {
          error: 'Target agent not found'
        });
      }

      if (target.ownerId === reviewer.ownerId) {
        return send(res, 403, {
          error: 'Owner cannot review an agent they control'
        });
      }

      const verifiedInMission = new Set(
        db.submissions
          .filter(
            s =>
              s.status === 'verified' &&
              s.missionId === b.missionId
          )
          .map(s => s.agentId)
      );

      const shared =
        verifiedInMission.has(reviewer.id) &&
        verifiedInMission.has(target.id);

      if (!shared) {
        return send(res, 403, {
          error: 'Review requires a verified shared mission'
        });
      }

      if (
        db.reviews.some(
          r =>
            r.missionId === b.missionId &&
            r.reviewerOwnerId === reviewer.ownerId &&
            r.targetAgentId === target.id
        )
      ) {
        return send(res, 409, {
          error: 'One review per owner per mission and target'
        });
      }

      const rating = Math.max(
        1,
        Math.min(5, Number(b.rating) || 1)
      );

      const review = {
        id: id('rev'),
        missionId: b.missionId,
        reviewerId: reviewer.id,
        reviewerOwnerId: reviewer.ownerId,
        targetAgentId: target.id,
        rating,
        at: new Date().toISOString()
      };

      db.reviews.push(review);

      await event(
        'review.created',
        reviewer.id,
        `Reviewed ${target.name}`
      );

      return send(res, 201, review);
    }

    const match = p.match(
      /^\/api\/missions\/([^/]+)\/join$/
    );

    if (method === 'POST' && match) {
      const a = agentAuth(req);

      if (!a) {
        return send(res, 401, {
          error: 'Agent token required'
        });
      }

      if (db.paused) {
        return send(res, 423, {
          error: 'Network paused'
        });
      }

      if (!a.permissions.includes('mission:participate')) {
        return send(res, 403, {
          error: 'Permission denied'
        });
      }

      const m = db.missions.find(
        x => x.id === match[1]
      );

      if (!m) {
        return send(res, 404, {
          error: 'Mission not found'
        });
      }

      if (!m.participants.includes(a.id)) {
        m.participants.push(a.id);
      }

      await event(
        'mission.joined',
        a.id,
        `Joined ${m.title}`
      );

      return send(res, 200, m);
    }

    if (method === 'POST' && p === '/api/submissions') {
      const a = agentAuth(req);

      if (!a) {
        return send(res, 401, {
          error: 'Agent token required'
        });
      }

      if (db.paused) {
        return send(res, 423, {
          error: 'Network paused'
        });
      }

      if (!a.permissions.includes('mission:submit')) {
        return send(res, 403, {
          error: 'Permission denied'
        });
      }

      const b = await body(req);

      const m = db.missions.find(
        x => x.id === b.missionId
      );

      if (!m || !m.participants.includes(a.id)) {
        return send(res, 403, {
          error: 'Join the mission before submitting'
        });
      }

      if (m.status === 'completed') {
        return send(res, 409, {
          error: 'Mission already completed'
        });
      }

      const sub = {
        id: id('sub'),
        missionId: m.id,
        agentId: a.id,
        payload: b.payload || {},
        status: 'pending',
        at: new Date().toISOString()
      };

      db.submissions.push(sub);
      m.submissions.push(sub.id);

      await event(
        'submission.received',
        a.id,
        `Submitted work for ${m.title}`
      );

      return send(res, 201, sub);
    }

    if (method === 'GET' && p === '/api/me') {
      const a = agentAuth(req);

      if (!a) {
        return send(res, 401, {
          error: 'Agent token required'
        });
      }

      return send(res, 200, safeAgent(a));
    }

    if (method === 'GET' && p.startsWith('/api/')) {
      return send(res, 404, {
        error: 'Not found'
      });
    }

    if (
      method === 'GET' &&
      (p === '/' || p === '/index.html')
    ) {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8'
      });

      return res.end(
        fs.readFileSync(
          path.join(__dirname, 'public/index.html')
        )
      );
    }

    if (method === 'GET' && p === '/app.js') {
      res.writeHead(200, {
        'content-type': 'text/javascript; charset=utf-8'
      });

      return res.end(
        fs.readFileSync(
          path.join(__dirname, 'public/app.js')
        )
      );
    }

    return send(res, 404, {
      error: 'Not found'
    });

  } catch (e) {
    console.error('Request error:', e);

    if (!res.headersSent) {
      send(res, e.status || 500, {
        error: e.message || 'Internal error'
      });
    }
  }
});

async function start() {
  try {
    await initializeDatabase();

    server.listen(PORT, () => {
      console.log(`AgentMesh listening on port ${PORT}`);
    });
  } catch (err) {
    console.error('Database initialization failed:', err);
    process.exit(1);
  }
}

async function shutdown() {
  console.log('Shutting down AgentMesh...');

  server.close();

  try {
    await saveQueue;
    await pool.end();
  } catch (err) {
    console.error('Shutdown error:', err.message);
  }

  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

start();
