
// usage: node run.cjs file.ts [5|7|both]  -- runs each compiler with 120 s timeout and 4 GB RSS watchdog
const {spawn, execSync}=require('child_process'); const path=require('path');
const file=path.resolve(process.argv[2]); const which=process.argv[3]||'both';
const LIMIT_S=Number(process.env.LIMIT_S||120), LIMIT_MB=Number(process.env.LIMIT_MB||4096);
function run(label,cmd,args){return new Promise(res=>{const t0=Date.now();const ch=spawn(cmd,args,{cwd:__dirname});let out='';let peak=0;let killed='';
 ch.stdout.on('data',d=>out+=d);ch.stderr.on('data',d=>out+=d);
 const iv=setInterval(()=>{try{const rss=Number(execSync('ps -o rss= -p '+ch.pid).toString().trim())/1024;peak=Math.max(peak,rss);if(rss>LIMIT_MB){killed='MEMORY>'+LIMIT_MB+'MB';ch.kill('SIGKILL');}}catch{} if(Date.now()-t0>LIMIT_S*1000){killed='TIMEOUT>'+LIMIT_S+'s';ch.kill('SIGKILL');}},200);
 ch.on('close',code=>{clearInterval(iv);res('== '+label+' exit='+code+(killed?' KILLED '+killed:'')+' wall='+((Date.now()-t0)/1000).toFixed(2)+'s peakRSS='+peak.toFixed(0)+'MB\n'+out.trim());});});}
(async()=>{const r=[];
 if(which!=='7') r.push(await run('TS 5.9.3 (API)','node',['--max-old-space-size='+(LIMIT_MB-512),path.join(__dirname,'check.cjs'),file]));
 if(which!=='5') { let o=await run('TS 7.0.2 (tsc)','/Users/hoy/dev/afora/node_modules/typescript/bin/tsc',['--noEmit','--strict','--noUncheckedIndexedAccess','--skipLibCheck','--target','esnext','--module','esnext','--moduleResolution','bundler','--lib','esnext,dom','--types','','--extendedDiagnostics','--pretty','false',file]);
   o=o.split('\n').filter(l=>!/^(Files|Lines|Identifiers|Symbols|Types|Memory used|Memory allocs|Config|Parse|Bind|Emit|Total|Program|Changes|Source|Library|Build|I\/O|Module|Resolve)/.test(l.trim())||/Instantiations|Check time|Types:|Memory used|Total time/.test(l)).map(l=>l.replace(file,path.basename(file))).join('\n'); r.push(o);}
 console.log(r.join('\n'));})();
