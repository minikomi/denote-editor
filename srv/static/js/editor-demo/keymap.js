import {
    keymap,
    defaultKeymap,
    historyKeymap,
    indentMore,
    indentLess,
} from "./deps.js";
import {getLineStructure} from "./fields/structure.js";
import {renumberOrderedLists} from "./listUtils.js";

const tableLineRegex = /^\s*\|.*\|\s*$/;
const orderedIndentUnit = "  ";

function lineIndent(text) {
    const match = text.match(/^\s*/);
    return match ? match[0] : "";
}

function parseTableCells(text) {
    const trimmed = text.trim();
    if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return null;
    const inner = trimmed.slice(1, -1);
    return inner.split("|").map((cell) => cell.trim());
}

function createTableRow(widths, indent) {
    const cells = widths.map((width) => " ".repeat(Math.max(width, 3)));
    return `${indent}| ${cells.join(" | ")} |`;
}

function handleTableEnter(view, line) {
    if (!tableLineRegex.test(line.text)) return false;
    const indent = lineIndent(line.text);
    const cells = parseTableCells(line.text);
    if (!cells) return false;
    if (cells.every((cell) => cell.trim() === "")) {
        view.dispatch({
            changes: {from: line.from, to: line.to, insert: indent},
            selection: {anchor: line.from + indent.length},
            scrollIntoView: true,
        });
        return true;
    }
    const widths = cells.map((cell) => Math.max(cell.length, 3));
    const rowText = createTableRow(widths, indent);
    const newRow = `\n${rowText}`;
    const anchor = line.to + 1 + indent.length + 2;
    view.dispatch({
        changes: {from: line.to, to: line.to, insert: newRow},
        selection: {anchor},
        scrollIntoView: true,
    });
    return true;
}

function handleBlockStartEnter(view, line) {
    const {state} = view;
    const cursor = state.selection.main.head;
    if (cursor !== line.to) return false;
    const indent = lineIndent(line.text);
    const insertText = `\n${indent}`;
    view.dispatch({
        changes: {from: line.to, to: line.to, insert: insertText},
        selection: {anchor: line.to + insertText.length},
        scrollIntoView: true,
    });
    return true;
}

function handleBlockEndEnter(view, line) {
    const {state} = view;
    const cursor = state.selection.main.head;
    if (cursor !== line.to) return false;
    const insertText = "\n";
    view.dispatch({
        changes: {from: line.to, to: line.to, insert: insertText},
        selection: {anchor: line.to + insertText.length},
        scrollIntoView: true,
    });
    return true;
}

export function smartEnterCommand(view) {
    const {state} = view;
    if (!state.selection.main.empty) return false;
    const pos = state.selection.main.head;
    const line = state.doc.lineAt(pos);
    const structure = getLineStructure(state, pos);

    if (structure?.kind === "blockStart") {
        if (handleBlockStartEnter(view, line)) return true;
    }
    if (structure?.kind === "blockEnd") {
        if (handleBlockEndEnter(view, line)) return true;
    }
    if (tableLineRegex.test(line.text)) {
        if (handleTableEnter(view, line)) return true;
    }
    if (!structure || structure.kind !== "list") return false;

    if (!structure.content) {
        const isLastLine = line.number === state.doc.lines;
        const insertText = isLastLine ? "\n" : "";
        view.dispatch({
            changes: {from: line.from, to: line.to, insert: insertText},
            selection: {anchor: line.from + insertText.length},
            scrollIntoView: true,
        });
        return true;
    }

    const checkboxPart = structure.checkbox ? `${structure.checkbox} ` : "";
    const marker = structure.ordered ? `${(structure.number ?? 0) + 1}. ` : structure.marker;
    const insertText = `\n${structure.indent}${marker}${checkboxPart}`;
    view.dispatch({
        changes: {from: pos, to: pos, insert: insertText},
        selection: {anchor: pos + insertText.length},
        scrollIntoView: true,
    });
    if (structure.ordered) {
        renumberOrderedLists(view);
    }
    return true;
}

function adjustOrderedListIndent(view, delta) {
    const {state} = view;
    if (!state.selection.main.empty) return false;
    const pos = state.selection.main.head;
    const structure = getLineStructure(state, pos);
    if (!structure || structure.kind !== "list" || !structure.ordered) return false;
    const line = state.doc.lineAt(pos);
    const indentText = structure.indent ?? "";
    const indentLen = indentText.length;
    const newIndentLen = Math.max(0, indentLen + delta * orderedIndentUnit.length);
    const newIndent = " ".repeat(newIndentLen);
    if (newIndent === indentText) return false;
    const markerLen = structure.marker.length;
    const rest = line.text.slice(indentLen + markerLen);
    const newLineText = `${newIndent}${structure.marker}${rest}`;
    const cursorOffset = Math.max(0, pos - (line.from + indentLen + markerLen));
    const newMarkerEnd = line.from + newIndent.length + markerLen;
    const newCursor = newMarkerEnd + Math.min(cursorOffset, rest.length);
    view.dispatch({
        changes: {from: line.from, to: line.to, insert: newLineText},
        selection: {anchor: newCursor},
        scrollIntoView: true,
    });
    renumberOrderedLists(view);
    return true;
}

export function indentOrderedListItem(view) {
    return adjustOrderedListIndent(view, +1);
}

export function dedentOrderedListItem(view) {
    return adjustOrderedListIndent(view, -1);
}

export function createDemoKeymap(registry) {
    const wrap = (name) => (view) => registry.run(name, {view});
    const adjustHeadingLevel = (view, delta) => {
        const {state} = view;
        if (!state.selection.main.empty) return false;
        const pos = state.selection.main.head;
        const structure = getLineStructure(state, pos);
        if (!structure || structure.kind !== "heading") return false;
        const line = state.doc.lineAt(pos);
        const newLevel = Math.max(1, structure.level + delta);
        if (newLevel === structure.level) return false;
        const prefixMatch = line.text.match(/^(\s*\*+\s*)/);
        const oldPrefixLength = prefixMatch ? prefixMatch[1].length : 0;
        const body = `${structure.keyword ? `${structure.keyword} ` : ""}${structure.content ?? ""}`.trimEnd();
        const newPrefix = `${"*".repeat(newLevel)} `;
        const newLineText = `${newPrefix}${body}`.trimEnd();
        const cursorOffset = pos - line.from - oldPrefixLength;
        const newPrefixLength = newPrefix.length;
        const newCursor = line.from + newPrefixLength + Math.max(0, Math.min(cursorOffset, body.length));
        view.dispatch({
            changes: {from: line.from, to: line.to, insert: newLineText},
            selection: {anchor: newCursor},
            scrollIntoView: true,
        });
        return true;
    };
    const smartIndentCommandInner = (view) => adjustHeadingLevel(view, +1) || adjustOrderedListIndent(view, +1) || indentMore(view);
    const smartDedentCommandInner = (view) => adjustHeadingLevel(view, -1) || adjustOrderedListIndent(view, -1) || indentLess(view);

    const smartIndentCommand = (view) => {
        const result = smartIndentCommandInner(view);
        if (result) {
            renumberOrderedLists(view);
        }
        return result;
    };
    const smartDedentCommand = (view) => {
        const result = smartDedentCommandInner(view);
        if (result) {
            renumberOrderedLists(view);
        }
        return result;
    };

    return [keymap.of([
        {key: "Enter", run: smartEnterCommand},
        {key: "Tab", run: smartIndentCommand},
        {key: "Shift-Tab", run: smartDedentCommand},
        {key: "Mod-]", run: smartIndentCommand},
        {key: "Mod-[", run: smartDedentCommand},
        {key: "Mod-Enter", run: wrap("demo.insertHeadingBelow")},
        {key: "Shift-Enter", run: wrap("demo.insertListItem")},
        {key: "Mod-Shift-t", run: wrap("demo.toggleTodoKeyword")},
        {key: "Mod-Shift-c", run: wrap("demo.cycleTodo")},
        {key: "Alt-ArrowUp", run: wrap("demo.moveBlockUp")},
        {key: "Alt-ArrowDown", run: wrap("demo.moveBlockDown")},
        {key: "Mod-Shift-f", run: wrap("demo.cycleFold")},
        ...defaultKeymap,
        ...historyKeymap,
    ])];
}
