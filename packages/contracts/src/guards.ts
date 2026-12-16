/**
 * 判断值是否为普通键值对象（非 null、非数组、typeof === "object"）。
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
