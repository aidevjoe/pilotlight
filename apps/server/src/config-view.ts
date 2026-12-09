import type { AppConfig, AppConfigView } from "@pilot/contracts";

/**
 * 对外配置视图：OCR 凭据只写不回显，仅暴露「是否已配置」。
 * 写入时字段缺省表示保持不变，空串表示清除。
 */
export function toConfigView(config: AppConfig): AppConfigView {
  const { apiKey, appCode, secretKey, ...rest } = config.ocr.api;
  return {
    ...config,
    ocr: {
      ...config.ocr,
      api: {
        ...rest,
        hasApiKey: Boolean(apiKey),
        hasAppCode: Boolean(appCode),
        hasSecretKey: Boolean(secretKey),
      },
    },
  };
}
