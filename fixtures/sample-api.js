const http=require('node:http');
let limited=0;
const server=http.createServer(async(req,res)=>{
 const send=(code,data)=>{res.writeHead(code,{'content-type':'application/json'});res.end(JSON.stringify(data));};
 if(req.url==='/health') return send(200,{ok:true});
 if(req.url==='/protected') {
   if(req.headers.authorization!=='Bearer demo-test-token') return send(401,{error:'Unauthorized'});
   return send(200,{ok:true});
 }
 if(req.url==='/limited') {
   limited++; if(limited>3) return send(429,{error:'Rate limit exceeded'});
   return send(200,{remaining:3-limited});
 }
 if(req.url==='/echo'&&req.method==='POST') {
   let raw='';for await(const c of req)raw+=c;
   let b;try{b=JSON.parse(raw)}catch{return send(400,{error:'Invalid JSON'});}
   if(typeof b.message!=='string'||!b.message.trim()||b.message.length>40)return send(400,{error:'Invalid message'});
   return send(200,{message:b.message});
 }
 send(404,{error:'Not found'});
});
server.listen(Number(process.env.FIXTURE_PORT||3101),'127.0.0.1',()=>console.log('Sample API fixture ready'));
