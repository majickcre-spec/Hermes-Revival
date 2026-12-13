/* part 12: the Master channel gets its own effects (what the Mixing Station did, now in Studio): tap "Master" to open it;
   "✨ Mastering chain" adds a gentle EQ, glue compression and warmth in one tap — the master limiter and the loudness meter are always there.
   Also "My sounds" in the browser: everything you saved in your Sound Library (Sound Catcher saves land there). */
function lvMasterDevs(S){S=S||LV.set;if(!S.master)S.master={vol:0};var m=S.master;if(!m.devs)m.devs=[];if(!m.auto)m.auto={};m.id="M";m.name="Master";return m;}
function lvMasterChain(M,S){var a=M.a,m=lvMasterDevs(S);try{M.masterIn.disconnect();}catch(e){}(M.mDevs||[]).forEach(function(D){try{D.out.disconnect();}catch(e){}(D.osc||[]).forEach(function(o){try{o.stop();}catch(e){}});});M.mDevs=[];
  var last=M.masterIn;m.devs.forEach(function(d){if(d.on===false)return;var D=lvDevBuild(a,d,S.bpm);D.id=d.id;last.connect(D.in);last=D.out;M.mDevs.push(D);});last.connect(M.masterF);M.msig=lvChainSig(m);}
(function(){var oB=lvMixBuild;lvMixBuild=function(a,S,dest){var M=oB(a,S,dest);try{lvMasterChain(M,S);}catch(e){}return M;};
  var oP=lvMixParams;lvMixParams=function(M,S){oP(M,S);var m=lvMasterDevs(S);if(M.msig!==lvChainSig(m))lvMasterChain(M,S);(M.mDevs||[]).forEach(function(D){var d=m.devs.find(function(x){return x.id===D.id;});if(d)D.set(Object.assign(lvDevDefaults(d.type),d.p),S.bpm);});};
  /* tap Master (Session column head, Arrangement lane name, or its mixer strip) to see its effects */
  var selM=function(){LV.sel.ret="M";LV.detail="dev";if(LV.detH<60)LV.detH=240;lvRender();};
  var oS=lvRenderSession;lvRenderSession=function(){oS();var h=document.querySelector(".lvCol.mst .lvTH");if(h){h.style.cursor="pointer";h.classList.toggle("sel",LV.sel.ret==="M");h.title="Master effects";h.onclick=selM;}};
  var oA=lvRenderArr;lvRenderArr=function(){oA();var lanes=document.querySelectorAll(".lvLane"),ln=lanes[LV.set.tracks.length+LV.set.returns.length];if(!ln)return;var nm=ln.querySelector(".nm");if(!nm)return;nm.style.cursor="pointer";nm.title="Master effects";nm.classList.toggle("rsel",LV.sel.ret==="M");nm.onclick=selM;};
  var oD=lvRenderDetail;lvRenderDetail=function(){if(LV.sel.ret!=="M"){oD();return;}var m=lvMasterDevs(),d=document.getElementById("lvDet");if(!d){oD();return;}d.style.height=LV.detH<60?"auto":LV.detH+"px";
    d.innerHTML='<div class="lvDetBar" id="lvDetBar"><button class="lvB on">Devices</button><span style="margin-left:6px;color:#bbb">Master</span><span class="lvSp"></span>'+(m.devs.length?'':'<button class="lvB" id="lvMChain" title="Adds EQ Three, Glue Compressor and Saturator, set gently">✨ Mastering chain</button>')+'<button class="lvB" id="lvDH">'+(LV.detH<60?"▴":"▾")+'</button></div>'+(LV.detH>=60?'<div class="lvDetBody" id="lvDetBody"></div>':'');
    document.getElementById("lvDH").onclick=function(){LV.detH=LV.detH<60?240:40;lvRenderDetail();};
    var mc=document.getElementById("lvMChain");if(mc)mc.onclick=function(){lvCommit("Mastering chain");var add=function(type,p){m.devs.push({id:lvId(),type:type,on:true,p:Object.assign(lvDevDefaults(type),p)});};
      add("eq3",{lo:0,mid:-0.5,hi:1.5});add("glue",{th:-14,ratio:0,att:5,rel:2,make:2,mix:100}); /* att 5 = 10 ms, rel 2 = 0.4 s (the glue picks from lists) */add("sat",{drive:3,type:1,out:-2,mix:35});lvMixParams(lvEngine(),LV.set);lvSave();lvRender();lvStatus("Mastering chain on the Master: EQ, glue compression, warmth. The limiter keeps peaks under 0 dB.");};
    var body=document.getElementById("lvDetBody");if(body)lvDevView(body,m);};
  /* browser: My sounds */
  var oI=lvBrowserItems;lvBrowserItems=function(){var l=oI(),mine=(typeof sndList==="function"?sndList():[]).map(function(s){return {k:"snd",v:s.id,n:s.name,c:s};});var at=l.findIndex(function(c){return c[0]==="Samples";});l.splice(at<0?l.length:at,0,["My sounds",mine]);return l;};
  var oPv=lvBrowserPreview;lvBrowserPreview=function(it){if(it.k!=="snd")return oPv(it);unlockAudio();sndDecodeId(it.v).then(function(b){if(!b)return;var a=ac(),s=a.createBufferSource(),g=a.createGain();g.gain.value=0.8;s.buffer=b;s.connect(g);g.connect(a.destination);s.start();s.stop(a.currentTime+Math.min(8,b.duration));});};
  var oU=lvBrowserUse;lvBrowserUse=function(it,target){if(it.k!=="snd")return oU(it,target);var key="lv-s-"+it.v;
    idbGet(sndKey(it.v)).then(function(blob){if(!blob){lvStatus("Couldn’t load that sound.");return;}return idbPut(key,blob).then(function(){delete LVB[key];delete LVBload[key];return lvLoadAudio(key);}).then(function(b){if(!b){lvStatus("Couldn’t read that sound.");return;}
      var S=LV.set;lvCommit("Add "+it.n);var beats=Math.max(0.25,Math.round(b.duration*S.bpm/60*4)/4),c=lvNewClip("audio",beats,it.n);c.warp=false;c.audio={key:key,bpm:S.bpm,dur:b.duration,beats:beats};
      var t=lvSelTrack();if(!t||t.type!=="audio"||(target&&target.t==null&&LV.view!=="arr")){t=lvNewTrack("audio",null,S.tracks.length);t.name=it.n;lvFixSlots(S,t);S.tracks.push(t);}
      if(LV.view==="arr"||(target&&target.arrStart!=null)){t.arr.push({id:lvId(),start:target&&target.arrStart!=null?target.arrStart:Math.max(0,+LV.insert||0),len:beats,off:0,on:true,clip:c});}
      else{var si=LV.sel.s||0;if(t.slots[si])si=t.slots.findIndex(function(x){return !x;});if(si<0){S.scenes.push({id:lvId(),name:""});S.tracks.forEach(function(x){lvFixSlots(S,x);});si=S.scenes.length-1;}t.slots[si]=c;LV.sel.s=si;}
      LV.sel.t=S.tracks.indexOf(t);lvEngineSync();lvSave();lvRender();lvStatus("“"+it.n+"” added.");});});};})();
