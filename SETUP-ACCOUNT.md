# 云端账号开通步骤（手机上就能做，约 5 分钟）

专注飞行的云端账号用 Supabase 免费后端。代码已经全部备好，
你只需要注册一个免费项目、跑一段建表脚本，再把两个值发给我填进去。

## 第 1 步：注册 Supabase 并建项目

1. 手机浏览器打开 https://supabase.com ，点 **Start your project**。
2. 用 **GitHub 账号登录**（你已经有 GitHub 了，最快）。
3. 点 **New project**：
   - Name 填 `aleft-focus`
   - Database Password 随便设一个强密码并记下来（平时用不到，但别丢）
   - Region 选离中国近的，如 **Singapore（新加坡）**
   - Plan 选 **Free**
4. 点 **Create new project**，等一两分钟项目建好。

## 第 2 步：建表（粘贴脚本运行一次）

1. 左侧菜单点 **SQL Editor** → **New query**。
2. 把仓库里的 `supabase-setup.sql` 全文粘贴进去
   （文件地址：https://github.com/shuhongwen073-star/ALeft-Focus/blob/main/supabase-setup.sql ，
   打开后点复制按钮复制全文）。
3. 点 **Run**，看到 Success 就好了。这一步建好 profiles / flights / user_state
   三张表，并开启行级安全：每个账号只能读写自己的数据。

## 第 3 步：关掉邮箱验证（可选，但推荐）

默认注册要去邮箱点确认链接。自己用可以关掉，注册即登录：

左侧 **Authentication** → **Providers** → **Email** →
把 **Confirm email** 开关关掉 → **Save**。

## 第 4 步：把两个值发给我

左侧 **Settings**（齿轮）→ **API**，复制这两项发到聊天里：

1. **Project URL**，形如 `https://abcdefgh.supabase.co`
2. **anon public** key，一长串以 `eyJ` 开头

> ⚠️ 注意：只要 **anon public** 这一串。它是设计成可以公开的，
> 数据靠第 2 步的行级安全保护。页面上还有一串 **service_role** key，
> 那是管理员密钥，**绝对不要发给任何人，也不要填进任何网页**。

我把两个值填进 `config.js` 推送后，应用首页就会出现「登录同步」，
注册/登录后飞行记录、勋章、到达图鉴、当前机场自动云端同步，
换手机登录同一账号就能接着飞。

## 免费额度够用吗

免费版 500MB 数据库、每月 5 万次登录用户额度，个人专注记录
（一条记录几百字节）用几十年都装不满。唯一注意：免费项目
**连续 7 天完全没人访问会暂停**，去控制台点一下 Restore 就恢复；
你只要每周打开应用飞一次就不会触发。
