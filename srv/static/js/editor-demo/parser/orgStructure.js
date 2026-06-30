// Regex-based org structure parser (replaced lezer-tree-based approach).
// Output shape stays the same so all downstream consumers (foldState, decorations,
// commands, keymap, mobileGestures) work unchanged.

const headingRe = /^(\s*)(\*+)\s*(TODO|DONE|DOING|WAITING|CANCELLED|NEXT|STARTED\s+)?(.+)$/;
const listRe = /^(\s*)([-+]|\d+\.)\s*(\[[ X\-]\])?\s*(.*)$/;
const blockBeginRe = /^(\s*)#\+BEGIN_([A-Z0-9_]+)\b/i;
const blockEndRe = /^(\s*)#\+END_([A-Z0-9_]+)\b/i;
const blankRe = /^\s*$/;

export function parseOrgStructure(state) {
    const doc = state.doc;
    const byLine = new Map();
    const entries = [];
    const linkEntries = [];
    const headingStack = [];
    const listStack = [];
    const blockStack = [];
    const headingEntries = [];

    const pushEntry = (entry) => {
        entries.push(entry);
        byLine.set(entry.from, entry);
    };

    for (let lineNumber = 1; lineNumber <= doc.lines; lineNumber++) {
        const line = doc.line(lineNumber);
        const text = line.text;
        const base = {
            line: lineNumber,
            from: line.from,
            to: line.to,
            text,
        };

        // Blank lines
        if (blankRe.test(text)) {
            pushEntry({...base, kind: "blank"});
            listStack.length = 0;
            continue;
        }

        // Block begin
        const bb = text.match(blockBeginRe);
        if (bb) {
            const entry = {...base, kind: "blockStart", blockType: bb[2].toUpperCase(), pairedLine: null, children: []};
            pushEntry(entry);
            blockStack.push(entry);
            listStack.length = 0;
            continue;
        }

        // Block end
        const be = text.match(blockEndRe);
        if (be) {
            const entry = {...base, kind: "blockEnd", blockType: be[2].toUpperCase(), pairedLine: null};
            const bt = be[2].toUpperCase();
            for (let i = blockStack.length - 1; i >= 0; i--) {
                if (blockStack[i].blockType === bt) {
                    blockStack[i].pairedLine = lineNumber;
                    entry.pairedLine = blockStack[i].line;
                    blockStack.splice(i, 1);
                    break;
                }
            }
            pushEntry(entry);
            listStack.length = 0;
            continue;
        }

        // List items
        const li = text.match(listRe);
        if (li) {
            const indent = li[1];
            const indentLen = indent.replace(/\t/g, "    ").length;
            const bullet = li[2];
            const checkbox = (li[3] || "").trim();
            const content = (li[4] || "").trim();
            const ordered = /\d+\./.test(bullet);

            // Pop list stack to matching indent
            while (listStack.length && listStack[listStack.length - 1].indentLen >= indentLen) {
                listStack.pop();
            }
            const parentList = listStack.length > 0 ? listStack[listStack.length - 1].entry : null;

            const entry = {
                ...base,
                kind: "list",
                indent,
                indentLen,
                marker: `${bullet} `,
                checkbox,
                content,
                ordered,
                number: ordered ? parseInt(bullet, 10) : null,
                parentLine: parentList?.line ?? null,
                children: [],
            };
            if (parentList) {
                parentList.children.push(lineNumber);
            }
            listStack.push({indentLen, entry});
            pushEntry(entry);
            continue;
        }

        // Headings
        const hd = text.match(headingRe);
        if (hd) {
            const indent = hd[1];
            const stars = hd[2];
            const level = stars.length;
            const keyword = (hd[3] || "").trim();
            const content = hd[4].trim();

            const entry = {
                ...base,
                kind: "heading",
                level,
                indent,
                stars,
                keyword,
                content,
                children: [],
                parentLine: null,
                subtree: null,
            };

            // Pop headings of same or higher level
            while (headingStack.length && headingStack[headingStack.length - 1].level >= level) {
                headingStack.pop();
            }
            // Parent is the previous heading at a higher level
            if (headingStack.length > 0) {
                const parent = headingStack[headingStack.length - 1];
                parent.children.push(lineNumber);
                entry.parentLine = parent.line;
            }
            headingStack.push(entry);
            headingEntries.push(entry);
            pushEntry(entry);
            listStack.length = 0;
            continue;
        }

        // Plain text
        pushEntry({...base, kind: "text", content: text.trim()});
        listStack.length = 0;
    }

    // Compute subtrees for headings (end at next same-or-higher level heading)
    for (let i = 0; i < headingEntries.length; i++) {
        const entry = headingEntries[i];
        let end = doc.length;
        for (let j = i + 1; j < headingEntries.length; j++) {
            if (headingEntries[j].level <= entry.level) {
                end = headingEntries[j].from - 1;
                break;
            }
        }
        entry.subtree = {
            from: entry.from,
            to: end,
            lineCount: countLinesInRange(doc, entry.from, end),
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
