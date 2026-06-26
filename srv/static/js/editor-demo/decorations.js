import {StateField, EditorView, Decoration} from "./deps.js";
import {getStructureSnapshot} from "./fields/structure.js";

const blockClassMap = new Map([
    ["SRC", "org-block-src"],
    ["EXAMPLE", "org-block-example"],
    ["QUOTE", "org-block-quote"],
    ["ASIDE", "org-block-aside"],
    ["EXPORT", "org-block-export"],
    ["USER", "org-block-user"],
    ["ASSISTANT", "org-block-assistant"],
    ["TOOL", "org-block-tool"],
]);

const linkRegex = /\[\[([^\]\n]+)\](?:\[([^\]\n]*?)\])?\]/g;
const bracketMark = Decoration.mark({attributes: {class: "org-link-bracket"}});
const urlMark = Decoration.mark({attributes: {class: "org-link-url"}});
const descMark = Decoration.mark({attributes: {class: "org-link-desc"}});
const metaKeywordMark = Decoration.mark({attributes: {class: "org-meta-keyword"}});
const metaValueMark = Decoration.mark({attributes: {class: "org-meta-value"}});
const captionKeywordMark = Decoration.mark({attributes: {class: "org-meta-caption-keyword"}});
const captionValueMark = Decoration.mark({attributes: {class: "org-meta-caption-value"}});
const propertyKeywordMark = Decoration.mark({attributes: {class: "org-meta-property-key"}});
const propertyValueMark = Decoration.mark({attributes: {class: "org-meta-property-value"}});
const drawerKeywordMark = Decoration.mark({attributes: {class: "org-meta-drawer-keyword"}});
const activeTimestampMark = Decoration.mark({attributes: {class: "org-active-timestamp"}});

function classForBlockType(blockType) {
    if (!blockType) return null;
    const key = blockType.toUpperCase();
    return blockClassMap.get(key) ?? null;
}

function buildBlockRanges(state) {
    const snapshot = getStructureSnapshot(state);
    if (!snapshot) return [];
    const widgets = [];
    const doc = state.doc;
    for (const entry of snapshot.entries) {
        if (entry.kind !== "blockStart") continue;
        if (!entry.pairedLine || entry.pairedLine < entry.line) continue;
        const className = classForBlockType(entry.blockType);
        const startLine = entry.line;
        const endLine = Math.min(entry.pairedLine, doc.lines);
        for (let lineNumber = startLine; lineNumber <= endLine; lineNumber++) {
            const line = doc.line(lineNumber);
            const classes = ["org-block"];
            if (className) classes.push(className);
            if (lineNumber === startLine) {
                classes.push("org-block-begin");
            } else if (lineNumber === endLine) {
                classes.push("org-block-end");
            } else {
                classes.push("org-block-body");
            }
            widgets.push(Decoration.line({class: classes.join(" ")}).range(line.from));
        }
    }
    return widgets;
}

function scanDocumentLinks(state) {
    const cursor = state.doc.iterRange(0, state.doc.length);
    let pos = 0;
    const links = [];
    while (!cursor.next().done) {
        const text = cursor.value;
        linkRegex.lastIndex = 0;
        let match;
        while ((match = linkRegex.exec(text))) {
            links.push({
                from: pos + match.index,
                to: pos + match.index + match[0].length,
                url: match[1] ?? "",
                description: match[2] ?? "",
            });
        }
        pos += text.length;
    }
    return links;
}

function buildLinkRanges(state) {
    const snapshot = getStructureSnapshot(state);
    const linkEntries = snapshot?.links?.length ? snapshot.links : scanDocumentLinks(state);
    if (!linkEntries.length) return [];
    const ranges = [];
    for (const link of linkEntries) {
        const openStart = link.from;
        const openEnd = openStart + 2;
        const urlStart = openEnd;
        const urlEnd = urlStart + (link.url?.length ?? 0);
        const hasDesc = (link.description ?? "") !== "";
        const closeStart = link.to - 2;
        const closeEnd = link.to;
        ranges.push(bracketMark.range(openStart, openEnd));
        ranges.push(urlMark.range(urlStart, urlEnd));
        if (hasDesc) {
            const midStart = urlEnd;
            const midEnd = midStart + 2;
            const descStart = midEnd;
            const descEnd = descStart + link.description.length;
            ranges.push(bracketMark.range(midStart, midEnd));
            ranges.push(descMark.range(descStart, descEnd));
        }
        ranges.push(bracketMark.range(closeStart, closeEnd));
    }
    return ranges;
}

function buildTableDecorations(state) {
    const ranges = [];
    const regex = /^\s*\|.*\|\s*$/;
    const doc = state.doc;
    let lineNumber = 1;
    while (lineNumber <= doc.lines) {
        const line = doc.line(lineNumber);
        if (!regex.test(line.text)) {
            lineNumber++;
            continue;
        }
        let endLine = lineNumber;
        while (endLine < doc.lines && regex.test(doc.line(endLine + 1).text)) {
            endLine++;
        }
        const startLine = doc.line(lineNumber);
        const finalLine = doc.line(endLine);
        ranges.push(Decoration.mark({class: "cm-table-block"}).range(startLine.from, finalLine.to));
        for (let ln = lineNumber; ln <= endLine; ln++) {
            const tableLine = doc.line(ln);
            ranges.push(Decoration.line({class: "cm-table-line"}).range(tableLine.from));
        }
        lineNumber = endLine + 1;
    }
    return ranges;
}

function buildMetadataDecorations(state) {
    const ranges = [];
    const doc = state.doc;
    for (let lineNumber = 1; lineNumber <= doc.lines; lineNumber++) {
        const line = doc.line(lineNumber);
        const text = line.text;
        const timestampMatch = text.match(/^(\s*)(DEADLINE|SCHEDULED):\s*(<[^>]+>.*)$/i);
        if (timestampMatch) {
            const indentLen = timestampMatch[1].length;
            const keywordLen = `${timestampMatch[2]}:`.length;
            const keywordFrom = line.from + indentLen;
            const keywordTo = keywordFrom + keywordLen;
            ranges.push(Decoration.line({class: "org-meta-timestamp-line"}).range(line.from));
            ranges.push(metaKeywordMark.range(keywordFrom, keywordTo));
            if (keywordTo < line.to) {
                ranges.push(metaValueMark.range(keywordTo, line.to));
            }
            continue;
        }

        const captionMatch = text.match(/^(\s*)(#\+CAPTION:)\s*(.*)$/i);
        if (captionMatch) {
            const indentLen = captionMatch[1].length;
            const keywordLen = captionMatch[2].length;
            const keywordFrom = line.from + indentLen;
            const keywordTo = keywordFrom + keywordLen;
            ranges.push(Decoration.line({class: "org-meta-caption-line"}).range(line.from));
            ranges.push(captionKeywordMark.range(keywordFrom, keywordTo));
            if (keywordTo < line.to) {
                ranges.push(captionValueMark.range(keywordTo, line.to));
            }
            continue;
        }

        const drawerMatch = text.match(/^(\s*)(:PROPERTIES:|:END:)\s*$/i);
        if (drawerMatch) {
            const indentLen = drawerMatch[1].length;
            const keywordLen = drawerMatch[2].length;
            const keywordFrom = line.from + indentLen;
            const keywordTo = keywordFrom + keywordLen;
            ranges.push(Decoration.line({class: "org-meta-drawer-line"}).range(line.from));
            ranges.push(drawerKeywordMark.range(keywordFrom, keywordTo));
            continue;
        }

        const propertyMatch = text.match(/^(\s*)(:[^:\s][^:]*:)\s*(.*)$/);
        if (propertyMatch) {
            const indentLen = propertyMatch[1].length;
            const keywordLen = propertyMatch[2].length;
            const keywordFrom = line.from + indentLen;
            const keywordTo = keywordFrom + keywordLen;
            ranges.push(Decoration.line({class: "org-meta-property-line"}).range(line.from));
            ranges.push(propertyKeywordMark.range(keywordFrom, keywordTo));
            if (keywordTo < line.to) {
                ranges.push(propertyValueMark.range(keywordTo, line.to));
            }
        }

        // Active timestamps: <YYYY-MM-DD Day> or <YYYY-MM-DD Day HH:MM>
        const activeTsRegex = /<\d{4}-\d{2}-\d{2}\s+\w+(?:\s+\d{2}:\d{2})?>/g;
        let tsMatch;
        while ((tsMatch = activeTsRegex.exec(text)) !== null) {
            const tsFrom = line.from + tsMatch.index;
            const tsTo = tsFrom + tsMatch[0].length;
            ranges.push(activeTimestampMark.range(tsFrom, tsTo));
        }
    }
    return ranges;
}

function buildDecorations(state) {
    const ranges = [
        ...buildBlockRanges(state),
        ...buildLinkRanges(state),
        ...buildTableDecorations(state),
        ...buildMetadataDecorations(state),
    ];
    if (ranges.length === 0) return Decoration.none;
    ranges.sort((a, b) => (a.from - b.from) || (a.to - b.to));
    return Decoration.set(ranges, true);
}

export function createDemoDecorations() {
    const decorationField = StateField.define({
        create(state) {
            return buildDecorations(state);
        },
        update(value, tr) {
            if (!tr.docChanged) return value;
            return buildDecorations(tr.state);
        },
        provide: (field) => EditorView.decorations.from(field),
    });
    return [decorationField];
}
