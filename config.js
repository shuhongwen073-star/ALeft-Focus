/* 专注飞行 ALeft Focus — 云端账号配置
 * 已启用：Supabase 项目 ALeft（2026-12-19 建表 + RLS）。
 * 这里填的是 publishable key（新版替代 anon public key），公开安全的：
 * 靠数据库 RLS 策略保护数据，每个账号只能读写自己的行。
 * secret / service_role key 是管理员密钥，绝不能填进任何前端代码。
 * 建表脚本见 supabase-setup.sql，说明见 SETUP-ACCOUNT.md。 */
window.FF_CONFIG = {
  SUPABASE_URL: 'https://awmisoifmqxnwoudgjre.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_VFVRfJXmf6XWyrlcdjv9vA_ZeLC9a29', // publishable key，公开安全
  /* 高德 JS API 2.0 矢量地图（v20）：填入后国内整屏换矢量夜图引擎，
   * 海外/加载失败整屏回退现有栅格。key 与安全密钥在高德开放平台
   * console.amap.com 创建「Web端(JS API)」应用后获得，步骤见 SETUP-AMAP.md。
   * 两者都是前端公开值（靠域名白名单保护），填好后把域名
   * shuhongwen073-star.github.io 加进 key 的域名白名单。留空=栅格引擎照常。 */
  AMAP_KEY: '',
  AMAP_SECURITY_CODE: '',
  /* 腾讯地图 JavaScript API GL 矢量引擎（v21，优先级高于高德）：
   * 腾讯位置服务 lbs.qq.com 创建应用+Key 后填入，步骤见 SETUP-TENCENT.md。
   * key 是前端公开值（靠域名白名单保护），白名单填 shuhongwen073-star.github.io。
   * 个性化样式槽位已按用户实际绑定调整（v24，2026-12-19 截图确认
   * 「已绑定样式：经典 + 微信深色」）。编号假设：腾讯官方文档称绑定的
   * 两套样式 ID 即 style1/style2（按控制台绑定列表顺序），且第一个样式
   * 不可删除（默认经典）；截图顺序经典在前、微信深色在后，故
   *   style1=经典（日间/复古/海蓝/森绿） style2=微信深色（夜航/夜间/日落/紫罗）
   * 海蓝/森绿无独立槽位，暂用经典；卫星样式走卫星底图不需要槽位。
   * 若真机夜间变浅/日间变深，说明编号假设反了，交换 dark/light 即可；
   * 图层面板引擎状态行会显示当前 style 编号便于核对。 */
  TENCENT_KEY: 'MZYBZ-EHACQ-BIP5H-BXYBW-EHABK-QMB5F',
  TENCENT_STYLE_SLOTS: { dark: 'style2', light: 'style1', green: 'style1' },
};
