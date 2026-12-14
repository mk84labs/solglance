const C=(a,r,g,b)=>`rgba(${r},${g},${b},${a/255})`;
const R=[12,21,30,39,48];
const SIZES=[2.2,3.4,3.6,3,4.8];
const LIGHT=[C(255,222,214,204),C(255,255,240,200),C(255,190,230,255),C(255,255,196,160),C(255,255,232,200)];
const DARK=[C(255,140,128,120),C(255,214,170,100),C(255,40,112,220),C(255,210,82,56),C(255,196,150,108)];
const GLOW=[C(40,220,210,200),C(55,255,220,150),C(60,110,170,255),C(50,255,120,90),C(45,255,210,160)];
const KEl=[
[0.20563593,0.00001906,252.25032350,149472.67411175,77.45779628,0.16047689],
[0.00677672,-0.00004107,181.97909950,58517.81538729,131.60246718,0.00268329],
[0.01671123,-0.00004392,100.46457166,35999.37244981,102.93768193,0.32327364],
[0.09339410,0.00007882,-4.55343205,19140.30268499,-23.94362959,0.44441088],
[0.04838624,-0.00013253,34.39644051,3034.74612775,14.72847983,0.21252668]
];
const PD=['۰','۱','۲','۳','۴','۵','۶','۷','۸','۹'];
const DIGITS_EN=['0','1','2','3','4','5','6','7','8','9'];
const pad2=n=>String(n).padStart(2,'0');
function zoneNow(tz){
  const d=new Date();
  if(!tz) return {h:d.getHours(),m:d.getMinutes(),s:d.getSeconds(),ms:d.getMilliseconds()};
  try{
    const parts={};
    const fmt=new Intl.DateTimeFormat('en-GB',{timeZone:tz,hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'});
    for(const p of fmt.formatToParts(d)) parts[p.type]=p.value;
    return {h:Number(parts.hour)%24,m:Number(parts.minute),s:Number(parts.second),ms:d.getMilliseconds()};
  }catch(e){ return {h:d.getHours(),m:d.getMinutes(),s:d.getSeconds(),ms:d.getMilliseconds()}; }
}
const toFa=s=>s.replace(/[0-9]/g,d=>PD[+d]);
let helioCache={key:'',val:null};
function helio(){
  const now=new Date();
  const key=`${now.getFullYear()}${pad2(now.getMonth()+1)}${pad2(now.getDate())}${pad2(now.getHours())}${pad2(now.getMinutes())}`;
  if(helioCache.key===key) return helioCache.val;
  const d=(Date.now()-Date.UTC(2000,0,1,12,0,0))/86400000;
  const T=d/36525;
  const out=[];
  for(const K of KEl){
    const e=K[0]+K[1]*T;
    const L=K[2]+K[3]*T;
    const w=K[4]+K[5]*T;
    const M=(((L-w)%360+360)%360)*Math.PI/180;
    let E=M;
    for(let i=0;i<8;i++) E=M+e*Math.sin(E);
    const nu=2*Math.atan2(Math.sqrt(1+e)*Math.sin(E/2),Math.sqrt(1-e)*Math.cos(E/2));
    out.push((((nu*180/Math.PI+w)%360)+360)%360);
  }
  out.push((((218.316+13.176396*d)%360)+360)%360);
  helioCache={key,val:out};
  return out;
}
export function mountClock(canvas,opts){
  const getZone=opts&&typeof opts.zone==='function'?opts.zone:()=>null;
  const W=124,H=140;
  canvas.style.width=W+'px';
  canvas.style.height=H+'px';
  const ctx=canvas.getContext('2d');
  // WebView2 can report a 0x0 layout or a 0 devicePixelRatio on its first
  // frame, so the backing store is (re)sized on every draw, not just once.
  function syncCanvasSize(){
    const d=window.devicePixelRatio||1;
    const w=Math.max(1,Math.round(W*d));
    const h=Math.max(1,Math.round(H*d));
    if(canvas.width===w&&canvas.height===h) return;
    canvas.width=w;
    canvas.height=h;
    ctx.setTransform(d,0,0,d,0,0);
  }
  syncCanvasSize();
  const cx=62,cy=58;
  const still=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let stopped=false,lastDraw=0,lastActive=0,raf=0;
  let cellW=0,cellWs=0;
  const shellLayer=document.body.classList.contains('shell-layer');
  const webview=window.chrome&&window.chrome.webview;
  let bridge=null;
  let onBridgeBuffer=null;
  function overlayState(){
    if(!bridge||!webview) return;
    const visible=canvas.isConnected && canvas.offsetParent !== null;
    const r=canvas.getBoundingClientRect();
    const next={
      on:visible,
      x:Math.round(r.x),
      y:Math.round(r.y),
      w:Math.round(r.width),
      h:Math.round(r.height),
      sx:0,
      sy:0
    };
    const prev=bridge.overlay;
    if(!prev||prev.on!==next.on||prev.x!==next.x||prev.y!==next.y||prev.w!==next.w||prev.h!==next.h||prev.sx!==next.sx||prev.sy!==next.sy){
      bridge.overlay=next;
      webview.postMessage({type:'clockOverlay',on:next.on,x:next.x,y:next.y,w:next.w,h:next.h,sx:next.sx,sy:next.sy});
      // Only drop the in-page canvas once the host has a real frame to draw.
      if(next.on&&bridge.copied) canvas.style.visibility='hidden';
    }
  }
  function copyToBridge(){
    if(!bridge||!bridge.buffer||!bridge.seq) return;
    bridge.copyCtx.clearRect(0,0,W,H);
    bridge.copyCtx.drawImage(canvas,0,0,canvas.width,canvas.height,0,0,W,H);
    const src=bridge.copyCtx.getImageData(0,0,W,H).data;
    const dst=new Uint8Array(bridge.buffer,16,W*H*4);
    let s=Atomics.load(bridge.seq,0);
    if((s&1)===0) Atomics.store(bridge.seq,0,s+1);
    for(let i=0;i<src.length;i+=4){
      dst[i]=src[i+2];
      dst[i+1]=src[i+1];
      dst[i+2]=src[i];
      dst[i+3]=src[i+3];
    }
    Atomics.store(bridge.seq,0,Atomics.load(bridge.seq,0)+1);
    bridge.copied=true;
    if(bridge.overlay&&bridge.overlay.on) canvas.style.visibility='hidden';
  }
  if(shellLayer&&webview){
    const copyCanvas=document.createElement('canvas');
    copyCanvas.width=W;
    copyCanvas.height=H;
    const copyCtx=copyCanvas.getContext('2d',{willReadFrequently:true});
    bridge={buffer:null,seq:null,copyCanvas,copyCtx,overlay:null,copied:false,tries:0};
    onBridgeBuffer=(e)=>{
      const buf=e&&e.getBuffer&&e.getBuffer();
      if(!buf) return;
      bridge.buffer=buf;
      bridge.seq=new Int32Array(buf,0,1);
      bridge.overlay=null;
      // The DOM canvas stays visible until the first frame actually lands in
      // the shared buffer: a launch where the host misses the handshake must
      // never leave the card with no clock at all.
      nudge();
      overlayState();
    };
    webview.addEventListener('sharedbufferreceived',onBridgeBuffer);
    requestBridge();
  }
  function requestBridge(){
    if(stopped||!bridge||!webview||bridge.buffer) return;
    webview.postMessage({type:'clockBridge'});
    if(bridge.tries<20){
      bridge.tries++;
      setTimeout(requestBridge,400);
    }
  }
  function measure(){
    const list=document.documentElement.lang==='fa'?PD:DIGITS_EN;
    ctx.font='400 15px Vazirmatn, "Segoe UI", sans-serif';
    let w=0;
    for(const d of list){const m=ctx.measureText(d).width;if(m>w)w=m;}
    cellW=w;
    ctx.font='400 12px Vazirmatn, "Segoe UI", sans-serif';
    let ws=0;
    for(const d of list){const m=ctx.measureText(d).width;if(m>ws)ws=m;}
    cellWs=ws;
  }
  function softGlow(x,y,rad,color){
    const g=ctx.createRadialGradient(x,y,0,x,y,rad);
    g.addColorStop(0,color);
    g.addColorStop(1,'rgba(0,0,0,0)');
    ctx.fillStyle=g;
    ctx.beginPath();
    ctx.arc(x,y,rad,0,Math.PI*2);
    ctx.fill();
  }
  function planet(x,y,r,light,dark,glow){
    softGlow(x,y,r+4,glow);
    const fx=x-0.35*r,fy=y-0.4*r;
    const g=ctx.createRadialGradient(fx,fy,0,x,y,r);
    g.addColorStop(0,light);
    g.addColorStop(1,dark);
    ctx.fillStyle=g;
    ctx.beginPath();
    ctx.arc(x,y,r,0,Math.PI*2);
    ctx.fill();
  }
  function draw(){
    syncCanvasSize();
    const dark=document.body.classList.contains('shell-layer')||document.documentElement.getAttribute('data-theme')!=='light';
    measure();
    const conv=s=>document.documentElement.lang==='fa'?toFa(s):s;
    const zn=zoneNow(getZone());
    const ms=zn.ms;
    const hour=zn.h,minute=zn.m;
    const t=hour*3600+minute*60+zn.s+(still?0:ms/1000);
    const sec=zn.s+(still?0:ms/1000);
    ctx.clearRect(0,0,W,H);
    ctx.lineWidth=0.8;
    for(let i=0;i<R.length;i++){
      ctx.strokeStyle=dark
        ? (i===4?C(42,215,225,255):C(28,215,225,255))
        : (i===4?C(115,30,70,100):C(71,30,70,100));
      ctx.beginPath();
      ctx.arc(cx,cy,R[i],0,Math.PI*2);
      ctx.stroke();
    }
    ctx.fillStyle=dark?C(150,236,226,200):C(153,30,80,110);
    const d4=R[4]+4.5;
    for(const [dx,dy] of [[d4,0],[-d4,0],[0,d4],[0,-d4]]){
      ctx.beginPath();
      ctx.arc(cx+dx,cy+dy,1.2,0,Math.PI*2);
      ctx.fill();
    }
    ctx.lineCap='round';
    const aM=(minute+sec/60)/60*Math.PI*2-Math.PI/2;
    ctx.strokeStyle=dark?C(215,250,252,255):C(230,35,70,100);
    ctx.lineWidth=1.3;
    ctx.beginPath();
    ctx.moveTo(cx,cy);
    ctx.lineTo(cx+Math.cos(aM)*48,cy+Math.sin(aM)*48);
    ctx.stroke();
    const aH=((hour%12)+minute/60)/12*Math.PI*2-Math.PI/2;
    ctx.strokeStyle=dark?C(225,255,214,130):C(166,35,70,100);
    ctx.lineWidth=2.6;
    ctx.beginPath();
    ctx.moveTo(cx,cy);
    ctx.lineTo(cx+Math.cos(aH)*26.5,cy+Math.sin(aH)*26.5);
    ctx.stroke();
    const pulse=still?0.5:(0.5+0.5*Math.sin(t*1.2));
    softGlow(cx,cy,12,C(55+25*pulse,255,176,90));
    planet(cx,cy,5.8,C(255,255,248,205),C(255,250,140,60),C(0,0,0,0));
    const h=helio();
    for(let i=0;i<5;i++){
      const a=-h[i]*Math.PI/180;
      const x=cx+Math.cos(a)*R[i];
      const y=cy+Math.sin(a)*R[i];
      planet(x,y,SIZES[i],LIGHT[i],DARK[i],GLOW[i]);
      if(i===2){
        const am=-h[5]*Math.PI/180;
        const mx=x+Math.cos(am)*6.5;
        const my=y+Math.sin(am)*6.5;
        ctx.fillStyle=dark?C(220,228,230,238):C(230,70,95,120);
        ctx.beginPath();
        ctx.arc(mx,my,2,0,Math.PI*2);
        ctx.fill();
      }
    }
    const aS=sec/60*Math.PI*2-Math.PI/2;
    const day=hour>=6&&hour<17;
    const accS=day
      ? (dark?C(255,255,214,140):C(217,30,140,120))
      : (dark?C(255,150,228,255):C(255,60,90,170));
    const sx=cx+Math.cos(aS)*R[4];
    const sy=cy+Math.sin(aS)*R[4];
    softGlow(sx,sy,4,day
      ? (dark?C(110,255,214,140):C(128,60,200,170))
      : (dark?C(110,150,228,255):C(191,80,130,230)));
    ctx.fillStyle=dark?C(235,255,255,255):C(255,30,60,90);
    ctx.beginPath();
    ctx.arc(sx,sy,2.2,0,Math.PI*2);
    ctx.fill();
    const py=cy+54,ph=21,pr=10.5,pad=20,gap=5;
    const hhW=cellW*2,mmW=cellW*2,ssW=cellWs*2;
    ctx.font='300 15px Vazirmatn, "Segoe UI", sans-serif';
    const colonW=ctx.measureText(':').width;
    const pillW=2*pad+hhW+colonW+mmW+gap+ssW;
    const px=cx-pillW/2;
    const pg=ctx.createLinearGradient(0,py,0,py+ph);
    pg.addColorStop(0,dark?C(46,255,255,255):C(20,25,45,70));
    pg.addColorStop(1,dark?C(16,255,255,255):C(10,25,45,70));
    ctx.fillStyle=pg;
    ctx.strokeStyle=dark?C(50,255,255,255):C(46,25,45,70);
    ctx.lineWidth=1;
    ctx.beginPath();
    if(ctx.roundRect) ctx.roundRect(px,py,pillW,ph,pr);
    else {
      ctx.moveTo(px+pr,py);
      ctx.arcTo(px+pillW,py,px+pillW,py+ph,pr);
      ctx.arcTo(px+pillW,py+ph,px,py+ph,pr);
      ctx.arcTo(px,py+ph,px,py,pr);
      ctx.arcTo(px,py,px+pillW,py,pr);
      ctx.closePath();
    }
    ctx.fill();
    ctx.stroke();
    const baseY=py+ph/2+5;
    ctx.textBaseline='alphabetic';
    ctx.textAlign='center';
    const hh=pad2(hour),mm=pad2(minute),ss=pad2(zn.s);
    ctx.font='400 15px Vazirmatn, "Segoe UI", sans-serif';
    ctx.fillStyle=dark?C(250,248,250,255):C(255,25,40,60);
    ctx.shadowColor=dark?'rgba(0,0,0,0.35)':'transparent';
    ctx.shadowOffsetX=dark?1:0;
    ctx.shadowOffsetY=dark?1:0;
    let x=px+pad;
    for(const ch of conv(hh)){ctx.fillText(ch,x+cellW/2,baseY);x+=cellW;}
    const colonAlpha=still?255:(150+105*(0.5+0.5*Math.cos(ms/1000*Math.PI*2)));
    ctx.shadowColor='transparent';
    ctx.shadowOffsetX=0;
    ctx.shadowOffsetY=0;
    ctx.font='300 15px Vazirmatn, "Segoe UI", sans-serif';
    ctx.fillStyle=dark?C(colonAlpha,248,250,255):C(colonAlpha,25,40,60);
    ctx.fillText(':',x+colonW/2,baseY);
    x+=colonW;
    ctx.font='400 15px Vazirmatn, "Segoe UI", sans-serif';
    ctx.fillStyle=dark?C(250,248,250,255):C(255,25,40,60);
    ctx.shadowColor=dark?'rgba(0,0,0,0.35)':'transparent';
    ctx.shadowOffsetX=dark?1:0;
    ctx.shadowOffsetY=dark?1:0;
    for(const ch of conv(mm)){ctx.fillText(ch,x+cellW/2,baseY);x+=cellW;}
    ctx.shadowColor='transparent';
    ctx.shadowOffsetX=0;
    ctx.shadowOffsetY=0;
    x+=gap;
    ctx.font='400 12px Vazirmatn, "Segoe UI", sans-serif';
    ctx.fillStyle=dark?C(218,240,212,215):C(230,45,100,130);
    for(const ch of conv(ss)){ctx.fillText(ch,x+cellWs/2,baseY+2);x+=cellWs;}
    const nowMs=Date.now();
    if(nowMs-lastActive>=1000){
      lastActive=nowMs;
      if(opts&&typeof opts.onActive==='function') opts.onActive();
    }
    if(bridge) copyToBridge();
  }
  function layoutReady(){
    if(!canvas.isConnected) return false;
    const r=canvas.getBoundingClientRect();
    return r.width>0&&r.height>0;
  }
  function nudge(){
    if(stopped||!layoutReady()) return;
    draw();
    lastDraw=Date.now();
  }
  // Leaving Home must drop the host's clock overlay on the same frame, not on
  // the next loop tick.
  function hideNow(){
    ctx.clearRect(0,0,W,H);
    if(!bridge) return;
    if(bridge.overlay&&!bridge.overlay.on) return;
    bridge.overlay={on:false,x:0,y:0,w:0,h:0,sx:0,sy:0};
    webview.postMessage({type:'clockOverlay',on:false,x:0,y:0,w:0,h:0,sx:0,sy:0});
  }
  // Returning to Home puts the clock up on the click frame: draw once and
  // re-send the overlay state instead of waiting for the next loop tick.
  function showNow(){
    if(!layoutReady()) return;
    draw();
    if(!bridge) return;
    if(!bridge.buffer){ bridge.tries=0; requestBridge(); }
    bridge.overlay=null;
    overlayState();
  }
  // setTimeout instead of requestAnimationFrame: the host runs the compositor
  // without a frame-rate limit, and an always-on rAF would redraw continuously.
  function loop(){
    if(stopped) return;
    raf=setTimeout(loop, bridge ? 33 : 16);
    if(!layoutReady()){
      if(bridge) overlayState();
      return;
    }
    if(bridge){
      overlayState();
    } else if(document.hidden){
      return;
    }
    lastDraw=Date.now();
    draw();
  }
  measure();
  if(document.fonts&&document.fonts.ready) document.fonts.ready.then(()=>{ measure(); nudge(); });
  // Schedule the loop before the first paint: a first frame that finds a 0x0
  // layout must never be the end of the animation.
  raf=setTimeout(loop, bridge ? 33 : 16);
  draw();
  lastDraw=Date.now();
  lastActive=Date.now();
  // The widget's WebView2 reports its first layout later; draw the moment the
  // canvas has a real box instead of waiting for a tab switch to settle it.
  let ro=null;
  if(typeof ResizeObserver==='function'){
    ro=new ResizeObserver(()=>nudge());
    ro.observe(canvas);
    if(canvas.parentElement) ro.observe(canvas.parentElement);
  }
  requestAnimationFrame(nudge);
  const onLoad=()=>nudge();
  window.addEventListener('load',onLoad);
  return {
    hide: hideNow,
    show: showNow,
    stop(){
      stopped=true;
      clearTimeout(raf);
      if(ro) ro.disconnect();
      window.removeEventListener('load',onLoad);
      if(webview && onBridgeBuffer){
        webview.removeEventListener('sharedbufferreceived',onBridgeBuffer);
      }
    }
  };
}
