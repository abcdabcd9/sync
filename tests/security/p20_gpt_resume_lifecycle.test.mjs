import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const root = process.env.SYNC_ROOT || process.cwd();
const read = path => readFileSync(resolve(root, path), 'utf8');
// Load exact production functions, not a rewritten simulation of their business logic.
const source = path => ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true, path.endsWith('.tsx') ? ts.ScriptKind.TSX : path.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JSX);
function find(node, predicate) {
  if (predicate(node)) return node;
  let result;
  node.forEachChild(child => { if (!result) result = find(child, predicate); });
  return result;
}
function compileExpression(text, env) {
  const { outputText } = ts.transpileModule(`const expression = (${text});`, {
    compilerOptions: { target: ts.ScriptTarget.ESNext },
  });
  return Function(...Object.keys(env), `${outputText}\nreturn expression;`)(...Object.values(env));
}
function callback(path, name, env) {
  const node = find(source(path), n => ts.isVariableDeclaration(n) && n.name.getText() === name);
  assert.ok(node, `Missing production callback: ${name}`);
  const init = node.initializer;
  const expr = ts.isCallExpression(init) && init.expression.getText() === 'useCallback' ? init.arguments[0] : init;
  return compileExpression(expr.getText(), env);
}
function effect(path, needle, env) {
  const node = find(source(path), n => ts.isCallExpression(n) && n.expression.getText() === 'useEffect' && n.arguments[0]?.getText().includes(needle));
  assert.ok(node, `Missing production effect: ${needle}`);
  return compileExpression(node.arguments[0].getText(), env);
}
const { startResumePosition } = await import('../../src/hooks/browser/resumePositionController.ts');
const ref = current => ({current});
function clock() {
  let time=0, seq=0; const jobs=new Map();
  return { now:()=>time, schedule:(fn,ms)=>{jobs.set(++seq,{fn,at:time+ms});return seq;}, unschedule:id=>jobs.delete(id),
    advance(ms){const end=time+ms; for(let i=0;i<10000;i++){const next=[...jobs].sort((a,b)=>a[1].at-b[1].at)[0]; if(!next||next[1].at>end){time=end;return;} jobs.delete(next[0]); time=next[1].at; next[1].fn();}throw Error('timer loop');}, count:()=>jobs.size};
}
function setupResume(target=1395, behavior=()=>{}) {
  const c=clock();let pos=0,seeks=0,applied=0,aborted=0,active=true,cancel=false,playCalls=0;
  const player={status:'readyToPlay',duration:2400,playbackRate:1,play(){playCalls++;},pause(){playCalls++;},get currentTime(){return pos;},set currentTime(v){seeks++;pos=v;behavior({v,seeks,clock:c,reset:x=>{pos=x;}});}};
  const stop=startResumePosition({player,targetSeconds:target,isCurrent:()=>active,shouldCancel:()=>cancel,deadline:10000,onApplied:()=>applied++,onAborted:()=>aborted++,now:c.now,schedule:c.schedule,unschedule:c.unschedule});
  return {player,c,stop,stats:()=>({pos,seeks,applied,aborted,playCalls}),invalidate:()=>{active=false;},cancel:()=>{cancel=true;},reset:v=>{pos=v;}};
}
test('actual controller waits for native ready and positive duration',()=>{const x=setupResume();x.player.status='loading';x.c.advance(1000);assert.equal(x.stats().seeks,0);x.player.status='readyToPlay';x.player.duration=0;x.c.advance(500);assert.equal(x.stats().seeks,0);x.player.duration=2400;x.c.advance(2000);assert.deepEqual(x.stats(),{pos:1395,seeks:1,applied:1,aborted:0,playCalls:0});assert.equal(x.c.count(),0);});
test('provisional seek that resets after 1000ms is NOT prematurely acknowledged',()=>{const x=setupResume(1395,({seeks,clock,reset})=>{if(seeks===1)clock.schedule(()=>reset(0),1000);});x.c.advance(1800);assert.equal(x.stats().applied,0);x.c.advance(4000);assert.equal(x.stats().applied,1);assert.equal(x.stats().seeks,2);assert.equal(x.stats().playCalls,0);assert.equal(x.c.count(),0);});
test('failed seeks stop after at most two attempts',()=>{const x=setupResume(1395,({reset})=>reset(0));x.c.advance(9000);assert.deepEqual(x.stats(),{pos:0,seeks:2,applied:0,aborted:1,playCalls:0});assert.equal(x.c.count(),0);});
test('source change cancels pending asynchronous confirmation without late side effect',()=>{const x=setupResume();x.c.advance(250);x.invalidate();x.c.advance(10000);assert.equal(x.stats().seeks,1);assert.equal(x.stats().applied,0);assert.equal(x.c.count(),0);});
test('manual scrub cancels resume',()=>{const x=setupResume();x.c.advance(250);x.cancel();x.c.advance(500);assert.equal(x.stats().aborted,1);assert.equal(x.c.count(),0);});
test('unmount disposer removes pending timer',()=>{const x=setupResume();x.stop();x.c.advance(10000);assert.equal(x.stats().seeks,0);assert.equal(x.c.count(),0);});
test('completed record at zero actually returns to the start on same source',()=>{const x=setupResume(0);x.reset(700);x.c.advance(2000);assert.equal(x.stats().pos,0);assert.equal(x.stats().seeks,1);assert.equal(x.stats().applied,1);});
test('unknown duration reaches deadline without seeking',()=>{const x=setupResume();x.player.duration=0;x.c.advance(10000);assert.equal(x.stats().seeks,0);assert.equal(x.stats().aborted,1);assert.equal(x.c.count(),0);});
const NAV='src/hooks/browser/useBrowserNavigation.ts';const BROWSER='src/app/browser/index.tsx';const PROVIDER='src/hooks/useCinema.tsx';const HISTORY='src/app/browser/watch-history.tsx';const CINEMA='src/app/cinema.tsx';
const ep=n=>`https://example.org/watch/${n}`;
const noop=()=>{};
const STATUS={PENDING:'PENDING',MATCHED:'MATCHED',APPLIED:'APPLIED',ABORTED:'ABORTED'};
test('production injectUrl does not claim requested page has loaded',()=>{const actualLoadedUrl=ref(ep(19)),requestedUrlRef=ref(ep(19));const calls=[];const inject=callback(NAV,'injectUrl',{isSafeUrl:u=>u.startsWith('https://'),actualLoadedUrl,requestedUrlRef,setInputUrl:noop,setCanGoBack:noop,setCanGoForward:noop,setCurrentUrl:u=>calls.push(['source',u]),webViewRef:ref({reload:()=>calls.push(['reload']),injectJavaScript:s=>calls.push(['navigate',s])})});inject(ep(21));assert.equal(actualLoadedUrl.current,ep(19));assert.deepEqual(calls,[['source',ep(21)]]);actualLoadedUrl.current=ep(20);inject(ep(21));assert.equal(calls[1][0],'navigate');assert.ok(calls[1][1].includes(JSON.stringify(ep(21))));actualLoadedUrl.current=ep(21);inject(ep(21),{forceReload:true});assert.deepEqual(calls[2],['reload']);});
test('production history click uses a single validated page address and saved seconds',()=>{const calls=[];const handle=callback(HISTORY,'handleResume',{decideResume:()=>({action:'NAVIGATE_TO_PAGE',url:ep(21)}),RESUME_ACTION:{NAVIGATE_TO_PAGE:'NAVIGATE_TO_PAGE',UNAVAILABLE:'UNAVAILABLE'},resolveHistoryNavigationTarget:({decisionUrl})=>decisionUrl,resolveResumeSeconds:r=>r.positionMillis/1000,Alert:{alert:()=>calls.push('alert')},haptic:{light:noop},setPendingResume:t=>calls.push(t),setPendingUrl:u=>calls.push(u),router:{back:()=>calls.push('back')}});handle({episodePageUrl:ep(19),pageUrl:ep(19),positionMillis:1395000});assert.equal(calls[0].pageUrl,ep(21));assert.equal(calls[0].seekSeconds,1395);assert.equal(calls[1],ep(21));assert.equal(calls[2],'back');});
test('production history click missing page leaves no orphan resume task',()=>{let task=0,alert=0;const handle=callback(HISTORY,'handleResume',{decideResume:()=>({action:'PLAY'}),RESUME_ACTION:{UNAVAILABLE:'UNAVAILABLE',NAVIGATE_TO_PAGE:'NAVIGATE_TO_PAGE'},resolveHistoryNavigationTarget:()=>'',resolveResumeSeconds:()=>0,Alert:{alert:()=>alert++},haptic:{light:noop},setPendingResume:()=>task++,setPendingUrl:()=>task++,router:{back:()=>task++}});handle({});assert.equal(alert,1);assert.equal(task,0);});
function browserEnv(){const c=clock();const task={taskId:'one',pageUrl:ep(21),status:'PENDING',createdAt:0};let postLoad=0,stopped=0;return {task,c,counts:()=>({postLoad,stopped}),env:{runAdCleanup:noop,actualLoadedUrl:ref(ep(19)),recordLoadedPage:noop,pendingResumeRef:ref(task),browserAliveRef:ref(true),resumeNavTaskIdRef:ref('one'),autoSniffTaskIdRef:ref(null),autoHandoffTaskIdRef:ref(null),committedHandoffRef:ref(null),resumeReloadPendingRef:ref(null),isResumeTaskExpired:()=>false,updatePendingResumeStatus:()=>stopped++,RESUME_TASK_STATUS:STATUS,setResumeHandoff:noop,confirmTargetPageLoaded:({taskPageUrl,loadedUrl})=>taskPageUrl===loadedUrl,triggerManualSniff:()=>postLoad++,webViewRef:ref({}),resumeHandoffTimerRef:ref(null),setTimeout:c.schedule,clearTimeout:c.unschedule}};}
test('production page completion callback rejects missing URL, old page, and duplicate events',()=>{const x=browserEnv();const f=callback(BROWSER,'handleLoadFinish',x.env);f({nativeEvent:{}});f({nativeEvent:{url:ep(19)}});assert.equal(x.counts().postLoad,0);f({nativeEvent:{url:ep(21)}});f({nativeEvent:{url:ep(21)}});assert.equal(x.counts().postLoad,1);assert.equal(x.env.autoSniffTaskIdRef.current,'one');});
test('production browser cleanup preserves only committed transfer, cancels ordinary exit',()=>{for(const committed of [false,true]){const x=browserEnv();x.env.committedHandoffRef.current=committed?'one':null;const cleanup=effect(BROWSER,'browserAliveRef.current = true',x.env)();cleanup();assert.equal(x.counts().stopped,committed?0:1);assert.equal(x.env.browserAliveRef.current,false);}});
test('production resume handoff rejects callbacks before page completion and commits only on navigation',()=>{const x=browserEnv();let routes=0,loads=0,commit;const f=callback(BROWSER,'runResumeHandoff',{...x.env,matchResumeCandidates:()=>({status:'MATCHED',url:'https://example.org/authorized-demo.mp4',pageUrl:ep(21)}),haptic:{heavy:noop},loadUrl:()=>loads++,goCinema:fn=>{routes++;commit=fn;}});f([],ep(21));assert.equal(routes,0);x.env.autoSniffTaskIdRef.current='one';f([],ep(19));assert.equal(routes,0);f([],ep(21));f([],ep(21));assert.equal(routes,1);assert.equal(loads,0);assert.equal(commit(),true);assert.equal(loads,1);assert.equal(x.env.committedHandoffRef.current,'one');});
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve};}
function loaderEnv(){const events=[],gates=[];const player={playing:false,status:'loading',currentSource:null,pause:()=>events.push('pause'),play:()=>events.push('play'),replaceAsync:source=>{events.push(['replace',source]);const d=deferred();gates.push(d);return d.promise;}};const localLoadRef=ref({generation:0,status:'idle',url:null});const env={player,localLoadRef,episodePageUrlRef:ref(null),currentUrlRef:ref(null),isLocalMediaRef:ref(false),lastGoodTimeRef:ref(0),lastPlayingState:ref(false),publishLocalLoad:s=>{localLoadRef.current=s;events.push(['state',s.status,s.url]);},setCurrentUrl:noop,setIsLocalMedia:noop,setCustomTitle:noop,setIsMinimized:noop,setIsSwitchingEpisode:noop,setEpisodePageUrl:noop,setMediaPageUrl:p=>events.push(['page',p]),setIsPlaying:noop,setEpisodeList:noop,setCurrentEpisodeIndex:noop,setEpisodeListRequested:noop,setEpisodeListRequest:noop,setEpisodeSwitchRequest:noop,isLocalMediaUri:u=>!/^https?:/i.test(u),buildPlaybackSource:u=>u,readLoadedUri:p=>p.currentSource?.uri ?? null,Platform:{OS:'android'}};return{env,events,gates,localLoadRef};}
const micro=async()=>{for(let i=0;i<6;i++)await Promise.resolve();};
test('production loadUrl waits for replaceAsync before one play and ready publication',async()=>{const x=loaderEnv();const load=callback(PROVIDER,'loadUrl',x.env);load('https://example.org/authorized-21.mp4',ep(21));await micro();assert.equal(x.localLoadRef.current.status,'loading');assert.equal(x.events.filter(e=>e==='play').length,0);x.gates[0].resolve();await micro();assert.equal(x.localLoadRef.current.status,'ready');assert.equal(x.events.filter(e=>e==='play').length,1);assert.deepEqual(x.events.filter(e=>Array.isArray(e)&&e[0]==='page').at(-1),['page',ep(21)]);});
test('production loadUrl superseded replacement cannot play or publish old source ready',async()=>{const x=loaderEnv();const load=callback(PROVIDER,'loadUrl',x.env);load('https://example.org/authorized-19.mp4',ep(19));await micro();load('https://example.org/authorized-21.mp4',ep(21));x.gates[0].resolve();await micro();assert.equal(x.events.filter(e=>e==='play').length,0);assert.equal(x.gates.length,2);x.gates[1].resolve();await micro();assert.equal(x.events.filter(e=>e==='play').length,1);assert.equal(x.localLoadRef.current.url,'https://example.org/authorized-21.mp4');});
test('production Cinema effect waits for committed task and source load completion',()=>{let started=0;const task={taskId:'one',status:'PENDING',pageUrl:ep(21),seekSeconds:1395,createdAt:1};const load={url:'https://example.org/authorized-21.mp4',status:'loading',generation:1};const env={pendingResume:task,player:{},appliedResumeTaskIdRef:ref(null),isResumeTaskExpired:()=>false,updatePendingResumeStatus:noop,RESUME_TASK_STATUS:STATUS,episodePageUrl:ep(21),currentUrl:load.url,mediaPageUrl:ep(21),localLoad:load,confirmTargetPageLoaded:({taskPageUrl,loadedUrl})=>taskPageUrl===loadedUrl,isResumeTargetCurrent:()=>true,buildRecordKey:()=>'',buildMediaKey:()=>'',pendingResumeRef:ref(task),isLocalLoadCurrent:()=>true,isScrubbing:ref(false),gestureLock:ref('none'),startResumePosition:arg=>{started++;assert.equal(arg.targetSeconds,1395);return noop;},consumePendingResume:noop};const f=effect(CINEMA,'return startResumePosition',env);f();assert.equal(started,0);task.status='MATCHED';f();assert.equal(started,0);load.status='ready';f();assert.equal(started,1);});
