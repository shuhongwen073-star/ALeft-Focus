'use strict';
/* 专注飞行 ALeft Focus — 独立 PWA 版
   零等待原则：动画期间预热地图；点出发立刻计时；地图永远有底图、由糊变清。 */
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const lerp=(a,b,t)=>a+(b-a)*t;
const FAST=clamp(parseFloat(new URLSearchParams(location.search).get('fast'))||1,1,600); // ?fast=60 演示加速
const vibrate=p=>{try{navigator.vibrate&&navigator.vibrate(p)}catch(e){}};
const AIRPORTS=(window.AIRPORTS||[]).slice();
const byCode={}; AIRPORTS.forEach(a=>byCode[a.code]=a);

/* ---------- 持久化状态 ---------- */
const store={
  get(k,d){try{const v=localStorage.getItem('ff_'+k);return v?JSON.parse(v):d}catch(e){return d}},
  set(k,v){try{localStorage.setItem('ff_'+k,JSON.stringify(v))}catch(e){}}
};
const state={
  current: store.get('current','SHA'),
  records: store.get('records',[]),
  visited: store.get('visited',[]),
  screen:'intro',
  mode:'countdown',
  durationMin:90,
  dest:null,
  seat:'12A',
  scene:'学习',
  seatChosen:false,
  flightNo:genFlightNo(),
};
if(!byCode[state.current]) state.current='SHA';
const origin=()=>byCode[state.current];
function genFlightNo(){const L='ABCDEFGHJKLMNPQRSTUVWXYZ';return L[Math.floor(Math.random()*L.length)]+L[Math.floor(Math.random()*L.length)]+String(1000+Math.floor(Math.random()*9000));}
function fullName(a){return a.name.includes('机场')?a.name:a.name+(a.tier===1?'国际机场':'机场');}
function fmtDur(m){m=Math.round(m);if(m<60)return m+'m';const h=Math.floor(m/60),r=m%60;return r?h+'h'+r+'m':h+'h';}

/* ---------- 地理 ---------- */
const R=6371, rad=d=>d*Math.PI/180;
function haversine(a,b){
  const dLat=rad(b.lat-a.lat), dLng=rad(b.lng-a.lng);
  const h=Math.sin(dLat/2)**2+Math.cos(rad(a.lat))*Math.cos(rad(b.lat))*Math.sin(dLng/2)**2;
  return 2*R*Math.asin(Math.sqrt(h));
}
function bearing(a,b){
  const y=Math.sin(rad(b.lng-a.lng))*Math.cos(rad(b.lat));
  const x=Math.cos(rad(a.lat))*Math.sin(rad(b.lat))-Math.sin(rad(a.lat))*Math.cos(rad(b.lat))*Math.cos(rad(b.lng-a.lng));
  return (Math.atan2(y,x)*180/Math.PI+360)%360;
}
function gcPoint(a,b,t){ // 大圆插值
  const p1=rad(a.lat),l1=rad(a.lng),p2=rad(b.lat),l2=rad(b.lng);
  const d=2*Math.asin(Math.sqrt(Math.sin((p2-p1)/2)**2+Math.cos(p1)*Math.cos(p2)*Math.sin((l2-l1)/2)**2));
  if(d<1e-9) return {lat:a.lat,lng:a.lng};
  const A=Math.sin((1-t)*d)/Math.sin(d), B=Math.sin(t*d)/Math.sin(d);
  const x=A*Math.cos(p1)*Math.cos(l1)+B*Math.cos(p2)*Math.cos(l2);
  const y=A*Math.cos(p1)*Math.sin(l1)+B*Math.cos(p2)*Math.sin(l2);
  const z=A*Math.sin(p1)+B*Math.sin(p2);
  return {lat:Math.atan2(z,Math.sqrt(x*x+y*y))*180/Math.PI, lng:Math.atan2(y,x)*180/Math.PI};
}
/* WGS-84 -> GCJ-02（高德瓦片坐标系） */
function wgs2gcj(lat,lng){
  if(lng<72.004||lng>137.8347||lat<0.8293||lat>55.8271) return {lat,lng};
  const a=6378245.0, ee=0.00669342162296594323;
  let dLat=transformLat(lng-105,lat-35), dLng=transformLng(lng-105,lat-35);
  const rLat=lat/180*Math.PI; let magic=Math.sin(rLat); magic=1-ee*magic*magic;
  const sqrtMagic=Math.sqrt(magic);
  dLat=(dLat*180)/((a*(1-ee))/(magic*sqrtMagic)*Math.PI);
  dLng=(dLng*180)/(a/sqrtMagic*Math.cos(rLat)*Math.PI);
  return {lat:lat+dLat,lng:lng+dLng};
  function transformLat(x,y){
    let r=-100+2*x+3*y+0.2*y*y+0.1*x*y+0.2*Math.sqrt(Math.abs(x));
    r+=(20*Math.sin(6*x*Math.PI)+20*Math.sin(2*x*Math.PI))*2/3;
    r+=(20*Math.sin(y*Math.PI)+40*Math.sin(y/3*Math.PI))*2/3;
    r+=(160*Math.sin(y/12*Math.PI)+320*Math.sin(y*Math.PI/30))*2/3;
    return r;
  }
  function transformLng(x,y){
    let r=300+x+2*y+0.1*x*x+0.1*x*y+0.1*Math.sqrt(Math.abs(x));
    r+=(20*Math.sin(6*x*Math.PI)+20*Math.sin(2*x*Math.PI))*2/3;
    r+=(20*Math.sin(x*Math.PI)+40*Math.sin(x/3*Math.PI))*2/3;
    r+=(150*Math.sin(x/12*Math.PI)+300*Math.sin(x/30*Math.PI))*2/3;
    return r;
  }
}
AIRPORTS.forEach(a=>{const g=wgs2gcj(a.lat,a.lng);a.glat=g.lat;a.glng=g.lng;});

/* ---------- 瓦片引擎：单 canvas + 全局缓存 + 父级兜底 ---------- */
const TILE=256;
const tileCache=new Map(); // key -> {img,ok}
const tileQueue=[]; let tileActive=0; const TILE_CONC=24; // 4域名×6连接拉满
let mapStyle='night', terrainOn=false;
const STYLES={
  day:      {label:'日间', filter:'none', sw:'linear-gradient(135deg,#f3efe4,#cfe3d2)'},
  night:    {label:'夜间', filter:'invert(0.92) hue-rotate(185deg) saturate(0.55) brightness(0.92)', sw:'linear-gradient(135deg,#101a2a,#274b63)'},
  satellite:{label:'卫星', filter:'none', sat:true, sw:'linear-gradient(135deg,#2c4a2e,#7a9a5b)'},
  retro:    {label:'复古', filter:'sepia(0.65) saturate(0.75) contrast(0.95) brightness(1.03)', sw:'linear-gradient(135deg,#e8d9b8,#c9a86a)'},
  ocean:    {label:'海蓝', filter:'hue-rotate(28deg) saturate(1.25)', sw:'linear-gradient(135deg,#bfe0f2,#5b93b8)'},
  forest:   {label:'森绿', filter:'hue-rotate(-18deg) saturate(1.35)', sw:'linear-gradient(135deg,#cdeac8,#3d8b4f)'},
  sunset:   {label:'日落', filter:'sepia(0.4) hue-rotate(-22deg) saturate(1.5) brightness(1.02)', sw:'linear-gradient(135deg,#f6c48d,#e07a4a)'},
  violet:   {label:'紫罗', filter:'hue-rotate(72deg) saturate(1.15)', sw:'linear-gradient(135deg,#d9c8f2,#7a5ba6)'},
};
function tileURL(z,x,y,attempt){
  const s=1+(((x+y)+(attempt||0))%4); // 重试换域名，不等死同一台
  if(STYLES[mapStyle]&&STYLES[mapStyle].sat)
    return `https://wprd0${s}.is.autonavi.com/appmaptile?x=${x}&y=${y}&z=${z}&lang=zh_cn&size=1&scl=1&style=6`;
  return `https://webrd0${s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=7&x=${x}&y=${y}&z=${z}`;
}
const tileKey=(z,x,y)=>`${STYLES[mapStyle]&&STYLES[mapStyle].sat?'sat':'std'}/${z}/${x}/${y}`;
function requestTile(z,x,y,priority,onload){
  const n=2**z; x=((x%n)+n)%n;
  if(y<0||y>=n) return null;
  const prio=priority===true?0:priority===false||priority==null?2:priority; // 0可见 1前方/父级 2走廊 3预热
  const k=tileKey(z,x,y);
  let e=tileCache.get(k);
  if(e){ if(onload&&e.ok) onload(); if(onload&&!e.ok)(e.waiters=e.waiters||[]).push(onload);
    if(!e.ok&&e.job&&prio<e.job.prio)e.job.prio=prio; return e; }
  e={img:new Image(),ok:false,waiters:onload?[onload]:[]};
  e.img.crossOrigin='anonymous'; e.img.decoding='async';
  try{e.img.fetchPriority=prio===0?'high':'low';}catch(err){}
  tileCache.set(k,e);
  const job={e,z,x,y,retries:0,prio}; e.job=job;
  let i=tileQueue.length;
  while(i>0&&tileQueue[i-1].prio>prio)i--;
  tileQueue.splice(i,0,job);
  pumpTiles();
  return e;
}
function pumpTiles(){
  while(tileActive<TILE_CONC&&tileQueue.length){
    const job=tileQueue.shift(); tileActive++;
    let settled=false;
    const done=ok=>{
      if(settled)return; settled=true; clearTimeout(watchdog);
      tileActive--;
      if(ok){job.e.ok=true;const w=job.e.waiters||[];job.e.waiters=[];w.forEach(f=>f());}
      else if(job.retries<3){job.retries++;
        setTimeout(()=>{let i=tileQueue.length;while(i>0&&tileQueue[i-1].prio>job.prio)i--;
          tileQueue.splice(i,0,job);pumpTiles();},150*job.retries);}
      else{const w=job.e.waiters||[];job.e.waiters=[];w.forEach(f=>f());}
      pumpTiles();
    };
    // 看门狗：单张超5秒未回就换域名重试，不占连接等死
    const watchdog=setTimeout(()=>{try{job.e.img.src='';}catch(e){} done(false);},5000);
    job.e.img.onload=()=>done(true);
    job.e.img.onerror=()=>done(false);
    job.e.img.src=tileURL(job.z,job.x,job.y,job.retries);
  }
}
/* 预取：走廊采样 + 封顶，返回进度回调 */
function prefetchTiles(list,onProgress,prio){
  let done=0; const total=list.length||1;
  const seen=new Set(); const uniq=[];
  for(const t of list){const k=tileKey(t.z,t.x,t.y);if(!seen.has(k)){seen.add(k);uniq.push(t);}}
  if(!uniq.length){onProgress&&onProgress(1);return;}
  uniq.forEach(t=>{
    const e=tileCache.get(tileKey(t.z,t.x,t.y));
    if(e&&e.ok){done++;onProgress&&onProgress(done/uniq.length);return;}
    requestTile(t.z,t.x,t.y,prio==null?2:prio,()=>{done++;onProgress&&onProgress(done/uniq.length);});
  });
}
function tilesAround(lat,lng,z,radius){
  const p=project(lat,lng,z), cx=Math.floor(p.x/TILE), cy=Math.floor(p.y/TILE), out=[];
  for(let dx=-radius;dx<=radius;dx++)for(let dy=-radius;dy<=radius;dy++)out.push({z,x:cx+dx,y:cy+dy});
  return out;
}
function corridorTiles(a,b,zooms){
  const dist=haversine(a,b), steps=clamp(Math.round(dist/55),4,90), out=[];
  for(let i=0;i<=steps;i++){
    const p=gcPoint(a,b,i/steps), g=wgs2gcj(p.lat,p.lng);
    zooms.forEach((z,zi)=>{ out.push(...tilesAround(g.lat,g.lng,z,zi===0?1:0)); });
  }
  return out.slice(0,1450);
}
function project(lat,lng,z){
  const scale=TILE*2**z, s=Math.sin(rad(clamp(lat,-85,85)));
  return {x:(lng+180)/360*scale, y:(0.5-Math.log((1+s)/(1-s))/(4*Math.PI))*scale};
}
function unproject(x,y,z){
  const scale=TILE*2**z;
  const lng=x/scale*360-180;
  const n=Math.PI-2*Math.PI*y/scale;
  const lat=180/Math.PI*Math.atan(0.5*(Math.exp(n)-Math.exp(-n)));
  return {lat,lng};
}

/* 通用地图视图：中心点(GCJ) + zoom(可小数) + 旋转(弧度) */
class MapView{
  constructor(canvas){
    this.cv=canvas; this.ctx=canvas.getContext('2d');
    this.center={lat:31.2,lng:121.34}; this.zoom=9; this.rotation=0;
    this.anchorY=0.5; this.dirty=true; this.onDraw=null;
  }
  resize(){
    const dpr=clamp(window.devicePixelRatio||1,1,2.5);
    const w=this.cv.clientWidth,h=this.cv.clientHeight;
    if(!w||!h)return;
    if(this.w===w&&this.h===h&&this.cv.width===Math.round(w*dpr))return; // 尺寸没变不重置canvas
    this.w=w;this.h=h;this.dpr=dpr;
    this.cv.width=Math.round(w*dpr); this.cv.height=Math.round(h*dpr);
    this.dirty=true;
  }
  /* 世界像素 -> 屏幕坐标 */
  toScreen(lat,lng){
    const z=clamp(Math.ceil(this.zoom),3,18), f=2**(this.zoom-z);
    const c=project(this.center.lat,this.center.lng,z), p=project(lat,lng,z);
    let dx=(p.x-c.x)*f, dy=(p.y-c.y)*f;
    const cos=Math.cos(this.rotation), sin=Math.sin(this.rotation);
    return {x:this.w/2+dx*cos-dy*sin, y:this.h*this.anchorY+dx*sin+dy*cos};
  }
  draw(){
    if(!this.w)this.resize();
    if(!this.w)return;
    const {ctx,w,h,dpr}=this;
    ctx.setTransform(dpr,0,0,dpr,0,0);
    ctx.fillStyle=mapStyle==='day'||mapStyle==='retro'?'#e8efe9':'#0b0e13'; ctx.fillRect(0,0,w,h);
    const z=clamp(Math.ceil(this.zoom),3,18), f=2**(this.zoom-z); // 瓦片只缩小不放大
    const c=project(this.center.lat,this.center.lng,z);
    const cosR=Math.cos(-this.rotation), sinR=Math.sin(-this.rotation);
    let minX=1e18,maxX=-1e18,minY=1e18,maxY=-1e18;
    [[-w/2,-h*this.anchorY],[w/2,-h*this.anchorY],[-w/2,h*(1-this.anchorY)],[w/2,h*(1-this.anchorY)]]
    .forEach(([sx,sy])=>{const wx=c.x+(sx*cosR-sy*sinR)/f, wy=c.y+(sx*sinR+sy*cosR)/f;
      minX=Math.min(minX,wx);maxX=Math.max(maxX,wx);minY=Math.min(minY,wy);maxY=Math.max(maxY,wy);});
    const x0=Math.floor(minX/TILE), x1=Math.floor(maxX/TILE);
    const y0=Math.floor(minY/TILE), y1=Math.floor(maxY/TILE);
    ctx.save();
    ctx.translate(w/2,h*this.anchorY); ctx.rotate(this.rotation); ctx.scale(f,f);
    ctx.translate(-c.x,-c.y);
    const style=STYLES[mapStyle]||STYLES.day;
    let filter=style.filter;
    if(terrainOn) filter=(filter==='none'?'':filter+' ')+'contrast(1.18) saturate(1.25)';
    try{ctx.filter=filter;}catch(e){}
    for(let ty=y0;ty<=y1;ty++)for(let tx=x0;tx<=x1;tx++){
      if(!this.drawTile(z,tx,ty)){
        // 父级瓦片兜底：由糊变清，永不空白
        let pz=z,px=tx,py=ty,drawn=false;
        while(pz>3&&!drawn){
          pz--; px=Math.floor(px/2); py=Math.floor(py/2);
          const e=requestTile(pz,px,py,1,()=>{this.dirty=true;});
          if(e&&e.ok){
            const s=TILE*2**(z-pz);
            ctx.drawImage(e.img,px*s,py*s,s,s); drawn=true;
          }
        }
      }
    }
    try{ctx.filter='none';}catch(e){}
    ctx.restore();
    if(this.onDraw)this.onDraw(ctx,this);
    this.dirty=false;
  }
  drawTile(z,x,y){
    const n=2**z, wx=((x%n)+n)%n;
    if(y<0||y>=n)return true;
    const e=requestTile(z,wx,y,true,()=>{this.dirty=true;});
    if(e&&e.ok){this.ctx.drawImage(e.img,x*TILE,y*TILE,TILE+0.6,TILE+0.6);return true;}
    return false;
  }
}
function drawRoute(ctx,view,a,b,progress,color){
  const steps=64; ctx.save();
  ctx.strokeStyle=color?color+'55':'rgba(226,59,59,.28)'; ctx.lineWidth=7; ctx.lineCap='round'; ctx.beginPath();
  for(let i=0;i<=steps;i++){const p=gcPoint(a,b,i/steps),g=wgs2gcj(p.lat,p.lng),s=view.toScreen(g.lat,g.lng);
    i?ctx.lineTo(s.x,s.y):ctx.moveTo(s.x,s.y);}
  ctx.stroke();
  ctx.strokeStyle=color||'#e23b3b'; ctx.lineWidth=3.2; ctx.beginPath();
  const upto=Math.max(1,Math.round(steps*clamp(progress,0,1)));
  for(let i=0;i<=upto;i++){const p=gcPoint(a,b,i/steps),g=wgs2gcj(p.lat,p.lng),s=view.toScreen(g.lat,g.lng);
    i?ctx.lineTo(s.x,s.y):ctx.moveTo(s.x,s.y);}
  ctx.stroke(); ctx.restore();
}
function drawPlane(ctx,x,y,angle,size,color){
  ctx.save(); ctx.translate(x,y); ctx.rotate(angle);
  ctx.fillStyle=color||'#ffffff';
  ctx.shadowColor='rgba(0,0,0,.35)'; ctx.shadowBlur=8; ctx.shadowOffsetY=3;
  const s=size/2;
  ctx.beginPath();
  ctx.moveTo(0,-s); ctx.quadraticCurveTo(s*.22,-s*.4,s*.22,s*.05);
  ctx.lineTo(s,s*.62); ctx.lineTo(s,s*.86); ctx.lineTo(s*.24,s*.62);
  ctx.lineTo(s*.24,s*.88); ctx.lineTo(s*.52,s); ctx.lineTo(s*.52,s*1.14);
  ctx.lineTo(0,s*1.02); ctx.lineTo(-s*.52,s*1.14); ctx.lineTo(-s*.52,s);
  ctx.lineTo(-s*.24,s*.88); ctx.lineTo(-s*.24,s*.62); ctx.lineTo(-s,s*.86);
  ctx.lineTo(-s,s*.62); ctx.lineTo(-s*.22,s*.05);
  ctx.quadraticCurveTo(-s*.22,-s*.4,0,-s);
  ctx.closePath(); ctx.fill(); ctx.restore();
}
function drawAirportChip(ctx,view,a,highlight){
  const s=view.toScreen(a.glat,a.glng);
  ctx.save();
  ctx.font='800 13px -apple-system,"PingFang SC",sans-serif';
  const label='✈ '+a.code, tw=ctx.measureText(label).width+18;
  ctx.fillStyle=highlight?'#ffffff':'#f7c948';
  ctx.shadowColor='rgba(0,0,0,.25)'; ctx.shadowBlur=8; ctx.shadowOffsetY=3;
  roundRect(ctx,s.x-tw/2,s.y-34,tw,24,8); ctx.fill();
  ctx.shadowColor='transparent';
  ctx.beginPath(); ctx.moveTo(s.x-5,s.y-10); ctx.lineTo(s.x+5,s.y-10); ctx.lineTo(s.x,s.y-3); ctx.closePath(); ctx.fill();
  ctx.fillStyle='#231a00'; ctx.textAlign='center'; ctx.textBaseline='middle';
  ctx.fillText(label,s.x,s.y-21.5);
  ctx.restore();
  return s;
}
function roundRect(ctx,x,y,w,h,r){
  ctx.beginPath();
  ctx.moveTo(x+r,y); ctx.arcTo(x+w,y,x+w,y+h,r); ctx.arcTo(x+w,y+h,x,y+h,r);
  ctx.arcTo(x,y+h,x,y,r); ctx.arcTo(x,y,x+w,y,r); ctx.closePath();
}

/* ---------- 屏幕切换 ---------- */
let rafId=null;
function show(id){
  const prev=state.screen;
  $$('.screen').forEach(el=>{
    const on=el.id===id;
    el.classList.toggle('active',on);
    if(on&&prev!==id){el.classList.remove('enter','enter-back');void el.offsetWidth;
      if(prev!=='intro')el.classList.add('enter');}
  });
  state.screen=id;
  if(id==='home')renderHome();
  if(id==='picker')enterPicker();
  if(id==='archive')renderArchive();
}
let toastTimer=null;
function toast(msg){
  const t=$('#global-toast'); t.textContent=msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer=setTimeout(()=>t.classList.remove('show'),2200);
}
$$('[data-back]').forEach(b=>b.addEventListener('click',()=>show(b.dataset.back)));
$$('[data-close-sheet]').forEach(b=>b.addEventListener('click',()=>{
  b.closest('.sheet').classList.add('hidden');
}));
$$('.sheet').forEach(sh=>sh.addEventListener('click',e=>{
  if(e.target===sh)sh.classList.add('hidden');
}));

/* ---------- 开场动画（约5秒，与地图预热联动） ---------- */
function playIntro(){
  const intro=$('#intro'), title=$('#intro-title');
  const text='ALeft Focus';
  title.innerHTML='';
  const chars=[...text].map((c,i)=>{
    const s=document.createElement('span');
    s.className='ch'+(c===' '?' space':''); s.textContent=c===' '?'\u00a0':c;
    s.style.animationDelay=(i*0.11)+'s';
    title.appendChild(s); return s;
  });
  // 动画期间预热：出发机场周边 + 选机场底图
  const o=origin();
  const warm=[...tilesAround(o.glat,o.glng,8,2),...tilesAround(o.glat,o.glng,9,2),
              ...tilesAround(o.glat,o.glng,10,2),...tilesAround(o.glat,o.glng,11,1),
              ...tilesAround(o.glat,o.glng,7,1)];
  let warmPct=0;
  prefetchTiles(warm,p=>{warmPct=p;$('#intro-map-pct').textContent=`MAP ${Math.round(p*100)}% · TAP TO SKIP`;},3);
  const t0=performance.now(); let finished=false;
  const finish=()=>{
    if(finished)return; finished=true;
    intro.classList.add('open');
    setTimeout(()=>{show('home');const t=$('#home-toast');t.classList.add('show');
      setTimeout(()=>t.classList.remove('show'),1800);},780);
  };
  intro.addEventListener('pointerdown',finish,{once:true});
  requestAnimationFrame(()=>chars.forEach(c=>c.classList.add('in')));
  setTimeout(()=>{ // 裂开散出，只剩 A
    chars.forEach((c,i)=>{
      if(i===0){c.classList.add('keep');c.style.opacity='0';}
      else c.classList.add(i<5?'scatter-l':'scatter-r');
    });
    setTimeout(()=>{ $('#intro-logo').classList.add('show'); $('.intro-line').classList.add('grow'); },620);
  },2350);
  // 最少约4.5秒；预热未完延长标志停顿，最多约7秒
  const check=()=>{
    const el=(performance.now()-t0)/1000;
    if(el>=7||(el>=4.5&&warmPct>=0.92))finish();
    else setTimeout(check,180);
  };
  setTimeout(check,4500);
}

/* ---------- 首页 ---------- */
function renderHome(){
  const o=origin(), h=new Date().getHours();
  $('#home-hello').textContent=h<6?'夜深了':h<12?'早上好':h<14?'中午好':h<18?'下午好':'晚上好';
  $('#home-airport-name').textContent=fullName(o);
  $('#home-airport-code').textContent=o.code;
  const mins=state.records.reduce((s,r)=>s+(r.minutes||0),0);
  $('#stat-flights').textContent=state.records.length;
  $('#stat-minutes').textContent=mins;
  $('#stat-visited').textContent=state.visited.length;
  const weekAgo=Date.now()-7*864e5;
  const week=state.records.filter(r=>r.at>weekAgo).reduce((s,r)=>s+(r.minutes||0),0);
  $('#card-rank-sub').textContent=`本周专注 ${week} 分钟 · 共 ${state.records.length} 趟`;
  $('#card-archive-sub').textContent=state.visited.length?`已到达 ${state.visited.length} 个机场 · 查看图鉴`:'飞行记录与到达图鉴';
  $('#archive-dot').style.display=state.records.length?'inline-block':'none';
}
$('#btn-ready').addEventListener('click',e=>{vibrate(12);
  const btn=e.currentTarget; btn.classList.add('expanding');
  setTimeout(()=>{btn.classList.remove('expanding');show('mode');},240);});
$('#card-plan').addEventListener('click',()=>show('mode'));
$('#card-archive').addEventListener('click',()=>show('archive'));
$('#card-rank').addEventListener('click',()=>show('archive'));
$('#home-menu-btn').addEventListener('click',()=>$('#home-menu').classList.remove('hidden'));
$('#menu-archive').addEventListener('click',()=>{$('#home-menu').classList.add('hidden');show('archive');});
$('#menu-about').addEventListener('click',()=>{
  $('#home-menu').classList.add('hidden');
  toast('ALeft Focus · 专注飞行，零等待');
});
$('#home-airport-btn').addEventListener('click',openSwitch);
$('#menu-switch-airport').addEventListener('click',()=>{$('#home-menu').classList.add('hidden');openSwitch();});

/* 切换出发机场 */
function openSwitch(){
  $('#switch-sheet').classList.remove('hidden');
  renderSwitchList('');
  $('#switch-search').value='';
}
function renderSwitchList(q){
  const list=$('#switch-list'); list.innerHTML='';
  searchAirports(q,40).forEach(a=>{
    const b=document.createElement('button'); b.type='button';
    b.innerHTML=`<span>${a.name} <small>${a.city}</small></span><span class="sr-code">${a.code}</span>`;
    b.addEventListener('click',()=>{
      state.current=a.code; store.set('current',a.code);
      $('#switch-sheet').classList.add('hidden');
      renderHome(); toast(`出发机场已切换为${a.name}`);
      const hb=$('#home-airport-btn');hb.classList.remove('pop');void hb.offsetWidth;hb.classList.add('pop');
      prefetchTiles(tilesAround(a.glat,a.glng,10,2));
    });
    list.appendChild(b);
  });
}
$('#switch-search').addEventListener('input',e=>renderSwitchList(e.target.value.trim()));
function searchAirports(q,limit){
  q=(q||'').toLowerCase();
  const pool=q?AIRPORTS.filter(a=>a.code.toLowerCase().includes(q)||a.name.includes(q)||a.city.includes(q))
              :AIRPORTS.filter(a=>a.tier===1);
  return pool.slice(0,limit||30);
}

/* ---------- 模式页：倒计时 / 正计时 / 联飞（滑动视差） ---------- */
const modeTrack=$('#mode-track');
const MODES=['countdown','countup','group'];
const MODE_LABEL={countdown:'选择 倒计时',countup:'选择 正计时',group:'选择 联飞模式'};
function syncMode(){
  const w=modeTrack.clientWidth||innerWidth;
  const pos=modeTrack.scrollLeft/w;
  const idx=clamp(Math.round(pos),0,2);
  $$('#mode-dots i').forEach((d,i)=>d.classList.toggle('on',i===idx));
  state.mode=MODES[idx];
  $('#btn-mode-next').textContent=MODE_LABEL[state.mode];
  // 视差：文字随滑动横移+淡出，背景光晕跟随
  $$('.mode-page').forEach((pg,i)=>{
    const off=pos-i;
    pg.style.transform=`translateX(${off*-46}px)`;
    pg.style.opacity=String(clamp(1-Math.abs(off)*0.75,0.15,1));
  });
}
modeTrack.addEventListener('scroll',()=>requestAnimationFrame(syncMode),{passive:true});
$('#btn-mode-next').addEventListener('click',()=>{
  vibrate(12);
  if(state.mode==='group'){toast('联飞模式即将推出，敬请期待');vibrate([16,40,16]);return;}
  show('picker');
});

/* ---------- 选机场 ---------- */
const pickerView=new MapView($('#picker-map'));
let pickerRangeKm=0;
function rangeForMinutes(m){return clamp(m*12.5,120,12000);} // 约750km/h
function enterPicker(){
  const o=origin();
  pickerView.resize();
  pickerView.center={lat:o.glat,lng:o.glng};
  pickerView.rotation=0; pickerView.anchorY=0.46;
  updateRuler(true);
  pickerView.zoom=lerp(pickerView.zoom||zoomForRange(pickerRangeKm),zoomForRange(pickerRangeKm),0.16); // 相机连续缩放不跳
  renderDestCards();
  prefetchTiles([...tilesAround(o.glat,o.glng,8,2),...tilesAround(o.glat,o.glng,9,2)]);
  drawPicker();
}
function zoomForRange(km){
  // 范围圈直径约占屏幕短边 86%
  const w=pickerView.w||innerWidth,h=pickerView.h||innerHeight;
  const metersPerPixel=km*1000*2/(Math.min(w,h)*0.86);
  const z=Math.log2(156543.03*Math.cos(rad(origin().glat))/metersPerPixel);
  return clamp(z,3.2,11);
}
let visCache={key:'',list:[]};
function visibleAirports(){
  const o=origin();
  const key=o.code+'|'+Math.round(pickerRangeKm);
  if(visCache.key===key)return visCache.list;
  const list=AIRPORTS.filter(a=>a.code!==o.code)
    .map(a=>({a,d:haversine(o,a)}))
    .filter(x=>x.d<=pickerRangeKm)
    .sort((x,y)=>(x.a.tier-y.a.tier)||(x.d-y.d));
  visCache={key,list}; return list;
}
let pickerLastDraw=0, pickerMarkerKey='';
function drawPicker(){
  if(state.screen!=='picker')return;
  const nowMs=performance.now();
  if(nowMs-pickerLastDraw<33){requestAnimationFrame(drawPicker);return;} // 30fps足够脉冲动画
  pickerLastDraw=nowMs;
  pickerView.zoom=zoomForRange(pickerRangeKm);
  pickerView.onDraw=(ctx,view)=>{
    const o=origin(), c=view.toScreen(o.glat,o.glng);
    // 范围圈
    const edge=gcPoint(o,{lat:o.lat+pickerRangeKm/111.32,lng:o.lng},1);
    const eg=wgs2gcj(edge.lat,edge.lng), es=view.toScreen(eg.lat,eg.lng);
    const r=Math.abs(c.y-es.y);
    ctx.save();
    ctx.beginPath(); ctx.arc(c.x,c.y,r,0,Math.PI*2);
    ctx.fillStyle='rgba(255,255,255,.07)'; ctx.fill();
    ctx.strokeStyle='rgba(255,255,255,.5)'; ctx.lineWidth=1.6; ctx.stroke();
    ctx.restore();
    if(state.dest)drawRoute(ctx,view,o,state.dest,1,'#ffffff');
    drawAirportChip(ctx,view,o,true);
    // 中心黑点白圈定位
    const t=(performance.now()%1800)/1800;
    ctx.save();
    ctx.beginPath(); ctx.arc(c.x,c.y,9+t*22,0,Math.PI*2);
    ctx.strokeStyle=`rgba(255,255,255,${0.5*(1-t)})`; ctx.lineWidth=2; ctx.stroke();
    ctx.beginPath(); ctx.arc(c.x,c.y,8,0,Math.PI*2); ctx.fillStyle='#0b0d10'; ctx.fill();
    ctx.lineWidth=3; ctx.strokeStyle='#fff'; ctx.stroke();
    ctx.restore();
  };
  pickerView.draw();
  const mk=`${Math.round(pickerRangeKm)}|${state.dest?state.dest.code:''}|${pickerView.w}x${pickerView.h}`;
  if(mk!==pickerMarkerKey){pickerMarkerKey=mk;renderPickerMarkers();renderDestCards();}
  requestAnimationFrame(drawPicker);
}
function renderPickerMarkers(){
  const wrap=$('#picker-markers');
  const cand=visibleAirports().slice(0,60);
  const placed=[]; const keep=new Set();
  for(const {a} of cand){
    if(placed.length>=12)break;
    const s=pickerView.toScreen(a.glat,a.glng);
    if(s.x<34||s.x>pickerView.w-34||s.y<90||s.y>pickerView.h-300)continue;
    if(placed.some(p=>Math.hypot(p.x-s.x,p.y-s.y)<74))continue;
    placed.push(s); keep.add(a.code);
    let el=wrap.querySelector(`[data-code="${a.code}"]`);
    if(!el){
      el=document.createElement('button'); el.type='button'; el.className='airport-tag';
      el.dataset.code=a.code; el.textContent=`✈ ${a.code}`;
      el.addEventListener('click',()=>selectDest(byCode[a.code]));
      wrap.appendChild(el);
    }
    el.style.left=s.x+'px'; el.style.top=s.y+'px';
    el.classList.toggle('selected',!!state.dest&&state.dest.code===a.code);
  }
  [...wrap.children].forEach(el=>{if(!keep.has(el.dataset.code))el.remove();});
}
function flightMinutes(o,a){return Math.round(haversine(o,a)/12.5)+25;}
function renderDestCards(){
  const wrap=$('#dest-cards'); if(!wrap)return;
  const o=origin();
  const list=visibleAirports().slice(0,30);
  wrap.innerHTML='';
  list.forEach(({a})=>{
    const b=document.createElement('button'); b.type='button';
    b.className='dest-card'+(state.dest&&state.dest.code===a.code?' selected':'');
    b.dataset.code=a.code;
    b.innerHTML=`<span class="tag">✈ ${a.code}</span><span class="city">${a.city}</span><span class="mins">${fmtDur(flightMinutes(o,a))}</span>`;
    b.addEventListener('click',()=>selectDest(byCode[a.code]));
    wrap.appendChild(b);
  });
  if(state.dest){
    const sel=wrap.querySelector('.dest-card.selected');
    if(sel&&sel.scrollIntoView)try{sel.scrollIntoView({inline:'center',block:'nearest',behavior:'smooth'});}catch(e){}
  }
}
function selectDest(a){
  if(!a||a.code===state.current)return;
  state.dest=a; vibrate(18);
  const o=origin(), d=haversine(o,a);
  const fm=flightMinutes(o,a);
  if(state.mode==='countup')state.durationMin=clamp(fm,10,720);
  else if(fm>state.durationMin)state.durationMin=clamp(fm,10,720);
  updateRuler(true);
  const btn=$('#btn-start-flight');
  btn.disabled=false; btn.textContent='开始起飞';
  $('#search-results').classList.add('hidden');
  $('#picker-search-box').classList.add('hidden');
  renderDestCards(); pickerMarkerKey=''; // 黄牌与卡片联动刷新
  startCorridorPrefetch(o,a); // 选中即预取走廊
}
$('#btn-picker-search').addEventListener('click',()=>{
  const box=$('#picker-search-box');
  box.classList.toggle('hidden');
  if(!box.classList.contains('hidden'))$('#airport-search').focus();
  else $('#search-results').classList.add('hidden');
});
$('#btn-picker-warn').addEventListener('click',()=>{
  toast(state.mode==='countup'?'正计时：拉范围选目的地，学多久飞多久':'拉动刻度定专注时长，圈内机场可选');
});
$('#airport-search').addEventListener('input',e=>{
  const q=e.target.value.trim(), box=$('#search-results');
  if(!q){box.classList.add('hidden');return;}
  box.innerHTML='';
  const o=origin();
  searchAirports(q,24).filter(a=>a.code!==o.code).forEach(a=>{
    const b=document.createElement('button'); b.type='button';
    const d=Math.round(haversine(o,a));
    b.innerHTML=`<span>${a.name} <span class="sr-meta">${a.city}</span></span><span class="sr-meta">${d.toLocaleString()} km</span><span class="sr-code">${a.code}</span>`;
    b.addEventListener('click',()=>{selectDest(a);e.target.value='';});
    box.appendChild(b);
  });
  box.classList.toggle('hidden',!box.children.length);
});

/* 刻度尺：指针拖动式，边界重锚不卡死 */
const ruler=$('#ruler'), rulerStrip=$('#ruler-strip');
const PX_PER_MIN=2.2; let rulerOffset=0, lastRulerMin=null;
function renderRulerScale(m){
  const scale=$('#ruler-scale'); if(!scale)return;
  const w=ruler.clientWidth||innerWidth;
  const marks=[15,30,45,60,90,120,180,240,360,480,720];
  scale.innerHTML=marks.map(v=>{
    const x=w/2+(v-m)*PX_PER_MIN;
    return (x>-30&&x<w+30)?`<span style="left:${x}px">${fmtDur(v)}</span>`:'';
  }).join('');
}
function updateRuler(syncStrip){
  const m=clamp(Math.round(state.durationMin),10,720);
  state.durationMin=m;
  $('#ruler-label').textContent=fmtDur(m);
  pickerRangeKm=rangeForMinutes(m);
  renderRulerScale(m);
  if(syncStrip){
    rulerOffset=-(m*PX_PER_MIN);
    rulerStrip.style.transform=`translateX(${rulerOffset+ (ruler.clientWidth||innerWidth)/2}px)`;
  }
  if(lastRulerMin!==null&&m!==lastRulerMin){
    vibrate(m%30===0?26:7); // 每跨1分钟轻震，大刻度强震
  }
  lastRulerMin=m;
}
(function initRuler(){
  let dragging=false,startX=0,startOffset=0;
  ruler.addEventListener('pointerdown',e=>{
    dragging=true;startX=e.clientX;startOffset=rulerOffset;
    try{ruler.setPointerCapture(e.pointerId);}catch(err){}
  });
  ruler.addEventListener('pointermove',e=>{
    if(!dragging)return;
    const dx=e.clientX-startX;
    // 边界重锚：到头后继续拖不锁死，反向立刻响应
    let next=startOffset+dx;
    const minOff=-720*PX_PER_MIN, maxOff=-10*PX_PER_MIN;
    if(next>maxOff){startX=e.clientX-(maxOff-startOffset);next=maxOff;}
    if(next<minOff){startX=e.clientX-(minOff-startOffset);next=minOff;}
    rulerOffset=next;
    rulerStrip.style.transform=`translateX(${rulerOffset+ruler.clientWidth/2}px)`;
    state.durationMin=-rulerOffset/PX_PER_MIN;
    updateRuler(false);
  });
  let candTimer=null;
  const end=()=>{dragging=false;updateRuler(true);
    clearTimeout(candTimer);
    candTimer=setTimeout(()=>{const top=visibleAirports()[0];
      if(top)prefetchTiles(tilesAround(top.a.glat,top.a.glng,10,1),null,3);},350);};
  ruler.addEventListener('pointerup',end);
  ruler.addEventListener('pointercancel',end);
})();

/* ---------- 延展动画（约1.8秒，期间预取走廊） ---------- */
const extendView=new MapView($('#extend-map'));
let corridorPct=0, corridorKey='';
function startCorridorPrefetch(o,d){
  const key=o.code+'>'+d.code;
  const paint=p=>{corridorPct=p;
    ['#ex-progress','#seat-preload','#ticket-preload'].forEach(sel=>{
      const el=$(sel); if(el)el.style.width=(p*100)+'%';});
    const hint=$('#ex-hint');
    if(hint)hint.textContent=p>=1?'航线地图已就绪':`航线地图准备中 ${Math.round(p*100)}%`;};
  if(key===corridorKey){paint(corridorPct);return;} // 同航线不重复下载、不重置进度
  corridorKey=key; corridorPct=0; paint(0);
  prefetchTiles(corridorTiles(o,d,[11,10,9]),paint,2);
}
$('#btn-start-flight').addEventListener('click',()=>{
  if(!state.dest){toast('先选一个目的地机场');return;}
  vibrate(20); playExtend();
});
function fitZoom(a,b,w,h){
  const mid=gcPoint(a,b,0.5), mg=wgs2gcj(mid.lat,mid.lng);
  for(let z=11;z>=3;z-=0.25){
    const pa=project(a.glat,a.glng,z), pb=project(b.glat,b.glng,z);
    if(Math.abs(pa.x-pb.x)<w*0.78&&Math.abs(pa.y-pb.y)<h*0.52)return{zoom:z,center:mg};
  }
  return{zoom:3,center:mg};
}
function playExtend(){
  show('extend');
  const o=origin(), d=state.dest;
  $('#ex-from').textContent=o.code; $('#ex-to').textContent=d.code;
  const dist=haversine(o,d);
  $('#ex-meta').textContent=`${o.city} → ${d.city} · ${Math.round(dist).toLocaleString()} km · ${state.durationMin} 分钟`;
  extendView.resize(); extendView.rotation=0; extendView.anchorY=0.44;
  const fit=fitZoom(o,d,extendView.w,extendView.h);
  const startZoom=Math.min(11,fit.zoom+2.6);
  extendView.center={lat:o.glat,lng:o.glng}; extendView.zoom=startZoom;
  startCorridorPrefetch(o,d);
  const t0=performance.now(), DUR=1800; let landed=false;
  const step=now=>{
    if(state.screen!=='extend')return;
    const t=clamp((now-t0)/DUR,0,1), e=1-Math.pow(1-t,3);
    extendView.center={lat:lerp(o.glat,fit.center.lat,e),lng:lerp(o.glng,fit.center.lng,e)};
    extendView.zoom=lerp(startZoom,fit.zoom,e);
    extendView.onDraw=(ctx,view)=>{
      drawRoute(ctx,view,o,d,e,'#ffffff');
      drawAirportChip(ctx,view,o,false);
      drawAirportChip(ctx,view,d,t>0.92);
      const p=gcPoint(o,d,e), g=wgs2gcj(p.lat,p.lng), s=view.toScreen(g.lat,g.lng);
      const ahead=gcPoint(o,d,clamp(e+0.02,0,1)), ag=wgs2gcj(ahead.lat,ahead.lng), as=view.toScreen(ag.lat,ag.lng);
      drawPlane(ctx,s.x,s.y,Math.atan2(as.x-s.x,-(as.y-s.y)),34,'#ffffff');
    };
    extendView.draw();
    if(t>=1&&!landed){landed=true;vibrate([24,40,24]);setTimeout(()=>show('seat'),260);return;}
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  $('#extend').onclick=()=>{if(state.screen==='extend')show('seat');};
}

/* ---------- 选座：A C D F + 场景面板 ---------- */
const SCENE_ICON={'学习':'📚','工作':'💼'};
(function buildSeats(){
  const body=$('#plane-body'); const cols=['A','C','D','F'];
  let seed=7; const rand=()=>{seed=(seed*16807)%2147483647;return seed/2147483647;};
  for(let r=1;r<=30;r++){
    const row=document.createElement('div'); row.className='seat-row';
    cols.forEach((c,i)=>{
      if(i===2){const n=document.createElement('span');n.className='row-num';
        n.textContent=String(r).padStart(2,'0');row.appendChild(n);}
      const b=document.createElement('button'); b.type='button'; b.className='seat';
      b.textContent=c; b.dataset.seat=r+c;
      if(rand()<0.34)b.classList.add('taken');
      b.addEventListener('click',()=>{
        if(b.classList.contains('taken')){toast('这个座位有人了');return;}
        state.seat=b.dataset.seat; vibrate(10);
        $('#scene-title').textContent='座位 '+state.seat;
        $('#scene-custom').classList.add('hidden');
        $('#scene-sheet').classList.remove('hidden');
      });
      row.appendChild(b);
    });
    body.appendChild(row);
  }
})();
function chooseScene(scene){
  state.scene=scene; state.seatChosen=true; vibrate(14);
  $$('.seat.mine').forEach(el=>{el.classList.remove('mine');
    const ic=el.querySelector('.seat-scene-ic'); if(ic)ic.remove();});
  const el=document.querySelector(`.seat[data-seat="${state.seat}"]`);
  if(el){el.classList.remove('taken');el.classList.add('mine');
    const ic=document.createElement('span');ic.className='seat-scene-ic';
    ic.textContent=SCENE_ICON[scene]||'✦';el.appendChild(ic);}
  $('#scene-sheet').classList.add('hidden');
  $('#btn-seat-next').disabled=false;
  toast(`${state.seat} · ${scene}场景已设定`);
}
$$('#scene-sheet .scene-pill[data-scene]').forEach(p=>
  p.addEventListener('click',()=>chooseScene(p.dataset.scene)));
$('#scene-add').addEventListener('click',()=>{
  $('#scene-custom').classList.toggle('hidden');
  $('#scene-custom-input').focus();
});
$('#scene-custom-ok').addEventListener('click',()=>{
  const v=$('#scene-custom-input').value.trim();
  if(!v){toast('先写个场景名');return;}
  chooseScene(v);
});
$('#btn-seat-next').addEventListener('click',()=>{
  if(!state.seatChosen){toast('先点一个座位，设定专注场景');return;}
  // 座位号飞入登机牌：共享元素过渡
  const el=document.querySelector(`.seat[data-seat="${state.seat}"]`);
  const go=()=>{renderTicket();show('ticket');
    const bs=$('#bp-seat');bs.classList.remove('pop');void bs.offsetWidth;bs.classList.add('pop');};
  if(el&&el.getBoundingClientRect){
    const r=el.getBoundingClientRect();
    const chip=document.createElement('div'); chip.className='fly-seat-chip';
    chip.textContent=state.seat;
    chip.style.cssText=`left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;font-size:15px`;
    document.body.appendChild(chip);
    requestAnimationFrame(()=>{chip.style.left='calc(50% - 34px)';chip.style.top='46%';
      chip.style.width='68px';chip.style.height='52px';chip.style.opacity='0.15';});
    setTimeout(()=>{chip.remove();go();},560);
  }else go();
});

/* ---------- 登机牌：地图航线 + 黑卡升起 + 值机撕票 ---------- */
const ticketView=new MapView($('#ticket-map'));
let ticketDrawUntil=0;
function drawTicketMap(){
  if(state.screen!=='ticket')return;
  const o=origin(), d=state.dest; if(!d)return;
  ticketView.resize(); ticketView.rotation=0; ticketView.anchorY=0.34;
  const fit=fitZoom(o,d,ticketView.w||innerWidth,ticketView.h||innerHeight);
  ticketView.center=fit.center; ticketView.zoom=fit.zoom;
  ticketView.onDraw=(ctx,view)=>{
    drawRoute(ctx,view,o,d,1,'#ffffff');
    drawAirportChip(ctx,view,o,false);
    drawAirportChip(ctx,view,d,true);
  };
  ticketView.draw();
  if(performance.now()<ticketDrawUntil||ticketView.dirty)
    setTimeout(()=>requestAnimationFrame(drawTicketMap),120);
}
function renderTicket(){
  const o=origin(), d=state.dest;
  $('#bp-from-code').textContent=o.code; $('#bp-from-city').textContent=o.city;
  $('#bp-to-code').textContent=d.code; $('#bp-to-city').textContent=d.city;
  $('#bp-flight').textContent=state.flightNo;
  $('#bp-seat').textContent=state.seat;
  const bt=new Date(Date.now()+30*60000);
  $('#bp-boarding').textContent=String(bt.getHours()).padStart(2,'0')+':'+String(bt.getMinutes()).padStart(2,'0');
  const MON=['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
  const now=new Date();
  $('#bp-date').textContent=String(now.getDate()).padStart(2,'0')+MON[now.getMonth()];
  $('#bp-duration').textContent=state.mode==='countup'?'正计时':state.durationMin+' 分钟';
  $('#bp-distance').textContent=Math.round(haversine(o,d)).toLocaleString()+' km';
  $('#bp-scene').textContent=state.scene;
  $('#bp-stub-text').textContent=`${o.code} → ${d.code} · ${state.seat}`;
  const bp=$('#boarding-pass');
  bp.style.animation='none'; void bp.offsetWidth; bp.style.animation='';
  $('#bp-stub').classList.remove('torn-away');
  $('#focus-row').classList.add('hidden');
  $('#btn-boarding').classList.add('hidden');
  $('#btn-checkin').classList.remove('hidden');
  ticketDrawUntil=performance.now()+6000;
  requestAnimationFrame(drawTicketMap);
}
$('#btn-checkin').addEventListener('click',()=>{
  vibrate([30,50,30]);
  $('#bp-stub').classList.add('torn-away'); // 条码段连续飘走
  $('#btn-checkin').classList.add('hidden');
  setTimeout(()=>{
    $('#focus-row').classList.remove('hidden');
    $('#btn-boarding').classList.remove('hidden');
  },620);
});
$('#focus-row').addEventListener('click',()=>$('#focus-sheet').classList.remove('hidden'));
$('#btn-boarding').addEventListener('click',()=>{
  vibrate(16);
  $('#door-sub').textContent=`${origin().city} → ${state.dest.city} · ${state.mode==='countup'?'正计时':state.durationMin+' 分钟'} · 手机放下`;
  show('door');
});

/* ---------- 飞行 ---------- */
const flightView=new MapView($('#flight-map'));
const flight={
  active:false,paused:false,startAt:0,elapsedBefore:0,totalSec:0,
  viewMode:'chase', // chase 第三人称 | north 北向上 | 3d
  follow:true,zoom:10.5,panOffset:{x:0,y:0},lastMinute:-1,dive:0,
};
function flightElapsed(){
  if(!flight.active)return 0;
  return flight.elapsedBefore+(flight.paused?0:(performance.now()-flight.startAt)/1000*FAST);
}
$('#btn-depart').addEventListener('click',startFlight);
function startFlight(){
  // 零等待：点出发计时立刻开始，俯冲只是过渡动画，绝不等瓦片
  flight.active=true; flight.paused=false;
  flight.elapsedBefore=0; flight.startAt=performance.now();
  flight.totalSec=state.durationMin*60;
  flight.countup=state.mode==='countup';
  flight.diveStart=performance.now();
  flight.viewMode='chase'; flight.follow=true; flight.zoom=10.5;
  flight.panOffset={x:0,y:0}; flight.lastMinute=-1; flight.dive=1;
  syncPauseIcon();
  $('#btn-land').classList.toggle('hidden',!flight.countup);
  $('#remain-time-label').textContent=flight.countup?'已专注 min':'剩余时间 min';
  $('#flight-route-chip').textContent=`${origin().code} → ${state.dest.code}`;
  $('#flight3d-route').textContent=`${origin().code} → ${state.dest.code}`;
  $('#btn-refollow').classList.add('hidden');
  closePanels();
  show('flight');
  flightView.resize();
  vibrate([20,60,20]);
  requestAnimationFrame(flightLoop);
}
let flightLastDraw=0, flightLastUiSec=-1, flightLastPrefetch=0;
function flightLoop(){
  if(state.screen!=='flight'||!flight.active)return;
  const nowMs=performance.now();
  if(nowMs-flightLastDraw<33&&!flightView.dirty){requestAnimationFrame(flightLoop);return;}
  flightLastDraw=nowMs;
  const el=flightElapsed(), total=flight.totalSec;
  const prog=flight.countup?clamp(el/total,0,0.995):clamp(el/total,0,1);
  const o=origin(), d=state.dest, dist=haversine(o,d);
  const pos=gcPoint(o,d,prog), gpos=wgs2gcj(pos.lat,pos.lng);
  const ahead=gcPoint(o,d,clamp(prog+0.01,0,1));
  const brg=bearing(pos,ahead);
  // 每分钟震动
  const minute=Math.floor(el/60);
  if(minute!==flight.lastMinute){flight.lastMinute=minute;if(minute>0)vibrate(14);}
  // UI
  const remain=Math.max(0,total-el);
  if(Math.floor(el)!==flightLastUiSec){flightLastUiSec=Math.floor(el);
    $('#remain-km').textContent=Math.round(dist*(1-prog)).toLocaleString();
    $('#remain-time').textContent=flight.countup?Math.floor(el/60):Math.ceil(remain/60);
    $('#remain-pct').textContent=Math.round(prog*100)+'%';
    $('#flight-clock').textContent=fmtTime(el);}
  // 飞行中滚动预取前方航段+目的地周边
  if(nowMs-flightLastPrefetch>8000){flightLastPrefetch=nowMs;
    const ap=gcPoint(o,d,clamp(prog+0.06,0,1)), ag=wgs2gcj(ap.lat,ap.lng);
    prefetchTiles([...tilesAround(ag.lat,ag.lng,11,1),...tilesAround(ag.lat,ag.lng,10,1),
                   ...tilesAround(d.glat,d.glng,11,1)],null,1);}
  if(flight.viewMode==='3d'){
    $('#flight-3d').classList.remove('hidden');
    drawPseudo3D(prog);
  }else{
    $('#flight-3d').classList.add('hidden');
    flightView.resize();
    flightView.anchorY=flight.viewMode==='chase'?0.62:0.5;
    if(flight.follow){
      flightView.center={lat:gpos.lat,lng:gpos.lng};
      flight.panOffset={x:0,y:0};
    }else{
      const c=project(gpos.lat,gpos.lng,flight.zoom);
      flightView.center=unproject(c.x-flight.panOffset.x,c.y-flight.panOffset.y,flight.zoom);
    }
    // 一镜到底俯冲：航线全景 -> 出发机场街道级 -> 跟随
    const diveT=clamp((performance.now()-flight.diveStart)/1600,0,1);
    const de=1-Math.pow(1-diveT,3);
    if(diveT<1&&flight.follow){
      const fit=fitZoom(o,d,flightView.w||innerWidth,flightView.h||innerHeight);
      const mid=gcPoint(o,d,0.5), mg=wgs2gcj(mid.lat,mid.lng);
      const startC=mg, endC={lat:gpos.lat,lng:gpos.lng};
      flightView.center={lat:lerp(startC.lat,endC.lat,de),lng:lerp(startC.lng,endC.lng,de)};
      flightView.zoom=lerp(Math.max(4,fit.zoom),flight.zoom,de);
    }else flightView.zoom=flight.zoom;
    flightView.rotation=flight.viewMode==='chase'?-rad(brg)*de:0; // 航向朝上
    flightView.onDraw=(ctx,view)=>{
      drawRoute(ctx,view,o,d,prog);
      drawAirportChip(ctx,view,o,false);
      drawAirportChip(ctx,view,d,true);
      const s=view.toScreen(gpos.lat,gpos.lng);
      // 第三人称：机头永远朝上；北向上：按真实航向
      const ang=flight.viewMode==='chase'?0:rad(brg);
      drawPlane(ctx,s.x,s.y,ang,46,'#ffffff');
    };
    flightView.draw();
  }
  if(!flight.countup&&prog>=1){finishFlight(true);return;}
  requestAnimationFrame(flightLoop);
}
function drawPseudo3D(prog){
  const cv=$('#plane3d-canvas'); if(!cv)return;
  const dpr=clamp(window.devicePixelRatio||1,1,2);
  const w=cv.clientWidth,h=cv.clientHeight; if(!w||!h)return;
  if(cv.width!==Math.round(w*dpr)){cv.width=Math.round(w*dpr);cv.height=Math.round(h*dpr);}
  const ctx=cv.getContext('2d'); ctx.setTransform(dpr,0,0,dpr,0,0);
  ctx.clearRect(0,0,w,h);
  const t=performance.now()/1000;
  // 云海视差：两层椭圆云团向下流动
  for(let layer=0;layer<2;layer++){
    const speed=layer?46:22, base=layer?0.72:0.6, alpha=layer?0.5:0.32;
    ctx.fillStyle=`rgba(255,255,255,${alpha})`;
    for(let i=0;i<14;i++){
      const seed=(i*137+layer*61)%100/100;
      const cx=seed*w+Math.sin(t*0.3+i)*14;
      const cy=((i*89+t*speed)%(h*0.55))+h*base-40;
      const rx=54+seed*90, ry=rx*0.3;
      ctx.beginPath();ctx.ellipse(cx,cy,rx,ry,0,0,Math.PI*2);ctx.fill();
    }
  }
  // 伪3D飞机：带明暗面的俯视机身+压坡摇摆+投影
  const bob=Math.sin(t*1.4)*7, bank=Math.sin(t*0.7)*0.07;
  const cx=w/2, cy=h*0.46+bob, s=Math.min(w,h)*0.30;
  ctx.save();ctx.translate(cx,cy+s*0.55);ctx.scale(1,0.32);
  ctx.fillStyle='rgba(20,40,70,.28)';
  ctx.beginPath();ctx.ellipse(0,0,s*0.95,s*0.95,0,0,Math.PI*2);ctx.fill();ctx.restore();
  ctx.save();ctx.translate(cx,cy);ctx.rotate(bank);
  const body=ctx.createLinearGradient(-s*0.16,0,s*0.16,0);
  body.addColorStop(0,'#c9d4dc');body.addColorStop(0.45,'#ffffff');body.addColorStop(1,'#9fb2bf');
  ctx.fillStyle=body;
  ctx.beginPath();
  ctx.moveTo(0,-s);ctx.quadraticCurveTo(s*0.17,-s*0.55,s*0.15,-s*0.05);
  ctx.lineTo(s*0.15,s*0.72);ctx.quadraticCurveTo(s*0.14,s*0.92,0,s*0.94);
  ctx.quadraticCurveTo(-s*0.14,s*0.92,-s*0.15,s*0.72);
  ctx.lineTo(-s*0.15,-s*0.05);ctx.quadraticCurveTo(-s*0.17,-s*0.55,0,-s);
  ctx.fill();
  const wing=ctx.createLinearGradient(-s,0,s,0);
  wing.addColorStop(0,'#8fa5b4');wing.addColorStop(0.5,'#e8eff3');wing.addColorStop(1,'#7e95a6');
  ctx.fillStyle=wing;
  [[1],[-1]].forEach(([dir])=>{
    ctx.beginPath();
    ctx.moveTo(dir*s*0.12,-s*0.02);ctx.lineTo(dir*s,s*0.52);ctx.lineTo(dir*s,s*0.68);
    ctx.lineTo(dir*s*0.14,s*0.34);ctx.closePath();ctx.fill();
    ctx.beginPath(); // 尾翼
    ctx.moveTo(dir*s*0.1,s*0.66);ctx.lineTo(dir*s*0.44,s*0.92);ctx.lineTo(dir*s*0.44,s*1.02);
    ctx.lineTo(dir*s*0.1,s*0.86);ctx.closePath();ctx.fill();
    ctx.fillStyle='#e07a4a'; // 翼梢
    ctx.beginPath();ctx.moveTo(dir*s*0.92,s*0.47);ctx.lineTo(dir*s,s*0.52);
    ctx.lineTo(dir*s,s*0.68);ctx.lineTo(dir*s*0.92,s*0.64);ctx.closePath();ctx.fill();
    ctx.fillStyle=wing;
  });
  ctx.fillStyle='#274b63'; // 驾驶舱
  ctx.beginPath();ctx.ellipse(0,-s*0.78,s*0.075,s*0.13,0,0,Math.PI*2);ctx.fill();
  ctx.fillStyle='rgba(39,75,99,.55)'; // 舷窗带
  ctx.fillRect(-s*0.105,-s*0.6,s*0.035,s*1.15);
  ctx.fillRect(s*0.07,-s*0.6,s*0.035,s*1.15);
  ctx.restore();
}
function fmtTime(sec){
  sec=Math.max(0,Math.round(sec));
  const h=Math.floor(sec/3600),m=Math.floor(sec%3600/60),s=sec%60;
  return h?`${h}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`
          :`${m}:${String(s).padStart(2,'0')}`;
}
function syncPauseIcon(){
  const p=$('#btn-pause');
  p.querySelector('.ic-pause').classList.toggle('hidden',flight.paused);
  p.querySelector('.ic-play').classList.toggle('hidden',!flight.paused);
  p.setAttribute('aria-label',flight.paused?'继续':'暂停');
}
$('#btn-pause').addEventListener('click',()=>{
  if(flight.paused){
    flight.paused=false; flight.startAt=performance.now();
    vibrate(10); syncPauseIcon();
    requestAnimationFrame(flightLoop);
  }else{
    flight.elapsedBefore=flightElapsed(); flight.paused=true;
    vibrate(10); syncPauseIcon();
  }
});
$('#btn-land').addEventListener('click',()=>{vibrate([30,50,30]);finishFlight(true);});
$('#btn-grid').addEventListener('click',()=>toast(`${origin().city} → ${state.dest?state.dest.city:''} · ${state.seat} · ${state.scene}场景`));
$('#btn-cabin').addEventListener('click',()=>toast(`座位 ${state.seat} · ${state.scene}场景 · 专注中`));
$('#btn-divert').addEventListener('click',()=>$('#divert-sheet').classList.remove('hidden'));
$('#divert-confirm').addEventListener('click',()=>{
  $('#divert-sheet').classList.add('hidden');
  finishFlight(false);
});
function finishFlight(arrived){
  const o=origin(), d=state.dest;
  const minutes=Math.round(flightElapsed()/60);
  const doneFrac=clamp(flightElapsed()/flight.totalSec,0,1);
  flight.active=false; stopAllNoise();
  state.records.unshift({
    from:o.code,to:d.code,minutes,planned:state.durationMin,
    km:Math.round(haversine(o,d)*(arrived?1:doneFrac)),
    seat:state.seat,scene:state.scene,arrived,at:Date.now(),
  });
  store.set('records',state.records.slice(0,300));
  if(arrived){
    if(!state.visited.includes(d.code))state.visited.push(d.code);
    store.set('visited',state.visited);
    state.current=d.code; store.set('current',d.code); // 下次从目的地起飞
    $('#landing-stamp').textContent=d.code;
    $('#landing-title').textContent=`已到达${d.name}`;
    $('#landing-sub').textContent=`专注 ${minutes} 分钟${flight.countup?'（正计时）':''} · 下次从${d.city}出发`;
    $('#land-minutes').textContent=minutes;
    $('#land-km').textContent=Math.round(haversine(o,d)).toLocaleString();
    $('#land-seat').textContent=state.seat;
    vibrate([40,80,40,80,90]);
    show('landing');
  }else{
    // 备降不算到达：当前机场不变
    toast(`备降不算到达，你还在${o.name}`);
    show('home');
  }
  state.dest=null; state.flightNo=genFlightNo(); state.seatChosen=false;
  $('#btn-seat-next').disabled=true;
  $$('.seat.mine').forEach(el=>{el.classList.remove('mine');
    const ic=el.querySelector('.seat-scene-ic'); if(ic)ic.remove();});
  if(arrived){const hb=$('#home-airport-btn');
    setTimeout(()=>{hb.classList.remove('pop');void hb.offsetWidth;hb.classList.add('pop');},350);}
}
$('#btn-landing-home').addEventListener('click',()=>show('home'));

/* 视角切换 */
$('#btn-view').addEventListener('click',()=>{
  flight.viewMode=flight.viewMode==='chase'?'north':flight.viewMode==='north'?'3d':'chase';
  toast(flight.viewMode==='chase'?'第三人称跟随':flight.viewMode==='north'?'北向上':'3D 视角');
  vibrate(10);
});
$('#btn-refollow').addEventListener('click',()=>{
  flight.follow=true; flight.panOffset={x:0,y:0};
  $('#btn-refollow').classList.add('hidden'); vibrate(10);
});
$('#btn-zoom-in').addEventListener('click',()=>{flight.zoom=clamp(flight.zoom+0.7,4,15);});
$('#btn-zoom-out').addEventListener('click',()=>{flight.zoom=clamp(flight.zoom-0.7,4,15);});

/* 地图手势：单指拖动惯性、双指捏合、双击放大 */
(function initFlightGestures(){
  const cv=$('#flight-map');
  const pointers=new Map();
  let lastPinch=0,lastTap=0,vel={x:0,y:0},lastMove=null,inertiaId=null;
  cv.addEventListener('pointerdown',e=>{
    pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
    lastMove={x:e.clientX,y:e.clientY,t:performance.now()};
    cancelAnimationFrame(inertiaId);
    const now=performance.now();
    if(now-lastTap<300){flight.zoom=clamp(flight.zoom+1,4,15);vibrate(8);}
    lastTap=now;
  });
  cv.addEventListener('pointermove',e=>{
    if(!pointers.has(e.pointerId))return;
    const prev=pointers.get(e.pointerId);
    pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(pointers.size===2){
      const [p1,p2]=[...pointers.values()];
      const dist=Math.hypot(p1.x-p2.x,p1.y-p2.y);
      if(lastPinch)flight.zoom=clamp(flight.zoom+Math.log2(dist/lastPinch),4,15);
      lastPinch=dist;
      pauseFollow();
    }else if(pointers.size===1){
      const dx=e.clientX-prev.x, dy=e.clientY-prev.y;
      if(Math.abs(dx)+Math.abs(dy)>2){
        pauseFollow();
        // 屏幕位移换算到世界像素（考虑旋转）
        const rot=flightView.rotation, cos=Math.cos(-rot), sin=Math.sin(-rot);
        flight.panOffset.x+=dx*cos-dy*sin;
        flight.panOffset.y+=dx*sin+dy*cos;
        const now=performance.now(), dt=Math.max(1,now-lastMove.t);
        vel={x:(e.clientX-lastMove.x)/dt*16,y:(e.clientY-lastMove.y)/dt*16};
        lastMove={x:e.clientX,y:e.clientY,t:now};
      }
    }
  });
  const up=e=>{
    pointers.delete(e.pointerId);
    if(pointers.size<2)lastPinch=0;
    if(pointers.size===0&&(Math.abs(vel.x)>1||Math.abs(vel.y)>1)){
      const step=()=>{
        flight.panOffset.x+=vel.x; flight.panOffset.y+=vel.y;
        vel.x*=0.92; vel.y*=0.92;
        if(Math.abs(vel.x)>0.4||Math.abs(vel.y)>0.4)inertiaId=requestAnimationFrame(step);
      };
      inertiaId=requestAnimationFrame(step);
    }
  };
  cv.addEventListener('pointerup',up);
  cv.addEventListener('pointercancel',up);
  cv.addEventListener('wheel',e=>{
    e.preventDefault();
    flight.zoom=clamp(flight.zoom-Math.sign(e.deltaY)*0.4,4,15);
  },{passive:false});
  function pauseFollow(){
    if(flight.follow){flight.follow=false;$('#btn-refollow').classList.remove('hidden');}
  }
})();

/* ---------- 图层面板 ---------- */
(function buildLayers(){
  const grid=$('#layer-grid');
  Object.entries(STYLES).forEach(([key,st])=>{
    const b=document.createElement('button'); b.type='button';
    b.className='layer-item'+(key===mapStyle?' on':''); b.dataset.style=key;
    b.innerHTML=`<i style="background:${st.sw}"></i>${st.label}`;
    b.addEventListener('click',()=>{
      mapStyle=key;
      $$('.layer-item').forEach(el=>el.classList.toggle('on',el.dataset.style===key));
      flightView.dirty=true; vibrate(8);
    });
    grid.appendChild(b);
  });
  $('#terrain-toggle').addEventListener('change',e=>{terrainOn=e.target.checked;flightView.dirty=true;});
})();
function closePanels(){
  $('#layer-panel').classList.add('hidden');
  $('#noise-panel').classList.add('hidden');
}
$('#btn-layers').addEventListener('click',e=>{
  e.stopPropagation();
  const p=$('#layer-panel'), was=p.classList.contains('hidden');
  closePanels(); if(was)p.classList.remove('hidden');
});
$('#layer-close').addEventListener('click',closePanels);
$('#btn-noise').addEventListener('click',e=>{
  e.stopPropagation();
  const p=$('#noise-panel'), was=p.classList.contains('hidden');
  closePanels(); if(was)p.classList.remove('hidden');
});
$('#noise-close').addEventListener('click',closePanels);
document.addEventListener('pointerdown',e=>{
  if(state.screen!=='flight')return;
  if(!e.target.closest('#layer-panel,#noise-panel,#btn-layers,#btn-noise,#btn-grid,#btn-cabin'))closePanels();
});

/* ---------- 白噪音（WebAudio 合成，默认关） ---------- */
let audioCtx=null, noiseGain=null; const noiseNodes={};
function ensureAudio(){
  if(audioCtx)return;
  audioCtx=new (window.AudioContext||window.webkitAudioContext)();
  noiseGain=audioCtx.createGain();
  noiseGain.gain.value=$('#noise-volume').value/100*0.5;
  noiseGain.connect(audioCtx.destination);
}
function makeNoiseSource(){
  const len=audioCtx.sampleRate*2;
  const buf=audioCtx.createBuffer(1,len,audioCtx.sampleRate);
  const ch=buf.getChannelData(0); let last=0;
  for(let i=0;i<len;i++){const w=Math.random()*2-1;last=(last+0.02*w)/1.02;ch[i]=last*3.2;}
  const src=audioCtx.createBufferSource(); src.buffer=buf; src.loop=true;
  return src;
}
function startNoise(kind){
  ensureAudio(); audioCtx.resume();
  const src=makeNoiseSource(); let node=src;
  if(kind==='cabin'){
    const f=audioCtx.createBiquadFilter(); f.type='lowpass'; f.frequency.value=420;
    src.connect(f); node=f;
  }else if(kind==='rain'){
    const f=audioCtx.createBiquadFilter(); f.type='bandpass'; f.frequency.value=1800; f.Q.value=0.4;
    const g=audioCtx.createGain(); g.gain.value=0.55;
    src.connect(f); f.connect(g); node=g;
  }else{ // ocean：低通 + LFO 呼吸
    const f=audioCtx.createBiquadFilter(); f.type='lowpass'; f.frequency.value=700;
    const g=audioCtx.createGain(); g.gain.value=0.6;
    const lfo=audioCtx.createOscillator(); lfo.frequency.value=0.09;
    const lfoGain=audioCtx.createGain(); lfoGain.gain.value=0.35;
    lfo.connect(lfoGain); lfoGain.connect(g.gain); lfo.start();
    src.connect(f); f.connect(g); node=g;
    noiseNodes[kind+'_lfo']=lfo;
  }
  node.connect(noiseGain); src.start();
  noiseNodes[kind]=src;
}
function stopNoise(kind){
  try{noiseNodes[kind]&&noiseNodes[kind].stop();}catch(e){}
  try{noiseNodes[kind+'_lfo']&&noiseNodes[kind+'_lfo'].stop();}catch(e){}
  delete noiseNodes[kind]; delete noiseNodes[kind+'_lfo'];
}
function stopAllNoise(){
  ['cabin','rain','ocean'].forEach(stopNoise);
  $$('.noise-toggle').forEach(b=>{b.classList.remove('on');b.textContent='开';});
}
$$('.noise-row').forEach(row=>{
  const kind=row.dataset.noise, btn=row.querySelector('.noise-toggle');
  btn.addEventListener('click',()=>{
    if(noiseNodes[kind]){stopNoise(kind);btn.classList.remove('on');btn.textContent='开';}
    else{startNoise(kind);btn.classList.add('on');btn.textContent='关';}
    vibrate(8);
  });
});
$('#noise-volume').addEventListener('input',e=>{
  if(noiseGain)noiseGain.gain.value=e.target.value/100*0.5;
});

/* ---------- 存档 ---------- */
function renderArchive(){
  const grid=$('#stamp-grid'); grid.innerHTML='';
  if(!state.visited.length){
    grid.innerHTML='<div class="stamp-empty">还没有到达记录，飞完第一趟就来盖章。</div>';
  }else{
    state.visited.forEach(code=>{
      const d=document.createElement('div'); d.className='stamp-chip';
      d.textContent=code; d.title=byCode[code]?byCode[code].name:code;
      grid.appendChild(d);
    });
  }
  const list=$('#record-list'); list.innerHTML='';
  if(!state.records.length){
    list.innerHTML='<div class="stamp-empty">暂无飞行记录。</div>';
  }
  state.records.forEach(r=>{
    const div=document.createElement('div'); div.className='record-item';
    const date=new Date(r.at);
    div.innerHTML=`<div><b>${r.from} → ${r.to}</b><small>${date.getMonth()+1}月${date.getDate()}日 · ${r.minutes} 分钟 · ${r.km.toLocaleString()} km · ${r.seat||''} ${r.scene||''}</small></div>
      <span class="record-badge${r.arrived?'':' diverted'}">${r.arrived?'已到达':'备降'}</span>`;
    list.appendChild(div);
  });
}

/* ---------- 启动 ---------- */
window.addEventListener('resize',()=>{
  pickerView.resize(); extendView.resize(); flightView.resize(); ticketView.resize();
});
if('serviceWorker' in navigator&&location.protocol.startsWith('http')){
  navigator.serviceWorker.register('sw.js').catch(()=>{});
}
playIntro();
