function linkChild(parentEntry, childEntry) {
    if (!parentEntry) return;
    if (!parentEntry.children) parentEntry.children = [];
    parentEntry.children.push(childEntry.line);
    childEntry.parentLine = parentEntry.line;
}

export function parseOrgStructure(doc) {
    const byLine = new Map();
    const entries = [];
    const headingStack = [];
    const listStack = [];
    const blockStack = [];
    const headingEntries = [];
    for (let lineNumber = 1; lineNumber <= doc.lines; lineNumber++) {
        const line = doc.line(lineNumber);
        const text = line.text;
        const baseInfo = {
            line: lineNumber,
            from: line.from,
            to: line.to,
            text,
        };

        if (!text.trim()) {
            const entry = {...baseInfo, kind: "blank"};
            byLine.set(line.from, entry);
            entries.push(entry);
            const parent = listStack[listStack.length - 1]?.entry ?? headingStack[headingStack.length - 1];
            linkChild(parent, entry);
            listStack.length = 0;
            continue;
        }

        const blockBegin = text.match(/^#\+BEGIN_([A-Z0-9_]+)/i);
        if (blockBegin) {
            const entry = {...baseInfo, kind: "blockStart", blockType: blockBegin[1].toUpperCase(), pairedLine: null, children: []};
            byLine.set(line.from, entry);
            entries.push(entry);
            blockStack.push(entry);
            const parent = listStack[listStack.length - 1]?.entry ?? headingStack[headingStack.length - 1];
            linkChild(parent, entry);
            listStack.length = 0;
            continue;
        }
        const blockEnd = text.match(/^#\+END_([A-Z0-9_]+)/i);
        if (blockEnd) {
            const blockType = blockEnd[1].toUpperCase();
            const entry = {...baseInfo, kind: "blockEnd", blockType, pairedLine: null};
            for (let i = blockStack.length - 1; i >= 0; i--) {
                if (blockStack[i].blockType === blockType) {
                    blockStack[i].pairedLine = lineNumber;
                    entry.pairedLine = blockStack[i].line;
                    blockStack.splice(i, 1);
                    break;
                }
            }
            byLine.set(line.from, entry);
            entries.push(entry);
            const parent = listStack[listStack.length - 1]?.entry ?? headingStack[headingStack.length - 1];
            linkChild(parent, entry);
            listStack.length = 0;
            continue;
        }

        const headingMatch = text.match(/^(\*+)\s*(.*)$/);
        if (headingMatch) {
            const stars = headingMatch[1];
            const rest = headingMatch[2] ?? "";
            const keywordMatch = rest.match(/^(TODO|DONE)\b\s*(.*)$/);
            const keyword = keywordMatch ? keywordMatch[1] : "";
            const content = keywordMatch ? keywordMatch[2] : rest;
            const entry = {
                ...baseInfo,
                kind: "heading",
                level: stars.length,
                stars,
                keyword,
                content: content.trim(),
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
            byLine.set(line.from, entry);
            entries.push(entry);
            listStack.length = 0;
            continue;
        }

        const listMatch = text.match(/^(\s*)([-+])\s*(\[[ X-]\])?\s*(.*)$/);
        if (listMatch) {
            const [, indent, bullet, checkbox = "", content = ""] = listMatch;
            const indentLen = indent.replace(/\t/g, "    ").length;
            while (listStack.length && listStack[listStack.length - 1].indentLen >= indentLen) {
                listStack.pop();
            }
            const parentList = listStack[listStack.length - 1]?.entry ?? null;
            const entry = {
                ...baseInfo,
                kind: "list",
                indent,
                indentLen,
                marker: `${bullet} `,
                checkbox,
                content: content.trim(),
                parentLine: parentList?.line ?? null,
                children: [],
            };
            if (parentList) {
                parentList.children.push(entry.line);
            } else if (headingStack.length) {
                linkChild(headingStack[headingStack.length - 1], entry);
            }
            listStack.push({indentLen, entry});
            byLine.set(line.from, entry);
            entries.push(entry);
            continue;
        }

        const entry = {...baseInfo, kind: "text", content: text.trim()};
        byLine.set(line.from, entry);
        entries.push(entry);
        const parent = listStack[listStack.length - 1]?.entry ?? headingStack[headingStack.length - 1];
        linkChild(parent, entry);
        listStack.length = 0;
    }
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
    return {byLine, entries};
}

export function getStructureInfo(structure, lineFrom) {
    return structure?.byLine.get(lineFrom) ?? null;
}

function countLinesInRange(doc, from, to) {
    const startLine = doc.lineAt(from).number;
    const endLine = doc.lineAt(Math.min(to, doc.length)).number;
    return endLine - startLine + 1;
}
