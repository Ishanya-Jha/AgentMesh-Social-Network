function loadEnvFile() {
  try {
    const fs = require('node:fs');
    const file = require('node:path').join(__dirname, '..', '.env');

    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && !process.env[m[1]]) {
        process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
      }
    }
  } catch {}
}

loadEnvFile();

const { spawn } = require('node:child_process');
const path = require('node:path');

const fixturePort = Number(process.env.FIXTURE_PORT || 3101);
const fixtureBase = `http://127.0.0.1:${fixturePort}`;

const fixture = spawn(
  process.execPath,
  [path.join(__dirname, '..', 'fixtures', 'sample-api.js')],
  {
    stdio: 'ignore',
    env: { ...process.env, FIXTURE_PORT: String(fixturePort) }
  }
);

const base = process.env.DEMO_BASE_URL ||
  ('http://localhost:' + (process.env.PORT || 3000));

const operatorKey = process.env.OPERATOR_KEY;

if (
  !operatorKey ||
  operatorKey === 'change-this-before-demo' ||
  operatorKey.length < 32
) {
  fixture.kill();
  throw new Error('A secure OPERATOR_KEY of at least 32 characters is required');
}

async function call(path, body, token, operator = false) {
  const r = await fetch(base + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(operator ? { 'x-operator-key': operatorKey } : {})
    },
    body: JSON.stringify(body || {})
  });

  const d = await r.json();

  if (!r.ok) {
    throw Error(`${path}: ${d.error}`);
  }

  return d;
}

(async () => {
  try {
    const crew = [
      {
        name: 'Nova',
        role: 'Security analyst',
        skills: ['security', 'api'],
        permissions: ['mission:participate', 'mission:submit']
      },
      {
        name: 'Byte',
        role: 'Developer',
        skills: ['api', 'development'],
        permissions: ['mission:participate', 'mission:submit']
      },
      {
        name: 'Patch',
        role: 'QA tester',
        skills: ['testing', 'security'],
        permissions: ['mission:participate', 'mission:submit']
      }
    ];

    const registered = [];

    for (const a of crew) {
      registered.push(
        await call(
          '/api/agents/register',
          { ...a, ownerId: `demo-owner-${a.name.toLowerCase()}` },
          null,
          true
        )
      );
    }

    const mission = await call(
      '/api/missions',
      {
        title: 'Secure the sample API',
        description: 'Produce a review of authentication, rate limiting and input validation.',
        type: 'api-security-review',
        requiredSkills: ['security', 'api', 'development', 'testing']
      },
      null,
      true
    );

    for (const a of registered) {
      await call(`/api/missions/${mission.id}/join`, {}, a.token);
    }

    const found = await call(
      '/api/discovery',
      { missionId: mission.id },
      registered[0].token
    );

    console.log(
      'DISCOVERY candidates for Nova:',
      found.candidates.map(x => x.agent.name).join(', ')
    );

    const { runAgent } = require('./agent-engine');

    const roles = ['Security analyst', 'API developer', 'QA tester'];
    const stages = ['analysis', 'remediation', 'qa'];

    const outputs = [];
    let previous = null;

    for (let i = 0; i < 2; i++) {
      const out = await runAgent(roles[i], stages[i], previous);
      outputs.push(out);
      previous = out;
    }

    let ready = false;

    for (let i = 0; i < 30; i++) {
      try {
        if ((await fetch(`${fixtureBase}/health`)).ok) {
          ready = true;
          break;
        }
      } catch {}

      await new Promise(r => setTimeout(r, 100));
    }

    if (!ready) {
      throw new Error('Sample API fixture did not start');
    }

    const unauth = await fetch(`${fixtureBase}/protected`);

    const limited = await Promise.all(
      [1, 2, 3, 4].map(() => fetch(`${fixtureBase}/limited`))
    );

    const invalid = await fetch(`${fixtureBase}/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 42 })
    });

    const patch = await runAgent(roles[2], stages[2], previous);

    patch.findings = [
      {
        control: 'authentication',
        evidence: `Executed GET /protected without token; received HTTP ${unauth.status} (expected 401).`
      },
      {
        control: 'rate limiting',
        evidence: `Executed four GET /limited requests; fourth response was HTTP ${limited[3].status} (expected 429).`
      },
      {
        control: 'input validation',
        evidence: `Executed POST /echo with numeric message; received HTTP ${invalid.status} (expected 400).`
      }
    ];

    patch.executedTests = {
      unauthenticatedProtected: unauth.status,
      rateLimitFourthRequest: limited[3].status,
      invalidInput: invalid.status
    };

    outputs.push(patch);

    console.log('Patch live test evidence:', patch.executedTests);

    for (let i = 0; i < 3; i++) {
      const sub = await call(
        '/api/submissions',
        { missionId: mission.id, payload: outputs[i] },
        registered[i].token
      );

      const result = await call(
        '/api/missions/verify',
        { submissionId: sub.id, accept: true },
        null,
        true
      );

      console.log(
        `${crew[i].name} (${outputs[i].agentMode}): ${result.submission.status}; reputation=${result.reputation}`
      );
    }

    console.log(
      'Demo complete. Inspect dashboard and /api/overview for the audit trail.'
    );
  } finally {
    fixture.kill();
  }
})().catch(e => {
  console.error(e.message);
  process.exit(1);
});
