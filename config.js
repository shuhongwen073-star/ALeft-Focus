/* 专注飞行 ALeft Focus — 云端账号配置
 * 填入 Supabase 项目的 Project URL 和 anon public key 后，云端账号自动启用；
 * 留空时应用照常本地模式运行（记录只存本机），不报错。
 * anon key 是公开安全的（靠数据库 RLS 策略保护数据），可以写在这里；
 * service_role key 是管理员密钥，绝不能填进任何前端代码。
 * 注册与建表步骤见 SETUP-ACCOUNT.md。 */
window.FF_CONFIG = {
  SUPABASE_URL: '',      // 例：https://abcdefgh.supabase.co
  SUPABASE_ANON_KEY: '', // 例：eyJhbGciOi...（anon public）
};
