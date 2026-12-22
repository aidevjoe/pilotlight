# 进阶实战指南

这里汇总了 Pilotlight 最具特色的 6 类实战场景。每个场景均标注所需权限，并提供可直接复制修改的完整代码片段。

## 1. 多账号遍历与 CookieCloud 同步 {#multi-account}

在 `manifest.json` 声明 `"envAllowlist": ["MY_COOKIE"]`，在脚本中调用 `await ctx.env.list("MY_COOKIE")` 遍历全部已启用账号。并发、延迟、重试与汇总通知完全由脚本自由掌控，平台负责凭据脱敏与状态追踪。

- **所需权限**：`"http.outbound"`、`"env.read"`、`"env.status"`
- **Manifest 配置**：`"envAllowlist": ["MY_COOKIE"]`、`"platforms": ["headless"]`

```ts
import { defineHeadlessScript } from "@pilot/script-sdk";

export default defineHeadlessScript({
  async run(ctx) {
    const entries = await ctx.env.list("MY_COOKIE");
    if (entries.length === 0) {
      return { status: "skipped", summary: "未配置已启用的 MY_COOKIE" };
    }

    let totalPoints = 0;
    let ok = 0;
    let expired = 0;

    for (const entry of entries) {
      const session = ctx.http.createSession({
        baseUrl: "https://api.example.com",
        cookies: entry.value,
        impersonate: "chrome", // 模拟真实 Chrome 的 TLS / HTTP2 指纹
      });

      const res = await session.postJson<{ code: number; points?: number }>("/v1/checkin", {});
      if (res.code === 401) {
        expired += 1;
        await ctx.env.markStatus(entry.id, "expired", "服务端返回未登录");
        continue;
      }
      ok += 1;
      totalPoints += res.points ?? 0;
    }

    ctx.run.setOutput({ ok, expired, totalPoints });
    return {
      status: expired === entries.length ? "blocked" : "claimed",
      summary: `已完成 ${ok}/${entries.length} 个账号（+${totalPoints} 积分），${expired} 个已过期`,
    };
  },
});
```

::: tip 配合 CookieCloud 与 OpenAPI 自动更新凭据
在控制台 **环境变量 → CookieCloud 同步** 中，既可使用 **内置接收（Push）**（`/api/cookiecloud/<key>/update`），也可使用 **订阅已有服务器（Pull）**。当脚本调用 `ctx.env.markStatus(entry.id, "expired")` 时，Pull 模式会自动按需拉取最新 Cookie、将状态恢复为 `"active"`，并可联动自动重跑无设备脚本（推荐选用 `on_recovery` 模式）。如需通过自研脚本、浏览器插件或 CI 流水线直接推送凭据，也可调用 `PUT /api/open/env/upsert`，详见 [OpenAPI 外部接口](/zh/guide/openapi)。
:::

## 2. 交互式审批与动态表单（`ctx.interact`） {#interactive-approvals}

无论真机还是无设备脚本，都可以向用户发起交互式确认或动态收集参数（短信验证码、兑换商品选择、数量、开关、备注、密码等）。审批推送自动绕过免打扰时段，在 `/#/approvals` 页面渲染完整交互表单（无表单字段时还支持在 PWA Web Push 通知栏直接点击按钮）。

- **所需权限**：`"notify.send"`

### 支持的动态表单字段（`fields[]`）

单次审批最多配置 **12 个字段**，用户提交后通过 `reply.values`（异步回调为 `approval.values`）读取：

| `type` | 界面控件 | 常用附加属性 | 返回值类型 |
| --- | --- | --- | --- |
| `text` | 单行文本输入框 | `placeholder`、`default`、`required` | `string` |
| `password` | 掩码密码框（日志、落库与审计全链路自动脱敏） | `placeholder`、`required` | `string` |
| `textarea` | 多行文本框 | `placeholder`、`default`、`required` | `string` |
| `number` | 数字输入框 | `default`、`placeholder`、`required` | `number` |
| `boolean` | 开关（Switch） | `default`、`description` | `boolean` |
| `select` | 单选下拉框 | `options: [{ value, label }]`、`default`、`required` | `string` |
| `multiselect` | 多选框 / 标签组 | `options: [{ value, label }]`、`default`（`string[]`） | `string[]` |

### 模式 A：阻塞等待输入验证码（`waitForApproval`）

适合短时等待（最长 1 小时），用户输入后原地继续执行——例如登录或刷新会话时触发了**短信 / 图形验证码**，挂起等待 5 分钟由用户填入后自动提交：

```ts
import { defineHeadlessScript } from "@pilot/script-sdk";

export default defineHeadlessScript({
  async run(ctx) {
    // 触发短信或图形验证码（也可附带截图字节、ctx.run.saveArtifact 的 artifactId，或传 { qrText } 服务端直出登录二维码）
    const captchaRes = await session.fetch("/captcha.png", { responseType: "bytes" });
    const reply = await ctx.interact.waitForApproval({
      title: "请输入图形验证码",
      body: "账号登录触发安全校验，请查看下方图片并在 5 分钟内填入验证码：",
      level: "warn",
      attachments: [
        ...(captchaRes.bytes
          ? [
              {
                data: captchaRes.bytes,
                mimeType: "image/png" as const,
                caption: "图形验证码",
                redactOnResolve: true, // 审批处理后自动销毁敏感原图
              },
            ]
          : []),
        // 若为扫码登录，只需传：{ qrText: loginUrl, caption: "请使用手机 App 扫码登录", redactOnResolve: true }
        // 或直接引用运行产物：{ artifactId: saved.artifactId }
      ],
      fields: [
        {
          id: "code",
          label: "短信 / 图形验证码",
          type: "password", // 如希望输入时明文可见，可改为 "text"
          placeholder: "输入 6 位验证码",
          required: true,
        },
        {
          id: "saveToEnv",
          label: "登录成功后自动将新凭据写回环境变量中心",
          type: "boolean",
          default: true,
        },
        { id: "note", label: "备注", type: "text", placeholder: "选填" },
      ],
      actions: [
        { id: "submit", label: "提交并继续", style: "primary" },
        { id: "cancel", label: "取消本次登录", style: "danger", skipValidation: true },
      ],
      timeoutMs: 5 * 60_000,
    });

    if (reply.status !== "resolved" || reply.action !== "submit") {
      return { status: "blocked", reason: `未完成验证码校验（${reply.status}）` };
    }

    const code = String(reply.values?.code ?? "");
    const saveToEnv = Boolean(reply.values?.saveToEnv);
    // password 类型字段会自动注入日志脱敏器，不会泄露明文
    ctx.log.info("已收到验证码，准备提交登录", { saveToEnv, note: reply.values?.note });
    void code; // 直接传入登录接口请求，切勿打印

    return { status: "done", summary: "验证码已提交，会话刷新成功" };
  },
});
```

### 模式 B：异步回调 + 动态表单（`requestApproval` + `onApproval`）

适合长时间等待（最长 7 天），立即释放执行槽位——例如**服务器 / NAS 磁盘空间告警**，巡检脚本发出告警后先结束，等你几小时后看到通知再勾选要清理的项目并触发 `onApproval` 通过 `ctx.ssh.exec` 执行（需声明 `"notify.send"` 与 `"ssh.exec"`）：

```ts
import { defineHeadlessScript } from "@pilot/script-sdk";

export default defineHeadlessScript({
  async run(ctx) {
    const receipt = await ctx.interact.requestApproval({
      title: "磁盘告警：nas-prod 空间占用达 89%",
      body: "根分区仅剩 18 GB 可用空间，请勾选需要自动执行的清理项目：",
      level: "warn",
      payload: { host: "nas-prod", usagePercent: 89 },
      fields: [
        {
          id: "tasks",
          label: "清理项目",
          type: "multiselect",
          required: true,
          default: ["docker_prune", "journal_vacuum"],
          options: [
            { value: "docker_prune", label: "清理无用 Docker 镜像" },
            { value: "journal_vacuum", label: "清理 systemd 系统日志" },
            { value: "tmp_clean", label: "清理 /tmp 过期临时文件" },
          ],
        },
        {
          id: "mode",
          label: "Docker 镜像清理范围",
          type: "select",
          default: "dangling",
          options: [
            { value: "dangling", label: "仅悬空镜像（安全）" },
            { value: "all", label: "所有未被容器使用的镜像" },
          ],
        },
        { id: "retainDays", label: "日志 / 临时文件保留天数", type: "number", default: 7, required: true },
        { id: "memo", label: "运维备注", type: "textarea", placeholder: "选填，记录到执行历史" },
      ],
      actions: [
        { id: "cleanup", label: "执行选中清理", style: "primary", confirm: true, callback: true },
        { id: "ignore", label: "暂不处理", style: "default", skipValidation: true },
      ],
      ttlMs: 24 * 3600_000,
    });
    return { status: "waiting", summary: `等待清理审批（${receipt.approvalId}）` };
  },

  async onApproval(ctx, approval) {
    if (approval.action !== "cleanup") {
      return { status: "skipped", summary: "用户暂不清理磁盘" };
    }
    const host = String(approval.payload?.host ?? "nas-prod");
    const tasks = (approval.values?.tasks as string[] | undefined) ?? [];
    const retainDays = Number(approval.values?.retainDays ?? 7);
    const mode = String(approval.values?.mode ?? "dangling");

    const cmds: string[] = [];
    if (tasks.includes("docker_prune")) {
      cmds.push(mode === "all" ? "docker image prune -af" : "docker image prune -f");
    }
    if (tasks.includes("journal_vacuum")) {
      cmds.push(`journalctl --vacuum-time=${retainDays}d`);
    }
    if (tasks.includes("tmp_clean")) {
      cmds.push(`find /tmp -type f -mtime +${retainDays} -delete`);
    }

    if (cmds.length > 0) {
      await ctx.ssh.exec(host, cmds.join(" && "), { timeoutMs: 60_000 });
    }
    ctx.log.info("磁盘清理完成", { host, tasks, memo: approval.values?.memo, by: approval.resolvedBy });
    return { status: "done", summary: `已在 ${host} 执行清理：${tasks.join("、")}` };
  },
});
```

## 3. 真机实时人工接管（`ctx.waitForHuman`） {#human-takeover}

真机脚本遇到滑块验证码或短信验证弹窗时，可暂停脚本、自动在投屏工作台解锁触控并推送提醒，等你手动划完验证码点击「继续执行」后自动恢复：

```ts
const captcha = await ctx.screen.find({ textContains: "安全验证" });
if (captcha) {
  const res = await ctx.waitForHuman("请在投屏画面中完成滑块验证后点击继续", {
    title: "需要人工协助",
    timeoutMs: 5 * 60_000,
    notify: true,
  });
  if (!res.resumed) {
    return { status: "blocked", reason: `人工接管未继续（${res.action}）` };
  }
}
```

## 4. 托管 AI 视觉兜底（`ctx.ai`） {#ai-vision}

常规步骤优先使用快速的控件树 / OCR 匹配，遇到无文字图标或样式多变的弹窗时，用 **设置 → AI 模型** 中托管的视觉模型做优雅兜底——API Key 留在宿主机不进沙箱，出站 Prompt 自动对 `ctx.env` 凭据脱敏。

- **所需权限**：`"ai.invoke"`、`"device.read"`、`"device.input"`

```ts
const caps = await ctx.ai.capabilities(); // 免权限探测
const hit = await ctx.screen.find({ textContains: "关闭" });

if (!hit && caps.vision) {
  const loc = await ctx.ai.locate("右上角半透明圆形关闭图标", {
    minConfidence: 0.7,
    tier: "fast",
  });
  if (loc.found && loc.x !== undefined && loc.y !== undefined) {
    await ctx.device.click(loc.x, loc.y);
    return { status: "done", summary: `已通过 AI（${loc.model}）关闭弹窗` };
  }
}
```

## 5. 受控远程 SSH 服务器运维（`ctx.ssh`） {#remote-ssh}

在脚本中自动化管理 Linux 服务器或 NAS，无需把 IP、密码或私钥写进代码。先在 **设置 → SSH 主机** 添加主机并锁定 SHA-256 主机密钥指纹，脚本内只按逻辑名称调用：

- **所需权限**：`"ssh.exec"`

```ts
import { defineHeadlessScript } from "@pilot/script-sdk";

export default defineHeadlessScript<{ host?: string }>({
  async run(ctx) {
    const target = ctx.params.host || "nas-prod";
    const res = await ctx.ssh.exec(target, "df -h / && docker ps --format '{{.Names}}: {{.Status}}'", {
      timeoutMs: 20_000,
    });

    if (res.exitCode !== 0) {
      throw new Error(`SSH 执行失败（退出码 ${res.exitCode}）：${res.stderr}`);
    }

    await ctx.run.saveArtifact("server-health.txt", res.stdout, "text/plain");
    ctx.run.setOutput({ host: target, exitCode: res.exitCode, durationMs: res.durationMs });
    return { status: "done", summary: `${target} 巡检完成（${res.durationMs} ms）` };
  },
});
```

## 6. 结构化产出、运行附件与 Webhook 同步回传 {#output-artifacts}

- **`ctx.run.setOutput(data)`**：上报最多 64 KB 的结构化指标（自动脱敏）。不仅会在「执行历史」展示为指标卡片，还可在通知模板里用 `{{output.<key>}}` 引用脚本上报的自定义字段，并在 [Webhook 外部触发](/zh/guide/webhooks) 的同步回传模式中直接返回给外部调用方。
- **`ctx.run.saveArtifact(name, content, mimeType?)`**：保存关键截图（`Uint8Array`）、JSON 或 CSV 文件（单文件 ≤ 16 MiB、单次最多 10 个 / 总计 64 MiB），随历史保留策略自动清理。
