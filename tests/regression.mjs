// 专注飞行全量回归套件：node tests/regression.mjs（全部 PASS 才推送）
// 覆盖历史问题：拼布/色块/夜间失效/打印掉帧/地名倒置/图层不对应/黄牌/撕票/备降/当前机场/勋章/出发任选
import {readFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=join(dirname(fileURLToPath(import.meta.url)),'..');
const app=readFileSync(join(root,'app.js'),'utf8');
const html=readFileSync(join(root,'index.html'),'utf8');
const sw=readFileSync(join(root,'sw.js'),'utf8');
let pass=0,fail=0; const fails=[];
function ok(name,cond,extra=''){ if(cond){pass++;console.log('PASS',name);} else {fail++;fails.push(name);console.log('FAIL',name,extra);} }
const slice=(a,b)=>{const i=app.indexOf(a),j=app.indexOf(b,i); if(i<0||j<0)throw new Error('slice missing '+a); return app.slice(i,j);};

// ---- 抽取纯逻辑（与线上同一份代码，不复制）----
const env={};
new Function('env',`
  let mapStyle='nightflight';
  ${slice('const STYLES={','/* ---------- 图源兜底链')}
  ${slice('function pointInGaode','/* 瓦片滤镜预渲染')}
  ${slice('const BADGES=[','function badgeSVG')}
  env.STYLES=STYLES; env.styleRender=styleRender; env.pointInGaode=pointInGaode;
  env.familyForPoint=familyForPoint; env.tileChain=tileChain; env.tileKind=tileKind;
  env.tileKey=tileKey; env.BADGES=BADGES;
`)(env);
const {STYLES,styleRender}=env;

// ---- CSS filter 像素模拟（标准矩阵）----
function applyFilter(px,filter){
  if(!filter||filter==='none')return px.slice();
  let [r,g,b]=px.map(v=>v/255);
  for(const m of filter.matchAll(/([\w-]+)\((-?[\d.]+)(deg)?\)/g)){
    const name=m[1],v=parseFloat(m[2]);
    if(name==='sepia'){const sr=.393*r+.769*g+.189*b,sg=.349*r+.686*g+.168*b,sb=.272*r+.534*g+.131*b;
      r+=(sr-r)*v;g+=(sg-g)*v;b+=(sb-b)*v;}
    else if(name==='hue-rotate'){const a=v*Math.PI/180,c=Math.cos(a),s=Math.sin(a);
      const M=[[.213+.787*c-.213*s,.715-.715*c-.715*s,.072-.072*c+.928*s],
               [.213-.213*c+.143*s,.715+.285*c+.140*s,.072-.072*c-.283*s],
               [.213-.213*c-.787*s,.715-.715*c+.715*s,.072+.928*c+.072*s]];
      [r,g,b]=M.map(row=>row[0]*r+row[1]*g+row[2]*b);}
    else if(name==='saturate'){const M=[[.213+.787*v,.715-.715*v,.072-.072*v],
      [.213-.213*v,.715+.285*v,.072-.072*v],[.213-.213*v,.715-.715*v,.072+.928*v]];
      [r,g,b]=M.map(row=>row[0]*r+row[1]*g+row[2]*b);}
    else if(name==='grayscale'){const s=1-v,M=[[.213+.787*s,.715-.715*s,.072-.072*s],
      [.213-.213*s,.715+.285*s,.072-.072*s],[.213-.213*s,.715-.715*s,.072+.928*s]];
      [r,g,b]=M.map(row=>row[0]*r+row[1]*g+row[2]*b);}
    else if(name==='brightness'){r*=v;g*=v;b*=v;}
    else if(name==='contrast'){r=(r-.5)*v+.5;g=(g-.5)*v+.5;b=(b-.5)*v+.5;}
    else if(name==='invert'){r+=(1-2*r)*v;g+=(1-2*g)*v;b+=(1-2*b)*v;}
    else throw new Error('unknown filter '+name);
  }
  return [r,g,b].map(v=>Math.round(Math.max(0,Math.min(255,v*255))));
}
const lum=p=>(p[0]+p[1]+p[2])/3;
const SAT={gray:[110,108,100],green:[70,95,60],water:[50,80,95]};
const STD={land:[242,239,228],green:[190,220,190],water:[170,205,235]};

// ---- 1. 图层矩阵：9样式 × 旋转/北向上 × 高德/Esri ----
const keys=Object.keys(STYLES);
ok('样式共9种',keys.length===9,keys.join(','));
let matrix=0,matrixOk=0;
for(const k of keys)for(const rot of [true,false])for(const fam of ['gaode','esri']){
  matrix++;
  const r=styleRender(k,rot,false);
  const chain=env.tileChain(fam,r.kind);
  const kindOk=rot?r.kind==='sat':(r.kind===(STYLES[k].sat?'sat':'std'));
  const chainOk=chain.every(s=>s.startsWith(fam+'-'))&&new Set(chain).size===1; // 整屏单源同图层
  const recipeOk=r.filter===(r.kind==='sat'?STYLES[k].filterSat:STYLES[k].filter);
  if(kindOk&&chainOk&&recipeOk&&r.bg)matrixOk++;
  else console.log('  matrix fail',k,rot,fam,r,chain);
}
ok(`图层矩阵 9×2×2=${matrix} 全对`,matrixOk===matrix,`${matrixOk}/${matrix}`);
ok('地形开关只叠加不改色相',styleRender('violet',true,true).filter===STYLES.violet.filterSat+' contrast(1.18) saturate(1.25)');
ok('卫星样式双底图均无滤镜(原始影像)',STYLES.satellite.filter==='none'&&STYLES.satellite.filterSat==='none');

// ---- 2. 每样式在两种底图上真实可见色调（像素级）----
const tint={
  violet:{sat:p=>p[2]>p[0]&&p[0]>p[1]&&p[2]-p[1]>=25, std:p=>p[2]>=p[0]&&p[2]-p[1]>=10, satPx:SAT.gray,stdPx:STD.land},
  ocean:{sat:p=>p[2]>p[1]&&p[1]>p[0]&&p[2]-p[0]>=30, std:p=>p[2]>=p[1]&&p[2]-p[0]>=10, satPx:SAT.gray,stdPx:STD.land},
  forest:{sat:p=>p[1]>p[0]&&p[1]>p[2]&&p[1]-p[2]>=20, std:p=>p[1]>=p[0]&&p[1]>=p[2], satPx:SAT.gray,stdPx:STD.land},
  sunset:{sat:p=>p[0]>p[1]&&p[1]>p[2]&&p[0]-p[2]>=45, std:p=>p[0]>=p[1]&&p[0]-p[2]>=25, satPx:SAT.gray,stdPx:STD.land},
  retro:{sat:p=>p[0]>p[1]&&p[1]>p[2]&&p[0]-p[2]>=20, std:p=>p[0]>=p[1]&&p[1]>p[2], satPx:SAT.gray,stdPx:STD.land},
  night:{sat:p=>lum(p)<60, std:p=>lum(p)<60, satPx:SAT.gray,stdPx:STD.land},
  day:{sat:p=>lum(p)>lum(SAT.gray)+15, std:p=>lum(p)>200, satPx:SAT.gray,stdPx:STD.land},
  nightflight:{sat:p=>lum(p)<lum(SAT.gray)&&lum(p)>40, std:p=>lum(p)<lum(STD.land), satPx:SAT.gray,stdPx:STD.land},
};
for(const [k,t] of Object.entries(tint)){
  const ps=applyFilter(t.satPx,STYLES[k].filterSat), pd=applyFilter(t.stdPx,STYLES[k].filter);
  ok(`${STYLES[k].label} 卫星底图色调`,t.sat(ps),JSON.stringify(ps));
  ok(`${STYLES[k].label} 注记底图色调`,t.std(pd),JSON.stringify(pd));
}
// 旧紫罗配方在卫星灰上≈无变化（根因留档，防回退到纯 hue-rotate）
const oldViolet=applyFilter(SAT.gray,'hue-rotate(72deg) saturate(1.15)');
ok('根因留档:旧紫罗对卫星灰近乎无色',Math.abs(oldViolet[2]-oldViolet[1])<10,JSON.stringify(oldViolet));

// ---- 2b. v19 观感：filterSat 必须把卫星影像转成风格，不是压暗（用户真机否决夜间≈卫星）----
const satOf=p=>Math.max(...p)-Math.min(...p);
const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
const ROAD=[170,170,165];
const nGray=applyFilter(SAT.gray,STYLES.night.filterSat), nGreen=applyFilter(SAT.green,STYLES.night.filterSat),
      nWater=applyFilter(SAT.water,STYLES.night.filterSat), nRoad=applyFilter(ROAD,STYLES.night.filterSat);
ok('夜间卫星底图:地面深蓝灰低饱和',lum(nGray)<60&&satOf(nGray)<=15&&nGray[2]>=nGray[0],JSON.stringify(nGray));
ok('夜间卫星底图:绿地去色无卫星彩色质感',satOf(nGreen)<=15&&lum(nGreen)<45,JSON.stringify(nGreen));
ok('夜间卫星底图:道路亮于地面',lum(nRoad)>lum(nGray)+35,`${lum(nRoad)} vs ${lum(nGray)}`);
ok('夜间卫星底图:水体最暗',lum(nWater)<lum(nGray)&&lum(nWater)<30,JSON.stringify(nWater));
const dGray=applyFilter(SAT.gray,STYLES.day.filterSat), dRoad=applyFilter(ROAD,STYLES.day.filterSat);
ok('日间卫星底图:浅色街图亮度',lum(dGray)>135&&satOf(dGray)<=20,JSON.stringify(dGray));
ok('日间卫星底图:道路更亮不爆白',lum(dRoad)>lum(dGray)+40&&lum(dRoad)<245,JSON.stringify(dRoad));
const nfGray=applyFilter(SAT.gray,STYLES.nightflight.filterSat);
ok('夜航卫星底图:饱和深蓝与夜间可区分',nfGray[2]-nfGray[0]>=15&&satOf(nfGray)>=satOf(nGray)+10&&dist(nfGray,nGray)>=15,
  `${JSON.stringify(nfGray)} vs ${JSON.stringify(nGray)}`);
for(const k of ['retro','ocean','forest','sunset','violet']){
  // 城市灰地面与原图色差 + 结果饱和度（同色相地物如森绿对植被色差天然小，不作门槛）
  const q=applyFilter(SAT.gray,STYLES[k].filterSat);
  ok(`${STYLES[k].label} 卫星底图与原图色差一眼可辨`,dist(q,SAT.gray)>=35&&satOf(q)>=45,
    `${JSON.stringify(q)} diff=${Math.round(dist(q,SAT.gray))} sat=${satOf(q)}`);
}
ok('夜间/日间/夜航与卫星原图色差',Math.min(dist(nGray,SAT.gray),dist(dGray,SAT.gray),dist(nfGray,SAT.gray))>=60);

// ---- 2c. v19 修长飞机图标全站同一路径 ----
const planeD=app.match(/const PLANE_PATH='([^']+)'/)?.[1]||'';
ok('飞机路径定义在 app.js',planeD.startsWith('M50 2'));
ok('登机牌/舱门/出票划过 SVG 与 canvas 同一路径',(html.split(planeD).length-1)===3,
  String(html.split(planeD).length-1));
ok('drawPlane 用 Path2D 共用路径',/new Path2D\(PLANE_PATH\)/.test(app)&&/ctx\.fill\(planePath2D\)/.test(app));
ok('机身窄(半宽5/100,旧版11)',/L55 38 L94 66/.test(planeD)&&/L45 38/.test(planeD));

// ---- 3. 整屏单源 / 拼布 / 色块 ----
ok('家族判定 上海=高德',env.familyForPoint(31.2,121.34)==='gaode');
ok('家族判定 台北=高德',env.familyForPoint(25.08,121.23)==='gaode');
ok('家族判定 济州=Esri',env.familyForPoint(33.51,126.49)==='esri');
ok('家族判定 福冈=Esri',env.familyForPoint(33.59,130.45)==='esri');
ok('家族判定 巴黎=Esri',env.familyForPoint(48.85,2.35)==='esri');
ok('滞回外圈 海上保持高德',env.pointInGaode(30,124,true)===true&&env.pointInGaode(30,124,false)===false);
ok('瓦片键含家族+图层',env.tileKey(10,1,2,'violet','gaode','sat')!==env.tileKey(10,1,2,'violet','esri','sat')
  &&env.tileKey(10,1,2,'violet','gaode','sat')!==env.tileKey(10,1,2,'violet','gaode','std'));
ok('绘制整屏单 family 传入瓦片+父级',/requestTile\(pz,wx,ay,1,this\._tileCb,effKey,family,kind\)/.test(app)
  &&/this\.drawTile\(z,tx,ty,effKey,filter,family,kind\)/.test(app));
ok('父级兜底同源同滤镜整层先铺',/for\(let pz=Math\.max\(3,z-4\);pz<z;pz\+\+\)/.test(app)
  &&/tileImage\(e,effKey,filter\)/.test(app));
ok('无 CARTO 水印源',!/cartocdn|basemaps\.com/i.test(app));
ok('坏图/占位灰图检测在',/tileLooksBlank/.test(app)&&/meanSat<3&&mean>185&&mean<222/.test(app));
ok('滤镜永不因缓存量跳过(v14根因)',!/if\(tileCache\.size>1200\)/.test(app)&&/filtCount>600/.test(app));
ok('滤镜预渲染键含样式+滤镜串',/const k=\(styleKey\|\|''\)\+'\|'\+f/.test(app));

// ---- 4. 打印动画限流闸 / 预取恢复 ----
ok('动画限流闸调用(划过+打印全程)',/animGate\(520\+1900\+160\)/.test(app));
ok('动画期总并发封顶6',/tileActive>=\(gated\?6:TILE_CONC\)/.test(app));
ok('动画期预取最多2在飞',/j\.prio<=1\|\|tileActivePre<2/.test(app));
ok('闸过期自动恢复泵',/animGateTimer=setTimeout\(\(\)=>pumpTiles\(\)/.test(app)&&/const TILE_CONC=24/.test(app));
ok('进度条 transform 不触发布局',/style\.transform=`scaleX/.test(app));

// ---- 5. 地名正向 / 北向上注记 ----
ok('旋转强制 sat 无注记(styleRender)',keys.every(k=>styleRender(k,true,false).kind==='sat'));
ok('北向上带注记样式保留 std',keys.filter(k=>!STYLES[k].sat).every(k=>styleRender(k,false,false).kind==='std'));
const labels=slice('function drawFlightLabels','/* 速度感');
ok('自绘标注零 rotate(永不倒)',!/ctx\.rotate/.test(labels)&&/fillText\(lab/.test(labels));
ok('区县级标注在',/PLACE_LABELS/.test(app)&&/view\.zoom>=10\.1/.test(labels));

// ---- 6. 黄牌锚定 / 选机场 ----
const markers=slice('function drawPickerMarkers','function pickerTapSelect');
ok('黄牌锚定真实坐标(toScreen+牌尖)',/view\.toScreen\(a\.glat,a\.glng\)/.test(markers)&&/ctx\.lineTo\(s\.x,s\.y-1\)/.test(markers));
ok('黄牌无螺旋错位',!/spiral|螺旋/.test(markers));
ok('选机场计数牌在',/圈内/.test(app));

// ---- 7. 撕票纯手势 ----
ok('无点按值机按钮',!/id="btn-checkin"|值机<\/button>/.test(html));
ok('撕票 pointer 手势+阈值弹回',/initTearGesture/.test(app)&&/THRESHOLD/.test(app)&&/弹回原位/.test(app));
ok('打印动画在(飞机划过+逐段吐票)',/animGate\(520\+1900\+160\)/.test(app)&&/tear-hint/.test(html));

// ---- 8. 备降在功能面板 / 当前机场规则 ----
ok('备降按钮在四宫格面板',/id="grid-panel"[\s\S]*?id="btn-divert"/.test(html));
ok('备降二次确认',/id="divert-confirm"/.test(html));
const finish=slice('function finishFlight','function attachMapGestures');
ok('正常落地更新当前机场',/if\(arrived\)\{[\s\S]*?state\.current=d\.code/.test(finish));
ok('备降不算到达不更新',/备降不算到达/.test(finish)&&!/else\{[^}]*state\.current=/.test(finish));

// ---- 9. 勋章 / 出发机场任选 / 机场库 ----
ok('勋章20枚',env.BADGES.length===20,String(env.BADGES.length));
ok('出发机场搜索覆盖全部293',/searchAirports\(q,293\)/.test(app));
const win={}; new Function('window',readFileSync(join(root,'airports.js'),'utf8'))(win);
ok('机场库293个',win.AIRPORTS.length===293,String(win.AIRPORTS.length));
ok('含国外出发机场',win.AIRPORTS.some(a=>a.code==='CDG')&&win.AIRPORTS.some(a=>a.code==='CJU'));
ok('联飞占位不如实假装',/联飞|GROUP FLIGHT/.test(app+html));

// ---- 10. SW / 语法 ----
ok('SW 版本已递增',/const VERSION = 'v(1[7-9]|[2-9]\d)'/.test(sw),sw.match(/VERSION = '[^']+'/)?.[0]);
new Function(app.replace(/'use strict';/,'')); // 仅解析不执行
ok('app.js 语法可解析',true);

// ---- 11. 云端账号（Supabase，未开通时本地模式）----
import {createRequire} from 'node:module';
const require2=createRequire(import.meta.url);
const acct=require2(join(root,'account.js')); // Node 下只导出纯合并逻辑
const configJs=readFileSync(join(root,'config.js'),'utf8');
const accountJs=readFileSync(join(root,'account.js'),'utf8');
const setupSql=readFileSync(join(root,'supabase-setup.sql'),'utf8');
const setupMd=readFileSync(join(root,'SETUP-ACCOUNT.md'),'utf8');
ok('config 已填云端配置(https supabase.co + publishable key)',/SUPABASE_URL:\s*'https:\/\/[a-z]+\.supabase\.co'/.test(configJs)&&/SUPABASE_ANON_KEY:\s*'sb_publishable_/.test(configJs));
ok('publishable key 只进 apikey 头,Authorization 只带用户 token',/'apikey': cfg\(\)\.SUPABASE_ANON_KEY/.test(accountJs)&&/'Authorization': 'Bearer ' \+ session\.access_token/.test(accountJs)&&!/Bearer ' \+ \(\(session/.test(accountJs));
ok('config 警告 service_role 不可填',/service_role/.test(configJs));
ok('未配置时 configured() 为假的判定在',/\.supabase\\\.co/.test(accountJs)&&/length > 20/.test(accountJs));
ok('账号 UI 在首页+弹层',/id="account-chip"/.test(html)&&/id="account-sheet"/.test(html)
  &&/id="account-submit"/.test(html)&&/id="account-logout"/.test(html));
ok('脚本顺序 config→app→account',html.indexOf('config.js')<html.indexOf('app.js')
  &&html.indexOf('app.js')<html.indexOf('account.js'));
ok('SW 外壳含 config/account',/'config\.js'/.test(sw)&&/'account\.js'/.test(sw));
ok('app 同步钩子在(落地/切机场/勋章)',(app.match(/FFAccount\.queueSync/g)||[]).length>=3
  &&/FF_refreshFromStore/.test(app));
ok('离线补传标记+online 监听',/sync_pending/.test(accountJs)&&/addEventListener\('online'/.test(accountJs));
ok('REST 直连 Auth+PostgREST upsert',/\/auth\/v1\/signup/.test(accountJs)
  &&/grant_type=password/.test(accountJs)&&/grant_type=refresh_token/.test(accountJs)
  &&/on_conflict=user_id,client_id/.test(accountJs)&&/resolution=merge-duplicates/.test(accountJs));
// 合并逻辑
const r1={from:'SHA',to:'PVG',at:1000,minutes:29},r2={from:'PVG',to:'SZX',at:2000,minutes:90};
const merged=acct.mergeRecords([r1],[r2,Object.assign({},r1)]);
ok('记录合并去重+倒序',merged.length===2&&merged[0].to==='SZX'&&merged.every(r=>r.client_id));
ok('记录合并封顶300',acct.mergeRecords(Array.from({length:400},(_,i)=>({from:'SHA',to:'PVG',at:i})),[]).length===300);
const stNew=acct.mergeState({current:'SZX',visited:['SZX'],badges:{a:500},updated_at:9000},
                            {current:'PVG',visited:['PVG'],badges:{a:300,b:700},updated_at:1000});
ok('状态合并:当前机场新者胜',stNew.current==='SZX');
ok('状态合并:图鉴并集',stNew.visited.length===2&&stNew.visited.includes('PVG'));
ok('状态合并:勋章并集保留最早',stNew.badges.a===300&&stNew.badges.b===700);
const stCloudNewer=acct.mergeState({current:'SHA',visited:[],badges:{},updated_at:100},
                                   {current:'CDG',visited:['CDG'],badges:{},updated_at:200});
ok('状态合并:云端新则用云端机场',stCloudNewer.current==='CDG');
// SQL / 说明
ok('SQL 三表齐全',/create table if not exists public\.profiles/.test(setupSql)
  &&/public\.flights/.test(setupSql)&&/public\.user_state/.test(setupSql));
ok('SQL RLS 全开+只能读写自己',(setupSql.match(/enable row level security/g)||[]).length===3
  &&(setupSql.match(/auth\.uid\(\) =/g)||[]).length>=3);
ok('说明含注册/SQL/复制两值/service_role警告',/supabase\.com/.test(setupMd)
  &&/SQL Editor/.test(setupMd)&&/anon public/.test(setupMd)&&/service_role/.test(setupMd)
  &&/Confirm email/.test(setupMd));
new Function(accountJs.replace(/'use strict';/,''));
ok('account.js 语法可解析',true);

// ---- 12. 高德矢量引擎（v20，无 key 回退栅格 / 海外回退 / 整屏切换）----
const amap=require2(join(root,'amap.js')); // Node 下只导出纯逻辑
const amapJs=readFileSync(join(root,'amap.js'),'utf8');
const setupAmap=readFileSync(join(root,'SETUP-AMAP.md'),'utf8');
// 样式映射：9 样式全覆盖、官方模板名、卫星走图层
const OFFICIAL=['normal','dark','light','whitesmoke','fresh','grey','graffiti','macaron','blue','darkblue','wine'];
ok('高德样式映射覆盖9样式',keys.every(k=>amap.AMAP_STYLES[k]));
ok('高德样式全是官方模板',keys.every(k=>{
  const m=amap.styleFor(k).mapStyle.match(/^amap:\/\/styles\/(\w+)$/);
  return m&&OFFICIAL.includes(m[1]);
}));
ok('夜航=极夜蓝/夜间=幻影黑/日间=标准',amap.styleFor('nightflight').mapStyle==='amap://styles/darkblue'
  &&amap.styleFor('night').mapStyle==='amap://styles/dark'
  &&amap.styleFor('day').mapStyle==='amap://styles/normal');
ok('卫星样式走 Satellite 图层',amap.styleFor('satellite').satellite===true
  &&keys.filter(k=>k!=='satellite').every(k=>amap.styleFor(k).satellite===false)
  &&/TileLayer\.Satellite/.test(amapJs)&&/TileLayer\.RoadNet/.test(amapJs));
ok('未知样式回退夜航',amap.styleFor('nope')===amap.AMAP_STYLES.nightflight);
// 旋转换算：canvas 弧度 -> AMap 顺时针角度
ok('旋转换算 北向=0',amap.rotationDeg(0)===0);
ok('旋转换算 航向东北45°地图逆时针45',amap.rotationDeg(-Math.PI/4)===315);
ok('旋转换算 航向正南地图转180',amap.rotationDeg(-Math.PI)===180);
ok('旋转换算 归一化[0,360)',amap.rotationDeg(Math.PI*3)===180&&amap.rotationDeg(-Math.PI*2.5)===270);
// 配置判定与引擎切换矩阵
ok('无 key 未配置',amap.configured({AMAP_KEY:''})===false&&amap.configured({})===false);
ok('短 key 未配置',amap.configured({AMAP_KEY:'abc'})===false);
ok('正常 key 已配置',amap.configured({AMAP_KEY:'0123456789abcdef0123456789abcdef'})===true);
ok('引擎矩阵:国内+就绪+有key=矢量',amap.shouldUse('gaode',true,true)===true);
ok('引擎矩阵:海外整屏回退栅格',amap.shouldUse('esri',true,true)===false);
ok('引擎矩阵:无key回退栅格',amap.shouldUse('gaode',true,false)===false);
ok('引擎矩阵:SDK未就绪回退栅格',amap.shouldUse('gaode',false,true)===false);
// 加载与回退机制
ok('安全密钥在 SDK 加载前设置',amapJs.indexOf('_AMapSecurityConfig')<amapJs.indexOf('webapi.amap.com/maps'));
ok('SDK 加载超时回退',/20000/.test(amapJs)&&/loadState = 'failed'/.test(amapJs));
ok('config 留 AMAP_KEY/安全密钥空位',/AMAP_KEY:\s*''/.test(configJs)&&/AMAP_SECURITY_CODE:\s*''/.test(configJs));
ok('脚本顺序 config→amap→app',html.indexOf('config.js')<html.indexOf('amap.js')
  &&html.indexOf('amap.js')<html.indexOf('app.js'));
ok('SW 外壳含 amap.js',/'amap\.js'/.test(sw));
// MapView 集成：整屏判定/叠加层对齐/建图失败回退
ok('draw 整屏引擎判定(shouldUse+family)',/this\.vecEngine\.shouldUse\(family,this\.vecEngine\.ready\(\),this\.vecEngine\.configured\(\)\)/.test(app));
ok('建图失败整屏回退栅格',/建图失败整屏回退栅格/.test(app)&&/this\.vecCtl\.setActive\(false\)/.test(app));
ok('叠加层坐标经 lngLatToContainer 对齐',/lngLatToContainer/.test(amapJs)&&/this\.vecCtl\.toScreen\(lat,lng\)/.test(app));
ok('矢量模式 canvas 透明叠加+手势归 SDK',/clearRect\(0,0,w,h\)/.test(app)&&/canvas\.style\.pointerEvents = on \? 'none'/.test(amapJs));
ok('相机同步 rotation/pitch/zoom/center',/setRotation\(rotationDeg/.test(amapJs)
  &&/setPitch\(state\.pitch/.test(amapJs)&&/setZoomAndCenter\(state\.zoom/.test(amapJs));
ok('锚点偏移 containerToLngLat',/containerToLngLat/.test(amapJs)&&/anchorY - 0\.5/.test(amapJs));
ok('飞行第三人称俯仰38°',/flightView\.pitch=flight\.viewMode==='chase'\?38\*de:0/.test(app));
ok('矢量模式不叠自绘地名',/!view\.vecOn&&\(view\.rotated/.test(app));
ok('四屏挂控制器+开场预加载',/pickerView\.attachVector/.test(app)&&/extendView\.attachVector/.test(app)
  &&/ticketView\.attachVector/.test(app)&&/flightView\.attachVector/.test(app)&&/vecEngine\.load\(\)/.test(app));
ok('SDK 手势状态回同步 pickerCam/flight',/pickerCam\.zoomDelta=clamp\(z-zoomForRange/.test(app)
  &&/flight\.zoom=flight\.zoomTarget=clamp\(z,5,12\.6\)/.test(app));
ok('自定义手势矢量模式让路',/if\(pickerView\.vecOn/.test(app)&&/if\(flightView\.vecOn\)return/.test(app));
ok('选机场点选容器像素共用',/pickerTapSelectXY/.test(app)&&/onTap\(x,y\)\{pickerTapSelectXY\(x,y\);\}/.test(app));
ok('地形开关矢量模式叠建筑层',/setFeatures\(terrain \? \['bg', 'point', 'road', 'building'\]/.test(amapJs));
ok('host 层在 canvas 下+值机虚化同步',/\.amap-host\{position:absolute;inset:0;z-index:0/.test(readFileSync(join(root,'style.css'),'utf8'))
  &&/#ticket\.checked-bg \.amap-host/.test(readFileSync(join(root,'style.css'),'utf8')));
ok('开通说明含控制台/Web端JS API/白名单/安全密钥',/console\.amap\.com/.test(setupAmap)
  &&/Web端（JS API）/.test(setupAmap)&&/域名白名单/.test(setupAmap)&&/安全密钥/.test(setupAmap));
new Function(amapJs.replace(/'use strict';/,''));
ok('amap.js 语法可解析',true);

// ---- 13. 腾讯矢量引擎（v21，优先级 腾讯>高德>栅格 / 无 key 零变化）----
const tencent=require2(join(root,'tencent.js')); // Node 下只导出纯逻辑
const tencentJs=readFileSync(join(root,'tencent.js'),'utf8');
const setupTencent=readFileSync(join(root,'SETUP-TENCENT.md'),'utf8');
// 样式映射：9 样式全覆盖、三槽位、卫星走底图
ok('腾讯样式映射覆盖9样式',keys.every(k=>tencent.TENCENT_STYLES[k]));
ok('腾讯槽位只用 dark/light/green',keys.every(k=>{
  const st=tencent.styleFor(k);
  return st.satellite?st.slot===null:['dark','light','green'].includes(st.slot);
}));
ok('夜航/夜间=深色槽位 日间=浅色 森绿=绿意',tencent.styleFor('nightflight').slot==='dark'
  &&tencent.styleFor('night').slot==='dark'&&tencent.styleFor('day').slot==='light'
  &&tencent.styleFor('forest').slot==='green');
ok('腾讯卫星样式走卫星底图',tencent.styleFor('satellite').satellite===true
  &&keys.filter(k=>k!=='satellite').every(k=>tencent.styleFor(k).satellite===false)
  &&/type: 'satellite', features: \['base', 'road'\]/.test(tencentJs));
ok('腾讯未知样式回退夜航',tencent.styleFor('nope')===tencent.TENCENT_STYLES.nightflight);
ok('v25真机实测槽位 微信深色style1/经典style2',tencent.slotId('night',{})==='style1'
  &&tencent.slotId('nightflight',{})==='style1'&&tencent.slotId('sunset',{})==='style1'
  &&tencent.slotId('violet',{})==='style1'&&tencent.slotId('day',{})==='style2'
  &&tencent.slotId('retro',{})==='style2'&&tencent.slotId('ocean',{})==='style2'
  &&tencent.slotId('forest',{})==='style2'&&tencent.slotId('satellite',{})===null);
ok('夜航非卫星:矢量深色槽位,卫星只允许satellite样式',tencent.styleFor('nightflight').satellite===false
  &&tencent.styleFor('nightflight').slot==='dark'
  &&keys.filter(k=>tencent.styleFor(k).satellite).join()==='satellite');
ok('v25防闪屏:矢量互切不重设底图',/baseKey !== this\._baseKey/.test(tencentJs)
  &&/offsetKey !== this\._offsetKey/.test(tencentJs));
ok('v26相机稳定:禁用easeTo动画+即时setter按字段节流',!/\.easeTo\(/.test(tencentJs)
  &&/angDiff > 0\.01/.test(tencentJs)&&/this\._cam = \{ rotation/.test(tencentJs));
ok('v26手势只认触摸:rotatestart/pitchstart不作手势起点',!/on\('rotatestart', gestureStart\)/.test(tencentJs)
  &&!/on\('pitchstart', gestureStart\)/.test(tencentJs)
  &&/on\('touchstart', gestureStart\)/.test(tencentJs));
ok('v26中心只手势结束回读一次:飞行帧内不每帧getCenter',!/flightView\.vecCtl\.getCenter\(\); \/\/ 矢量模式/.test(app)
  &&/只回读一次，防 offset 叠加漂移/.test(app));
ok('槽位可由 config 覆盖',tencent.slotId('night',{TENCENT_STYLE_SLOTS:{dark:'style3'}})==='style3');
// 旋转换算：官方 MapOptions rotation 顺时针为正，与高德同向
ok('腾讯旋转换算 北向=0 东北45=315 正南=180',tencent.rotationDeg(0)===0
  &&tencent.rotationDeg(-Math.PI/4)===315&&tencent.rotationDeg(-Math.PI)===180);
// 配置判定与引擎切换矩阵
ok('腾讯无 key 未配置',tencent.configured({TENCENT_KEY:''})===false&&tencent.configured({})===false);
ok('腾讯短 key 未配置',tencent.configured({TENCENT_KEY:'abc'})===false);
ok('腾讯正常 key 已配置',tencent.configured({TENCENT_KEY:'ABCDE-FGHIJ-KLMNO-PQRST-UVWXY-ZABCD'})===true);
ok('腾讯引擎矩阵:国内+就绪+有key=矢量',tencent.shouldUse('gaode',true,true)===true);
ok('腾讯引擎矩阵:海外整屏回退栅格',tencent.shouldUse('esri',true,true)===false);
ok('腾讯引擎矩阵:无key回退栅格',tencent.shouldUse('gaode',true,false)===false);
ok('腾讯引擎矩阵:SDK未就绪回退栅格',tencent.shouldUse('gaode',false,true)===false);
// 加载与回退机制
ok('腾讯 SDK 官方加载地址',/map\.qq\.com\/api\/gljs\?v=1\.exp&key=/.test(tencentJs));
ok('腾讯 SDK 加载超时回退',/20000/.test(tencentJs)
  &&/loadState = 'failed'/.test(tencentJs));
ok('config 已填 TENCENT_KEY+v25槽位dark style1/light style2/green style2',/TENCENT_KEY:\s*'[A-Z0-9]{5}(-[A-Z0-9]{5}){5}'/.test(configJs)
  &&/TENCENT_STYLE_SLOTS:\s*\{ dark: 'style1', light: 'style2', green: 'style2' \}/.test(configJs));
ok('脚本顺序 config→amap→tencent→app',html.indexOf('config.js')<html.indexOf('amap.js')
  &&html.indexOf('amap.js')<html.indexOf('tencent.js')
  &&html.indexOf('tencent.js')<html.indexOf('app.js'));
ok('SW 外壳含 tencent.js 且版本 v27',/'tencent\.js'/.test(sw)&&/VERSION = 'v27'/.test(sw));
ok('首页版本标记 v27',/· v27</.test(html));
ok('v27图标:icon.svg内嵌新字标PNG+manifest/index引用svg',/data:image\/png;base64,/.test(readFileSync(join(root,'icon.svg'),'utf8'))
  &&/icon\.svg/.test(readFileSync(join(root,'manifest.webmanifest'),'utf8'))
  &&/rel="icon" href="icon\.svg"/.test(html));
ok('v27安卓图标:自适应前景72%内缩+黑底',/0\.72/.test(readFileSync(join(root,'scripts/prepare-android.py'),'utf8'))
  &&/ic_launcher_background/.test(readFileSync(join(root,'scripts/prepare-android.py'),'utf8')));
// 引擎优先级与 MapView 泛化集成
ok('引擎优先级 腾讯>高德>栅格',/FFTencent\.configured\(\)\)\?FFTencent/.test(app)
  &&/FFAmap\.configured\(\)\)\?FFAmap:null/.test(app));
ok('四屏挂选定引擎控制器',/pickerView\.attachVector\(vecEngine/.test(app)
  &&/extendView\.attachVector\(vecEngine/.test(app)
  &&/ticketView\.attachVector\(vecEngine/.test(app)
  &&/flightView\.attachVector\(vecEngine/.test(app));
ok('叠加层坐标经 projectToContainer 对齐',/projectToContainer\(new global\.TMap\.LatLng\(lat, lng\)\)/.test(tencentJs));
ok('腾讯相机同步 即时setter四量+offset变化才设',/this\.map\.setCenter\(cam\.center\)/.test(tencentJs)
  &&/rotation: rotationDeg\(state\.rotation/.test(tencentJs)
  &&/pitch: Math\.max\(0, Math\.min\(80/.test(tencentJs)
  &&/setOffset/.test(tencentJs));
ok('腾讯 3D 模式+关控件+手势开关',/viewMode: '3D'/.test(tencentJs)
  &&/showControl: false/.test(tencentJs)
  &&/draggable: !!hooks\.gestures/.test(tencentJs)
  &&/doubleClickZoom: !!hooks\.gestures/.test(tencentJs));
ok('腾讯手势事件+idle 收尾+点选换算像素',/on\('dragstart'/.test(tencentJs)
  &&/on\('idle', gestureEnd\)/.test(tencentJs)
  &&/projectToContainer\(e\.latLng\)/.test(tencentJs));
ok('腾讯地形开关叠 building3d',/terrain\s*\n?\s*\? \['base', 'building3d', 'point', 'label'\]/.test(tencentJs));
ok('腾讯 host 复用 amap-host 定位虚化',/host\.className = 'amap-host tmap-host'/.test(tencentJs)
  &&/canvas\.style\.pointerEvents = on \? 'none'/.test(tencentJs));
ok('腾讯开通说明含控制台/白名单/墨渊绑定/认证提醒',/lbs\.qq\.com\/dev\/console/.test(setupTencent)
  &&/域名白名单/.test(setupTencent)&&/墨渊/.test(setupTencent)&&/实名/.test(setupTencent));
new Function(tencentJs.replace(/'use strict';/,''));
ok('tencent.js 语法可解析',true);

// v23 腾讯真机回退根治
ok('v23 SDK 20秒超时+重试+轮询就绪', /20000/.test(tencentJs) && /loadAttempts/.test(tencentJs) && /setInterval/.test(tencentJs) && /script-error/.test(tencentJs));
ok('v23 引擎状态指示', /engine-status/.test(html) && /FF_engineStatus/.test(app) && /栅格回退/.test(app));
ok('v23 SW install 绕 HTTP 缓存+JS network-first', /cache: 'reload'/.test(sw) && sw.includes('(js|html)'));
ok('v23 SDK 域名 preconnect', /preconnect" href="https:\/\/map\.qq\.com/.test(html));
ok('v24 引擎状态行附当前style编号+切图层刷新', /当前/.test(app) && /vecEngine\.slotId\(mapStyle/.test(app)
  && /FF_engineStatus\(\)/.test(app));

// Android APK 打包（Capacitor 包裹，Pages 根目录不变）
const capCfg=readFileSync(join(root,'capacitor.config.json'),'utf8');
const wf=readFileSync(join(root,'.github/workflows/android.yml'),'utf8');
ok('APK 包名/应用名/webDir',/"appId":"com\.aleft\.focus"/.test(capCfg)&&/专注飞行 ALeft Focus/.test(capCfg)&&/"webDir":"www"/.test(capCfg));
ok('APK workflow 构建 debug 并发 Releases',/assembleDebug/.test(wf)&&/android-latest/.test(wf)&&/aleft-focus\.apk/.test(wf));
ok('APK www 只拷贝站点文件不破坏 Pages',/mkdir -p www/.test(wf)&&/cp index\.html/.test(wf));

console.log(`\n=== ${pass} PASS / ${fail} FAIL ===`);
if(fail){
console.log('失败:',fails.join(' | '));process.exit(1);}
