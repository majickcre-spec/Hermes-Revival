/* part 11: ➜ Studio — sounds, kits and vocals sent from the rest of the app land on new tracks at bar 1.
   The other screens drop a small note in localStorage "lv-inbox" (the audio itself is already in this device's storage);
   Studio picks the notes up when it opens. Also: the "Sampler kit" instrument — your Sampler pads (trims, envelope, layer) played from MIDI notes 36 and up. */
function lvInboxTake(){var l=[];try{l=JSON.parse(localStorage.getItem("lv-inbox")||"[]");localStorage.removeItem("lv-inbox");}catch(e){}return Array.isArray(l)?l:[];}
function lvHasContent(S){return S.tracks.some(function(t){return t.arr.length||t.slots.some(Boolean);});}
/* the kit's samples live in this device's storage under their own keys */
function lvKitKeys(S){var k=[];S.tracks.forEach(function(t){(t.kitPads||[]).forEach(function(p){if(!p)return;k.push(p.key);if(p.layKey)k.push(p.layKey);});});return k;}
function lvKitPreload(S){return Promise.all(lvKitKeys(S||LV.set).map(function(k){return lvLoadAudio(k).catch(function(){return null;});}));}
(function(){var oP=lvPreload;lvPreload=function(){oP();try{lvKitPreload(LV.set);}catch(e){}};
  var oR=lvRenderOffline;lvRenderOffline=function(a,b){return lvKitPreload(LV.set).then(function(){return oR(a,b);});};
  var oM=lvRenderMix;lvRenderMix=function(a,b,sr,o){return lvKitPreload(LV.set).then(function(){return oM(a,b,sr,o);});};
  var oN=lvInstName;lvInstName=function(k){return k&&k.indexOf("kit:")===0?"Sampler kit":oN(k);};
  var oPlay=lvPlayNote;lvPlayNote=function(X,t,m,when,dur,vel){if(!t.inst||t.inst.indexOf("kit:")!==0)return oPlay(X,t,m,when,dur,vel);
    var T=X.M.tr[t.id],pd=(t.kitPads||[])[m-36];if(!T||!pd)return;var buf=LVB[pd.key];if(!buf){lvLoadAudio(pd.key);return;}
    var p=Object.assign({},pd,{buf:buf,lay:null});if(pd.lay&&pd.layKey){var lb=LVB[pd.layKey];if(lb)p.lay=Object.assign({},pd.lay,{buf:lb});else lvLoadAudio(pd.layKey);}
    sampVoice(X.a,T.in,p,when,Math.max(0.05,Math.min(1,(vel||100)/127)));};
  var oB=lvInstBody;lvInstBody=function(box,t){if(!t.inst||t.inst.indexOf("kit:")!==0)return oB(box,t);
    box.innerHTML='<div style="font-size:10px;color:#9a9a9a;width:100%">Your Sampler pads — MIDI note 36 (C1) is pad 1. Tap one to hear it.</div>'+(t.kitPads||[]).map(function(p,i){return p?'<button class="lvB" data-kp="'+i+'" style="min-height:28px">'+(i+1)+' · '+lvEsc(p.name)+(p.lay?' +':'')+'</button>':'';}).join("");
    box.style.maxWidth="min(320px,calc(100vw - 40px))";box.querySelectorAll("[data-kp]").forEach(function(b){b.onclick=function(){unlockAudio();lvPlayNote(lvLiveX(),t,36+(+b.dataset.kp),ac().currentTime+0.02,0.5,110);};});};
  var oD=lvDevView;lvDevView=function(body,t){oD(body,t);if(!t.inst||t.inst.indexOf("kit:")!==0)return;var sel=document.getElementById("dvInst");if(sel&&!sel.querySelector('option[value="'+t.inst+'"]')){var og=document.createElement("optgroup");og.label="From the Sampler";var op=document.createElement("option");op.value=t.inst;op.textContent=t.name||"Sampler kit";og.appendChild(op);sel.insertBefore(og,sel.firstChild);sel.value=t.inst;}};
  var oMT=lvMidiTracks;lvMidiTracks=function(S){var r=oMT(S);r.forEach(function(T){var t=S.tracks.find(function(x){return x.id===T.id;});if(t&&t.inst&&t.inst.indexOf("kit:")===0)T.notes.forEach(function(n){n.ch=9;});});return r;};
  var oItems=lvBrowserItems;lvBrowserItems=function(){var l=oItems();l.forEach(function(c){if(c[0]==="Clips")c[0]="From my app";});return l;};
  var oOpen=window.lvOpen;window.lvOpen=lvOpen=function(){oOpen.apply(this,arguments);lvInboxRun();};})();

/* place what arrived: each item on its own new track at bar 1 */
function lvInboxRun(){var items=lvInboxTake();if(!items.length||!LV.set)return;var S=LV.set,names=[],first=!lvHasContent(S),jobs=[];lvCommit("From my app");
  var newTrack=function(type,inst,name){var t=lvNewTrack(type,inst,S.tracks.length);t.name=String(name||"Track").slice(0,40);lvFixSlots(S,t);S.tracks.push(t);return t;};
  items.forEach(function(it){
    if(it.k==="kit"){if(first&&it.bpm)S.bpm=it.bpm;var t=newTrack("midi","kit:"+lvId(),it.name||"Sampler kit");t.kitPads=it.pads||[];
      var c=lvNewClip("midi",4,it.name||"Sampler beat");(it.grid||[]).forEach(function(row,i){(row||[]).forEach(function(on,st){if(on)c.notes.push({s:st*0.25,d:0.25,m:36+i,v:100});});});
      t.arr.push({id:lvId(),start:0,len:16,off:0,on:true,clip:c});names.push(t.name);return;}
    if(it.k==="clip"||it.k==="audio"){if(first&&it.bpm)S.bpm=it.bpm;var key=it.key||("clip-"+it.id),nm=it.name||"Sound";
      jobs.push(lvLoadAudio(key).then(function(b){if(!b)return;var at=it.at||0,beats=Math.max(0.25,Math.round(b.duration*S.bpm/60*4)/4),t=newTrack("audio",null,nm),c=lvNewClip("audio",beats,nm);c.warp=false;c.audio={key:key,bpm:S.bpm,dur:b.duration,beats:beats};
        if(it.vol!=null)t.vol=it.vol;t.arr.push({id:lvId(),start:at,len:beats,off:0,on:true,clip:c});names.push(nm);}));}});
  Promise.all(jobs).then(function(){LV.view="arr";LV.sel.t=Math.max(0,S.tracks.length-1);lvPreload();lvEngineSync();lvSave();lvRender();
    lvStatus(names.length?"Added on new track"+(names.length>1?"s":"")+": "+names.join(", ")+" — at bar 1.":"");
    var m=document.createElement("div");m.className="lvToast";m.textContent=names.length?"➜ "+names.join(", ")+" — on "+(names.length>1?"new tracks":"a new track")+" at bar 1":"Nothing could be added.";document.getElementById("lv")&&document.getElementById("lv").appendChild(m);setTimeout(function(){m.remove();},4000);});}
window.LV_CSS2=(window.LV_CSS2||"")+'.lvToast{position:absolute;left:50%;top:56px;transform:translateX(-50%);z-index:40;background:#ffa529;color:#1b1b1b;font-weight:700;padding:8px 14px;border-radius:8px;box-shadow:0 6px 20px rgba(0,0,0,.5);max-width:calc(100vw - 24px);text-align:center}';
