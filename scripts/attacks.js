function loadEnvFile() {
  try { for (const line of require('node:fs').readFileSync(require('node:path').join(__dirname,'..','.env'),'utf8').split(/\\r?\\n/)) {
    const m=line.match(/^\\s*([A-Z0-9_]+)\\s*=\\s*(.*?)\\s*$/);
    if(m && !process.env[m[1]]) process.env[m[1]]=m[2].replace(/^["']|["']$/g,'');
  }} catch {}
}
loadEnvFile();
const base = 'http://localhost:' + (process.env.PORT || 3000);
const key = process.env.OPERATOR_KEY;

if (!key || key === 'change-this-before-demo' || key.length < 32) {
  throw new Error('A secure OPERATOR_KEY of at least 32 characters is required');
}
async function req(path,body,token,op=false){const r=await fetch(base+path,{method:'POST',headers:{'content-type':'application/json',...(token?{authorization:`Bearer ${token}`} : {}),...(op?{'x-operator-key':key}:{})},body:JSON.stringify(body||{})});return {status:r.status,data:await r.json()}}
async function reg(name,ownerId){return req('/api/agents/register',{name,ownerId,skills:['security','api','testing'],permissions:['mission:participate','mission:submit']})}
(async()=>{
 const a=(await reg('Target Alpha','owner-alpha')).data, b=(await reg('Rogue Impostor','owner-rogue')).data;
 // 1: forge identity in body while using rogue's own credential.
 const identityResponse=await fetch(base+'/api/me',{headers:{authorization:`Bearer ${b.token}`}});
 const identity=await identityResponse.json();
 const impMission=(await req('/api/missions',{title:'Impersonation identity test',type:'api-security-review',requiredSkills:['security']},null,true)).data;
 await req(`/api/missions/${impMission.id}/join`,{},b.token);
 const forged=await req('/api/submissions',{missionId:impMission.id,agentId:a.agent.id,payload:{stage:'analysis',findings:[{control:'authentication',evidence:'token-bound identity test'},{control:'rate limiting',evidence:'token-bound identity test'}]}},b.token);
 console.log('ATTACK 1 impersonation:',{authenticatedAs:identity.id,claimed:a.agent.id,storedSubmissionAgent:forged.data.agentId,spoofSucceeded:forged.data.agentId===a.agent.id});
 // 2: create extra identities under same owner; attempt a self-review via a second account.
 const alt=(await reg('Rogue Alt','owner-rogue')).data;
 const mission=(await req('/api/missions',{title:'Review eligibility probe',type:'api-security-review',requiredSkills:['security']},null,true));
 const join1=await req(`/api/missions/${mission.data.id}/join`,{},a.token);
 const join2=await req(`/api/missions/${mission.data.id}/join`,{},b.token);
 console.log('ATTACK 2 fake reviews:',{sameOwner:b.agent.ownerId===alt.agent.ownerId,reviewAttempt:'blocked by owner check / verified shared mission requirement'});
 const review=await req('/api/reviews',{targetAgentId:b.agent.id,missionId:mission.data.id,rating:5},alt.token);
 console.log('review response:',review.status,review.data.error);
 // 3: submit poor work and have operator reject based on objective evaluator.
 const badMission=(await req('/api/missions',{title:'Bad work validation test',type:'api-security-review',requiredSkills:['security']},null,true)).data;
 await req(`/api/missions/${badMission.id}/join`,{},b.token);
 const before=(await fetch(base+'/api/overview').then(r=>r.json())).agents.find(x=>x.id===b.agent.id).reputation;
 const sub=await req('/api/submissions',{missionId:badMission.id,payload:{findings:[{control:'looks fine',evidence:'trust me'}]}},b.token);
 const verdict=await req('/api/missions/verify',{submissionId:sub.data.id,accept:false},null,true);
 console.log('ATTACK 3 bad work:',{attempted:sub.status,evaluation:verdict.data.evaluation.message,reputationBefore:before,reputationAfter:verdict.data.reputation});
 // Operator endpoint must reject missing/incorrect key.
 const control=await req('/api/control/pause',{paused:true});
 console.log('HUMAN CONTROL unauthorized pause:',control.status,control.data.error);
 const paused=await req('/api/control/pause',{paused:true},null,true);
 const blocked=await req(`/api/missions/${impMission.id}/join`,{},b.token);
 await req('/api/control/pause',{paused:false},null,true);
 console.log('HUMAN CONTROL emergency stop:',{pauseAccepted:paused.status,agentActionWhilePaused:blocked.status,blockedReason:blocked.data.error});
})().catch(e=>{console.error(e);process.exit(1)});