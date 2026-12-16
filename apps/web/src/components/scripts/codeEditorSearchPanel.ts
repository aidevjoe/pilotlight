import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  replaceAll,
  replaceNext,
  SearchQuery,
  selectMatches,
  setSearchQuery,
} from "@codemirror/search";
import type { EditorView, Panel, ViewUpdate } from "@codemirror/view";
import { getActiveLocale, translate } from "../../lib/i18n/index.js";

const MAX_COUNT_SCAN = 1000;

interface SearchLabels {
  findPlaceholder: string;
  replacePlaceholder: string;
  toggleReplace: string;
  caseSensitive: string;
  wholeWord: string;
  regexp: string;
  prevMatch: string;
  nextMatch: string;
  selectAll: string;
  replace: string;
  replaceAll: string;
  close: string;
  noResults: string;
  invalidRegex: string;
}

function getLabels(): SearchLabels {
  return {
    findPlaceholder: translate("scripts.codeEditor.find"),
    replacePlaceholder: translate("scripts.codeEditor.replacePlaceholder"),
    toggleReplace: translate("scripts.codeEditor.toggleReplace"),
    caseSensitive: translate("scripts.codeEditor.caseSensitive"),
    wholeWord: translate("scripts.codeEditor.wholeWord"),
    regexp: translate("scripts.codeEditor.regexp"),
    prevMatch: translate("scripts.codeEditor.prevMatch"),
    nextMatch: translate("scripts.codeEditor.nextMatch"),
    selectAll: translate("scripts.codeEditor.selectAll"),
    replace: translate("scripts.codeEditor.replace"),
    replaceAll: translate("scripts.codeEditor.replaceAll"),
    close: translate("scripts.codeEditor.close"),
    noResults: translate("scripts.codeEditor.noResults"),
    invalidRegex: translate("scripts.codeEditor.invalidRegex"),
  };
}

function makeSvg(pathD: string, size = 14): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", pathD);
  svg.appendChild(path);
  return svg;
}

function computeMatchStats(
  view: EditorView,
  query: SearchQuery,
): { total: number; current: number; capped: boolean } {
  if (!query.search || !query.valid) {
    return { total: 0, current: 0, capped: false };
  }
  const sel = view.state.selection.main;
  const cursor = query.getCursor(view.state);
  let total = 0;
  let current = 0;
  let capped = false;
  while (true) {
    const next = cursor.next();
    if (next.done) break;
    total += 1;
    if (next.value.from === sel.from && next.value.to === sel.to) {
      current = total;
    } else if (current === 0 && next.value.from >= sel.from) {
      current = total;
    }
    if (total >= MAX_COUNT_SCAN) {
      capped = true;
      break;
    }
  }
  return { total, current, capped };
}

export function createCodeSearchPanel(view: EditorView): Panel {
  let appliedLocale = getActiveLocale();
  let labels = getLabels();
  let query = getSearchQuery(view.state);
  let replaceOpen = Boolean(query.replace);

  const dom = document.createElement("div");
  dom.className = "pl-cm-search";

  // Row 1: Find bar
  const findRow = document.createElement("div");
  findRow.className = "pl-cm-search-row";

  const toggleReplaceBtn = document.createElement("button");
  toggleReplaceBtn.type = "button";
  toggleReplaceBtn.className = "pl-cm-icon-btn pl-cm-replace-toggle";
  toggleReplaceBtn.appendChild(makeSvg("m9 18 6-6-6-6", 14));

  const searchBox = document.createElement("div");
  searchBox.className = "pl-cm-input-box";

  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.className = "pl-cm-input mono";
  searchInput.setAttribute("main-field", "true");
  searchInput.value = query.search;

  const flagsWrap = document.createElement("div");
  flagsWrap.className = "pl-cm-flags";

  const makeFlagBtn = (text: string) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pl-cm-flag-btn mono";
    btn.textContent = text;
    return btn;
  };

  const caseBtn = makeFlagBtn("Aa");
  const wordBtn = makeFlagBtn("ab");
  const regexBtn = makeFlagBtn(".*");
  flagsWrap.append(caseBtn, wordBtn, regexBtn);
  searchBox.append(searchInput, flagsWrap);

  const countSpan = document.createElement("span");
  countSpan.className = "pl-cm-search-count mono tabular";

  const navGroup = document.createElement("div");
  navGroup.className = "pl-cm-btn-group";

  const prevBtn = document.createElement("button");
  prevBtn.type = "button";
  prevBtn.className = "pl-cm-icon-btn";
  prevBtn.appendChild(makeSvg("m18 15-6-6-6 6", 14));

  const nextBtn = document.createElement("button");
  nextBtn.type = "button";
  nextBtn.className = "pl-cm-icon-btn";
  nextBtn.appendChild(makeSvg("m6 9 6 6 6-6", 14));

  const allBtn = document.createElement("button");
  allBtn.type = "button";
  allBtn.className = "pl-cm-text-btn";

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "pl-cm-icon-btn pl-cm-close-btn";
  closeBtn.appendChild(makeSvg("M18 6 6 18M6 6l12 12", 14));

  navGroup.append(prevBtn, nextBtn, allBtn);
  findRow.append(toggleReplaceBtn, searchBox, countSpan, navGroup, closeBtn);

  // Row 2: Replace bar (collapsible)
  const replaceRow = document.createElement("div");
  replaceRow.className = "pl-cm-search-row pl-cm-replace-row";

  const replaceSpacer = document.createElement("span");
  replaceSpacer.className = "pl-cm-replace-spacer";
  replaceSpacer.setAttribute("aria-hidden", "true");

  const replaceBox = document.createElement("div");
  replaceBox.className = "pl-cm-input-box";

  const replaceInput = document.createElement("input");
  replaceInput.type = "text";
  replaceInput.className = "pl-cm-input mono";
  replaceInput.value = query.replace;
  replaceBox.appendChild(replaceInput);

  const replaceActions = document.createElement("div");
  replaceActions.className = "pl-cm-btn-group";

  const replaceBtn = document.createElement("button");
  replaceBtn.type = "button";
  replaceBtn.className = "pl-cm-text-btn";

  const replaceAllBtn = document.createElement("button");
  replaceAllBtn.type = "button";
  replaceAllBtn.className = "pl-cm-text-btn";

  replaceActions.append(replaceBtn, replaceAllBtn);
  replaceRow.append(replaceSpacer, replaceBox, replaceActions);

  dom.append(findRow, replaceRow);

  const applyLabels = () => {
    labels = getLabels();
    searchInput.placeholder = labels.findPlaceholder;
    searchInput.setAttribute("aria-label", labels.findPlaceholder);
    replaceInput.placeholder = labels.replacePlaceholder;
    replaceInput.setAttribute("aria-label", labels.replacePlaceholder);
    toggleReplaceBtn.title = labels.toggleReplace;
    toggleReplaceBtn.setAttribute("aria-label", labels.toggleReplace);
    caseBtn.title = labels.caseSensitive;
    caseBtn.setAttribute("aria-label", labels.caseSensitive);
    wordBtn.title = labels.wholeWord;
    wordBtn.setAttribute("aria-label", labels.wholeWord);
    regexBtn.title = labels.regexp;
    regexBtn.setAttribute("aria-label", labels.regexp);
    prevBtn.title = labels.prevMatch;
    prevBtn.setAttribute("aria-label", labels.prevMatch);
    nextBtn.title = labels.nextMatch;
    nextBtn.setAttribute("aria-label", labels.nextMatch);
    allBtn.textContent = labels.selectAll;
    allBtn.title = labels.selectAll;
    replaceBtn.textContent = labels.replace;
    replaceAllBtn.textContent = labels.replaceAll;
    closeBtn.title = labels.close;
    closeBtn.setAttribute("aria-label", labels.close);
  };

  const syncUi = (nextQuery: SearchQuery) => {
    query = nextQuery;
    if (searchInput.value !== query.search) searchInput.value = query.search;
    if (replaceInput.value !== query.replace) replaceInput.value = query.replace;

    caseBtn.dataset.active = query.caseSensitive ? "true" : "false";
    caseBtn.setAttribute("aria-pressed", String(query.caseSensitive));
    wordBtn.dataset.active = query.wholeWord ? "true" : "false";
    wordBtn.setAttribute("aria-pressed", String(query.wholeWord));
    regexBtn.dataset.active = query.regexp ? "true" : "false";
    regexBtn.setAttribute("aria-pressed", String(query.regexp));

    toggleReplaceBtn.dataset.open = replaceOpen ? "true" : "false";
    toggleReplaceBtn.setAttribute("aria-expanded", String(replaceOpen));
    replaceRow.hidden = !replaceOpen;

    if (!query.search) {
      countSpan.textContent = "";
      countSpan.dataset.state = "idle";
      searchBox.dataset.invalid = "false";
    } else if (!query.valid) {
      countSpan.textContent = labels.invalidRegex;
      countSpan.dataset.state = "empty";
      searchBox.dataset.invalid = "true";
    } else {
      const { total, current, capped } = computeMatchStats(view, query);
      if (total === 0) {
        countSpan.textContent = labels.noResults;
        countSpan.dataset.state = "empty";
        searchBox.dataset.invalid = "false";
      } else {
        const totalLabel = capped ? `${MAX_COUNT_SCAN}+` : String(total);
        countSpan.textContent = current > 0 ? `${current} / ${totalLabel}` : totalLabel;
        countSpan.dataset.state = "match";
        searchBox.dataset.invalid = "false";
      }
    }

    const hasMatches = Boolean(query.search && query.valid);
    prevBtn.disabled = !hasMatches;
    nextBtn.disabled = !hasMatches;
    allBtn.disabled = !hasMatches;
    replaceBtn.disabled = !hasMatches;
    replaceAllBtn.disabled = !hasMatches;
  };

  const commitQuery = (patch: {
    search?: string;
    replace?: string;
    caseSensitive?: boolean;
    wholeWord?: boolean;
    regexp?: boolean;
  }) => {
    const next = new SearchQuery({
      search: patch.search ?? searchInput.value,
      replace: patch.replace ?? replaceInput.value,
      caseSensitive: patch.caseSensitive ?? query.caseSensitive,
      wholeWord: patch.wholeWord ?? query.wholeWord,
      regexp: patch.regexp ?? query.regexp,
    });
    if (!next.eq(query)) {
      view.dispatch({ effects: setSearchQuery.of(next) });
    }
    syncUi(next);
  };

  searchInput.addEventListener("input", () => commitQuery({ search: searchInput.value }));
  replaceInput.addEventListener("input", () => commitQuery({ replace: replaceInput.value }));

  caseBtn.addEventListener("click", () => commitQuery({ caseSensitive: !query.caseSensitive }));
  wordBtn.addEventListener("click", () => commitQuery({ wholeWord: !query.wholeWord }));
  regexBtn.addEventListener("click", () => commitQuery({ regexp: !query.regexp }));

  toggleReplaceBtn.addEventListener("click", () => {
    replaceOpen = !replaceOpen;
    syncUi(query);
    if (replaceOpen) {
      replaceInput.focus();
      replaceInput.select();
    } else {
      searchInput.focus();
    }
  });

  prevBtn.addEventListener("click", () => {
    findPrevious(view);
    syncUi(getSearchQuery(view.state));
  });
  nextBtn.addEventListener("click", () => {
    findNext(view);
    syncUi(getSearchQuery(view.state));
  });
  allBtn.addEventListener("click", () => {
    selectMatches(view);
    view.focus();
  });
  replaceBtn.addEventListener("click", () => {
    replaceNext(view);
    syncUi(getSearchQuery(view.state));
  });
  replaceAllBtn.addEventListener("click", () => {
    replaceAll(view);
    syncUi(getSearchQuery(view.state));
  });
  closeBtn.addEventListener("click", () => {
    closeSearchPanel(view);
    view.focus();
  });

  dom.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeSearchPanel(view);
      view.focus();
    } else if (e.key === "Enter" && e.target === searchInput) {
      e.preventDefault();
      if (e.shiftKey) findPrevious(view);
      else findNext(view);
      syncUi(getSearchQuery(view.state));
    } else if (e.key === "Enter" && e.target === replaceInput) {
      e.preventDefault();
      replaceNext(view);
      syncUi(getSearchQuery(view.state));
    }
  });

  applyLabels();
  syncUi(query);

  return {
    dom,
    top: true,
    mount() {
      searchInput.focus();
      searchInput.select();
    },
    update(update: ViewUpdate) {
      const currentLocale = getActiveLocale();
      const localeChanged = currentLocale !== appliedLocale;
      if (localeChanged) {
        appliedLocale = currentLocale;
        applyLabels();
      }
      const nextQuery = getSearchQuery(update.state);
      if (
        localeChanged ||
        !nextQuery.eq(query) ||
        update.docChanged ||
        update.selectionSet ||
        update.transactions.some((tr) => tr.effects.some((e) => e.is(setSearchQuery)))
      ) {
        syncUi(nextQuery);
      }
    },
  };
}
