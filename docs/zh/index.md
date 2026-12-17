---
layout: home

hero:
  name: Pilotlight
  text: 多设备与无设备自动化控制台
  tagline: 自托管的 Android、iOS 与纯无设备（Headless）脚本编排平台，内置 L2 隔离沙箱、托管 AI 识图、远程 SSH 运维、交互式审批表单与 39 工具 MCP 生态。
  image:
    src: /logo.svg
    alt: Pilotlight Logo
  actions:
    - theme: brand
      text: 快速开始
      link: /zh/guide/getting-started
    - theme: alt
      text: 5 分钟运行第一个脚本
      link: /zh/scripting/first-script
    - theme: alt
      text: GitHub 仓库
      link: https://github.com/aidevjoe/pilotlight

features:
  - title: 真机 + 纯无设备双模架构
    details: 浏览器直连 Android（u2.jar + Scrcpy 5.0）与 iOS（Swipt）低延迟投屏控机并支持离线 OCR；也可部署纯无设备（Headless）模式，免手机在沙箱内运行协议与巡检脚本。
  - title: 托管 AI 能力与 39 工具 MCP
    details: 在脚本中通过 ctx.ai.ask / vision / locate 调用宿主机托管的 OpenAI 兼容文本/视觉模型池（密钥不进沙箱、自动脱敏），并内置 39 工具 MCP Server 与官方 Agent Skill。
  - title: 交互式脚本与人机协同
    details: 支持真机人工接管（ctx.waitForHuman）应对验证码与风控弹窗，也支持通过 ctx.interact 发起带动态表单的审批推送（PWA Web Push 与多渠道直达），确认后自动回调继续执行。
  - title: 远程 SSH 主机运维
    details: 集中托管服务器与 NAS 的 SSH 凭据，内置 SHA-256 主机指纹固定（TOFU）、逐主机脚本白名单与全量审计日志，脚本通过 ctx.ssh.exec 安全执行远程命令而不接触私钥。
  - title: 零样板多账号扇出与 CookieCloud
    details: 声明 accountEnv 即可自动完成多账号错峰并发、独立 KV 隔离、批次失败一键重试与状态追踪，并内置推送/订阅双模式 CookieCloud 凭据自动同步。
  - title: HAR / cURL 导入与指纹模拟
    details: 一键将浏览器抓包的 HAR 或 cURL 转为可运行的无设备 TypeScript 脚本，内置 CookieJar 会话与 Chrome / Firefox / OkHttp / iOS 18 的 TLS 与 HTTP/2 指纹模拟。
  - title: L2 隔离沙箱与能力门禁
    details: 使用 esbuild 打包并在 Node.js --permission 子进程中受限运行，具备最小权限白名单、SSRF 出站拦截、凭据全链路脱敏与只追加安全审计日志。
  - title: 灵活调度与零外部数据库
    details: 支持随机时间窗口、固定间隔、Cron、冷却巡检、双向 Webhook 与无设备失败自动唤醒真机自愈；基于 Node 24 内置 node:sqlite（WAL）与一键全量 ZIP 备份迁移。
---

## 控制台界面预览

<div class="pl-preview-grid">
  <img src="/screenshots/desktop-dark.png" alt="Pilotlight 总览暗黑主题" />
  <img src="/screenshots/desktop-light.png" alt="Pilotlight 总览浅色主题" />
  <img src="/screenshots/workbench-dark.png" alt="Pilotlight 设备工作台暗黑主题" />
  <img src="/screenshots/workbench-light.png" alt="Pilotlight 设备工作台浅色主题" />
</div>
