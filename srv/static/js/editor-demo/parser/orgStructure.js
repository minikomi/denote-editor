import {syntaxTree} from "../deps.js";

const linkRegex = /\[\[([^\]\n]+)\](?:\[([^\]\n]*?)\])?\]/g;

function linkChild(parentEntry, childEntry) {
    if (!parentEntry) return;
    if (!parentEntry.children) parentEntry.children = [];
    parentEntry.children.push(childEntry.line);
    childEntry.parentLine = parentEntry.line;
}

function parseHeading(text) {
    const match = text.match(/^(\s*)(\*+)\s*(.*)$/);
    if (!match) return null;
    const [, indent = "", stars, rest = ""] = match;
    const keywordMatch = rest.match(/^(TODO|DONE)\b\s*(.*)$/);
    const keyword = keywordMatch ? keywordMatch[1] : "";
    const content = keywordMatch ? keywordMatch[2] : rest;
    return {
        indent,
        stars,
        keyword,
        content: content.trim(),
        level: stars.length,
    };
}

function parseListItem(text) {
    const listMatch = text.match(/^(\s*)([-+]|\d+\.)\s*(\[[ X-]\])?\s*(.*)$/);
    if (!listMatch) return null;
    const [, indent, bullet, checkbox = "", content = ""] = listMatch;
    const indentLen = indent.replace(/\t/g, "    ").length;
    const ordered = /\d+\./.test(bullet);
    const number = ordered ? parseInt(bullet, 10) : null;
    const marker = ordered ? `${number}. ` : `${bullet} `;
    return {
        indent,
        indentLen,
        marker,
        checkbox,
        content: content.trim(),
        ordered,
        number,
    };
}

function parseBlockStart(text) {
    const match = text.match(/^(\s*)#\+BEGIN_([A-Z0-9_]+)\s*(.*)$/i);
    if (!match) return null;
    return {
        blockType: match[2].toUpperCase(),
    };
}

function parseBlockEnd(text) {
    const match = text.match(/^(\s*)#\+END_([A-Z0-9_]+)\s*$/i);
    if (!match) return null;
    return {
        blockType: match[2].toUpperCase(),
    };
}

export function parseOrgStructure(state) {
    const doc = state.doc;
    const tree = syntaxTree(state);
    const byLine = new Map();
    const entries = [];
    const linkEntries = [];
    const headingStack = [];
    const listStack = [];
    const blockStack = [];
    const headingEntries = [];

    const cursor = tree.cursor();
    if (!cursor.firstChild()) {
        return {byLine, entries, links: linkEntries};
    }

    const recordLinks = (entry) => {
        if (!entry?.text) return;
        linkRegex.lastIndex = 0;
        let match;
        while ((match = linkRegex.exec(entry.text))) {
            const start = entry.from + match.index;
            linkEntries.push({
                kind: "link",
                line: entry.line,
                from: start,
                to: start + match[0].length,
                url: match[1] ?? "",
                description: match[2] ?? "",
            });
        }
    };

    const pushEntry = (entry) => {
        entries.push(entry);
        byLine.set(entry.from, entry);
        recordLinks(entry);
    };
    do {
        const type = cursor.type.name;
        const line = doc.lineAt(cursor.from);
        const text = line.text;
        const baseInfo = {
            line: line.number,
            from: line.from,
            to: line.to,
            text,
        };

        if (type === "BlankLine" || !text.trim()) {
            const entry = {...baseInfo, kind: "blank"};
            pushEntry(entry);
            const parent = listStack[listStack.length - 1]?.entry ?? headingStack[headingStack.length - 1];
            linkChild(parent, entry);
            listStack.length = 0;
            continue;
        }

        const parsedList = parseListItem(text);
        if (parsedList) {
            while (listStack.length && listStack[listStack.length - 1].indentLen >= parsedList.indentLen) {
                listStack.pop();
            }
            const parentList = listStack[listStack.length - 1]?.entry ?? null;
            const entry = {
                ...baseInfo,
                kind: "list",
                indent: parsedList.indent,
                indentLen: parsedList.indentLen,
                marker: parsedList.marker,
                checkbox: parsedList.checkbox,
                content: parsedList.content,
                ordered: parsedList.ordered ?? false,
                number: parsedList.number ?? null,
                parentLine: parentList?.line ?? null,
                children: [],
            };
            if (parentList) {
                parentList.children.push(entry.line);
            } else if (headingStack.length) {
                linkChild(headingStack[headingStack.length - 1], entry);
            }
            listStack.push({indentLen: parsedList.indentLen, entry});
            pushEntry(entry);
            continue;
        }

        if (type === "BlockBeginLine") {
            const parsed = parseBlockStart(text);
            const entry = {...baseInfo, kind: "blockStart", blockType: parsed?.blockType ?? null, pairedLine: null, children: []};
            pushEntry(entry);
            blockStack.push(entry);
            const parent = listStack[listStack.length - 1]?.entry ?? headingStack[headingStack.length - 1];
            linkChild(parent, entry);
            listStack.length = 0;
            continue;
        }

        if (type === "BlockEndLine") {
            const parsed = parseBlockEnd(text);
            const entry = {...baseInfo, kind: "blockEnd", blockType: parsed?.blockType ?? null, pairedLine: null};
            if (parsed?.blockType) {
                for (let i = blockStack.length - 1; i >= 0; i--) {
                    if (blockStack[i].blockType === parsed.blockType) {
                        blockStack[i].pairedLine = line.number;
                        entry.pairedLine = blockStack[i].line;
                        blockStack.splice(i, 1);
                        break;
                    }
                }
            }
            pushEntry(entry);
            const parent = listStack[listStack.length - 1]?.entry ?? headingStack[headingStack.length - 1];
            linkChild(parent, entry);
            listStack.length = 0;
            continue;
        }

        if (type === "HeadingLine") {
            const parsed = parseHeading(text);
            if (!parsed) continue;
            const entry = {
                ...baseInfo,
                kind: "heading",
                level: parsed.level,
                indent: parsed.indent,
                stars: parsed.stars,
                keyword: parsed.keyword,
                content: parsed.content,
                children: [],
                parentLine: null,
                subtree: null,
            };
            while (headingStack.length && headingStack[headingStack.length - 1].level >= entry.level) {
                headingStack.pop();
            }
            linkChild(headingStack[headingStack.length - 1], entry);
            headingStack.push(entry);
            headingEntries.push(entry);
            pushEntry(entry);
            listStack.length = 0;
            continue;
        }

        const entry = {...baseInfo, kind: "text", content: text.trim()};
        pushEntry(entry);
        const parent = listStack[listStack.length - 1]?.entry ?? headingStack[headingStack.length - 1];
        linkChild(parent, entry);
        listStack.length = 0;
    } while (cursor.nextSibling());

    for (let i = 0; i < headingEntries.length; i++) {
        const current = headingEntries[i];
        let end = doc.length;
        for (let j = i + 1; j < headingEntries.length; j++) {
            if (headingEntries[j].level <= current.level) {
                end = headingEntries[j].from - 1;
                break;
            }
        }
        current.subtree = {
            from: current.from,
            to: end,
            lineCount: countLinesInRange(doc, current.from, end),
        };
    }
    return {byLine, entries, links: linkEntries};
}

export function getStructureInfo(structure, lineFrom) {
    return structure?.byLine.get(lineFrom) ?? null;
}

function countLinesInRange(doc, from, to) {
    const startLine = doc.lineAt(from).number;
    const endLine = doc.lineAt(Math.min(to, doc.length)).number;
    return endLine - startLine + 1;
}
