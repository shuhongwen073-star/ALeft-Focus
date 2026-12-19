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
const tileQueue=[]; let tileActive=0, tileActivePre=0; const TILE_CONC=24; // 4域名×6连接拉满
/* v15 动画限流闸：出机票动画（飞机划过+打印）期间预取降到最多2条在飞、总并发封顶6，
   可见/父级瓦片(prio<=1)优先放行；动画结束自动恢复全速。根治打印掉帧：
   旧版动画期24并发下载+逐瓦片空白检测+进度刷DOM与CSS动画抢主线程。 */
let animGateUntil=0, animGateTimer=null;
function animGate(ms){
  animGateUntil=Math.max(animGateUntil,performance.now()+ms);
  clearTimeout(animGateTimer);
  animGateTimer=setTimeout(()=>pumpTiles(),Math.max(0,animGateUntil-performance.now())+30);
}
const animGated=()=>performance.now()<animGateUntil;
let mapStyle='nightflight', terrainOn=false; // 飞行页默认夜航：无注记卫星底图+自绘正向地名，任何航向地名都不倒
try{localStorage.removeItem('ff_mapStyle');localStorage.removeItem('ff_map_style');}catch(e){} // 清掉旧默认样式缓存键，不让带注记样式冒充默认
/* 每趟飞行默认强制夜航（地名正向）；飞行中手动切样式只对本趟有效，下一趟回到夜航 */
function resetFlightStyle(){
  mapStyle='nightflight';
  $$('.layer-item').forEach(el=>el.classList.toggle('on',el.dataset.style===mapStyle));
  flightView.dirty=true;
}
/* v16 根治「图层与地图不对应」：旧滤镜只按浅色注记图调，v15 旋转强制卫星底图后
   同一滤镜套卫星图几乎无色（紫罗 hue-rotate 对灰色城市影像≈没变；夜间 invert
   套暗卫星图反而变浅灰）。每种样式双配方：filter=注记图，filterSat=卫星图
   （sepia 先注入色度再 hue-rotate 到目标色相，灰影像也染得上）。
   bg/bgSat 同理分开，加载期底色与最终色调一致。回归见 tests/regression.mjs。
   v19 观感根治：v16 filterSat 只是压暗/染色卫星影像，夜间与卫星图几乎一样（用户真机否决）。
   旋转跟随无注记底图只有卫星层，filterSat 改「先 grayscale 去掉卫星彩色质感，
   再 sepia+hue-rotate 统一染色」把影像转成对应风格：夜间=深蓝灰夜图（道路亮、地面暗、
   水体最暗；实测 invert 反相会让道路变暗、水体变亮，不用）、日间=浅色街图、
   夜航=饱和深蓝（与夜间低饱和蓝灰可区分）、其余色调再加强一档。像素断言见回归第 2 节。 */
const STYLES={
  nightflight:{label:'夜航·地名正向', filter:'brightness(0.94) contrast(1.12) saturate(1.05)', filterSat:'grayscale(0.8) brightness(0.62) contrast(1.3) sepia(0.7) hue-rotate(178deg) saturate(2.1)', sat:true, sw:'linear-gradient(135deg,#0d1622,#2c4a63)', bg:'#16222e', bgSat:'#16222e'},
  day:      {label:'日间', filter:'none', filterSat:'grayscale(0.85) brightness(1.42) contrast(0.78) sepia(0.15) hue-rotate(160deg) saturate(0.7)', labels:true, sw:'linear-gradient(135deg,#f3efe4,#cfe3d2)', bg:'#d9e2d4', bgSat:'#b9c0be'},
  night:    {label:'夜间', filter:'invert(0.92) hue-rotate(185deg) saturate(0.55) brightness(0.94) contrast(1.12)', filterSat:'grayscale(1) brightness(0.6) contrast(1.35) sepia(0.5) hue-rotate(178deg) saturate(0.9)', labels:true, sw:'linear-gradient(135deg,#101a2a,#274b63)', bg:'#101c28', bgSat:'#0d141c'},
  satellite:{label:'卫星', filter:'none', filterSat:'none', sat:true, sw:'linear-gradient(135deg,#2c4a2e,#7a9a5b)', bg:'#1a2420', bgSat:'#1a2420'},
  retro:    {label:'复古', filter:'sepia(0.65) saturate(0.75) contrast(0.95) brightness(1.03)', filterSat:'grayscale(0.4) sepia(0.95) saturate(1.15) contrast(0.98) brightness(1.06)', labels:true, sw:'linear-gradient(135deg,#e8d9b8,#c9a86a)', bg:'#e3d5b8', bgSat:'#8a7a5c'},
  ocean:    {label:'海蓝', filter:'sepia(0.22) hue-rotate(168deg) saturate(1.35)', filterSat:'grayscale(0.45) sepia(0.8) hue-rotate(172deg) saturate(2.1)', labels:true, sw:'linear-gradient(135deg,#bfe0f2,#5b93b8)', bg:'#bcd9ea', bgSat:'#4a7292'},
  forest:   {label:'森绿', filter:'sepia(0.18) hue-rotate(48deg) saturate(1.4)', filterSat:'grayscale(0.45) sepia(0.75) hue-rotate(52deg) saturate(2.1)', labels:true, sw:'linear-gradient(135deg,#cdeac8,#3d8b4f)', bg:'#cfe6cc', bgSat:'#40603e'},
  sunset:   {label:'日落', filter:'sepia(0.4) hue-rotate(-22deg) saturate(1.5) brightness(1.02)', filterSat:'grayscale(0.4) sepia(0.95) hue-rotate(-30deg) saturate(2.4) brightness(1.04)', labels:true, sw:'linear-gradient(135deg,#f6c48d,#e07a4a)', bg:'#f2cf9f', bgSat:'#8a5f45'},
  violet:   {label:'紫罗', filter:'sepia(0.28) hue-rotate(228deg) saturate(1.35) brightness(0.98)', filterSat:'grayscale(0.45) sepia(0.9) hue-rotate(232deg) saturate(2.3) brightness(0.97)', labels:true, sw:'linear-gradient(135deg,#d9c8f2,#7a5ba6)', bg:'#d8c9ee', bgSat:'#5e4a78'},
};
/* 样式×模式渲染决策（纯函数，回归矩阵直接测它）：旋转跟随一律无注记 sat 底图
   +filterSat 配方；北向上按样式自身图层。地形开关只叠加对比/饱和，不改色相。 */
function styleRender(styleKey,rotated,terrain){
  const st=STYLES[styleKey]||STYLES.day;
  const kind=rotated?'sat':(st.sat?'sat':'std');
  let filter=kind==='sat'?(st.filterSat!=null?st.filterSat:st.filter):st.filter;
  if(terrain)filter=(filter==='none'?'':filter+' ')+'contrast(1.18) saturate(1.25)';
  return {kind,filter,bg:kind==='sat'?(st.bgSat||st.bg):st.bg};
}
/* ---------- 图源兜底链（v11 根治空白） ----------
   CARTO basemaps 已改为返回「API KEY REQUIRED」惨白水印瓦片（实测），彻底移除，
   不再让任何单一未验证图源当唯一底图。只用实测可达源：高德 webrd/wprd（国内可靠、
   海外返回纯色空白图）、Esri 全球街图/灰图/影像。
   v14 起整屏单源：见下方 family 系统。空白/占位灰图检测拒绝坏图，靠同源父级兜底；
   全失败的瓦片15秒后可重新请求，不永久死掉。 */
const TILE_SOURCES={
  'gaode-std':(z,x,y,a)=>`https://webrd0${1+(((x+y)+(a||0))%4)}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=7&x=${x}&y=${y}&z=${z}`,
  'gaode-sat':(z,x,y,a)=>`https://wprd0${1+(((x+y)+(a||0))%4)}.is.autonavi.com/appmaptile?x=${x}&y=${y}&z=${z}&lang=zh_cn&size=1&scl=1&style=6`,
  'esri-street':(z,x,y)=>`https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/${z}/${y}/${x}`,
  'esri-gray':(z,x,y)=>`https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/${z}/${y}/${x}`,
  'esri-imagery':(z,x,y)=>`https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`,
};
/* ---------- 整屏单源（v14 根治拼布） ----------
   一屏只用一个图源家族：视图中心/出发地决定 gaode 或 esri，整屏所有瓦片同源，
   禁止逐瓦片按覆盖混源（左高德右 Esri、色块拼布的根源）。跨界用滞回：
   高德视图要中心走出外圈才整屏切 Esri，Esri 视图要中心进入核心区才整屏切回高德，
   不会在边界来回跳。家族内只重试同源（换子域名），空白=覆盖外，直接靠同源父级
   瓦片兜底（高德低 zoom 有周边国家陆地，放大糊但颜色统一）；网络全挂才整屏切另一家族。 */
const familyHealth={gaode:{streak:0,downUntil:0},esri:{streak:0,downUntil:0}};
function familyDown(f){return familyHealth[f].downUntil>Date.now();}
function familyResult(f,ok){
  const h=familyHealth[f];
  if(ok){h.streak=0;h.downUntil=0;}
  else if(++h.streak>=14){h.downUntil=Date.now()+60000;h.streak=0;} // 整源网络挂了才整屏切换
}
function pointInGaode(lat,lng,outer){ // 高德覆盖判定：核心区 / 外圈(滞回)
  if(outer){
    if(lng<70||lng>126||lat<16||lat>56)return false;
    if(lng>124.8&&lat<42)return false; // 济州/日韩以东
    if(lat<20&&lng<108.5)return false;
    if(lng<95&&lat<29)return false;
    return true;
  }
  if(lng<75||lng>122.5||lat<20||lat>53.5)return false;
  if(lat<23&&lng<107.5)return false;
  if(lng<98&&lat<30)return false;
  return true;
}
const familyForPoint=(lat,lng)=>pointInGaode(lat,lng,false)?'gaode':'esri';
function tileFamilyForTile(z,x,y){ // 预取默认家族：按瓦片中心外圈判定，与飞行整屏切换点对齐
  const n=2**z, lng=(x+0.5)/n*360-180;
  const lat=180/Math.PI*Math.atan(Math.sinh(Math.PI*(1-2*(y+0.5)/n)));
  return pointInGaode(lat,lng,true)?'gaode':'esri';
}
function tileChain(family,kind){ // 家族内同源重试，绝不跨家族/跨图层降级拼布
  if(family==='gaode')return kind==='sat'?['gaode-sat','gaode-sat','gaode-sat']:['gaode-std','gaode-std','gaode-std'];
  return kind==='sat'?['esri-imagery','esri-imagery']:['esri-street','esri-street'];
}
const tileKind=styleKey=>{const st=STYLES[styleKey||mapStyle];return st&&st.sat?'sat':'std';};
const tileKey=(z,x,y,styleKey,family,kind)=>`${family||'gaode'}/${kind||tileKind(styleKey)}/${z}/${x}/${y}`; // 键含家族+图层：同坐标高德/Esri、注记/无注记互不冒充
/* 瓦片滤镜预渲染：同一瓦片同一滤镜只算一次，逐帧只 drawImage */
let filtCount=0;
function tileImage(e,styleKey,filter){
  const f=filter;
  if(!f||f==='none')return e.img;
  const k=(styleKey||'')+'|'+f; // 预渲染缓存键含样式+完整滤镜串，切换样式绝不串图
  e.filt=e.filt||{};
  if(e.filt[k])return e.filt[k];
  try{
    const c=document.createElement('canvas');c.width=c.height=TILE;
    const x=c.getContext('2d');x.filter=f;x.drawImage(e.img,0,0,TILE,TILE);
    // v14 根治「选夜间还是白天」：旧代码 tileCache.size>1200 直接返回未滤镜原图，
    // 走廊预取一跑缓存必超1200，之后所有样式滤镜全失效。改为滤镜画布数量封顶淘汰，
    // 淘汰只清预渲染缓存（下帧按需重算可见瓦片），永不跳过滤镜本身。
    if(filtCount>600){for(const t of tileCache.values())t.filt=null;filtCount=0;e.filt={};}
    e.filt[k]=c;filtCount++;return c;
  }catch(err){return e.img;}
}
function enqueueTile(job){
  let i=tileQueue.length;
  while(i>0&&tileQueue[i-1].prio>job.prio)i--;
  tileQueue.splice(i,0,job);
  pumpTiles();
}
function requestTile(z,x,y,priority,onload,styleKey,family,kindOverride){
  family=family||tileFamilyForTile(z,x,y);
  const n=2**z; x=((x%n)+n)%n;
  if(y<0||y>=n) return null;
  const prio=priority===true?0:priority===false||priority==null?2:priority; // 0可见 1前方/父级 2走廊 3预热
  const kind=kindOverride||tileKind(styleKey);
  const k=tileKey(z,x,y,styleKey,family,kind);
  let e=tileCache.get(k);
  if(e){
    if(e.ok){if(onload)onload();}
    else{
      if(onload){e.waiters=e.waiters||[];if(!e.waiters.includes(onload))e.waiters.push(onload);}
      if(e.job&&prio<e.job.prio)e.job.prio=prio;
      if(e.failedAt&&Date.now()-e.failedAt>15000&&!e.job){ // 全链失败不永久死，15秒后重试
        e.failedAt=0;
        e.job={e,z,x,y,prio,styleKey,family,kind,chain:tileChain(family,kind),stage:0};
        enqueueTile(e.job);
      }
    }
    return e;
  }
  e={img:new Image(),ok:false,waiters:onload?[onload]:[],src:null,failedAt:0};
  e.img.crossOrigin='anonymous'; e.img.decoding='async';
  try{e.img.fetchPriority=prio===0?'high':'low';}catch(err){}
  tileCache.set(k,e);
  e.job={e,z,x,y,prio,styleKey,family,kind,chain:tileChain(family,kind),stage:0};
  enqueueTile(e.job);
  return e;
}
/* 坏图检测：①空白/纯色（高德海外空白图整张纯色）；
   ②Esri「Map data not yet available」占位灰图——实测特征：2521字节、平均亮度≈205、
   标准差≈3.4、饱和度=0（整图零色彩+中灰+近乎平坦，只有斜排小字）。
   真实瓦片哪怕海洋/雪地也有色彩或明暗差；Esri 灰图亮度≈233 不误伤。 */
function tileLooksBlank(img){
  try{
    const c=document.createElement('canvas');c.width=c.height=32;
    const x=c.getContext('2d');x.drawImage(img,0,0,32,32);
    const d=x.getImageData(0,0,32,32).data;
    let mn=255,mx=0,sum=0,satSum=0;const lum=[];
    for(let i=0;i<d.length;i+=4){
      const v=(d[i]+d[i+1]+d[i+2])/3;lum.push(v);sum+=v;
      satSum+=Math.max(d[i],d[i+1],d[i+2])-Math.min(d[i],d[i+1],d[i+2]);
      if(v<mn)mn=v;if(v>mx)mx=v;
    }
    const mean=sum/lum.length, meanSat=satSum/lum.length;
    let varSum=0;for(const v of lum)varSum+=(v-mean)*(v-mean);
    const std=Math.sqrt(varSum/lum.length);
    if((mx-mn)<=8&&std<=2.5)return true; // 纯色空白
    if(meanSat<3&&mean>185&&mean<222&&std<9)return true; // Esri 无数据占位灰图
    return false;
  }catch(e){return false;} // 读不了像素就当有图，宁可画也不空白
}
function pumpTiles(){
  while(tileQueue.length){
    const gated=animGated();
    if(tileActive>=(gated?6:TILE_CONC))break; // 动画期总并发封顶6
    let idx=0;
    if(gated){ // 动画期预取(prio>=2)最多2条在飞，可见/父级(prio<=1)优先
      idx=tileQueue.findIndex(j=>j.prio<=1||tileActivePre<2);
      if(idx<0)break;
    }
    const job=tileQueue.splice(idx,1)[0]; tileActive++; if(job.prio>=2)tileActivePre++;
    const srcName=job.chain[job.stage];
    let settled=false;
    const finish=outcome=>{ // 'ok' | 'blank' | 'fail'
      if(settled)return; settled=true; clearTimeout(watchdog);
      tileActive--; if(job.prio>=2)tileActivePre--;
      if(outcome==='ok'){
        familyResult(job.family,true);
        job.e.ok=true; job.e.src=srcName; job.e.filt=null; job.e.failedAt=0; job.e.job=null;
        const w=job.e.waiters||[];job.e.waiters=[];w.forEach(f=>f());
      }else{
        if(outcome==='fail')familyResult(job.family,false); // 空白是覆盖问题，不算整源故障
        if(outcome!=='blank'&&job.stage<job.chain.length-1){ // 网络失败同源换子域名重试；空白重试无意义，靠父级兜底
          job.stage++;
          setTimeout(()=>enqueueTile(job),40);
        }else{ // 全链失败：父级兜底先顶着，15秒后可重试
          job.e.failedAt=Date.now(); job.e.job=null;
          const w=job.e.waiters||[];job.e.waiters=[];w.forEach(f=>f());
        }
      }
      pumpTiles();
    };
    // 看门狗：可见瓦片超3秒未回就降级下一源，不占连接等死（预取放宽到5秒）
    const watchdog=setTimeout(()=>{try{job.e.img.src='';}catch(e){} finish('fail');},job.prio<=1?6000:8000); // 父级兜底先铺着，宁可等高德也不急着降级拼布
    job.e.img.onload=()=>{
      if(tileLooksBlank(job.e.img)){finish('blank');return;} // 链尾坏图也拒绝，父级瓦片兜底
      finish('ok');
    };
    job.e.img.onerror=()=>finish('fail');
    job.e.img.src=TILE_SOURCES[srcName](job.z,job.x,job.y,job.stage);
  }
}
/* 预取：走廊采样 + 封顶，返回进度回调 */
function prefetchTiles(list,onProgress,prio,styleKey,family,kindOverride){
  let done=0;
  const seen=new Set(); const uniq=[];
  for(const t of list){const fam=family||tileFamilyForTile(t.z,t.x,t.y);const k=tileKey(t.z,t.x,t.y,styleKey,fam,kindOverride);
    if(!seen.has(k)){seen.add(k);uniq.push({t,fam});}}
  if(!uniq.length){onProgress&&onProgress(1);return;}
  uniq.forEach(({t,fam})=>{
    const e=tileCache.get(tileKey(t.z,t.x,t.y,styleKey,fam,kindOverride));
    if(e&&e.ok){done++;onProgress&&onProgress(done/uniq.length);return;}
    requestTile(t.z,t.x,t.y,prio==null?2:prio,()=>{done++;onProgress&&onProgress(done/uniq.length);},styleKey,fam,kindOverride);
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
    this.center={lat:31.2,lng:121.34}; this.zoom=9; this.rotation=0; this.pitch=0;
    this.anchorY=0.5; this.dirty=true; this.onDraw=null; this.styleKey=null; this._tileCb=()=>{this.dirty=true;}; // null=跟随飞行页图层选择
    this.family=null; this.baseFamily=null; this.familyOverride=null; // 整屏单源：override=按出发地定源
    this.vecCtl=null; this.vecOn=false; this.vecEngine=null; // 矢量引擎（腾讯 tencent.js / 高德 amap.js），无 key 时恒为栅格
  }
  attachVector(engine,hooks){ this.vecEngine=engine; this.vecCtl=engine.createController(this.cv,hooks); }
  resolveFamily(){ // 整屏单源判定：override(出发地) 或中心滞回；整源网络挂了才整屏切另一家族
    if(!this.familyOverride){
      const {lat,lng}=this.center;
      if(!this.baseFamily)this.baseFamily=familyForPoint(lat,lng);
      else if(this.baseFamily==='gaode'&&!pointInGaode(lat,lng,true))this.baseFamily='esri';
      else if(this.baseFamily==='esri'&&pointInGaode(lat,lng,false))this.baseFamily='gaode';
    }
    let fam=this.familyOverride||this.baseFamily;
    if(familyDown(fam))fam=fam==='gaode'?'esri':'gaode';
    this.family=fam;
    return fam;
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
  /* 世界像素 -> 屏幕坐标（矢量引擎时经 lngLatToContainer 对齐旋转+俯仰） */
  toScreen(lat,lng){
    if(this.vecOn&&this.vecCtl){
      const p=this.vecCtl.toScreen(lat,lng);
      if(p)return p;
    }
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
    const sk=this.styleKey||mapStyle;
    const family=this.resolveFamily(); // 整屏一个图源家族，所有瓦片/父级兜底同源
    /* 矢量引擎（腾讯优先于高德，见文件尾选定）：有 key+SDK 就绪+国内覆盖区整屏用
       矢量底图（地名活字永不倒、道路线条干净）；海外/无 key/加载失败整屏回退栅格，
       绝不混源拼布。canvas 变透明叠加层：航线/飞机/黄牌动画照常，坐标经 SDK 投影对齐。 */
    const wantVec=!!(this.vecCtl&&this.vecEngine&&this.vecEngine.shouldUse(family,this.vecEngine.ready(),this.vecEngine.configured()));
    if(this.vecCtl)this.vecCtl.setActive(wantVec);
    this.vecOn=wantVec;
    if(this.vecOn){
      const ok=this.vecCtl.sync({center:this.center,zoom:this.zoom,rotation:this.rotation,
        pitch:this.pitch||0,anchorY:this.anchorY,styleKey:sk,terrain:terrainOn});
      if(ok){
        ctx.setTransform(dpr,0,0,dpr,0,0);
        ctx.clearRect(0,0,w,h);
        const rotNormA=Math.atan2(Math.sin(this.rotation),Math.cos(this.rotation));
        this.rotated=Math.abs(rotNormA)>0.03;
        if(this.onDraw)this.onDraw(ctx,this);
        this.dirty=false;
        return;
      }
      this.vecOn=false; this.vecCtl.setActive(false); // 建图失败整屏回退栅格，不白屏
    }
    ctx.setTransform(dpr,0,0,dpr,0,0);
    // 特色样式本质是滤镜变体，底图只用高德/Esri 兜底链（v11 移除 CARTO 水印源）；
    // 追随旋转时自绘城市标注正向，优先保证有图，绝不整屏空白
    const effKey=sk;
    this.effKey=effKey;
    // v15 根治地名倒置：旋转跟随时带注记瓦片的地名烧在图里随地图转（南向整屏倒字）。
    // 旋转一律无注记底图（同家族内：高德卫星/Esri影像）+自绘正向标注；
    // 北向上(rotation≈0)保留注记瓦片。样式滤镜照常套在无注记底图上。
    const rotNorm=Math.atan2(Math.sin(this.rotation),Math.cos(this.rotation));
    this.rotated=Math.abs(rotNorm)>0.03;
    const render=styleRender(effKey,this.rotated,terrainOn); // 图层/滤镜/底色一处决策，防改这边错那边
    const kind=render.kind;
    this.tileKind=kind;
    ctx.fillStyle=render.bg||'#0b0e13'; ctx.fillRect(0,0,w,h); // 底色贴合样式海洋色，缺图也不出色块
    ctx.imageSmoothingEnabled=true; try{ctx.imageSmoothingQuality='high';}catch(e){}
    // 高清：按 DPR 请求高一档 zoom 瓦片再缩小绘制（256瓦片不再被拉伸2-3倍发糊），只缩小不放大
    const z=clamp(Math.ceil(this.zoom+Math.log2(Math.min(dpr,2))),3,16), f=2**(this.zoom-z);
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
    const filter=render.filter;
    this.tileFilter=filter; // 滤镜预渲染进瓦片缓存，不再每帧对整屏 drawImage 套 filter
    // 父级兜底整层先铺（同源同滤镜、逐级去重）：精确瓦片没到/覆盖外空白时，
    // 底下是同源低 zoom 地图放大版，颜色统一，绝不露矩形色块/黑块
    for(let pz=Math.max(3,z-4);pz<z;pz++){
      const sh=z-pz, s=TILE*2**sh;
      const ax0=Math.floor(x0/2**sh), ax1=Math.floor(x1/2**sh);
      const ay0=Math.floor(y0/2**sh), ay1=Math.floor(y1/2**sh);
      for(let ay=ay0;ay<=ay1;ay++)for(let ax=ax0;ax<=ax1;ax++){
        const n=2**pz, wx=((ax%n)+n)%n;
        if(ay<0||ay>=n)continue;
        const e=requestTile(pz,wx,ay,1,this._tileCb,effKey,family,kind);
        if(e&&e.ok)ctx.drawImage(tileImage(e,effKey,filter),ax*s,ay*s,s+0.6,s+0.6);
      }
    }
    for(let ty=y0;ty<=y1;ty++)for(let tx=x0;tx<=x1;tx++)
      this.drawTile(z,tx,ty,effKey,filter,family,kind);
    ctx.restore();
    if(sk==='nightflight'){ // 夜航提亮：柔和蓝调罩层，陆地/海岸线不死黑
      const g=ctx.createLinearGradient(0,0,0,h);
      g.addColorStop(0,'rgba(64,110,150,.14)');g.addColorStop(.55,'rgba(40,80,120,.05)');g.addColorStop(1,'rgba(10,20,34,.16)');
      ctx.fillStyle=g;ctx.fillRect(0,0,w,h);
    }
    if(this.onDraw)this.onDraw(ctx,this);
    this.dirty=false;
  }
  drawTile(z,x,y,effKey,filter,family,kind){
    const n=2**z, wx=((x%n)+n)%n;
    if(y<0||y>=n)return true;
    const e=requestTile(z,wx,y,true,this._tileCb,effKey||this.styleKey,family||this.family,kind);
    if(e&&e.ok){this.ctx.drawImage(tileImage(e,effKey||this.styleKey,filter),x*TILE,y*TILE,TILE+0.6,TILE+0.6);return true;}
    return false;
  }
}
function drawRoute(ctx,view,a,b,progress,color,flow){
  const steps=64; ctx.save();
  ctx.strokeStyle=color?color+'55':'rgba(226,59,59,.28)'; ctx.lineWidth=7; ctx.lineCap='round'; ctx.beginPath();
  for(let i=0;i<=steps;i++){const p=gcPoint(a,b,i/steps),g=wgs2gcj(p.lat,p.lng),s=view.toScreen(g.lat,g.lng);
    i?ctx.lineTo(s.x,s.y):ctx.moveTo(s.x,s.y);}
  ctx.stroke();
  ctx.strokeStyle=color||'#e23b3b'; ctx.lineWidth=3.2; ctx.beginPath();
  const upto=Math.max(1,Math.round(steps*clamp(progress,0,1)));
  for(let i=0;i<=upto;i++){const p=gcPoint(a,b,i/steps),g=wgs2gcj(p.lat,p.lng),s=view.toScreen(g.lat,g.lng);
    i?ctx.lineTo(s.x,s.y):ctx.moveTo(s.x,s.y);}
  ctx.stroke();
  if(flow){ // 前方航线流动虚线：地面慢时也能感知在推进
    ctx.strokeStyle='rgba(255,255,255,.85)'; ctx.lineWidth=3.2;
    ctx.setLineDash([2,16]); ctx.lineDashOffset=-(performance.now()/28)%18;
    ctx.beginPath();
    for(let i=upto;i<=steps;i++){const p=gcPoint(a,b,i/steps),g=wgs2gcj(p.lat,p.lng),s=view.toScreen(g.lat,g.lng);
      i===upto?ctx.moveTo(s.x,s.y):ctx.lineTo(s.x,s.y);}
    ctx.stroke(); ctx.setLineDash([]);
  }
  ctx.restore();
}
/* 修长客机剪影（v19，用户嫌旧图标臃肿）：100×100 机头朝上，机身宽仅 10、
   后掠翼翼尖小弦长、尾翼比例协调。全站共用同一条路径：飞行页/选机场 canvas
   drawPlane + index.html 登机牌弧线/舱门页/出票划过 SVG（d 字符串一致，回归断言）。 */
const PLANE_PATH='M50 2 C53 8 55 16 55 26 L55 38 L94 66 Q96 68 95.5 70.5 L55 58 L55 79 L73 91 Q74.5 92.5 73.5 94 L55 89 L55 95 Q55 98 50 98 Q45 98 45 95 L45 89 L26.5 94 Q25.5 92.5 27 91 L45 79 L45 58 L4.5 70.5 Q4 68 6 66 L45 38 L45 26 C45 16 47 8 50 2 Z';
const planePath2D=typeof Path2D!=='undefined'?new Path2D(PLANE_PATH):null;
function drawPlane(ctx,x,y,angle,size,color){
  // 细腻光晕：任何底图上飞机都醒目，但不糊成一团
  const halo=ctx.createRadialGradient(x,y,2,x,y,size*.85);
  halo.addColorStop(0,'rgba(255,255,255,.26)');halo.addColorStop(.55,'rgba(255,220,140,.09)');halo.addColorStop(1,'rgba(255,255,255,0)');
  ctx.save();ctx.fillStyle=halo;ctx.beginPath();ctx.arc(x,y,size*.85,0,Math.PI*2);ctx.fill();ctx.restore();
  ctx.save(); ctx.translate(x,y); ctx.rotate(angle); ctx.scale(size/100,size/100); ctx.translate(-50,-50);
  ctx.fillStyle=color||'#ffffff';
  ctx.shadowColor='rgba(0,0,0,.5)'; ctx.shadowBlur=18; ctx.shadowOffsetY=7;
  ctx.fill(planePath2D);
  ctx.shadowColor='transparent';
  ctx.strokeStyle='rgba(10,16,24,.35)'; ctx.lineWidth=1.6; ctx.stroke(planePath2D); // 白机身在亮底图上也看得清
  // 发动机短舱 + 驾驶舱窗：小细节不臃肿
  ctx.fillStyle='rgba(10,16,24,.16)';
  for(const ex of [27,73]){ctx.beginPath();ctx.ellipse(ex,61,3.4,6.5,0,0,Math.PI*2);ctx.fill();}
  ctx.fillStyle='rgba(10,16,24,.45)';
  ctx.beginPath();ctx.ellipse(50,13,2.6,4.2,0,0,Math.PI*2);ctx.fill();
  ctx.restore();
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
/* 自绘正向地名（v15）：旋转跟随底图无注记，地名在屏幕坐标正向绘制，永不倒置。
   城市级来自机场库；区县级为主要城市核心区（坐标近似，标注用途足够）。 */
const PLACE_LABELS=[
 // 上海
 ['黄浦',31.231,121.470],['徐汇',31.188,121.437],['长宁',31.220,121.424],['静安',31.229,121.448],
 ['普陀',31.249,121.396],['虹口',31.265,121.505],['杨浦',31.259,121.526],['浦东新区',31.221,121.544],
 ['闵行',31.112,121.382],['宝山',31.405,121.490],['嘉定',31.375,121.265],['松江',31.032,121.228],
 ['青浦',31.151,121.124],['奉贤',30.918,121.474],['金山',30.742,121.342],['崇明',31.626,121.398],
 // 北京
 ['东城',39.928,116.417],['西城',39.912,116.366],['朝阳',39.921,116.486],['海淀',39.960,116.298],
 ['丰台',39.858,116.287],['石景山',39.906,116.223],['通州',39.910,116.657],['大兴',39.728,116.341],
 ['昌平',40.220,116.231],['顺义',40.128,116.654],
 // 广州 / 深圳
 ['越秀',23.129,113.266],['天河',23.125,113.361],['海珠',23.083,113.317],['白云',23.162,113.273],
 ['番禺',22.938,113.384],['黄埔',23.106,113.459],
 ['福田',22.541,114.055],['罗湖',22.548,114.132],['南山',22.533,113.930],['宝安',22.554,113.884],
 ['龙岗',22.720,114.247],['龙华',22.657,114.030],
 // 成都 / 重庆 / 天津
 ['锦江',30.656,104.083],['青羊',30.677,104.062],['武侯',30.642,104.043],['成华',30.660,104.103],
 ['金牛',30.692,104.043],['高新',30.572,104.064],
 ['渝中',29.557,106.569],['江北',29.606,106.575],['南岸',29.523,106.564],['沙坪坝',29.541,106.455],
 ['九龙坡',29.502,106.511],
 ['和平',39.118,117.195],['河西',39.113,117.217],['南开',39.139,117.155],['滨海新区',39.032,117.704],
 // 杭州 / 南京 / 武汉 / 西安 / 阜阳
 ['上城',30.246,120.169],['西湖',30.259,120.130],['拱墅',30.320,120.142],['滨江',30.208,120.211],
 ['萧山',30.163,120.264],['余杭',30.418,120.299],
 ['玄武',32.050,118.797],['鼓楼',32.066,118.769],['建邺',32.006,118.732],['江宁',31.953,118.840],
 ['武昌',30.554,114.316],['汉口',30.595,114.270],['汉阳',30.554,114.218],['洪山',30.501,114.343],
 ['碑林',34.251,108.947],['雁塔',34.213,108.948],['未央',34.308,108.946],['长安',34.158,108.907],
 ['颍州',32.862,115.807],['颍东',32.882,115.887],['颍泉',32.933,115.812],
].map(([name,lat,lng])=>{const g=wgs2gcj(lat,lng);return{name,glat:g.lat,glng:g.lng};});
function drawFlightLabels(ctx,view,o,d){
  ctx.save();
  ctx.textAlign='left'; ctx.textBaseline='middle';
  const drawn=[];
  const place=(s,lab,big)=>{
    if(s.x<8||s.x>view.w-76||s.y<54||s.y>view.h-170)return false;
    const gap=big?(view.zoom>11?72:96):58;
    if(drawn.some(p=>Math.hypot(p.x-s.x,p.y-s.y)<gap))return false;
    drawn.push(s);
    ctx.font=big?'800 14px -apple-system,"PingFang SC",sans-serif':'700 12px -apple-system,"PingFang SC",sans-serif';
    ctx.beginPath();ctx.arc(s.x,s.y,big?3.2:2.4,0,Math.PI*2);
    ctx.fillStyle='rgba(255,255,255,.92)';ctx.fill();
    ctx.lineWidth=3.5;ctx.strokeStyle='rgba(5,10,16,.72)';
    ctx.strokeText(lab,s.x+8,s.y);
    ctx.fillStyle=big?'#ffffff':'rgba(240,246,252,.94)';ctx.fillText(lab,s.x+8,s.y);
    return true;
  };
  // 城市级（机场库，tier1 优先，同城只标一次）
  const seenCity=new Set([o.city,d.city]);
  for(const a of AIRPORTS.slice().sort((x,y)=>x.tier-y.tier)){
    if(seenCity.has(a.city))continue;
    if(place(view.toScreen(a.glat,a.glng),a.city,true))seenCity.add(a.city);
    if(drawn.length>=12)break;
  }
  // 区县级（放大到城区比例才出，避免低 zoom 挤成一团）
  if(view.zoom>=10.1){
    for(const pl of PLACE_LABELS){
      place(view.toScreen(pl.glat,pl.glng),pl.name,false);
      if(drawn.length>=22)break;
    }
  }
  ctx.restore();
}
/* 速度感：云雾向机尾流动 + 航迹尾流，长航线地面慢时也看得出在飞 */
function drawSpeedWisps(ctx,view,plane){
  const t=performance.now()/1000;
  ctx.save();
  // 柔和云团：大椭圆径向渐变缓慢下飘，不再是竖条
  for(let i=0;i<9;i++){
    const seed=((i*73)%100)/100, seed2=((i*41)%100)/100;
    const x=seed*view.w+Math.sin(t*0.12+i*2.1)*26;
    const speed=16+seed2*22;
    const y=((i*197+t*speed)%(view.h+320))-160;
    const rx=90+seed*150, ry=rx*0.34;
    const grad=ctx.createRadialGradient(x,y,4,x,y,rx);
    grad.addColorStop(0,`rgba(255,255,255,${0.10+seed2*0.08})`);
    grad.addColorStop(0.65,`rgba(255,255,255,${0.04+seed2*0.03})`);
    grad.addColorStop(1,'rgba(255,255,255,0)');
    ctx.fillStyle=grad;
    ctx.save();ctx.translate(x,y);ctx.scale(1,ry/rx);ctx.translate(-x,-y);
    ctx.beginPath();ctx.arc(x,y,rx,0,Math.PI*2);ctx.fill();ctx.restore();
  }
  // 尾流：机尾后方渐隐双线（柔和）
  ctx.lineCap='round';
  [-13,13].forEach(off=>{
    const grad=ctx.createLinearGradient(plane.x+off,plane.y+18,plane.x+off*1.8,plane.y+104);
    grad.addColorStop(0,'rgba(255,255,255,.30)');grad.addColorStop(1,'rgba(255,255,255,0)');
    ctx.strokeStyle=grad;ctx.lineWidth=3;
    ctx.beginPath();ctx.moveTo(plane.x+off,plane.y+18);ctx.lineTo(plane.x+off*1.8,plane.y+104);ctx.stroke();
  });
  ctx.restore();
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
  // 动画期间预热：出发机场周边 + 选机场底图。错峰限流，避免瓦片解码在 A 收拢时抢主线程卡顿
  const o=origin();
  $('#intro-from-code').textContent=o.code;
  const warm=[...tilesAround(o.glat,o.glng,9,1),...tilesAround(o.glat,o.glng,10,1),
              ...tilesAround(o.glat,o.glng,11,1),...tilesAround(o.glat,o.glng,8,1)];
  let warmPct=0;
  prefetchTiles(warm,p=>{warmPct=p;const pct=Math.round(p*100);if(pct!==warm._pct){warm._pct=pct;$('#intro-map-pct').textContent=`MAP ${pct}% · TAP TO SKIP`;}},3,'night',familyForPoint(o.glat,o.glng));
  // 第二批（高清层）等结尾画面播完、浏览器空闲时再下，不与动画抢帧
  const warm2=()=>prefetchTiles([...tilesAround(o.glat,o.glng,12,1),...tilesAround(o.glat,o.glng,11,2)],null,3,mapStyle,familyForPoint(o.glat,o.glng));
  if(window.requestIdleCallback)setTimeout(()=>requestIdleCallback(warm2,{timeout:2500}),3600);
  else setTimeout(warm2,3800);
  const t0=performance.now(); let finished=false;
  const finish=()=>{
    if(finished)return; finished=true;
    intro.classList.add('open');
    setTimeout(()=>{show('home');const t=$('#home-toast');t.classList.add('show');
      setTimeout(()=>t.classList.remove('show'),1800);},780);
  };
  intro.addEventListener('pointerdown',finish,{once:true});
  requestAnimationFrame(()=>chars.forEach(c=>c.classList.add('in')));
  setTimeout(()=>{ // 裂开散出，A 柔和淡出与结尾画面交叉衔接，不突然跳变
    chars.forEach((c,i)=>{
      if(i===0)c.classList.add('keep');
      else c.classList.add(i<5?'scatter-l':'scatter-r');
    });
    setTimeout(()=>{ $('#intro-logo').classList.add('show'); $('.intro-line').classList.add('grow'); },340);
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
  searchAirports(q,293).forEach(a=>{
    const b=document.createElement('button'); b.type='button';
    b.innerHTML=`<span>${a.name} <small>${a.city}</small></span><span class="sr-code">${a.code}</span>`;
    b.addEventListener('click',()=>{
      state.current=a.code; store.set('current',a.code);
      if(window.FFAccount)FFAccount.queueSync(true);
      if(state.dest&&state.dest.code===a.code)state.dest=null;
      visCache={key:'',list:[]}; // 选机场以新出发地为中心重新算圈
      $('#switch-sheet').classList.add('hidden');
      renderHome(); toast(`出发机场已切换为${a.name}`);
      const hb=$('#home-airport-btn');hb.classList.remove('pop');void hb.offsetWidth;hb.classList.add('pop');
      prefetchTiles([...tilesAround(a.glat,a.glng,9,2),...tilesAround(a.glat,a.glng,10,2),...tilesAround(a.glat,a.glng,11,1)],null,3,'night',familyForPoint(a.glat,a.glng));
    });
    list.appendChild(b);
  });
}
$('#switch-search').addEventListener('input',e=>renderSwitchList(e.target.value.trim()));
function searchAirports(q,limit){
  q=(q||'').toLowerCase();
  const pool=q?AIRPORTS.filter(a=>a.code.toLowerCase().includes(q)||a.name.includes(q)||a.city.includes(q))
              :AIRPORTS.slice().sort((a,b)=>a.tier-b.tier); // 全部293个（含国外），枢纽在前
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
    pg.style.transform=`translateX(${off*-52}px) scale(${1-Math.min(.06,Math.abs(off)*.06)})`;
    pg.style.opacity=String(clamp(1-Math.abs(off)*0.75,0.15,1));
  });
  // 背景光晕随页滑动（倒计时蓝 -> 正计时青 -> 联飞紫），与文字视差同步
  const hues=[[64,84,120],[38,110,110],[96,64,140]];
  const i0=clamp(Math.floor(pos),0,2), i1=clamp(i0+1,0,2), fr=clamp(pos-i0,0,1);
  const mix=hues[i0].map((v,k)=>Math.round(lerp(v,hues[i1][k],fr)));
  $('#mode').style.background=`radial-gradient(110% 65% at ${90-pos*38}% 0%,rgba(${mix[0]},${mix[1]},${mix[2]},.36),transparent 55%),linear-gradient(180deg,#0d1016,#090b0f)`;
}
modeTrack.addEventListener('scroll',()=>requestAnimationFrame(syncMode),{passive:true});
$('#btn-mode-next').addEventListener('click',()=>{
  vibrate(12);
  if(state.mode==='group'){toast('联飞模式即将推出，敬请期待');vibrate([16,40,16]);return;}
  show('picker');
});

/* ---------- 选机场 ---------- */
const pickerView=new MapView($('#picker-map')); pickerView.styleKey='night'; // 选机场北向上，地名正着
let pickerRangeKm=0, pickerEnterAt=0, routeDrawAt=0, rulerDragging=false;
function rangeForMinutes(m){return clamp(m*12.5,120,12000);} // 约750km/h
/* 选机场相机：刻度定目标 zoom，用户可拖动平移/捏合缩放（zoomDelta 叠加在刻度 zoom 上） */
const pickerCam={center:null,zoomDelta:0,zoom:8,interacting:false};
function enterPicker(){
  pickerEnterAt=performance.now(); routeDrawAt=0;
  const o=origin();
  pickerView.resize();
  pickerCam.center={lat:o.glat,lng:o.glng};
  pickerCam.zoomDelta=0;
  pickerView.rotation=0; pickerView.anchorY=0.46;
  pickerView.familyOverride=familyForPoint(o.glat,o.glng); // 整屏按出发地定源，拖到韩国也不拼布
  updateRuler(true);
  pickerCam.zoom=zoomForRange(pickerRangeKm);
  renderDestCards();
  prefetchTiles([...tilesAround(o.glat,o.glng,9,2),...tilesAround(o.glat,o.glng,10,2)],null,3,'night',pickerView.familyOverride);
  drawPicker();
}
/* 选机场可见地图区：顶部按钮与底部面板之间，范围圈贴合这块区域（不再缩到全国视角） */
function pickerVisibleArea(){
  const h=pickerView.h||innerHeight;
  const bottomEl=document.querySelector('.picker-bottom');
  const top=118; // 返回/搜索按钮 + 计数牌下方
  const bottom=bottomEl&&bottomEl.offsetTop?bottomEl.offsetTop-6:h*0.58;
  return {top,bottom,height:Math.max(180,bottom-top)};
}
function zoomForRange(km){
  // 范围圈直径贴合可见区并略超出（上下被顶栏/底部面板自然裁切），地图不缩到全国视角
  const w=pickerView.w||innerWidth;
  const va=pickerVisibleArea();
  const diameterPx=Math.min(w*1.18,va.height*1.22);
  const metersPerPixel=km*1000*2/diameterPx;
  const z=Math.log2(156543.03*Math.cos(rad(origin().glat))/metersPerPixel);
  return clamp(z,3.2,11.5);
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
let pickerLastDraw=0, pickerCardsKey='', pickerHit=[];
function drawPicker(){
  if(state.screen!=='picker')return;
  const nowMs=performance.now();
  const targetZoom=clamp(zoomForRange(pickerRangeKm)+pickerCam.zoomDelta,3,14);
  const busy=pickerCam.interacting||rulerDragging||pickerView.dirty
    ||Math.abs(targetZoom-pickerCam.zoom)>0.002
    ||nowMs-pickerEnterAt<900||(routeDrawAt&&nowMs-routeDrawAt<700);
  if(!busy&&nowMs-pickerLastDraw<50){requestAnimationFrame(drawPicker);return;} // 静止只脉冲降频，不满帧重绘
  pickerLastDraw=nowMs;
  pickerCam.zoom+=(targetZoom-pickerCam.zoom)*(pickerCam.interacting?1:0.18);
  if(Math.abs(targetZoom-pickerCam.zoom)<0.002)pickerCam.zoom=targetZoom;
  pickerView.zoom=pickerCam.zoom;
  pickerView.rotation=0; // 选机场永远北向上，地名正着
  pickerView.center=pickerCam.center||{lat:origin().glat,lng:origin().glng};
  const va=pickerVisibleArea();
  pickerView.anchorY=clamp((va.top+va.bottom)/2/(pickerView.h||innerHeight),0.18,0.6);
  pickerView.onDraw=(ctx,view)=>{
    const o=origin(), c=view.toScreen(o.glat,o.glng);
    const edge=gcPoint(o,{lat:o.lat+pickerRangeKm/111.32,lng:o.lng},1);
    const eg=wgs2gcj(edge.lat,edge.lng), es=view.toScreen(eg.lat,eg.lng);
    const r=Math.abs(c.y-es.y);
    const enterT=clamp((performance.now()-pickerEnterAt)/720,0,1);
    const enterE=1-Math.pow(1-enterT,3);
    ctx.save();
    ctx.beginPath(); ctx.arc(c.x,c.y,r*enterE,0,Math.PI*2);
    ctx.fillStyle=`rgba(255,255,255,${0.07*enterE})`; ctx.fill();
    ctx.strokeStyle=`rgba(255,255,255,${0.5*enterE})`; ctx.lineWidth=1.6; ctx.stroke();
    if(rulerDragging){
      const bt=(performance.now()%1100)/1100;
      ctx.beginPath(); ctx.arc(c.x,c.y,r*(0.97+bt*0.09),0,Math.PI*2);
      ctx.strokeStyle=`rgba(247,201,72,${0.55*(1-bt)})`; ctx.lineWidth=2.4; ctx.stroke();
    }
    ctx.restore();
    if(state.dest){
      const rt=routeDrawAt?clamp((performance.now()-routeDrawAt)/620,0,1):1;
      drawRoute(ctx,view,o,state.dest,1-Math.pow(1-rt,3),'#ffffff');
    }
    drawPickerMarkers(ctx,view); // 黄牌 canvas 绘制：235 个也只是一次绘制，无 DOM 布局
    drawAirportChip(ctx,view,o,true);
    const t=(performance.now()%1800)/1800;
    ctx.save();
    ctx.beginPath(); ctx.arc(c.x,c.y,9+t*22,0,Math.PI*2);
    ctx.strokeStyle=`rgba(255,255,255,${0.5*(1-t)})`; ctx.lineWidth=2; ctx.stroke();
    ctx.beginPath(); ctx.arc(c.x,c.y,8,0,Math.PI*2); ctx.fillStyle='#0b0d10'; ctx.fill();
    ctx.lineWidth=3; ctx.strokeStyle='#fff'; ctx.stroke();
    ctx.restore();
  };
  pickerView.draw();
  const ck=`${Math.round(pickerRangeKm)}|${state.dest?state.dest.code:''}`;
  if(ck!==pickerCardsKey){
    if(rulerDragging){ // 拖刻度中只更新计数，卡片松手再建，避免每帧重建 DOM
      const countEl=$('#picker-count');
      if(countEl)countEl.textContent=`圈内 ${visibleAirports().length} 个机场 · 共 ${AIRPORTS.length} 个`;
    }else{pickerCardsKey=ck;renderDestCards();}
  }
  requestAnimationFrame(drawPicker);
}
/* 黄牌 canvas 化：锚定真实坐标、只绘可见区、重叠降透明、选中置顶；命中矩形存 pickerHit 供点选 */
function drawPickerMarkers(ctx,view){
  const list=visibleAirports();
  const zoomScale=pickerCam.zoom>=8.5?1:pickerCam.zoom>=7?0.88:pickerCam.zoom>=5.5?0.76:0.66;
  const densScale=list.length>120?0.7:list.length>60?0.82:list.length>34?0.92:1;
  const tagScale=zoomScale*densScale;
  const nowMs=performance.now();
  const ordered=list.slice().sort((x,y)=>x.d-y.d);
  // 空间网格数重叠，O(n) 不做两两比较
  const cell=44, grid=new Map(), items=[];
  ordered.forEach(({a},idx)=>{
    const s=view.toScreen(a.glat,a.glng);
    if(s.x<-80||s.x>view.w+80||s.y<-70||s.y>view.h+70)return;
    const w=(a.tier===1?74:62)*tagScale, h=(a.tier===1?30:25)*tagScale;
    const key=Math.floor(s.x/cell)+','+Math.floor(s.y/cell);
    const overlaps=grid.get(key)||0;
    grid.set(key,overlaps+1);
    items.push({a,s,w,h,idx,overlaps,sel:!!(state.dest&&state.dest.code===a.code)});
  });
  items.sort((x,y)=>(x.sel?1:0)-(y.sel?1:0)||x.a.tier-y.a.tier);
  pickerHit=[];
  ctx.save();
  ctx.textAlign='center'; ctx.textBaseline='middle';
  for(const it of items){
    const {a,s}=it;
    const enter=clamp((nowMs-pickerEnterAt-Math.min(it.idx*36,540))/300,0,1);
    if(enter<=0)continue;
    const scale=tagScale*(it.sel?1.22:1)*(0.6+0.4*enter);
    const w=(a.tier===1?74:62)*scale, h=(a.tier===1?30:25)*scale;
    const x=s.x-w/2, y=s.y-6*scale-h; // 牌尖锚定真实坐标点
    ctx.globalAlpha=(it.sel?1:clamp(1-it.overlaps*0.13,0.52,1))*enter;
    ctx.fillStyle=it.sel?'#ffffff':'#f7c948';
    roundRect(ctx,x,y,w,h,8*scale); ctx.fill();
    ctx.beginPath();
    ctx.moveTo(s.x-5*scale,y+h-0.5); ctx.lineTo(s.x+5*scale,y+h-0.5); ctx.lineTo(s.x,s.y-1);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle='#231a00';
    ctx.font=`800 ${Math.round(13*scale)}px -apple-system,"PingFang SC",sans-serif`;
    ctx.fillText('✈ '+a.code,s.x,y+h/2+0.5);
    pickerHit.push({code:a.code,x:x-4,y:y-4,w:w+8,h:h+12});
  }
  ctx.restore();
}
function pickerTapSelectXY(x,y){ // 容器像素坐标（栅格手势与高德 SDK click 共用）
  for(let i=pickerHit.length-1;i>=0;i--){ // 后绘的在上层，优先命中
    const r=pickerHit[i];
    if(x>=r.x&&x<=r.x+r.w&&y>=r.y&&y<=r.y+r.h){selectDest(byCode[r.code]);return true;}
  }
  return false;
}
function pickerTapSelect(clientX,clientY){
  const rect=$('#picker-map').getBoundingClientRect();
  return pickerTapSelectXY(clientX-rect.left,clientY-rect.top);
}
function flightMinutes(o,a){return Math.round(haversine(o,a)/12.5)+25;}
function renderDestCards(){
  const wrap=$('#dest-cards'); if(!wrap)return;
  const o=origin();
  const list=visibleAirports(); // 圈内全部，横滑查看
  const countEl=$('#picker-count');
  if(countEl)countEl.textContent=`圈内 ${list.length} 个机场 · 共 ${AIRPORTS.length} 个`;
  wrap.innerHTML='';
  list.slice(0,60).forEach(({a},i)=>{ // 卡片最多60张，其余点黄牌/搜索选，避免235个DOM卡顿
    const b=document.createElement('button'); b.type='button';
    b.style.animationDelay=Math.min(i*45,450)+'ms';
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
  state.dest=a; vibrate(18); routeDrawAt=performance.now();
  const o=origin(), d=haversine(o,a);
  const fm=flightMinutes(o,a);
  if(state.mode==='countup')state.durationMin=clamp(fm,10,720);
  else if(fm>state.durationMin)state.durationMin=clamp(fm,10,720);
  updateRuler(true);
  const btn=$('#btn-start-flight');
  btn.disabled=false; btn.textContent='开始起飞';
  $('#search-results').classList.add('hidden');
  $('#picker-search-box').classList.add('hidden');
  renderDestCards(); pickerCardsKey=''; // 黄牌与卡片联动刷新
  resetFlightStyle(); // 走廊按夜航底图预取，与飞行页默认一致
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
    dragging=true;rulerDragging=true;startX=e.clientX;startOffset=rulerOffset;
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
  const end=()=>{dragging=false;rulerDragging=false;updateRuler(true);
    clearTimeout(candTimer);
    candTimer=setTimeout(()=>{const top=visibleAirports()[0];
      if(top)prefetchTiles(tilesAround(top.a.glat,top.a.glng,11,1),null,3,'night',familyForPoint(origin().glat,origin().glng));},350);};
  ruler.addEventListener('pointerup',end);
  ruler.addEventListener('pointercancel',end);
})();

/* ---------- 延展动画（约1.8秒，期间预取走廊） ---------- */
const extendView=new MapView($('#extend-map')); extendView.styleKey='night';
let corridorPct=0, corridorKey='';
function startCorridorPrefetch(o,d){
  const key=o.code+'>'+d.code;
  let paintQueued=false,lastPaint=0;
  const paint=p=>{corridorPct=p;
    const now=performance.now();
    if(p<1&&now-lastPaint<140){ // 节流：逐瓦片刷 DOM 是打印掉帧元凶之一
      if(!paintQueued){paintQueued=true;setTimeout(()=>{paintQueued=false;paint(corridorPct);},150);}
      return;
    }
    lastPaint=now;
    ['#ex-progress','#seat-preload','#ticket-preload'].forEach(sel=>{
      const el=$(sel); if(el){el.style.transform=`scaleX(${p})`;const bar=el.closest('.preload-bar,.progress-line'); if(bar)bar.style.opacity=p>=1?'0':'1';}});
    const hint=$('#ex-hint');
    if(hint)hint.textContent=p>=1?'航线地图已就绪':`航线地图准备中 ${Math.round(p*100)}%`;};
  if(key===corridorKey){paint(corridorPct);return;} // 同航线不重复下载、不重置进度
  corridorKey=key; corridorPct=0; paint(0);
  prefetchTiles(corridorTiles(o,d,[13,12,11]),paint,2,mapStyle,null,'sat'); // 飞行跟随是无注记底图，预取对齐 sat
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
  extendView.familyOverride=familyForPoint(o.glat,o.glng); // 跨界航线整屏按出发地定源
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
    row.style.animationDelay=Math.min(r*28,560)+'ms';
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
  const nb=$('#btn-seat-next'); nb.disabled=false;
  nb.classList.remove('rise'); void nb.offsetWidth; nb.classList.add('rise');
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
/* 确认选座（用户原意）：一整架飞机从屏幕上方横贯划过，带动机票像打印机一样
   从出票口逐段吐出——不是直接升起出现。这段时间后台预取整段航线瓦片。 */
let seatConfirming=false;
$('#btn-seat-next').addEventListener('click',()=>{
  if(!state.seatChosen){toast('先点一个座位，设定专注场景');return;}
  if(seatConfirming||!state.dest)return;
  seatConfirming=true; vibrate(18);
  const o=origin(), d=state.dest;
  animGate(520+1900+160); // 飞机划过+打印全程预取限流，动画结束自动恢复全速
  startCorridorPrefetch(o,d); // 飞机划过+打印期间预取整段航线（同航线不重复下载）
  const fz=Math.round(followZoomForRoute(haversine(o,d)));
  prefetchTiles([...tilesAround(o.glat,o.glng,fz,1),...tilesAround(o.glat,o.glng,fz-1,1)],null,2,mapStyle,familyForPoint(o.glat,o.glng),'sat');
  renderTicket(); show('ticket');
  const ticketEl=$('#ticket');
  ticketEl.classList.remove('printing','flyover');
  void ticketEl.offsetWidth;
  ticketEl.classList.add('flyover'); // 整架飞机横贯屏幕上方
  // 飞机划到中段时开始打印：机票从出票口逐段吐出
  setTimeout(()=>{
    ticketEl.classList.add('printing');
    vibrate([12,60,12,60,12]); // 打印机的哒哒感
  },520);
  setTimeout(()=>{ // 打印完成才露出撕票提示
    ticketEl.classList.remove('flyover');
    $('#tear-hint').classList.remove('hidden');
    seatConfirming=false;
  },520+1900);
});

/* ---------- 登机牌：地图航线 + 黑卡升起 + 值机撕票 ---------- */
const ticketView=new MapView($('#ticket-map')); ticketView.styleKey='night';
let ticketDrawUntil=0, ticketMapDrawn=false;
function drawTicketMap(){
  if(state.screen!=='ticket')return;
  if(animGated()&&ticketMapDrawn){ // 打印动画期冻结背景地图，不与机票动画抢帧
    setTimeout(()=>requestAnimationFrame(drawTicketMap),Math.max(40,animGateUntil-performance.now()+40));
    return;
  }
  const o=origin(), d=state.dest; if(!d)return;
  ticketView.resize(); ticketView.rotation=0; ticketView.anchorY=0.34;
  ticketView.familyOverride=familyForPoint(o.glat,o.glng);
  const fit=fitZoom(o,d,ticketView.w||innerWidth,ticketView.h||innerHeight);
  ticketView.center=fit.center; ticketView.zoom=fit.zoom;
  ticketView.onDraw=(ctx,view)=>{
    drawRoute(ctx,view,o,d,1,'#ffffff');
    drawAirportChip(ctx,view,o,false);
    drawAirportChip(ctx,view,d,true);
  };
  ticketView.draw(); ticketMapDrawn=true;
  if(performance.now()<ticketDrawUntil||ticketView.dirty)
    setTimeout(()=>requestAnimationFrame(drawTicketMap),120);
}
function renderTicket(){
  checkInDone=false;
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
  $('#bp-passenger').textContent=(window.FFAccount&&FFAccount.user()&&FFAccount.nickname())||'ALeft';
  $('#bp-stub-text').textContent=`${o.code} → ${d.code} · ${state.seat}`;
  $('#bp-stub-seat').textContent=state.seat;
  const bp=$('#boarding-pass');
  bp.style.animation='none'; void bp.offsetWidth; bp.style.animation='';
  const stub=$('#bp-stub');
  stub.classList.remove('torn-away','dragging');
  stub.style.transform=''; stub.style.opacity='';
  bp.classList.remove('checked-in');
  $('#ticket').classList.remove('checked-bg','printing','flyover');
  $('#tear-hint').classList.add('hidden'); // 打印完成后再露出撕票提示
  $('#focus-row').classList.add('hidden');
  $('#btn-boarding').classList.add('hidden');
  ticketDrawUntil=performance.now()+6000; ticketMapDrawn=false;
  requestAnimationFrame(drawTicketMap);
}
/* 值机：只能靠用户真实手指滑动撕票（无点按自动撕）——条码段撕下飘走，背景地图虚化变暗，
   出现专注模式行+准备登机 */
let checkInDone=false;
function completeCheckIn(dir){
  if(checkInDone)return; checkInDone=true;
  const stub=$('#bp-stub'), bp=$('#boarding-pass');
  vibrate([30,50,30]);
  stub.style.transform=`translate(${dir*72}vw,86px) rotate(${dir*18}deg)`;
  stub.style.opacity='0';
  bp.classList.add('checked-in');
  $('#ticket').classList.add('checked-bg');
  $('#tear-hint').classList.add('hidden');
  setTimeout(()=>{
    $('#focus-row').classList.remove('hidden');
    $('#btn-boarding').classList.remove('hidden');
  },560);
}
/* 手划撕票值机：手指横向拖动条码段跟手移动+倾斜，滑过阈值撕下飘走，未过阈值弹回 */
(function initTearGesture(){
  const stub=$('#bp-stub'), bp=$('#boarding-pass');
  let dragging=false,startX=0,startY=0,dx=0,done=false;
  const THRESHOLD=()=>Math.min(150,stub.clientWidth*0.42);
  stub.addEventListener('pointerdown',e=>{
    if(done||bp.classList.contains('checked-in'))return;
    dragging=true;dx=0;startX=e.clientX;startY=e.clientY;
    stub.classList.add('dragging');
    try{stub.setPointerCapture(e.pointerId);}catch(err){}
  });
  stub.addEventListener('pointermove',e=>{
    if(!dragging)return;
    dx=e.clientX-startX;
    const dy=(e.clientY-startY)*0.25;
    const rot=clamp(dx/14,-14,14);
    stub.style.transform=`translate(${dx}px,${dy}px) rotate(${rot}deg)`;
    stub.style.opacity=String(clamp(1-Math.abs(dx)/340,0.35,1));
    const tick=Math.floor(Math.abs(dx)/36);
    if(tick!==(stub._tick||0)){stub._tick=tick;if(tick>0)vibrate(6);} // 齿孔逐段撕开的震感
    if(Math.abs(dx)>24)$('#tear-hint').classList.add('dim');
  });
  const finish=e=>{
    if(!dragging)return;
    dragging=false; stub.classList.remove('dragging');
    if(Math.abs(dx)>=THRESHOLD()){
      done=true;
      completeCheckIn(dx>0?1:-1);
      setTimeout(()=>{done=false;},600); // 下一趟 renderTicket 会重置
    }else{
      // 未过阈值：弹回原位
      stub.style.transform=''; stub.style.opacity='';
      $('#tear-hint').classList.remove('dim');
      if(Math.abs(dx)>12)vibrate(10);
    }
    dx=0;
  };
  stub.addEventListener('pointerup',finish);
  stub.addEventListener('pointercancel',finish);
})();
$('#focus-row').addEventListener('click',()=>$('#focus-sheet').classList.remove('hidden'));
$('#btn-boarding').addEventListener('click',()=>{
  vibrate(16);
  $('#door-sub').textContent=`${origin().city} → ${state.dest.city} · ${state.mode==='countup'?'正计时':state.durationMin+' 分钟'} · 手机放下`;
  $('#door-chip-from').textContent=origin().code;
  $('#door-chip-to').textContent=state.dest.code;
  show('door');
});

/* ---------- 飞行 ---------- */
const flightView=new MapView($('#flight-map'));
const flight={
  active:false,paused:false,startAt:0,elapsedBefore:0,totalSec:0,
  viewMode:'chase', // chase 第三人称 | north 北向上 | 3d
  follow:true,zoom:10.4,zoomTarget:10.4,panOffset:{x:0,y:0},lastMinute:-1,dive:0,
};
/* 跟随比例：短航线近些、长航线远些，城区/区域级看清航线+地面流动+地名 */
function followZoomForRoute(distKm){return clamp(10.8-0.45*Math.log2(Math.max(40,distKm)/90),9.4,10.8);}
function flightElapsed(){
  if(!flight.active)return 0;
  return flight.elapsedBefore+(flight.paused?0:(performance.now()-flight.startAt)/1000*FAST);
}
$('#btn-depart').addEventListener('click',startFlight);
function startFlight(){
  // 零等待：点出发计时立刻开始，俯冲只是过渡动画，绝不等瓦片
  resetFlightStyle(); // 默认夜航·地名正向，南向航线地名也不倒
  flight.active=true; flight.paused=false;
  flight.elapsedBefore=0; flight.startAt=performance.now();
  flight.totalSec=state.durationMin*60;
  flight.countup=state.mode==='countup';
  flight.diveStart=performance.now();
  flight.viewMode='chase'; flight.follow=true;
  flight.zoom=flight.zoomTarget=followZoomForRoute(haversine(origin(),state.dest)); // 自动到能看清飞机飞行的比例
  flight.panOffset={x:0,y:0}; flight.lastMinute=-1; flight.dive=1;
  syncPauseIcon();
  $('#btn-land').classList.toggle('hidden',!flight.countup); // 正计时结算在功能面板内
  $('#grid-seat-info').textContent=`${origin().city} → ${state.dest.city} · 座位 ${state.seat} · ${state.scene}场景`;
  $('#remain-time-label').textContent=flight.countup?'已专注 min':'剩余时间 min';
  $('#flight-route-chip').textContent=`${origin().code} → ${state.dest.code}`;
  $('#flight3d-route').textContent=`${origin().code} → ${state.dest.code}`;
  $('#btn-refollow').classList.add('hidden');
  flightView.baseFamily=familyForPoint(origin().glat,origin().glng); flightView.familyOverride=null;
  closePanels();
  show('flight');
  clearInterval(flightWatchdog);
  flightWatchdog=setInterval(checkFlightExpiry,500); // 倒计时归零独立结算，锁屏/切后台回来也触发
  flightView.resize();
  vibrate([20,60,20]);
  requestAnimationFrame(flightLoop);
}
let flightLastDraw=0, flightLastUiSec=-1, flightLastPrefetch=0, flightWatchdog=null;
function checkFlightExpiry(){
  if(flight.active&&!flight.countup&&flight.totalSec>0&&flightElapsed()>=flight.totalSec)finishFlight(true);
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)checkFlightExpiry();});
function flightLoop(){
  if(state.screen!=='flight'||!flight.active)return;
  const nowMs=performance.now();
  checkFlightExpiry(); if(!flight.active)return;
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
    const gs=Math.round(dist/Math.max(1,total/60)*60);
    $('#flight-clock').textContent=`${fmtTime(el)} · 地速 ${gs} km/h`; }
  // 飞行中滚动预取前方航段+目的地周边
  if(nowMs-flightLastPrefetch>8000){flightLastPrefetch=nowMs;
    const ap=gcPoint(o,d,clamp(prog+0.06,0,1)), ag=wgs2gcj(ap.lat,ap.lng);
    const fz=Math.round(flight.zoomTarget)+1;
    prefetchTiles([...tilesAround(ag.lat,ag.lng,fz,1),...tilesAround(ag.lat,ag.lng,fz-1,1),
                   ...tilesAround(d.glat,d.glng,fz,1)],null,1,mapStyle,null,
                   flight.viewMode==='chase'?'sat':tileKind(mapStyle));}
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
    }else if(flightView.vecOn&&flightView.vecCtl){
      // v26: 中心只在手势结束时回读一次（onGestureEnd），不在这里每帧回读——
      // getCenter 含 setOffset 锚点偏移，每帧回读再下发会逐帧叠加漂移整屏乱飘
    }else{
      const c=project(gpos.lat,gpos.lng,flight.zoom);
      flightView.center=unproject(c.x-flight.panOffset.x,c.y-flight.panOffset.y,flight.zoom);
    }
    // 一镜到底俯冲：航线全景 -> 出发机场街道级 -> 跟随
    const diveT=clamp((performance.now()-flight.diveStart)/1600,0,1);
    const de=1-Math.pow(1-diveT,3);
    flightView.pitch=flight.viewMode==='chase'?38*de:0; // 第三人称俯仰（仅矢量引擎生效，栅格忽略）
    if(diveT<1&&flight.follow){
      const fit=fitZoom(o,d,flightView.w||innerWidth,flightView.h||innerHeight);
      const mid=gcPoint(o,d,0.5), mg=wgs2gcj(mid.lat,mid.lng);
      const startC=mg, endC={lat:gpos.lat,lng:gpos.lng};
      flightView.center={lat:lerp(startC.lat,endC.lat,de),lng:lerp(startC.lng,endC.lng,de)};
      // 两段俯冲：先冲到街道级（跟随+1.3 过冲）再回落跟随比例，一镜到底有速度感
      const streetZoom=Math.min(13.5,flight.zoom+1.3);
      flightView.zoom=diveT<0.72
        ? lerp(Math.max(4,fit.zoom),streetZoom,1-Math.pow(1-diveT/0.72,3))
        : lerp(streetZoom,flight.zoom,(diveT-0.72)/0.28);
    }else{
      flight.zoom+=(flight.zoomTarget-flight.zoom)*0.22; // 缩放平滑过渡，飞机位置/大小自然
      if(Math.abs(flight.zoomTarget-flight.zoom)<0.002)flight.zoom=flight.zoomTarget;
      flightView.zoom=flight.zoom;
    }
    flightView.rotation=flight.viewMode==='chase'?-rad(brg)*de:0; // 航向朝上
    flightView.onDraw=(ctx,view)=>{
      drawRoute(ctx,view,o,d,prog,null,true);
      if(!view.vecOn&&(view.rotated||(STYLES[mapStyle]&&STYLES[mapStyle].sat)))drawFlightLabels(ctx,view,o,d); // 无注记底图时自绘正向地名；矢量引擎地名原生正向不叠加
      if(prog<0.16)drawAirportChip(ctx,view,o,false); // 出发牌起飞后淡出
      if(prog>0.8)drawAirportChip(ctx,view,d,true); // 目的地牌接近时才出现，不压航线/飞机
      const s=view.toScreen(gpos.lat,gpos.lng);
      if(flight.viewMode==='chase'&&!flight.paused)drawSpeedWisps(ctx,view,s);
      // 第三人称：机头永远朝上（白飞机）；北向上：按真实航向
      const ang=flight.viewMode==='chase'?0:rad(brg);
      const bob=flight.paused?0:Math.sin(performance.now()/620)*2.2;
      drawPlane(ctx,s.x,s.y+bob,ang,56,'#ffffff');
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
  const gp=$('#grid-pause');
  if(gp)gp.innerHTML=flight.paused?'<span>▶</span>继续飞行':'<span>⏸</span>暂停';
}
function togglePause(){
  if(flight.paused){
    flight.paused=false; flight.startAt=performance.now();
    vibrate(10); syncPauseIcon();
    requestAnimationFrame(flightLoop);
  }else{
    flight.elapsedBefore=flightElapsed(); flight.paused=true;
    vibrate(10); syncPauseIcon();
    toast('已暂停 · 想结束点左侧四宫格功能栏');
  }
}
$('#btn-pause').addEventListener('click',togglePause);
$('#btn-land').addEventListener('click',()=>{vibrate([30,50,30]);finishFlight(true);});
$('#btn-grid').addEventListener('click',e=>{
  e.stopPropagation();
  const p=$('#grid-panel'), was=p.classList.contains('hidden');
  closePanels();
  if(was){
    $('#grid-seat-info').textContent=`${origin().city} → ${state.dest?state.dest.city:''} · 座位 ${state.seat} · ${state.scene}场景`;
    syncPauseIcon();
    p.classList.remove('hidden');
  }
  vibrate(8);
});
$('#grid-close').addEventListener('click',closePanels);
$('#grid-pause').addEventListener('click',()=>{togglePause();});
$('#grid-noise').addEventListener('click',()=>{closePanels();$('#noise-panel').classList.remove('hidden');});
$('#grid-layers').addEventListener('click',()=>{closePanels();$('#layer-panel').classList.remove('hidden');});
$('#grid-cabin').addEventListener('click',()=>{closePanels();toast(`座位 ${state.seat} · ${state.scene}场景 · 专注中`);});
$('#btn-cabin').addEventListener('click',()=>toast(`座位 ${state.seat} · ${state.scene}场景 · 专注中`));
$('#btn-divert').addEventListener('click',()=>{closePanels();$('#divert-sheet').classList.remove('hidden');});
$('#divert-confirm').addEventListener('click',()=>{
  $('#divert-sheet').classList.add('hidden');
  finishFlight(false);
});
function finishFlight(arrived){
  if(!flight.active||!state.dest)return; // 防重复结算
  clearInterval(flightWatchdog); flightWatchdog=null;
  const o=origin(), d=state.dest;
  const minutes=Math.round(flightElapsed()/60);
  const doneFrac=clamp(flightElapsed()/flight.totalSec,0,1);
  flight.active=false; stopAllNoise();
  state.records.unshift({
    from:o.code,to:d.code,minutes,planned:state.durationMin,
    km:Math.round(haversine(o,d)*(arrived?1:doneFrac)),
    seat:state.seat,scene:state.scene,arrived,at:Date.now(),startedAt:Date.now()-flightElapsed()*1000,
  });
  store.set('records',state.records.slice(0,300));
  if(window.FFAccount)FFAccount.queueSync(arrived); // 云端同步（未登录/未开通时安静跳过）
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
  setTimeout(()=>syncBadges(true),arrived?900:350); // 新勋章庆祝动画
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
  if(state.dest)flight.zoomTarget=followZoomForRoute(haversine(origin(),state.dest));
  $('#btn-refollow').classList.add('hidden'); vibrate(10);
});
$('#btn-zoom-in').addEventListener('click',()=>{flight.zoomTarget=clamp(flight.zoomTarget+0.7,5,12.6);});
$('#btn-zoom-out').addEventListener('click',()=>{flight.zoomTarget=clamp(flight.zoomTarget-0.7,5,12.6);});

/* 地图手势（飞行页+选机场共用）：单指拖动惯性、双指捏合1:1跟手中心锚定、双击放大、滚轮
   真机要点：touch-action:none 在 canvas 上；setPointerCapture 防手指滑出丢失；
   UI 覆盖层之外整屏 canvas 都能接手势；第二指落下不误触发双击。 */
function attachMapGestures(cv,handlers,excludeSel){
  const pointers=new Map();
  let lastPinch=0,lastMid=null,lastTap=0,vel={x:0,y:0},lastMove=null,inertiaId=null,moved=0,downAt=0,downPos=null;
  const stopInertia=()=>cancelAnimationFrame(inertiaId);
  cv.addEventListener('pointerdown',e=>{
    if(excludeSel&&e.target.closest&&e.target.closest(excludeSel))return; // 刻度尺/卡片/按钮区不抢手势
    try{cv.setPointerCapture(e.pointerId);}catch(err){}
    pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
    stopInertia(); moved=0; downAt=performance.now(); downPos={x:e.clientX,y:e.clientY};
    lastMove={x:e.clientX,y:e.clientY,t:performance.now()};
    vel={x:0,y:0};
    if(pointers.size===1){
      const now=performance.now();
      if(now-lastTap<300){handlers.onDoubleTap&&handlers.onDoubleTap(e.clientX,e.clientY);}
      lastTap=now;
    }else{lastPinch=0;lastMid=null;lastTap=0;}
    handlers.onInteract&&handlers.onInteract(true);
  });
  cv.addEventListener('pointermove',e=>{
    if(!pointers.has(e.pointerId))return;
    const prev=pointers.get(e.pointerId);
    pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(pointers.size===2){
      const [p1,p2]=[...pointers.values()];
      const dist=Math.hypot(p1.x-p2.x,p1.y-p2.y);
      const mid={x:(p1.x+p2.x)/2,y:(p1.y+p2.y)/2};
      if(lastPinch>0&&dist>0){
        handlers.onPinch&&handlers.onPinch(Math.log2(dist/lastPinch),mid.x,mid.y,
          lastMid?mid.x-lastMid.x:0,lastMid?mid.y-lastMid.y:0);
      }
      lastPinch=dist; lastMid=mid; moved+=4; window.__mapGestureMovedAt=performance.now();
    }else if(pointers.size===1){
      const dx=e.clientX-prev.x, dy=e.clientY-prev.y;
      if(dx||dy){
        moved+=Math.abs(dx)+Math.abs(dy);
        if(moved>8)window.__mapGestureMovedAt=performance.now();
        handlers.onPan&&handlers.onPan(dx,dy);
        const now=performance.now(), dt=Math.max(1,now-lastMove.t);
        vel={x:(e.clientX-lastMove.x)/dt*16,y:(e.clientY-lastMove.y)/dt*16};
        lastMove={x:e.clientX,y:e.clientY,t:now};
      }
    }
  });
  const up=e=>{
    pointers.delete(e.pointerId);
    if(pointers.size<2){lastPinch=0;lastMid=null;}
    if(pointers.size===0){
      handlers.onInteract&&handlers.onInteract(false);
      if(handlers.onTap&&moved<=6&&downPos&&performance.now()-downAt<450
         &&performance.now()-(window.__mapGestureMovedAt||0)>=0){
        handlers.onTap(e.clientX,e.clientY);
      }
      if(moved>6&&(Math.abs(vel.x)>1.2||Math.abs(vel.y)>1.2)){
        const step=()=>{
          handlers.onPan&&handlers.onPan(vel.x,vel.y);
          vel.x*=0.92; vel.y*=0.92;
          if(Math.abs(vel.x)>0.4||Math.abs(vel.y)>0.4)inertiaId=requestAnimationFrame(step);
        };
        inertiaId=requestAnimationFrame(step);
      }
    }
  };
  cv.addEventListener('pointerup',up);
  cv.addEventListener('pointercancel',up);
  cv.addEventListener('lostpointercapture',up);
  cv.addEventListener('wheel',e=>{
    e.preventDefault();
    handlers.onPinch&&handlers.onPinch(-Math.sign(e.deltaY)*0.35,e.clientX,e.clientY,0,0);
  },{passive:false});
}
/* 屏幕位移 -> 地图世界像素位移（考虑旋转） */
function screenToWorldDelta(dx,dy,rotation){
  const cos=Math.cos(rotation), sin=Math.sin(rotation);
  return {x:dx*cos+dy*sin, y:-dx*sin+dy*cos};
}
attachMapGestures($('#flight-map'),{
  onPan(dx,dy){
    if(flightView.vecOn)return; // 矢量模式手势归 SDK 原生，见 attachVector 钩子
    pauseFollow();
    const w=screenToWorldDelta(dx,dy,flightView.rotation);
    flight.panOffset.x+=w.x; flight.panOffset.y+=w.y;
  },
  onPinch(dz,mx,my,mdx,mdy){
    if(flightView.vecOn)return;
    pauseFollow();
    const oldZoom=flight.zoom;
    flight.zoom=flight.zoomTarget=clamp(flight.zoom+dz,5,12.6);
    const k=2**(flight.zoom-oldZoom);
    // 双指中心锚定：中心下方的地面点缩放前后不动
    const vx=mx-flightView.w/2, vy=my-flightView.h*flightView.anchorY;
    const w=screenToWorldDelta(vx,vy,flightView.rotation);
    flight.panOffset.x=k*flight.panOffset.x+(1-k)*w.x;
    flight.panOffset.y=k*flight.panOffset.y+(1-k)*w.y;
    if(mdx||mdy){const mw=screenToWorldDelta(mdx,mdy,flightView.rotation);
      flight.panOffset.x+=mw.x; flight.panOffset.y+=mw.y;}
  },
  onDoubleTap(){flight.zoomTarget=clamp(flight.zoomTarget+1,5,12.6);vibrate(8);},
});
function pauseFollow(){
  if(flight.follow){flight.follow=false;$('#btn-refollow').classList.remove('hidden');}
}
attachMapGestures($('#picker'),{
  onInteract(on){if(!pickerView.vecOn)pickerCam.interacting=on;},
  onPan(dx,dy){
    if(pickerView.vecOn||!pickerCam.center)return; // 矢量模式手势归 SDK 原生
    const c=project(pickerCam.center.lat,pickerCam.center.lng,pickerCam.zoom);
    pickerCam.center=unproject(c.x-dx,c.y-dy,pickerCam.zoom);
  },
  onPinch(dz,mx,my,mdx,mdy){
    if(pickerView.vecOn||!pickerCam.center)return;
    const oldZoom=pickerCam.zoom;
    pickerCam.zoom=clamp(pickerCam.zoom+dz,3,14);
    pickerCam.zoomDelta=clamp(pickerCam.zoom-zoomForRange(pickerRangeKm),-3,5);
    const k=2**(pickerCam.zoom-oldZoom);
    const vx=mx-pickerView.w/2, vy=my-pickerView.h*pickerView.anchorY;
    const c=project(pickerCam.center.lat,pickerCam.center.lng,oldZoom);
    // 中心锚定：手指中心下的地面点不动
    const wx=c.x+vx, wy=c.y+vy;
    pickerCam.center=unproject(k*wx-vx-(mdx||0),k*wy-vy-(mdy||0),pickerCam.zoom);
  },
  onDoubleTap(){if(!pickerView.vecOn){pickerCam.zoomDelta=clamp(pickerCam.zoomDelta+1,-3,5);vibrate(8);}},
  onTap(x,y){if(!pickerView.vecOn)pickerTapSelect(x,y);}, // 矢量模式点选走 SDK click
},'.picker-bottom,.picker-head,.picker-zoom,.search-box,.search-results');
$('#btn-picker-zoom-in').addEventListener('click',()=>{pickerCam.zoomDelta=clamp(pickerCam.zoomDelta+0.7,-3,5);});
$('#btn-picker-zoom-out').addEventListener('click',()=>{pickerCam.zoomDelta=clamp(pickerCam.zoomDelta-0.7,-3,5);});
$('#btn-picker-recenter').addEventListener('click',()=>{
  const o=origin(); pickerCam.center={lat:o.glat,lng:o.glng}; pickerCam.zoomDelta=0; vibrate(10);
});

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
      if(window.FF_engineStatus)window.FF_engineStatus(); // 状态行同步当前 style 编号
    });
    grid.appendChild(b);
  });
  $('#terrain-toggle').addEventListener('change',e=>{terrainOn=e.target.checked;flightView.dirty=true;});
})();
function closePanels(){
  $('#layer-panel').classList.add('hidden');
  $('#noise-panel').classList.add('hidden');
  const gp=$('#grid-panel'); if(gp)gp.classList.add('hidden');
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
  if(!e.target.closest('#layer-panel,#noise-panel,#grid-panel,#btn-layers,#btn-noise,#btn-grid,#btn-cabin'))closePanels();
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


/* ---------- 飞行图鉴勋章系统（数据全部来自本地真实记录） ---------- */
const FOREIGN_CODES=new Set(['HKG','MFM','TPE','TSA','KHH','RMQ','TNN','HUN','TTT','ICN','GMP','PUS','CJU','NRT','HND','KIX','NGO','FUK','CTS','CNX','HAN','DEL','DAC','KTM']);
function isForeign(a){return !!a&&(FOREIGN_CODES.has(a.code)||a.lng<73||a.lng>135.5||a.lat<18||a.lat>54);}
function recordStartHour(r){const t=(r.at||0)-(r.minutes||0)*60000;return new Date(t).getHours();}
function computeStats(records,visited){
  const recs=records||state.records, vis=visited||state.visited;
  const days=new Set(recs.map(r=>{const d=new Date((r.at||0)-(r.minutes||0)*60000);return d.getFullYear()+'-'+d.getMonth()+'-'+d.getDate();})); // 按起飞日算连续天数，夜航跨午夜不误判
  let streak=0; const cur=new Date(); cur.setHours(0,0,0,0);
  const key=d=>d.getFullYear()+'-'+d.getMonth()+'-'+d.getDate();
  if(!days.has(key(cur)))cur.setDate(cur.getDate()-1); // 今天还没飞不算断
  while(days.has(key(cur))){streak++;cur.setDate(cur.getDate()-1);}
  return {
    flights:recs.length,
    minutes:recs.reduce((s,r)=>s+(r.minutes||0),0),
    km:recs.reduce((s,r)=>s+(r.km||0),0),
    visited:vis.length,
    streak,
    longest:recs.reduce((m,r)=>Math.max(m,r.minutes||0),0),
    intl:recs.filter(r=>r.arrived&&(isForeign(byCode[r.from])||isForeign(byCode[r.to]))).length,
    night:recs.filter(r=>{const h=recordStartHour(r);return h>=22||h<5;}).length,
    early:recs.filter(r=>{const h=recordStartHour(r);return h>=5&&h<8;}).length,
  };
}
const BADGES=[
  {id:'first', icon:'🛫', name:'首飞', desc:'完成第一趟专注飞行', metric:'flights', target:1, tier:'bronze'},
  {id:'h1', icon:'⏱️', name:'专注1小时', desc:'累计专注满1小时', metric:'minutes', target:60, tier:'bronze', fmt:v=>Math.floor(v/60)+'h'},
  {id:'h10', icon:'🔥', name:'专注10小时', desc:'累计专注满10小时', metric:'minutes', target:600, tier:'silver', fmt:v=>Math.floor(v/60)+'h'},
  {id:'h50', icon:'🏆', name:'专注50小时', desc:'累计专注满50小时', metric:'minutes', target:3000, tier:'gold', fmt:v=>Math.floor(v/60)+'h'},
  {id:'h100', icon:'👑', name:'专注100小时', desc:'累计专注满100小时', metric:'minutes', target:6000, tier:'gold', fmt:v=>Math.floor(v/60)+'h'},
  {id:'a5', icon:'📍', name:'到达5机场', desc:'盖章5个到达机场', metric:'visited', target:5, tier:'bronze'},
  {id:'a20', icon:'🗺️', name:'到达20机场', desc:'盖章20个到达机场', metric:'visited', target:20, tier:'silver'},
  {id:'a50', icon:'🌏', name:'到达50机场', desc:'盖章50个到达机场', metric:'visited', target:50, tier:'gold'},
  {id:'a100', icon:'🌐', name:'到达100机场', desc:'盖章100个到达机场', metric:'visited', target:100, tier:'gold'},
  {id:'k1k', icon:'✈️', name:'飞行1000公里', desc:'累计飞行1000公里', metric:'km', target:1000, tier:'bronze', fmt:v=>v.toLocaleString()+'km'},
  {id:'k10k', icon:'🚀', name:'飞行10000公里', desc:'累计飞行10000公里', metric:'km', target:10000, tier:'silver', fmt:v=>v.toLocaleString()+'km'},
  {id:'k50k', icon:'🌍', name:'环球飞行家', desc:'累计飞行50000公里', metric:'km', target:50000, tier:'gold', fmt:v=>v.toLocaleString()+'km'},
  {id:'s3', icon:'📅', name:'连续3天', desc:'连续3天专注飞行', metric:'streak', target:3, tier:'bronze', fmt:v=>v+'天'},
  {id:'s7', icon:'💪', name:'连续7天', desc:'连续7天专注飞行', metric:'streak', target:7, tier:'silver', fmt:v=>v+'天'},
  {id:'s30', icon:'⭐', name:'连续30天', desc:'连续30天专注飞行', metric:'streak', target:30, tier:'gold', fmt:v=>v+'天'},
  {id:'long90', icon:'🎯', name:'长途90分钟', desc:'单次专注满90分钟', metric:'longest', target:90, tier:'silver', fmt:v=>v+'分钟'},
  {id:'long180', icon:'🦅', name:'长途3小时', desc:'单次专注满3小时', metric:'longest', target:180, tier:'gold', fmt:v=>v+'分钟'},
  {id:'intl', icon:'🛂', name:'国际首飞', desc:'完成一趟国际/跨境航线', metric:'intl', target:1, tier:'silver'},
  {id:'night', icon:'🌙', name:'夜航飞行', desc:'22点后起飞专注', metric:'night', target:1, tier:'bronze'},
  {id:'early', icon:'🌅', name:'早起飞行', desc:'清晨5–8点起飞专注', metric:'early', target:1, tier:'bronze'},
];
function badgeSVG(b,unlocked){
  const pal={gold:['#ffe9a8','#f7c948','#b8860b'],silver:['#ffffff','#cfd8e3','#8a97a5'],bronze:['#ffd9b3','#e0a266','#9c6224']}[b.tier];
  const g=unlocked?pal:['#3a414c','#2b3038','#1d2129'];
  return `<svg viewBox="0 0 96 96" class="badge-svg" aria-hidden="true">
    <defs><linearGradient id="bg-${b.id}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${g[0]}"/><stop offset=".55" stop-color="${g[1]}"/><stop offset="1" stop-color="${g[2]}"/>
    </linearGradient></defs>
    <path d="M14 58 Q2 50 6 38 Q18 44 26 42 Q16 36 20 27 Q30 36 36 38 L36 58 Z" fill="url(#bg-${b.id})" opacity=".92"/>
    <path d="M82 58 Q94 50 90 38 Q78 44 70 42 Q80 36 76 27 Q66 36 60 38 L60 58 Z" fill="url(#bg-${b.id})" opacity=".92"/>
    <path d="M38 74 L34 92 L48 84 L62 92 L58 74 Z" fill="${unlocked?'#e23b3b':'#262b33'}"/>
    <circle cx="48" cy="46" r="27" fill="url(#bg-${b.id})" stroke="${unlocked?'rgba(255,255,255,.75)':'rgba(255,255,255,.14)'}" stroke-width="2"/>
    <circle cx="48" cy="46" r="21.5" fill="none" stroke="${unlocked?'rgba(120,80,0,.35)':'rgba(255,255,255,.1)'}" stroke-width="1.6" stroke-dasharray="3 3"/>
    <text x="48" y="55" text-anchor="middle" font-size="21" ${unlocked?'':'opacity=".35"'}>${b.icon}</text>
  </svg>`;
}
function syncBadges(celebrate){
  const stats=computeStats();
  const owned=store.get('badges',{});
  const newly=[];
  BADGES.forEach(b=>{
    if(stats[b.metric]>=b.target&&!owned[b.id]){
      owned[b.id]=Date.now(); newly.push(b);
    }
  });
  if(newly.length){store.set('badges',owned); if(window.FFAccount)FFAccount.queueSync(false);}
  if(celebrate&&newly.length)showBadgeCelebration(newly);
  return {stats,owned,newly};
}
let badgeQueue=[];
function showBadgeCelebration(list){
  badgeQueue=badgeQueue.concat(list);
  const next=()=>{
    const b=badgeQueue.shift(); if(!b)return;
    $('#badge-cele-icon').innerHTML=badgeSVG(b,true);
    $('#badge-cele-name').textContent=b.name;
    $('#badge-cele-desc').textContent=b.desc;
    const ov=$('#badge-cele'); ov.classList.remove('hidden');
    ov.classList.remove('pop'); void ov.offsetWidth; ov.classList.add('pop');
    vibrate([40,60,40,60,90]);
    const close=()=>{ov.classList.add('hidden');ov.removeEventListener('click',close);next();};
    ov.addEventListener('click',close);
    setTimeout(()=>{if(!ov.classList.contains('hidden'))close();},4200);
  };
  if($('#badge-cele').classList.contains('hidden'))next();
}
function renderBadges(){
  const {stats,owned}=syncBadges(false);
  const wrap=$('#badge-wall'); if(!wrap)return;
  const got=BADGES.filter(b=>owned[b.id]).length;
  $('#badge-summary').textContent=`已解锁 ${got} / ${BADGES.length} 枚 · 累计专注 ${Math.floor(stats.minutes/60)} 小时 ${stats.minutes%60} 分 · ${stats.km.toLocaleString()} km · 到达 ${stats.visited} 个机场`;
  wrap.innerHTML='';
  BADGES.forEach(b=>{
    const cur=stats[b.metric], un=!!owned[b.id];
    const pct=clamp(cur/b.target*100,0,100);
    const fmt=b.fmt||(v=>v);
    const d=document.createElement('div');
    d.className='badge-cell'+(un?' unlocked':' locked');
    const date=un?new Date(owned[b.id]):null;
    d.innerHTML=`${badgeSVG(b,un)}
      <b>${b.name}</b><small>${b.desc}</small>
      ${un?`<span class="badge-date">${date.getFullYear()}/${date.getMonth()+1}/${date.getDate()} 解锁</span>`
          :`<span class="badge-prog"><i style="width:${pct}%"></i></span><span class="badge-cur">${fmt(cur)} / ${fmt(b.target)}</span>`}`;
    wrap.appendChild(d);
  });
}

/* ---------- 存档 ---------- */
function renderArchive(){
  renderBadges();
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
  let swReloaded=false;
  navigator.serviceWorker.addEventListener('controllerchange',()=>{
    // 新版 SW 立即接管后自动刷新一次，不用用户关掉重开
    const last=+sessionStorage.getItem('ff_sw_reloaded')||0;
    if(swReloaded||Date.now()-last<15000)return; // 防刷新循环，后续新版仍可再刷
    swReloaded=true; sessionStorage.setItem('ff_sw_reloaded',String(Date.now()));
    location.reload();
  });
  navigator.serviceWorker.register('sw.js').then(reg=>{
    reg.update().catch(()=>{});
    document.addEventListener('visibilitychange',()=>{
      if(!document.hidden)reg.update().catch(()=>{});
    });
  }).catch(()=>{});
}
/* 云端账号桥（account.js）：同步合并后刷新内存状态与当前页 */
window.FF_toast=toast;
window.FF_refreshFromStore=function(){
  state.records=store.get('records',[]);
  state.visited=store.get('visited',[]);
  const cur=store.get('current','SHA');
  if(byCode[cur])state.current=cur;
  if(state.screen==='home')renderHome();
  if(state.screen==='archive')renderArchive();
};
/* 矢量引擎选定（v21）：优先级 腾讯 key > 高德 key > 现有栅格。有 key 才挂控制器
   并在开场动画期预加载 SDK（加载藏进已有等待），无 key 时 vecCtl 恒空、四屏栅格
   引擎原样运行。手势归 SDK 原生，状态回同步到 pickerCam/flight，刻度尺/缩放按钮/
   回跟随仍走原状态通道。选定引擎加载失败整屏回退栅格，不再切另一家（不拼布）。 */
const vecEngine=(window.FFTencent&&FFTencent.configured())?FFTencent
  :(window.FFAmap&&FFAmap.configured())?FFAmap:null;
if(vecEngine){
  pickerView.attachVector(vecEngine,{gestures:true,
    onGestureStart(){pickerCam.interacting=true;},
    onGestureEnd(){
      pickerCam.interacting=false;
      const c=pickerView.vecCtl.getCenter(); if(c)pickerCam.center=c;
      const z=pickerView.vecCtl.getZoom();
      if(z!=null){pickerCam.zoom=z;pickerCam.zoomDelta=clamp(z-zoomForRange(pickerRangeKm),-3,5);}
    },
    onTap(x,y){pickerTapSelectXY(x,y);}});
  extendView.attachVector(vecEngine,{gestures:false,
    onTap(){if(state.screen==='extend')show('seat');}}); // 点任意处跳过延展动画
  ticketView.attachVector(vecEngine,{gestures:false});
  flightView.attachVector(vecEngine,{gestures:true,
    onGestureStart(){pauseFollow();},
    onGestureEnd(){
      const c=flightView.vecCtl.getCenter(); if(c)flightView.center=c; // 只回读一次，防 offset 叠加漂移
      const z=flightView.vecCtl.getZoom();
      if(z!=null)flight.zoom=flight.zoomTarget=clamp(z,5,12.6);
    }});
  // v23 引擎状态可见指示:图层面板小字显示矢量/回退+原因,截图即可定位
  window.FF_engineStatus=function(){
    const el=document.getElementById('engine-status'); if(!el)return;
    const st=vecEngine.status?vecEngine.status():{state:'?',error:''};
    const name=st.engine==='tencent'?'腾讯矢量':st.engine==='amap'?'高德矢量':'矢量';
    // v24: 附带当前图层对应的 style 编号,真机核对槽位假设(经典=style1/微信深色=style2)
    const sid=vecEngine.slotId?vecEngine.slotId(mapStyle,window.FF_CONFIG):null;
    const styleTag=' · 当前'+((STYLES[mapStyle]||{}).label||mapStyle)+' '+(sid||'卫星底图');
    el.textContent = st.state==='ready' ? ('地图引擎：'+name+' ✓（国内整屏矢量，海外回退栅格）'+styleTag)
      : st.state==='loading' ? ('地图引擎：'+name+'加载中…（第'+st.attempts+'次）')
      : ('地图引擎：栅格回退（'+name+'未生效：'+(st.error||st.state)+'，尝试'+st.attempts+'次）');
  };
  window.FF_engineStatus();
  const _esTimer=setInterval(()=>{window.FF_engineStatus();
    if(vecEngine.status&&vecEngine.status().state!=='loading')clearInterval(_esTimer);},1000);
  vecEngine.onReady(()=>{ window.FF_engineStatus();
    [pickerView,extendView,ticketView,flightView].forEach(v=>{v.dirty=true;});
    if(state.screen==='ticket')drawTicketMap(); // 出票页停留时 SDK 到达即换矢量底图
  });
  vecEngine.load().then(()=>window.FF_engineStatus&&window.FF_engineStatus());
}else{
  const el=document.getElementById('engine-status');
  if(el)el.textContent='地图引擎：栅格（未配置矢量 Key）';
}
syncBadges(false);
playIntro();
