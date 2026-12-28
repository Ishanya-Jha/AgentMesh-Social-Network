// Optional OpenAI-compatible agent runtime. Without credentials, deterministic offline agents keep the demo reproducible.
function envFile() {
  try {
    const fs=require('node:fs'), path=require('node:path');
    for (const line of fs.readFileSync(path.join(__dirname,'..','.env'),'utf8').split(/\r?\n/)) {
      const m=line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if(m && !process.env[m[1]]) process.env[m[1]]=m[2].replace(/^["']|["']$/g,'');
    }
  } catch {}
}
envFile();
const fallback = {
  analysis: {stage:'analysis',findings:[
    {control:'authentication',evidence:'Protected API routes require an identity-bound bearer token.'},
    {control:'rate limiting',evidence:'The API needs a per-agent request budget to prevent abuse.'}
  ]},
  remediation: {stage:'remediation',findings:[
    {control:'authentication',evidence:'Reject missing, invalid and mismatched bearer tokens.'},
    {control:'rate limiting',evidence:'Apply per-agent quotas and return HTTP 429 when exceeded.'},
    {control:'input validation',evidence:'Validate schema, field lengths and allowed values before processing.'}
  ]},
  qa: {stage:'qa',findings:[
    {control:'authentication',evidence:'Test that an unauthenticated protected request returns HTTP 401.'},
    {control:'rate limiting',evidence:'Test repeated requests and confirm the quota returns HTTP 429.'},
    {control:'input validation',evidence:'Test malformed payloads and confirm they are rejected with HTTP 400.'}
  ]}
};
async function runAgent(role, stage, previous) {
  const {AI_BASE_URL,AI_API_KEY,AI_MODEL}=process.env;
  if (!AI_BASE_URL || !AI_API_KEY || !AI_MODEL || /^(PASTE_|YOUR_)/i.test(AI_API_KEY)) {
    console.log(`[offline role agent] ${role} produced ${stage} output`);
    return {...fallback[stage],agentMode:'offline-deterministic'};
  }
  const prompt=`You are ${role}, one member of a three-agent API security review crew.
Perform only your stage: ${stage}. Use the previous agent output as input: ${JSON.stringify(previous||null)}.
Return ONLY JSON with this schema: {"stage":"${stage}","findings":[{"control":"authentication|rate limiting|input validation","evidence":"specific testable evidence"}]}.
Do not claim tests were executed; describe testable checks when no execution evidence is supplied.
Include only findings relevant to this stage.`;
  console.log(`[LLM agent] ${role} -> ${AI_MODEL}`);
  const response=await fetch(`${AI_BASE_URL.replace(/\/$/,'')}/chat/completions`,{
    method:'POST',headers:{'content-type':'application/json','authorization':`Bearer ${AI_API_KEY}`},
    body:JSON.stringify({model:AI_MODEL,temperature:0.1,response_format:{type:'json_object'},messages:[{role:'system',content:'You are a careful software security agent. Return valid JSON only. Never invent test results.'},{role:'user',content:prompt}]})
  });
  if(!response.ok) throw new Error(`AI provider returned ${response.status}: ${await response.text()}`);
  const data=await response.json();
  const rawContent=data.choices?.[0]?.message?.content||'';
  const content=Array.isArray(rawContent)?rawContent.map(x=>x.text||'').join(''):rawContent;
  const cleaned=content.replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
  const parsed=JSON.parse(cleaned);
  if(!Array.isArray(parsed.findings)||!parsed.findings.length) throw new Error(`${role} returned no structured findings`);
  return {...parsed,stage,agentMode:'llm'};
}
module.exports={runAgent};
