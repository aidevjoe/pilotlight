import { defineConfig } from "vitepress";
import { withMermaid } from "vitepress-plugin-mermaid";

// GitHub Pages 项目站默认基础路径（未绑定自定义域名）
const BASE_PATH = "/pilotlight/";
const SITE_URL = "https://aidevjoe.github.io/pilotlight/";
const REPO_URL = "https://github.com/aidevjoe/pilotlight";

export default withMermaid(
  defineConfig({
    base: BASE_PATH,
    cleanUrls: true,
    lastUpdated: true,
    sitemap: {
      hostname: SITE_URL,
    },

    markdown: {
      config(md) {
        // 自动为包含双花括号占位符（如 `{{output.*}}`）的行内代码添加 v-pre，防止 Vue 模板误解析
        const defaultCodeInline = md.renderer.rules.code_inline;
        md.renderer.rules.code_inline = (tokens, idx, options, env, self) => {
          const token = tokens[idx];
          if (token?.content.includes("{{")) {
            token.attrSet("v-pre", "");
          }
          return defaultCodeInline
            ? defaultCodeInline(tokens, idx, options, env, self)
            : self.renderToken(tokens, idx, options);
        };
      },
    },

    head: [
      ["link", { rel: "icon", type: "image/svg+xml", href: `${BASE_PATH}logo.svg` }],
      ["meta", { name: "theme-color", content: "#f59e0b" }],
      ["meta", { property: "og:type", content: "website" }],
      ["meta", { property: "og:site_name", content: "Pilotlight" }],
      [
        "meta",
        {
          property: "og:title",
          content: "Pilotlight — Multi-Device & Headless Automation Console",
        },
      ],
      [
        "meta",
        {
          property: "og:description",
          content:
            "Self-hosted Android, iOS & Headless automation console and script orchestration platform.",
        },
      ],
      ["meta", { property: "og:image", content: `${SITE_URL}screenshots/desktop-dark.png` }],
      ["meta", { name: "twitter:card", content: "summary_large_image" }],
    ],

    themeConfig: {
      logo: "/logo.svg",
      siteTitle: "Pilotlight",
      search: {
        provider: "local",
        options: {
          locales: {
            zh: {
              translations: {
                button: {
                  buttonText: "搜索文档",
                  buttonAriaLabel: "搜索文档",
                },
                modal: {
                  noResultsText: "未找到相关结果",
                  resetButtonTitle: "清除查询条件",
                  footer: {
                    selectText: "选择",
                    navigateText: "切换",
                    closeText: "关闭",
                  },
                },
              },
            },
          },
        },
      },
      socialLinks: [{ icon: "github", link: REPO_URL }],
    },

    locales: {
      root: {
        label: "English",
        lang: "en-US",
        title: "Pilotlight",
        description:
          "Self-hosted Android, iOS & Headless automation console and script orchestration platform.",
        themeConfig: {
          outline: { level: [2, 3] },
          nav: [
            { text: "Guide", link: "/guide/getting-started", activeMatch: "/guide/" },
            { text: "Scripting", link: "/scripting/first-script", activeMatch: "/scripting/" },
            { text: "Architecture", link: "/architecture/overview", activeMatch: "/architecture/" },
          ],
          sidebar: {
            "/": [
              {
                text: "Guide",
                items: [
                  { text: "Getting Started", link: "/guide/getting-started" },
                  { text: "Deployment & Env Vars", link: "/guide/deployment" },
                  { text: "Security & Reverse Proxy", link: "/guide/security" },
                  { text: "AI & MCP Integration", link: "/guide/mcp" },
                  { text: "External Webhooks", link: "/guide/webhooks" },
                  { text: "OpenAPI Integration", link: "/guide/openapi" },
                  { text: "OCR Setup", link: "/guide/ocr-setup" },
                  { text: "FAQ", link: "/guide/faq" },
                ],
              },
              {
                text: "Scripting & SDK",
                items: [
                  { text: "Run Your First Script", link: "/scripting/first-script" },
                  { text: "Develop with AI", link: "/scripting/ai-workflow" },
                  { text: "Development & Distribution", link: "/scripting/development" },
                  { text: "Common Recipes", link: "/scripting/recipes" },
                  { text: "SDK Reference", link: "/scripting/sdk-reference" },
                  { text: "Manifest Specification", link: "/scripting/manifest" },
                ],
              },
              {
                text: "Architecture",
                items: [{ text: "Architecture & Security", link: "/architecture/overview" }],
              },
            ],
          },
          editLink: {
            pattern: `${REPO_URL}/edit/main/docs/:path`,
            text: "Edit this page on GitHub",
          },
          footer: {
            message: "Released under the Apache-2.0 License.",
            copyright: "Copyright © 2026 Joe (aidevjoe)",
          },
        },
      },

      zh: {
        label: "简体中文",
        lang: "zh-CN",
        link: "/zh/",
        title: "Pilotlight",
        description:
          "自托管的多设备（Android + iOS）与无设备（Headless）自动化控制台与脚本编排平台。",
        themeConfig: {
          nav: [
            { text: "指南", link: "/zh/guide/getting-started", activeMatch: "/zh/guide/" },
            { text: "脚本开发", link: "/zh/scripting/first-script", activeMatch: "/zh/scripting/" },
            {
              text: "系统架构",
              link: "/zh/architecture/overview",
              activeMatch: "/zh/architecture/",
            },
          ],
          sidebar: {
            "/zh/": [
              {
                text: "使用指南",
                items: [
                  { text: "快速开始", link: "/zh/guide/getting-started" },
                  { text: "部署与环境变量", link: "/zh/guide/deployment" },
                  { text: "安全与反向代理", link: "/zh/guide/security" },
                  { text: "AI 与 MCP 接入", link: "/zh/guide/mcp" },
                  { text: "Webhook 外部触发", link: "/zh/guide/webhooks" },
                  { text: "OpenAPI 外部接口", link: "/zh/guide/openapi" },
                  { text: "OCR 文字识别配置", link: "/zh/guide/ocr-setup" },
                  { text: "常见问题（FAQ）", link: "/zh/guide/faq" },
                ],
              },
              {
                text: "脚本与 SDK",
                items: [
                  { text: "运行第一个脚本", link: "/zh/scripting/first-script" },
                  { text: "用 AI 开发脚本", link: "/zh/scripting/ai-workflow" },
                  { text: "开发与分发工作流", link: "/zh/scripting/development" },
                  { text: "常见场景实战", link: "/zh/scripting/recipes" },
                  { text: "SDK 接口参考", link: "/zh/scripting/sdk-reference" },
                  { text: "Manifest 规范", link: "/zh/scripting/manifest" },
                ],
              },
              {
                text: "系统架构",
                items: [{ text: "系统架构与安全设计", link: "/zh/architecture/overview" }],
              },
            ],
          },
          outline: {
            level: [2, 3],
            label: "本页目录",
          },
          docFooter: {
            prev: "上一页",
            next: "下一页",
          },
          lastUpdated: {
            text: "最后更新于",
          },
          darkModeSwitchLabel: "主题",
          lightModeSwitchTitle: "切换到浅色模式",
          darkModeSwitchTitle: "切换到深色模式",
          sidebarMenuLabel: "菜单",
          returnToTopLabel: "回到顶部",
          langMenuLabel: "切换语言",
          editLink: {
            pattern: `${REPO_URL}/edit/main/docs/:path`,
            text: "在 GitHub 上编辑此页",
          },
          footer: {
            message: "基于 Apache-2.0 协议开源。",
            copyright: "Copyright © 2026 Joe (aidevjoe)",
          },
        },
      },
    },

    vite: {
      optimizeDeps: {
        // mermaid@11 新增了 fastdom / cytoscape-fcose 等 CJS 依赖，需显式纳入 Vite 预构建，避免 docs:dev 浏览器 ESM 报错
        include: ["mermaid", "fastdom", "cytoscape-fcose"],
      },
    },

    mermaid: {
      // 使用 Mermaid 默认主题自动跟随 VitePress 明暗模式
    },
  }),
);
