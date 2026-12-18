/**
 * 脚本运行时（主线程网关、Worker 预检、服务端审批附件落盘）共用的资源上限单一事实来源。
 *
 * - Worker 运行在 `--permission` 沙箱内，仅允许读取 worker 入口与 `dist/worker/` 目录，不能依赖
 *   `@pilot/contracts` 等外部运行时导入，因此本模块放在 `worker/` 目录下，由网关、Worker 与服务端
 *   共同引用（服务端通过 `@pilot/script-runner/limits` 子路径导入）；
 * - 主线程网关 / 服务端是最终权威校验，Worker 侧提前拦截超大 payload 以避免经 IPC 传输后再被拒绝。
 */

/** 单次 AI 调用 prompt / system 最大字符数（32K 字符）。 */
export const MAX_AI_PROMPT_CHARS = 32 * 1024;
/** 单次 AI 视觉调用图片最大字节数（5 MB）。 */
export const MAX_AI_IMAGE_BYTES = 5 * 1024 * 1024;
/** 单个运行附件最大字节数（16 MiB）。 */
export const MAX_ARTIFACT_FILE_BYTES = 16 * 1024 * 1024;

/** 单次审批请求允许携带的最大附件数量。 */
export const MAX_APPROVAL_ATTACHMENTS = 4;
/** 单个内联 `data` 审批附件最大原始字节数（16 MiB，防 Worker/IPC OOM）。 */
export const MAX_APPROVAL_ATTACHMENT_BYTES = 16 * 1024 * 1024;
/** 单次审批全部内联 `data` 附件累计最大字节数（32 MiB）。 */
export const MAX_APPROVAL_TOTAL_BYTES = 32 * 1024 * 1024;
/** 通知渠道直传内联图片的最大字节数（2 MiB）；超出或为 file 类型时降级为文案摘要与审批链接。 */
export const MAX_APPROVAL_NOTIFY_INLINE_IMAGE_BYTES = 2 * 1024 * 1024;
/** 审批附件 caption 最大字符数。 */
export const MAX_APPROVAL_CAPTION_CHARS = 200;
/** 审批二维码附件 qrText 最大字符数。 */
export const MAX_APPROVAL_QR_TEXT_CHARS = 2048;
/** 审批外链附件 URL 最大字符数。 */
export const MAX_APPROVAL_URL_CHARS = 2048;
/**
 * 附件 `data` 字符串（base64 / data URL）长度保护上限：
 * 在解码前先拦截超大字符串，避免无谓的内存分配；解码后仍会按字节数严格校验。
 */
export const MAX_APPROVAL_ATTACHMENT_STRING_CHARS =
  Math.ceil((MAX_APPROVAL_ATTACHMENT_BYTES * 4) / 3) + 256;
