/* 专注飞行 ALeft Focus — 云端账号配置
 * 已启用：Supabase 项目 ALeft（2026-12-19 建表 + RLS）。
 * 这里填的是 publishable key（新版替代 anon public key），公开安全的：
 * 靠数据库 RLS 策略保护数据，每个账号只能读写自己的行。
 * secret / service_role key 是管理员密钥，绝不能填进任何前端代码。
 * 建表脚本见 supabase-setup.sql，说明见 SETUP-ACCOUNT.md。 */
window.FF_CONFIG = {
  SUPABASE_URL: 'https://awmisoifmqxnwoudgjre.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_VFVRfJXmf6XWyrlcdjv9vA_ZeLC9a29', // publishable key，公开安全
};
