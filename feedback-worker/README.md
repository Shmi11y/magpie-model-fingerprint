# Model Fingerprint 反馈接收后台（Cloudflare Workers + D1）

免费、免服务器、开源安全的用户反馈接收、双向工单互动与提醒服务。
插件版（Magpie）、独立版（`.exe` / `bunx`）和网页版共用这一个后台，通过 `source` 字段自动区分来源。

## 功能
- `POST /api/feedback`：接收脱敏 Bug / 误判样本 / 建议（体积上限 `200 KB`、IP 哈希限流 `8 次/小时`、服务端二次秘钥脱敏、蜜罐字段防刷）。返回短回执码（如 `FP-8F3A-29KD`）与私密查询凭证 `token`。
- `GET /api/ticket/:code` & `POST /api/ticket/:code/reply`：用户凭 `X-Ticket-Token` 查看作者回复、状态并继续追评（免注册账号）。
- `GET /admin`：自带极简深浅色管理后台（支持按状态/来源筛选、查看并复制脱敏 JSON、直接回复、修改工单状态）。
- **新反馈与追评提醒**（任选一种或全部开启）：
  - **Cloudflare Email Service**（有已托管在 Cloudflare 的域名时绑定 `EMAIL` + 设置 `ALERT_EMAIL_FROM` / `ALERT_EMAIL_TO`）
  - **Resend API**（设置 `RESEND_API_KEY` + `ALERT_EMAIL_FROM` / `ALERT_EMAIL_TO`）
  - **飞书 / 钉钉 / 企业微信 / Slack Webhook**（设置 `ALERT_WEBHOOK_URL`，零域名成本手机秒推）
  - 当你在后台回复且用户留下了邮箱时，也会自动尝试通过已配置的邮件通道给用户发通知邮件。

## 5 分钟部署（使用官方 `cf` CLI）

1. 安装并登录 Cloudflare CLI（需 Node.js >= 22.18）：
   ```bash
   npm install --global cf
   cf auth login
   ```
2. 创建 D1 数据库并初始化表结构：
   ```bash
   cd feedback-worker
   cf d1 create magpie-fp-feedback
   # 将返回的 database_id 填入 cloudflare.config.ts
   cf d1 execute magpie-fp-feedback --file schema.sql
   ```
3. 准备 secrets 文件（不要提交到 git！例如 `.dev.secrets`）：
   ```env
   ADMIN_TOKEN=换成至少32位随机密码
   IP_SALT=换成另一段随机字符串
   # 以下提醒方式任选：
   ALERT_WEBHOOK_URL=https://open.feishu.cn/open-apis/bot/v2/hook/xxxx
   # RESEND_API_KEY=re_xxxx
   # ALERT_EMAIL_FROM=feedback@yourdomain.com
   # ALERT_EMAIL_TO=you@example.com
   ```
4. 部署 Worker：
   ```bash
   cf deploy --secrets-file .dev.secrets
   ```
5. 访问 `https://<你的worker域名>/admin`，输入 `ADMIN_TOKEN` 即可管理全部反馈。
6. 在插件/独立版里配置 `MAGPIE_FINGERPRINT_FEEDBACK_URL=https://<你的worker域名>`，或在发版前写入 `src/feedback.ts` 的 `DEFAULT_FEEDBACK_URL` 常量即可默认开启。

> 本地运行测试：`bun test`（使用内存 SQLite 模拟 D1）。
