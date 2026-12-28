const {runAgent}=require('./agent-engine');
(async()=>{
  const result=await runAgent('AgentMesh connection check','analysis',null);
  if(result.agentMode!=='llm') throw new Error('An OpenAI-compatible AI provider is not configured. Check AI_BASE_URL, AI_MODEL and AI_API_KEY in .env.');
  console.log('AI provider connection successful. Structured response received:');
  console.log(JSON.stringify(result,null,2));
})().catch(error=>{console.error('AI provider connection failed:',error.message);process.exit(1)});
