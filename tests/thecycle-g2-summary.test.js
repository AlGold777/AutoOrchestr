const test = require('node:test');
const assert = require('node:assert/strict');
const {buildTask,parseContextTask,validateSummarySchema} = require('../disput/thecycle/circle-context.js');
const researchId='r1';
function fixture({badFinal=false,large=false,partial=false,ambiguous=false}={}) {
 const reads=[];
 const store={
  async getPacket(r,id){reads.push(id);return {researchId:r,cycleId:id,runId:'run-'+id,status:'RECORDED_RESULT',resultEventId:'result-'+id};},
  async getEvents(r,run){const id=Number(run.split('-').at(-1));return [{eventId:'result-'+id,payload:{report:{status:partial?'PARTIAL':'PIPELINE_COMPLETE',unresolvedBatchIds:[],steps:[
   {outcome:{GPT:{ok:true,text:'RAW-'+id},DeepSeek:{ok:true,text:'RAW-DS-'+id}}},
   {outcome:{S:{ok:!badFinal,text:large?'x'.repeat(5000):'SUMMARY-'+id},...(ambiguous?{S2:{ok:true,text:'OTHER'}}:{})}}
  ]}}}];}
 };
 return {store,reads,state:{researchId,task:'Solve task',nextCycle:4,lastCommittedPacket:3}};
}
test('default mode preserves existing full history handoff',async()=>{
 const f=fixture(); const out=await buildTask(f);assert.match(out,/RAW-3/);assert.match(out,/SUMMARY-1/);assert.deepEqual(f.reads,[3,2,1]);
});
test('latest-summary loads only latest committed cycle and final step',async()=>{
 const f=fixture();let metadata;const out=await buildTask({...f,mode:'latest-summary',onContext:v=>metadata=v});
 assert.match(out,/Solve task/);assert.match(out,/SUMMARY-3/);assert.match(out,/cycle=3 run=run-3 step=2 model=S/);
 assert.match(out,/DERIVED-UNVERIFIED-SUMMARY/);assert.match(out,/RAW-3/);assert.doesNotMatch(out,/SUMMARY-1|SUMMARY-2/);
 assert.equal(metadata.included.find(i=>i.role==='derived-summary').truncated,false);assert.equal(metadata.omittedOlderCycles,0);
 assert.deepEqual(metadata.omitted.filter(o=>o.reason==='derived-summary-of-earlier-cycle').map(o=>o.cycleId),[2,1]);
});
test('first cycle passes original task without reading old packets',async()=>{
 const f=fixture();assert.equal(await buildTask({...f,state:{...f.state,nextCycle:1,lastCommittedPacket:null},mode:'latest-summary'}),'Solve task');assert.deepEqual(f.reads,[]);
});
test('summary overflow pauses through an error, never truncates or falls back',async()=>{
 await assert.rejects(buildTask({...fixture({large:true}),mode:'latest-summary',maxChars:2000}),/CIRCLE_SUMMARY_CONTEXT_LIMIT/);
});
test('missing or ambiguous final summary no longer stops: earlier answers are used, error only without any answer',async()=>{
 for(const options of [{badFinal:true},{ambiguous:true}]){const out=await buildTask({...fixture(options),mode:'latest-summary'});assert.match(out,/RAW-3/);}
});
test('partial pipeline is read and marked PARTIAL; missing committed cycle is rejected',async()=>{
 assert.match(await buildTask({...fixture({partial:true}),mode:'latest-summary'}),/PARTIAL/);
 const f=fixture();await assert.rejects(buildTask({...f,state:{...f.state,lastCommittedPacket:2},mode:'latest-summary'}),/CIRCLE_CONTEXT_GAP/);
});
test('explicit opt-in is stripped from actual task, default remains unchanged',()=>{
 assert.deepEqual(parseContextTask('Solve task'),{task:'Solve task',mode:'all-evidence'});
 assert.deepEqual(parseContextTask('[CIRCLE_CONTEXT: latest-summary]\nSolve task'),{task:'Solve task',mode:'latest-summary'});
 assert.throws(()=>parseContextTask('[CIRCLE_CONTEXT: invalid]\nSolve task'),/CIRCLE_CONTEXT_MODE_INVALID/);
 assert.throws(()=>parseContextTask('[CIRCLE_CONTEXT: latest-summary]\nSolve task','all-evidence'),/CIRCLE_CONTEXT_MODE_CONFLICT/);
});
test('summary mode demands two rounds and one final enabled summarizer with previous input',()=>{
 const round={kind:'round',models:[{name:'GPT'}]};const summary={kind:'round',input:'previous',models:[{name:'S'},{name:'D',enabled:false}]};
 assert.doesNotThrow(()=>validateSummarySchema({steps:[round,summary]}));
 for(const steps of [[round],[round,{...summary,input:'none'}],[round,{...summary,models:[{name:'S'},{name:'D'}]}],[round,{kind:'owner'}]])assert.throws(()=>validateSummarySchema({steps}),/CIRCLE_SUMMARY_SCHEMA_INVALID/);
});

test('runtime wires mode through five simulated cycles, and persists it',async()=>{
 const {createCircleRunner}=require('../disput/thecycle/circle-runtime.js');
 const contextApi=require('../disput/thecycle/circle-context.js');
 const config={},packets=new Map(),events=new Map(),tasks=[];
 let state;
 const store={
  async createResearch({researchId,task}){state={researchId,task,phase:'READY',nextCycle:1,lastCommittedPacket:null};},
  async load(){return {...state};},
  async getPacket(_,cycle){return packets.get(cycle);},
  async getEvents(_,run){return events.get(run)||[];}
 };
 const bridge={capture:()=>({models:['GPT','S'],schema:{steps:[{kind:'round',models:[{name:'GPT'}]},{kind:'round',input:'previous',models:[{name:'S'}]}]}}),send(){throw Error('Unexpected actual send');},begin(){},end(){},accept(){},roleText(){}};
 const controllerApi={createController({resolveTask}){return {async tick(){
  if(state.phase==='READY'){
   const n=state.nextCycle;tasks.push(await resolveTask({state:{...state},store}));
   const runId='run-'+n, resultEventId='result-'+n;
   packets.set(n,{researchId:state.researchId,cycleId:n,runId,status:'RECORDED_RESULT',resultEventId});
   events.set(runId,[{eventId:resultEventId,payload:{report:{status:'PIPELINE_COMPLETE',unresolvedBatchIds:[],steps:[{outcome:{GPT:{ok:true,text:'RAW-'+n}}},{outcome:{S:{ok:true,text:'SUMMARY-'+n}}}]}}}]);
   state.phase='COMMIT';return {outcome:'RUN_RETURNED',state:{...state}};
  }
  if(state.phase==='COMMIT'){state.lastCommittedPacket=state.nextCycle;state.phase='EVALUATE';return {outcome:'PACKET_COMMITTED',state:{...state}};}
  const action=state.nextCycle===5?'PAUSE':'CONTINUE';state.nextCycle++;state.phase=action==='PAUSE'?'PAUSED':'READY';return {outcome:'DECISION',state:{...state},decision:{action}};
 },async releaseSettled(){}};}};
 const runner=createCircleRunner({bridge,contextApi,controllerApi,uuid:()=> 'fixture',
  storage:{async get(k){return {[k]:config[k]};},async set(v){Object.assign(config,v);}},
  activeStore:{async createActiveStateStore(){return {store,database:'fixture-db',close(){}};}},
  adapterApi:{createBasicAdapter(){return {validate(){return {ok:true};}};}},
  createBackup:async()=>({gate:{async persist(){},async assertCanStartCycle(){}}})
 });
 const result=await runner.start({task:'[CIRCLE_CONTEXT: latest-summary]\nSolve task',maxCalls:10});
 assert.equal(tasks.length,5);assert.equal(tasks[0],'Solve task');
 for(let i=1;i<5;i++){assert.match(tasks[i],new RegExp('SUMMARY-'+i));assert.match(tasks[i],new RegExp('RAW-'+i));assert.equal((tasks[i].match(/SUMMARY-\d/g)||[]).length,1);}
 assert.equal(result.configured.contextMode,'latest-summary');assert.equal(result.state.task,'Solve task');assert.equal(packets.size,5);
});
test('all-evidence mode in runtime still reports non-empty included history from cycle 2',async()=>{
 const {createCircleRunner}=require('../disput/thecycle/circle-runtime.js');
 const contextApi=require('../disput/thecycle/circle-context.js');
 const packets=new Map(),events=new Map(),tasks=[],contexts=[],config={};
 let state;
 const store={
  async createResearch({researchId,task}){state={researchId,task,phase:'READY',nextCycle:1,lastCommittedPacket:null};},
  async load(){return {...state};},
  async getPacket(_,c){return packets.get(c);},
  async getEvents(_,run){return events.get(run)||[];}
 };
 const bridge={capture:()=>({models:['GPT'],schema:{steps:[{kind:'round',models:[{name:'GPT'}]}]}}),send(){},begin(){},end(){},accept(){},roleText(){}};
 const wrapped={...contextApi,buildTask:o=>contextApi.buildTask({...o,onContext:v=>{contexts.push(v);o.onContext(v);}})};
 const controllerApi={createController({resolveTask}){return {async tick(){
  if(state.phase==='READY'){
   const n=state.nextCycle;tasks.push(await resolveTask({state:{...state},store}));
   packets.set(n,{researchId:state.researchId,cycleId:n,runId:'run-'+n,status:'RECORDED_RESULT',resultEventId:'result-'+n});
   events.set('run-'+n,[{eventId:'result-'+n,payload:{report:{status:'PIPELINE_COMPLETE',unresolvedBatchIds:[],steps:[{outcome:{GPT:{ok:true,text:'RAW-'+n}}}]}}}]);
   state.phase='COMMIT';return {outcome:'RUN_RETURNED',state:{...state}};
  }
  if(state.phase==='COMMIT'){state.lastCommittedPacket=state.nextCycle;state.phase='EVALUATE';return {outcome:'PACKET_COMMITTED',state:{...state}};}
  const pause=state.nextCycle===3;state.nextCycle++;state.phase=pause?'PAUSED':'READY';return {outcome:'DECISION',state:{...state},decision:{action:pause?'PAUSE':'CONTINUE'}};
 },async releaseSettled(){}};}};
 const runner=createCircleRunner({bridge,contextApi:wrapped,controllerApi,uuid:()=>'f',
  storage:{async get(k){return {[k]:config[k]};},async set(v){Object.assign(config,v);}},
  activeStore:{async createActiveStateStore(){return {store,database:'d',close(){}};}},
  adapterApi:{createBasicAdapter(){return {validate(){return {ok:true};}};}},
  createBackup:async()=>({gate:{async persist(){},async assertCanStartCycle(){}}})});
 const result=await runner.start({task:'Solve task',maxCalls:10});
 assert.equal(tasks.length,3);assert.equal(result.configured.contextMode,'all-evidence');
 assert.equal(contexts[1].included.length,1);assert.equal(contexts[2].included.length,2);assert.equal(contexts[2].mode,undefined);
 assert.match(tasks[2],/RAW-1/);assert.match(tasks[2],/RAW-2/);assert.doesNotMatch(tasks[2],/CIRCLE_CONTEXT/);
});

test('context marker tolerates leading blanks, case of the name and CRLF, and is stripped',()=>{
 for(const t of ['  \n\n[CIRCLE_CONTEXT: latest-summary]\nSolve task','[circle_context: latest-summary]\nSolve task','[CIRCLE_CONTEXT: latest-summary]\r\nSolve task','\r\n [Circle_Context: latest-summary] \r\nSolve task'])
  assert.deepEqual(parseContextTask(t),{task:'Solve task',mode:'latest-summary'},JSON.stringify(t));
});
test('context marker misplaced, repeated, unterminated or with wrong value is an error, never silent all-evidence',()=>{
 for(const t of ['Solve\n[CIRCLE_CONTEXT: latest-summary]\nrest','Solve [CIRCLE_CONTEXT: latest-summary]\nrest',
  '[CIRCLE_CONTEXT: latest-summary]\nSolve\n[CIRCLE_CONTEXT: all-evidence]\nrest','[CIRCLE_CONTEXT: latest-summary]',
  '[CIRCLE_CONTEXT: Latest-Summary]\nSolve','[CIRCLE_CONTEXT: latest-summary] x\nSolve'])
  assert.throws(()=>parseContextTask(t),/CIRCLE_CONTEXT_MODE_INVALID/,JSON.stringify(t));
});
test('validateSummarySchema rejects malformed input with the schema error, not TypeError',()=>{
 const round={kind:'round',models:[{name:'GPT'}]};const summary={kind:'round',input:'previous',models:[{name:'S'}]};
 assert.doesNotThrow(()=>validateSummarySchema({steps:[round,{...summary,input:undefined}]}));
 const off={kind:'round',models:[{name:'GPT',enabled:false}]};
 for(const schema of [{steps:[off,summary]},{steps:'x'},{steps:{}},{steps:[null,summary]},{steps:[round,null]},{steps:[{kind:'round',models:null},summary]},{steps:[round,{...summary,models:[null]}]},null,undefined,{}])
  assert.throws(()=>validateSummarySchema(schema),/CIRCLE_SUMMARY_SCHEMA_INVALID/);
});
test('latest-summary fails on a missing or empty last step',async()=>{
 const mk=steps=>({reads:[],state:{researchId,task:'T',nextCycle:2,lastCommittedPacket:1},store:{
  async getPacket(r,id){return {researchId:r,cycleId:id,runId:'run-1',status:'RECORDED_RESULT',resultEventId:'e'};},
  async getEvents(){return [{eventId:'e',payload:{report:{status:'PIPELINE_COMPLETE',unresolvedBatchIds:[],steps}}}];}}});
 for(const steps of [[{outcome:{A:{ok:true,text:'a'}}},{outcome:{}}],[{outcome:{A:{ok:true,text:'a'}}},{outcome:{S:{ok:true,text:'  '}}}],[{outcome:{A:{ok:true,text:'a'}}},{}]])
  assert.match(await buildTask({...mk(steps),mode:'latest-summary'}),/step=1 model=A/);
 await assert.rejects(buildTask({...mk([{outcome:{}},{outcome:{S:{ok:true,text:'  '}}}]),mode:'latest-summary'}),/CIRCLE_NO_ACCEPTED_EVIDENCE/);
});
test('analyst, verification and partial-recovery cycles stay out of the summary',async()=>{
 const f=fixture();const state={...f.state,nextCycle:5,lastCommittedPacket:4};
 const out=await buildTask({...f,state,mode:'latest-summary',cycles:[1,3]});
 assert.match(out,/SUMMARY-3/);assert.doesNotMatch(out,/SUMMARY-[124]|RAW-[24]\b|cycle=[24] /);assert.deepEqual(f.reads,[3,1]);
 const all=fixture();const o2=await buildTask({...all,state,mode:'all-evidence',cycles:[1,3]});
 assert.doesNotMatch(o2,/-[24]\b/);assert.deepEqual(all.reads,[3,1]);
});
