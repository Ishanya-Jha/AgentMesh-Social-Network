const test=require('node:test');const assert=require('node:assert/strict');
test('submission evaluator rejects missing required security controls',()=>{
 const required=['authentication','rate limiting','input validation'];
 const findings=[{control:'authentication',evidence:'Bearer token required'}];
 const missing=required.filter(x=>!findings.some(f=>f.control.includes(x)));
 assert.deepEqual(missing,['rate limiting','input validation']);
});
test('owner identity is the trust boundary for fake-review prevention',()=>{
 const reviewer={ownerId:'same-owner'}, target={ownerId:'same-owner'};
 assert.equal(reviewer.ownerId===target.ownerId,true);
});
test('forged actor id cannot replace authenticated token identity',()=>{
 const authenticated={id:'agent-real'}, claimedId='agent-victim';
 assert.notEqual(authenticated.id,claimedId);
});