import type { U2Selector } from "./types.js";

/**
 * 与 openatx/uiautomator2 `Selector.__fields` 完全对齐的位掩码定义。
 */
export const U2_SELECTOR_FIELDS: Readonly<Record<keyof U2Selector, readonly [number, unknown]>> = {
  text: [1, null],
  textContains: [2, null],
  textMatches: [4, null],
  textStartsWith: [8, null],
  className: [16, null],
  classNameMatches: [32, null],
  description: [64, null],
  descriptionContains: [128, null],
  descriptionMatches: [256, null],
  descriptionStartsWith: [512, null],
  checkable: [1024, false],
  checked: [2048, false],
  clickable: [4096, false],
  longClickable: [8192, false],
  scrollable: [16384, false],
  enabled: [32768, false],
  focusable: [65536, false],
  focused: [131072, false],
  selected: [262144, false],
  packageName: [524288, null],
  packageNameMatches: [1048576, null],
  resourceId: [2097152, null],
  resourceIdMatches: [4194304, null],
  index: [8388608, 0],
  instance: [16777216, 0],
};

export interface U2SelectorPayload extends Record<string, unknown> {
  mask: number;
  childOrSibling: unknown[];
  childOrSiblingSelector: unknown[];
}

export function buildSelectorPayload(selector: U2Selector): U2SelectorPayload {
  let mask = 0;
  const payload: U2SelectorPayload = {
    mask: 0,
    childOrSibling: [],
    childOrSiblingSelector: [],
  };

  for (const [key, value] of Object.entries(selector)) {
    if (value === undefined) {
      continue;
    }
    const fieldDef = U2_SELECTOR_FIELDS[key as keyof U2Selector];
    if (!fieldDef) {
      continue;
    }
    mask |= fieldDef[0];
    payload[key] = value;
  }

  payload.mask = mask;
  return payload;
}
