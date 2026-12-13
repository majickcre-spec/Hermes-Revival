/* part 10: Export — one button, three choices:
   1. Finished song: one mastered WAV or MP3 to share or release
   2. Stems for Ableton or Logic: a zip with every track as its own 24-bit WAV (no master processing), all starting at bar 1, plus MIDI
   3. Loop: the loop brace as a WAV whose tail wraps to the start, so it loops seamlessly */
window.LV_CSS2=(window.LV_CSS2||"")+
 '.lvExp .bx{max-width:460px;width:calc(100vw - 24px);max-height:calc(100vh - 24px);overflow:auto}.lvExp .ch{display:flex;flex-direction:column;gap:6px;margin:8px 0}'+
 '.lvExp .opt{display:block;padding:10px 12px;border:1px solid #3a3a3a;border-radius:8px;background:#262626;cursor:pointer;text-align:left;width:100%;color:#ddd;min-height:52px}'+
 '.lvExp .opt.on{border-color:#ffa529;background:#33291b}.lvExp .opt b{display:block;font-size:13px;color:#fff;margin-bottom:2px}.lvExp .opt span{font-size:11px;color:#a5a5a5;line-height:1.35}'+
 '.lvExp .row{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:8px 0}.lvExp .row>i{font-style:normal;font-size:11px;color:#9a9a9a;min-width:66px}.lvExp .row .lvB{min-height:32px;padding:4px 10px}'+
 '.lvExp .res{min-height:16px;font-size:11px;color:#cfcfcf;margin:6px 0}.lvExp .go{display:flex;gap:6px;justify-content:flex-end}.lvExp .go .lvB{min-height:36px;padding:6px 14px}';

/* render part of the Arrangement offline. o.solo = one track's id (its sends to the returns come with it);
   o.master = false leaves out the master fader and limiter (stems for another DAW) */
function lvRenderMix(a0,a1,sr,o){o=o||{};var S=JSON.parse(JSON.stringify(LV.set)),keys=[];
  if(o.solo)S.tracks.forEach(function(t){t.solo=t.id===o.solo;});
  if(o.master===false&&S.master){S.master.vol=0;S.master.devs=[];}
  S.tracks.forEach(function(t){if(o.solo&&t.id!==o.solo)return;t.arr.forEach(function(x){if(x.clip&&x.clip.audio)keys.push(x.clip.audio.key);});});
  return Promise.all(keys.map(lvLoadAudio)).then(function(){var bpm=S.bpm,tail=o.tail==null?2.5:o.tail,dur=(a1-a0)*60/bpm+tail,OAC=window.OfflineAudioContext||window.webkitOfflineAudioContext,oc=new OAC(2,Math.max(1,Math.ceil(dur*sr)),sr),M=lvMixBuild(oc,S,oc.destination);
    if(o.master===false){M.lim.threshold.value=0;M.lim.ratio.value=1;}
    var X={a:oc,M:M,voices:[],bpm:bpm,time:function(g){return Math.max(0,g)*60/bpm;},live:false},span=a1-a0;
    S.tracks.forEach(function(t){if(o.solo&&t.id!==o.solo)return;t.arr.forEach(function(x){if(x.on===false)return;var cs=x.start-a0,ce=cs+x.len;if(ce<=0||cs>=span)return;lvSchedClip(X,t,x.clip,cs-(x.off||0),Math.max(0,cs),Math.min(span,ce),0,span,{},[],"o"+x.id);});});
    return oc.startRendering();});}

/* look-ahead brickwall limiter: gain g, then no sample passes the ceiling; gain comes down 5 ms before a peak and recovers over 80 ms */
function lvLimit(buf,g,ceilDb){var C=buf.numberOfChannels,n=buf.length,sr=buf.sampleRate,ceil=Math.pow(10,ceilDb/20),la=Math.max(1,Math.round(0.005*sr)),rel=Math.exp(-1/(0.08*sr)),ch=[],i,c;
  for(c=0;c<C;c++)ch.push(buf.getChannelData(c));
  var req=new Float32Array(n);for(i=0;i<n;i++){var m=0;for(c=0;c<C;c++){var v=ch[c][i];if(v<0)v=-v;if(v>m)m=v;}m*=g;req[i]=m>ceil?ceil/m:1;}
  var w=new Float32Array(n),dq=new Int32Array(n),h=0,t=0;
  for(i=n-1;i>=0;i--){while(t>h&&req[dq[t-1]]>=req[i])t--;dq[t++]=i;while(dq[h]>i+la)h++;w[i]=req[dq[h]];}
  var prev=1;for(i=0;i<n;i++){var r=1-(1-prev)*rel,x=w[i]<r?w[i]:r;w[i]=x;prev=x;}
  var out=ac().createBuffer(C,n,sr),oc=[];for(c=0;c<C;c++)oc.push(out.getChannelData(c));
  var sum=0;for(i=0;i<n;i++){sum+=w[i];if(i>=la+1)sum-=w[i-la-1];var s=sum/Math.min(i+1,la+1)*g;for(c=0;c<C;c++)oc[c][i]=ch[c][i]*s;}
  return out;}
/* bring the song to a loudness target (LUFS) with peaks held at −1 dBFS */
function lvMasterTo(buf,target){var lu=lvKWeightLufs(buf);if(lu==null)return {buf:buf,lu:null,pk:lvPeakDb(buf)};var g=Math.pow(10,(target-lu)/20),out=buf,l2=lu;
  for(var it=0;it<4;it++){out=lvLimit(buf,g,-1);l2=lvKWeightLufs(out);if(l2==null||Math.abs(l2-target)<0.3)break;g*=Math.pow(10,(target-l2)/20);}
  return {buf:out,lu:l2,pk:lvPeakDb(out)};}
/* trim the silent end of the reverb tail, with a short fade */
function lvTrimTail(buf){var C=buf.numberOfChannels,n=buf.length,sr=buf.sampleRate,th=Math.pow(10,-70/20),end=0;for(var c=0;c<C;c++){var d=buf.getChannelData(c);for(var i=n-1;i>end;i--)if(d[i]>th||d[i]<-th){end=i;break;}}
  end=Math.min(n,end+Math.round(0.2*sr));var f=Math.min(end,Math.round(0.01*sr)),out=ac().createBuffer(C,Math.max(1,end),sr);
  for(var c2=0;c2<C;c2++){var a=buf.getChannelData(c2),o=out.getChannelData(c2);o.set(a.subarray(0,end));for(var k=0;k<f;k++)o[end-1-k]*=k/f;}return out;}
/* fold everything after the loop end back onto its start, so the loop plays seamlessly */
function lvWrapTail(buf,len){var n=Math.min(buf.length,len),out=ac().createBuffer(buf.numberOfChannels,n,buf.sampleRate);for(var c=0;c<buf.numberOfChannels;c++){var s=buf.getChannelData(c),d=out.getChannelData(c);d.set(s.subarray(0,n));for(var i=n;i<s.length;i++)d[(i-n)%n]+=s[i];}return out;}

/* MP3 (320 kbps) — the encoder file loads only when you pick MP3 */
var LV_LAME=null;function lvLoadLame(){if(window.lamejs)return Promise.resolve();if(LV_LAME)return LV_LAME;
  return LV_LAME=new Promise(function(res,rej){var sc=document.createElement("script");sc.src="/live/vendor/lame.min.js?v=1";sc.onload=function(){window.lamejs?res():rej(new Error("mp3"));};sc.onerror=function(){LV_LAME=null;rej(new Error("mp3"));};document.head.appendChild(sc);});}
function lvMp3(buf,onPct){return lvLoadLame().then(function(){return new Promise(function(res){var sr=buf.sampleRate,C=Math.min(2,buf.numberOfChannels),enc=new lamejs.Mp3Encoder(C,sr,320),L=buf.getChannelData(0),R=C>1?buf.getChannelData(1):L,blk=1152,chunks=[],l16=new Int16Array(blk),r16=new Int16Array(blk),i=0;
  var q=function(v){v=v<-1?-1:v>1?1:v;return v<0?v*32768:v*32767;};
  (function step(){var stop=Math.min(L.length,i+blk*300);for(;i<stop;i+=blk){var m=Math.min(blk,L.length-i);for(var j=0;j<m;j++){l16[j]=q(L[i+j]);r16[j]=q(R[i+j]);}var d=C>1?enc.encodeBuffer(l16.subarray(0,m),r16.subarray(0,m)):enc.encodeBuffer(l16.subarray(0,m));if(d.length)chunks.push(new Int8Array(d));}
    if(onPct)onPct(Math.round(100*i/L.length));if(i<L.length){setTimeout(step,0);return;}var e=enc.flush();if(e.length)chunks.push(new Int8Array(e));res(new Blob(chunks,{type:"audio/mpeg"}));})();});});}

function lvMidiTracks(S){var tracks=[];S.tracks.forEach(function(t){if(t.type!=="midi")return;var notes=[],drum=t.inst&&t.inst.indexOf("dr:")===0;t.arr.forEach(function(x){if(x.on===false)return;var c=x.clip,L=Math.max(0.0625,c.len);for(var b=x.start-(x.off||0);b<x.start+x.len;b+=L){c.notes.forEach(function(n){var s=b+n.s;if(n.s>=L||s<x.start||s>=x.start+x.len)return;notes.push({t:s,dur:Math.min(n.d,x.start+x.len-s),note:n.m+(c.trans||0),ch:drum?9:0,vel:n.v||100});});}});if(notes.length)tracks.push({id:t.id,name:t.name,notes:notes});});return tracks;}
function lvFileName(s){return String(s||"Song").replace(/[\\/:*?"<>|]+/g,"").replace(/\s+/g," ").trim().slice(0,48)||"Song";}
function lvExpSave(blob,name){if(typeof swShareFile==="function")swShareFile(blob,name);else blobDownload(blob,name,blob.type);}

/* the export itself: k = "song" | "stems" | "loop" */
function lvExportRun(k,o,say){var S=LV.set,nm=lvFileName(S.name);
  if(k==="loop"){var lp=S.loop&&S.loop.l>0?[S.loop.s,S.loop.s+S.loop.l]:null;if(!lp)return Promise.reject(new Error("Set the loop brace in the Arrangement first."));say("Rendering the loop…");
    return lvRenderMix(lp[0],lp[1],48000,{master:true}).then(function(buf){var n=Math.round((lp[1]-lp[0])*60/S.bpm*48000),out=lvWrapTail(buf,n),f=nm+" - loop "+S.bpm+" BPM.wav";lvExpSave(new Blob([lvWavEncode(out,24,1)],{type:"audio/wav"}),f);return f+" — "+out.duration.toFixed(2)+" s, loops seamlessly. In Ableton, set the clip to "+S.bpm+" BPM.";});}
  var rg=lvExportRange(false);if(!rg)return Promise.reject(new Error("Nothing in the Arrangement yet — put some clips on the timeline first."));
  if(k==="song"){say("Rendering the song…");var tgt=o.loud==="stream"?-14:-10;
    return lvRenderMix(rg[0],rg[1],44100,{master:true}).then(function(buf){say("Mastering…");var m=lvMasterTo(lvTrimTail(buf),tgt),info=m.buf.duration.toFixed(1)+" s · "+(m.lu!=null?m.lu.toFixed(1):"–")+" LUFS · peak "+m.pk.toFixed(1)+" dBFS";
      if(o.fmt==="mp3"){say("Making the MP3…");return lvMp3(m.buf,function(p){say("Making the MP3… "+p+"%");}).then(function(b){lvExpSave(b,nm+".mp3");return nm+".mp3 — "+info;}).catch(function(e){throw new Error(e&&e.message==="mp3"?"Couldn't load the MP3 maker — check your connection, or export WAV.":"Couldn't make the MP3.");});}
      lvExpSave(new Blob([lvWavEncode(m.buf,16,1)],{type:"audio/wav"}),nm+".wav");return nm+".wav — "+info;});}
  /* stems: every track that plays, one at a time, same length, from bar 1 */
  var tr=S.tracks.filter(function(t){return t.on!==false&&t.arr.some(function(x){return x.on!==false;});});if(!tr.length)return Promise.reject(new Error("Nothing in the Arrangement yet."));
  var files=[],i=0,pad=function(n){return (n<10?"0":"")+n;};
  var next=function(){if(i>=tr.length)return Promise.resolve();var t=tr[i++];say("Stem "+i+" of "+tr.length+": "+t.name+"…");
    return lvRenderMix(rg[0],rg[1],48000,{solo:t.id,master:false}).then(function(b){files.push({name:pad(i)+" "+lvFileName(t.name)+".wav",bytes:new Uint8Array(lvWavEncode(b,24,1))});return next();});};
  return next().then(function(){say("Full mix…");return lvRenderMix(rg[0],rg[1],48000,{master:true});}).then(function(b){files.unshift({name:"00 Full mix.wav",bytes:new Uint8Array(lvWavEncode(b,24,1))});
    lvMidiTracks(S).forEach(function(T){var j=tr.findIndex(function(x){return x.id===T.id;});files.push({name:(j>=0?pad(j+1)+" ":"")+lvFileName(T.name)+".mid",bytes:new Uint8Array(midiFileMulti(S.bpm,[T]))});});
    var txt="Tempo: "+S.bpm+" BPM\nSample rate: 48 kHz, 24-bit WAV\nEvery file starts at bar 1 — drop them all into Ableton or Logic at the same spot and they line up.\nStems carry their own reverb/delay sends; no master processing.\n00 Full mix.wav is the whole song through the master, for reference.\n";
    files.push({name:"Read me.txt",bytes:new TextEncoder().encode(txt)});
    var z=zipStore(files),f=nm+" - stems "+S.bpm+" BPM.zip";lvExpSave(new Blob([z],{type:"application/zip"}),f);return f+" — "+tr.length+" stems + full mix"+(files.some(function(x){return /\.mid$/.test(x.name);})?" + MIDI":"")+".";});}

function lvExportOpen(pick){var o=Object.assign({k:"song",fmt:"wav",loud:"full"},load("mjk-lvexp2",{}));if(pick)o.k=pick;
  var m=document.createElement("div");m.className="lvModal lvExp";m.id="lvExpM";
  var opt=function(k,b,s){return '<button class="opt'+(o.k===k?" on":"")+'" data-ek="'+k+'"><b>'+b+'</b><span>'+s+'</span></button>';};
  var chip=function(g,v,t){return '<button class="lvB'+(o[g]===v?" on":"")+'" data-eg="'+g+'" data-ev="'+v+'">'+t+'</button>';};
  function draw(){m.innerHTML='<div class="bx"><h4>Export</h4><div class="ch">'+
    opt("song","Finished song","One file to share or release — mastered and ready to play anywhere.")+
    opt("stems","Stems for Ableton or Logic","A zip with every track as its own WAV (24-bit, no master), all starting at bar 1, plus MIDI.")+
    opt("loop","Loop","Just the loop brace, as a WAV that loops seamlessly.")+'</div>'+
    (o.k==="song"?'<div class="row"><i>Format</i>'+chip("fmt","wav","WAV")+chip("fmt","mp3","MP3")+'</div><div class="row"><i>Loudness</i>'+chip("loud","full","Full (−10 LUFS)")+chip("loud","stream","Streaming (−14 LUFS)")+'</div>':'')+
    '<div class="res" id="exRes"></div><div class="go"><button class="lvB" id="exC">Cancel</button><button class="lvB on" id="exGo">Export</button></div></div>';
    m.querySelectorAll("[data-ek]").forEach(function(b){b.onclick=function(){o.k=b.dataset.ek;save("mjk-lvexp2",o);draw();};});
    m.querySelectorAll("[data-eg]").forEach(function(b){b.onclick=function(){o[b.dataset.eg]=b.dataset.ev;save("mjk-lvexp2",o);draw();};});
    m.querySelector("#exC").onclick=function(){m.remove();};
    var go=m.querySelector("#exGo"),res=m.querySelector("#exRes"),say=function(t){res.textContent=t;};
    go.onclick=function(){if(go.disabled)return;go.disabled=true;lvExportRun(o.k,o,say).then(function(t){say("✓ "+t);}).catch(function(e){say(e&&e.message||"Couldn't export.");}).then(function(){go.disabled=false;});};}
  m.onclick=function(e){if(e.target===m)m.remove();};document.getElementById("lv").appendChild(m);draw();}

/* File menu items point here; "Save mixdown to My clips" keeps working as before */
(function(){var old=lvExport;lvExport=function(loop,toClips){if(toClips)return old(loop,toClips);lvExportOpen(loop?"loop":"song");};})();
