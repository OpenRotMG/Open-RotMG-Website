import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const source=readFileSync(new URL('../public/bug-report.js',import.meta.url),'utf8');
const darkGame=[0,0,0,255, 0,0,1,255];
const opaqueBlank=[0,0,0,255, 0,0,0,255];
function fixture(hash='',ready=true){
 const element=()=>({listeners:{},attributes:{},addEventListener(type,fn){this.listeners[type]=fn;},setAttribute(k,v){this.attributes[k]=v;},textContent:'',value:'',disabled:false,hidden:true,scrollIntoView(){},replaceChildren(...children){this.children=children;this.textContent=children.map(v=>typeof v==='string'?v:v.textContent).join('');}});
 const panel=element(),form=element(),description=element(),image=element(),status=element(),submit=element(),refresh=element(),link=element();
 form.querySelector=()=>submit;
 image.removeAttribute=name=>{delete image[name];};
 const nodes={'#bug-report':panel,'#bug-form':form,'#bug-description':description,'#bug-screenshot':image,'#bug-status':status,'#bug-refresh':refresh,'a[href="/#bug-report"]':link};
 let pixels=darkGame,captureError=false,resolveRequest,onLoaded,draws=0,now=0;const requests=[];
 const context={window:{},location:{hash},AbortSignal,Date:{now:()=>now},setTimeout:fn=>{now+=2000;setImmediate(fn);},requestAnimationFrame:queueMicrotask,document:{querySelector:selector=>{assert(selector in nodes,selector);return nodes[selector];},createElement:tag=>{
  if(tag==='a')return element();assert.equal(tag,'canvas');return {getContext:()=>({
   drawImage(){draws++;if(captureError)throw Error('frame unavailable');},
   getImageData(...rect){assert.deepEqual(rect,[0,0,2,1]);return {data:new Uint8ClampedArray(pixels)};}
  }),toDataURL:()=> 'data:image/png;base64,cG5n'};
 }},OpenRotMGBackend:{fetch:async(path,options)=>{requests.push({path,options});return new Promise(resolve=>{resolveRequest=resolve;});}}};
 runInNewContext(source,context);
 context.window.OpenRotMGBugReport.start('a'.repeat(32),{addEventListener(type,fn){assert.equal(type,'loadeddata');onLoaded=fn;},shadowRoot:{querySelector:selector=>{assert.equal(selector,'canvas');return {width:2,height:1};}}});
 if(ready)onLoaded();
 return {panel,description,image,status,submit,requests,refresh,link,drawCount:()=>draws,show:frame=>{pixels=frame;},load:async()=>{onLoaded();await new Promise(setImmediate);},failCapture:()=>{captureError=true;},respond:(ok,value)=>resolveRequest({ok,status:ok?200:400,json:async()=>value}),open:async()=>{link.listeners.click({preventDefault(){}});await new Promise(setImmediate);},send:()=>form.listeners.submit({preventDefault(){}})};
}
test('footer link opens one hidden form and captures the game without another disclosure',async()=>{
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 assert.match(html,/<section id="bug-report"[^>]* hidden>/);assert.doesNotMatch(html,/<summary>Report Bug/);
 const f=fixture();assert.equal(f.panel.hidden,true);await f.open();assert.equal(f.panel.hidden,false);assert.equal(f.link.attributes['aria-expanded'],'true');assert.equal(f.link.attributes['aria-controls'],'bug-report');assert.equal(f.submit.disabled,false);assert.match(f.image.src,/^data:image\/png/);
 const direct=fixture('#bug-report',false);await new Promise(setImmediate);assert.equal(direct.panel.hidden,false);assert.equal(direct.submit.disabled,true);assert.equal(direct.drawCount(),0,'a pre-load canvas must not be captured');
 const loading=direct.load();assert.equal(direct.drawCount(),0,'startup capture must wait until loadeddata dispatch finishes');
 await loading;assert.equal(direct.submit.disabled,false);assert.equal(direct.image.hidden,false);
});
test('report preserves rejected input and shows the validated GitHub receipt, not an internal ID',async()=>{
 const f=fixture();await f.open();f.description.value='First line\nReferences appreciated';let sending=f.send();assert.equal(f.requests.length,1);await f.refresh.listeners.click();await f.send();assert.equal(f.requests.length,1);
 assert.equal(f.requests[0].path,`/api/diagnostics/${'a'.repeat(32)}/report`);assert.deepEqual(JSON.parse(f.requests[0].options.body),{message:f.description.value,screenshot:'cG5n'});
 f.respond(false,{error:'Report storage unavailable.'});await sending;assert.match(f.status.textContent,/Report storage unavailable/);assert.match(f.description.value,/First line/);
 sending=f.send();f.respond(true,{id:'b'.repeat(24)});await new Promise(setImmediate);
 assert.equal(f.requests.at(-1).path,`/api/bug-reports/${'b'.repeat(24)}/status`);assert.equal(f.requests.at(-1).options.cache,'no-store');assert.notEqual(f.description.value,'');
 f.respond(true,{url:'https://github.com/OpenRotMG/Open-RotMG-Server/issues/528'});await sending;
 assert.equal(f.description.value,'');assert.equal(f.status.children[0].href,'https://github.com/OpenRotMG/Open-RotMG-Server/issues/528');assert.match(f.status.textContent,/View GitHub issue #528/);assert.doesNotMatch(f.status.textContent,/Report ID/);
});
test('publication failures retry only the saved report lookup and reject untrusted links',async()=>{
 const f=fixture();await f.open();f.description.value='Do not duplicate';let sending=f.send();f.respond(true,{id:'b'.repeat(24)});await new Promise(setImmediate);f.respond(false,{error:'offline'});await sending;
 assert.match(f.status.textContent,/Your report is saved/);assert.equal(f.submit.textContent,'Check report link');assert.equal(f.description.value,'Do not duplicate');
 await f.open();assert.equal(f.submit.disabled,false);assert.match(f.status.textContent,/Your report is saved/);
 sending=f.send();assert.equal(f.requests.filter(r=>r.options.method==='POST').length,1);f.respond(true,{url:'javascript:alert(1)'});await sending;assert.match(f.status.textContent,/Invalid GitHub issue link/);assert.equal(f.description.value,'Do not duplicate');
 sending=f.send();f.respond(true,{url:null});await new Promise(setImmediate);await new Promise(setImmediate);assert.equal(f.requests.at(-1).path,`/api/bug-reports/${'b'.repeat(24)}/status`);f.respond(true,{url:'https://github.com/OpenRotMG/Open-RotMG-Server/issues/529'});await sending;
 assert.equal(f.requests.filter(r=>r.options.method==='POST').length,1);assert.equal(f.status.children[0].href,'https://github.com/OpenRotMG/Open-RotMG-Server/issues/529');
});
for(const [name,frame] of [
 ['transparent',[0,0,0,0, 0,0,0,0]],
 ['transparent with hidden RGB',[0,0,0,0, 1,2,3,0]],
 ['opaque',opaqueBlank]
]){
 test(`${name} cleared frame cannot be submitted; Refresh accepts dark game detail`,async()=>{
  const f=fixture();f.show(frame);f.description.value='Missing loot';await f.open();
  assert.equal(f.submit.disabled,true);assert.equal(f.image.hidden,true);assert.equal(f.refresh.disabled,false);
  assert.match(f.status.textContent,/blank.*Refresh screenshot/i);await f.send();assert.equal(f.requests.length,0);
  assert.equal(f.drawCount(),1,'a blank frame must wait for user Refresh');
  f.show(darkGame);f.refresh.listeners.click();await new Promise(setImmediate);
  assert.equal(f.drawCount(),2);assert.equal(f.submit.disabled,false);assert.equal(f.image.hidden,false);
  assert.equal(f.status.textContent,'');assert.equal(f.description.value,'Missing loot');
 });
}
test('a blank Refresh discards the last successful screenshot',async()=>{
 const f=fixture();await new Promise(setImmediate);assert.equal(f.drawCount(),0,'no capture on load with the form closed');
 await f.open();assert.ok(f.image.src);f.description.value='Wrong frame';
 f.show(opaqueBlank);f.refresh.listeners.click();
 assert.equal(f.submit.disabled,true);assert.equal(f.image.hidden,true);assert.ok(!f.image.src);
 await new Promise(setImmediate);assert.equal(f.submit.disabled,true);
 await f.send();assert.equal(f.requests.length,0);assert.match(f.status.textContent,/blank.*Refresh screenshot/i);
});
test('screenshot failure is explicit and never submits a pretend image',async()=>{
 const f=fixture();f.failCapture();await f.open();assert(f.submit.disabled);assert(f.image.hidden);assert.match(f.status.textContent,/Screenshot failed: frame unavailable/);await f.send();assert.equal(f.requests.length,0);
});
