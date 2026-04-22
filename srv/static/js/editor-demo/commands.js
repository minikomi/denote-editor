import {getLineStructure, getLinkAtPos} from "./fields/structure.js";
import {renumberOrderedLists} from "./listUtils.js";
import {cycleFoldMode} from "./fields/foldState.js";

export function createCommandRegistry() {
    const commands = new Map();

    function register(name, handler) {
        commands.set(name, handler);
    }

    function run(name, context) {
        const handler = commands.get(name);
        if (!handler) {
            console.warn(`Command "${name}" missing`);
            return false;
        }
        return handler(context) === true;
    }

    function list() {
        return Array.from(commands.keys());
    }

    return {register, run, list};
}

export function registerDemoCommands(registry, options = {}) {
    const {openLinkModal} = options;
    const indentLength = (text) => text.replace(/\t/g, "    ").match(/^\s*/)[0].length;

    const getHeadingRange = (state, structure) => {
        const startLine = state.doc.line(structure.line);
        const subtreeTo = typeof structure.subtree?.to === "number" ? structure.subtree.to : startLine.to;
        const endLine = state.doc.lineAt(Math.min(subtreeTo, state.doc.length));
        return {from: startLine.from, to: endLine.to};
    };

    const getListRange = (state, structure) => {
        const startLine = state.doc.line(structure.line);
        let endLine = startLine;
        const baseIndent = structure.indentLen ?? 0;
        for (let lineNumber = startLine.number + 1; lineNumber <= state.doc.lines; lineNumber++) {
            const line = state.doc.line(lineNumber);
            const info = getLineStructure(state, line.from);
            if (info?.kind === "heading") break;
            if (info?.kind === "list") {
                if (info.indentLen <= baseIndent) break;
                endLine = line;
                continue;
            }
            if (!line.text.trim()) {
                endLine = line;
                continue;
            }
            const lineIndentLen = indentLength(line.text);
            if (lineIndentLen > baseIndent) {
                endLine = line;
                continue;
            }
            break;
        }
        return {from: startLine.from, to: endLine.to};
    };

    const findBlockTarget = (state, pos) => {
        const doc = state.doc;
        const line = state.doc.lineAt(pos);
        let structure = getLineStructure(state, line.from);
        if (structure?.kind === "heading" || structure?.kind === "list") {
            return {line, structure};
        }
        if (structure?.parentLine) {
            const parentLine = state.doc.line(structure.parentLine);
            const parentInfo = getLineStructure(state, parentLine.from);
            if (parentInfo?.kind === "heading" || parentInfo?.kind === "list") {
                return {line: parentLine, structure: parentInfo};
            }
        }
        for (let ln = line.number; ln >= 1; ln--) {
            const prevLine = doc.line(ln);
            const info = getLineStructure(state, prevLine.from);
            if (info?.kind === "heading") {
                const subtreeTo = info.subtree?.to ?? prevLine.to;
                if (pos >= prevLine.from && pos <= subtreeTo) {
                    return {line: prevLine, structure: info};
                }
            }
        }
        return null;
    };

    const moveBlock = (view, direction) => {
        const {state} = view;
        const source = findBlockTarget(state, state.selection.main.head);
        if (!source) return false;
        const {structure} = source;
        let range = null;
        if (structure.kind === "heading") {
            range = {
                ...getHeadingRange(state, structure),
                type: "heading",
                level: structure.level,
            };
        } else if (structure.kind === "list") {
            range = {
                ...getListRange(state, structure),
                type: "list",
                indent: structure.indentLen ?? 0,
            };
        } else {
            return false;
        }

        const doc = state.doc;
        const sourceParentLine = structure.parentLine ?? null;
        const lineNumberStart = doc.lineAt(range.from).number;
        const lineNumberEnd = doc.lineAt(Math.max(range.to - 1, range.from)).number;

        let targetRange = null;
        if (range.type === "heading") {
            if (direction === "up") {
                for (let ln = lineNumberStart - 1; ln >= 1; ln--) {
                    const info = getLineStructure(state, doc.line(ln).from);
                    if (
                        info?.kind === "heading" &&
                        info.level === range.level &&
                        (info.parentLine ?? null) === sourceParentLine
                    ) {
                        targetRange = {range: getHeadingRange(state, info), before: true};
                        break;
                    }
                }
            } else {
                const startLine = lineNumberEnd + 1;
                if (startLine > doc.lines) return false;
                for (let ln = startLine; ln <= doc.lines; ln++) {
                    const info = getLineStructure(state, doc.line(ln).from);
                    if (
                        info?.kind === "heading" &&
                        info.level === range.level &&
                        (info.parentLine ?? null) === sourceParentLine
                    ) {
                        targetRange = {range: getHeadingRange(state, info), before: false};
                        break;
                    }
                }
            }
        } else if (range.type === "list") {
            const baseIndent = range.indent;
            if (direction === "up") {
                for (let ln = lineNumberStart - 1; ln >= 1; ln--) {
                    const info = getLineStructure(state, doc.line(ln).from);
                    if (info?.kind === "list" && info.indentLen === baseIndent) {
                        targetRange = {range: getListRange(state, info), before: true};
                        break;
                    }
                }
            } else {
                const startLine = lineNumberEnd + 1;
                if (startLine > doc.lines) return false;
                for (let ln = startLine; ln <= doc.lines; ln++) {
                    const info = getLineStructure(state, doc.line(ln).from);
                    if (info?.kind === "list" && info.indentLen === baseIndent) {
                        targetRange = {range: getListRange(state, info), before: false};
                        break;
                    }
                }
            }
        }
        if (!targetRange) return false;

        const blockText = state.sliceDoc(range.from, range.to);
        let from = range.from;
        let to = range.to;
        let insert = blockText;
        let anchor = range.from;
        if (targetRange.before) {
            const targetText = state.sliceDoc(targetRange.range.from, targetRange.range.to);
            const between = state.sliceDoc(targetRange.range.to, range.from);
            from = targetRange.range.from;
            to = range.to;
            insert = `${blockText}${between}${targetText}`;
            anchor = from;
        } else {
            const targetText = state.sliceDoc(targetRange.range.from, targetRange.range.to);
            const between = state.sliceDoc(range.to, targetRange.range.from);
            from = range.from;
            to = targetRange.range.to;
            insert = `${targetText}${between}${blockText}`;
            anchor = from + targetText.length + between.length;
        }
        view.dispatch({
            changes: {from, to, insert},
            selection: {anchor},
            scrollIntoView: true,
        });
        return true;
    };

    const getSelectionLines = (state) => {
        const {from, to} = state.selection.main;
        const startLine = state.doc.lineAt(from).number;
        const endLine = state.doc.lineAt(Math.max(to - 1, from)).number;
        const lines = [];
        for (let lineNumber = startLine; lineNumber <= endLine; lineNumber++) {
            const line = state.doc.line(lineNumber);
            lines.push({line, structure: getLineStructure(state, line.from)});
        }
        return lines;
    };

    const extractLineBody = (line, structure) => {
        if (structure?.kind === "heading") {
            const parts = [];
            if (structure.keyword) parts.push(structure.keyword);
            if (structure.content) parts.push(structure.content);
            return parts.join(" ").trim();
        }
        if (structure?.kind === "list") {
            return structure.content ?? "";
        }
        return line.text.trim();
    };

    const lineIndent = (line, structure) => {
        if (structure?.kind === "heading" || structure?.kind === "list") {
            return structure.indent ?? "";
        }
        const match = line.text.match(/^\s*/);
        return match ? match[0] : "";
    };

    const cycleTodoLine = ({line, structure}) => {
        if (line.text.trim() === "" || /^#\+/.test(line.text)) {
            return null;
        }

        if (structure?.kind === "heading") {
            let next = "";
            if (structure.keyword === "TODO") {
                next = "DONE";
            } else if (structure.keyword === "DONE") {
                next = "";
            } else {
                next = "TODO";
            }
            const indent = structure.indent ?? "";
            const contentText = structure.content ?? "";
            const segments = [structure.stars];
            if (next) segments.push(next);
            if (contentText) segments.push(contentText);
            let body = segments.join(" ");
            if (!contentText) {
                body += " ";
            }
            const insert = `${indent}${body}`;
            return insert === line.text ? null : insert;
        }

        if (structure?.kind === "list") {
            const cycle = ["", "[ ]", "[X]"];
            const currentIdx = cycle.indexOf(structure.checkbox ?? "");
            const nextIdx = (currentIdx + 1) % cycle.length;
            const nextCheckbox = cycle[nextIdx];
            const textPart = structure.content.length > 0 ? `${structure.content}` : "";
            let insert = `${structure.indent}${structure.marker}${nextCheckbox ? `${nextCheckbox}${textPart ? " " : ""}` : ""}${textPart}`.trimEnd();
            if (!nextCheckbox && textPart.length === 0) {
                insert = `${structure.indent}${structure.marker}`;
            }
            return insert === line.text ? null : insert;
        }

        const indent = (line.text.match(/^\s*/) ?? [""])[0];
        const insert = `${indent}- [ ] ${line.text.trimStart()}`;
        return insert === line.text ? null : insert;
    };

    registry.register("demo.toggleHeadingLevel", ({view}) => {
        const {state} = view;
        const lines = getSelectionLines(state);
        if (lines.length === 0) return false;
        const allHeadings = lines.every(({structure}) => structure?.kind === "heading");
        const changes = lines.map(({line, structure}) => {
            const indent = lineIndent(line, structure);
            const body = extractLineBody(line, structure);
            if (allHeadings && structure?.kind === "heading") {
                const insert = body ? `${indent}${body}` : indent;
                return {from: line.from, to: line.to, insert};
            }
            const content = body || "";
            let insert = `${indent}* ${content}`.trimEnd();
            if (insert.endsWith("*")) insert += " ";
            if (!content) insert = `${indent}* `;
            return {from: line.from, to: line.to, insert};
        });
        view.dispatch({
            changes,
            selection: {anchor: state.selection.main.from},
    });
    return true;
});

    registry.register("demo.moveBlockUp", ({view}) => moveBlock(view, "up"));
    registry.register("demo.moveBlockDown", ({view}) => moveBlock(view, "down"));

    registry.register("demo.toggleList", ({view}) => {
        const {state} = view;
        const lines = getSelectionLines(state);
        if (lines.length === 0) return false;
        const allLists = lines.every(({structure}) => structure?.kind === "list");
        const changes = lines.map(({line, structure}) => {
            const indent = lineIndent(line, structure);
            const body = extractLineBody(line, structure);
            if (allLists && structure?.kind === "list") {
                const insert = body ? `${indent}${body}` : indent;
                return {from: line.from, to: line.to, insert};
            }
            const content = body || "";
            let insert = `${indent}- ${content}`.trimEnd();
            if (insert.endsWith("-")) insert += " ";
            if (!content) insert = `${indent}- `;
            return {from: line.from, to: line.to, insert};
        });
        view.dispatch({
            changes,
            selection: {anchor: state.selection.main.from},
        });
        return true;
    });

    registry.register("demo.cycleTodo", ({view}) => registry.run("demo.toggleTodoKeyword", {view}));
    registry.register("demo.openLinkModal", ({view}) => {
        if (typeof openLinkModal === "function") {
            const handled = openLinkModal({view});
            if (handled) return true;
        }
        const hasWindow = typeof window !== "undefined";
        const {state} = view;
        const cursor = state.selection.main.head;
        const existingLink = getLinkAtPos(state, cursor);
        let url = existingLink?.url ?? "";
        let description = existingLink?.description ?? "";
        if (hasWindow) {
            const promptUrl = window.prompt("Link URL", url || "https://");
            if (promptUrl === null) return false;
            url = promptUrl.trim();
            if (!url) return false;
            const promptDesc = window.prompt("Link description", description || "") ?? "";
            description = promptDesc.trim();
        } else if (!url) {
            url = "https://";
        }
        const snippet = description ? `[[${url}][${description}]]` : `[[${url}]]`;
        const from = existingLink ? existingLink.from : cursor;
        const to = existingLink ? existingLink.to : cursor;
        view.dispatch({
            changes: {from, to, insert: snippet},
            selection: {anchor: from + snippet.length},
            scrollIntoView: true,
        });
        return true;
    });
    registry.register("demo.cycleFold", ({view}) => cycleFoldMode(view));

    registry.register("demo.insertHeadingBelow", ({view}) => {
        const {state} = view;
        const {to} = state.selection.main;
        const line = state.doc.lineAt(to);
        const structure = getLineStructure(state, to);
        const level = structure?.kind === "heading" ? structure.level : 1;
        const stars = "*".repeat(level);
        const needsNewline = line.text.trim().length > 0;
        const insertText = `${needsNewline ? "\n" : ""}${stars} `;
        const start = line.to;
        view.dispatch({
            changes: {from: start, to: start, insert: insertText},
            selection: {anchor: start + insertText.length},
        });
        return true;
    });

    registry.register("demo.insertListItem", ({view}) => {
        const {state} = view;
        const pos = state.selection.main.head;
        const currentLine = state.doc.lineAt(pos);
        if (state.selection.main.empty && pos >= currentLine.from && pos <= currentLine.from + 2) {
            // At the start of a list line, just ensure it has the marker.
            const structure = getLineStructure(state, currentLine.from);
            if (structure?.kind === "list") {
                const insertText = `${structure.indent}${structure.marker}${structure.content ?? ""}`;
                view.dispatch({
                    changes: {from: currentLine.from, to: currentLine.to, insert: insertText},
                    selection: {anchor: currentLine.from + insertText.length},
                });
                return true;
            }
        }
        const structure = getLineStructure(state, pos);
        const indent = structure?.kind === "list" ? structure.indent : (currentLine.text.match(/^\s*/) ?? [""])[0];
        let marker = "- ";
        if (structure?.kind === "list") {
            if (structure.ordered) {
                const nextNumber = (structure.number ?? 0) + 1;
                marker = `${nextNumber}. `;
            } else {
                marker = structure.marker;
            }
        }
        const insertPos = currentLine.to;
        const insertText = `\n${indent}${marker}`;
        view.dispatch({
            changes: {from: insertPos, to: insertPos, insert: insertText},
            selection: {anchor: insertPos + insertText.length},
            scrollIntoView: true,
        });
        if (structure?.ordered) {
            renumberOrderedLists(view);
        }
        return true;
    });

    registry.register("demo.toggleTodoKeyword", ({view}) => {
        const {state} = view;
        const lines = getSelectionLines(state);
        const changes = [];
        lines.forEach((lineInfo) => {
            const insert = cycleTodoLine(lineInfo);
            if (insert === null) return;
            changes.push({
                from: lineInfo.line.from,
                to: lineInfo.line.to,
                insert,
            });
        });
        if (changes.length === 0) {
            return false;
        }
        view.dispatch({
            changes,
        });
        return true;
    });
}
