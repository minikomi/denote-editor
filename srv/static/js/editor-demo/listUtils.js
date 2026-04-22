import {getStructureSnapshot} from "./fields/structure.js";

function markerRangeForEntry(entry, doc) {
    const indent = entry.indent ?? "";
    const line = doc.line(entry.line);
    const from = line.from + indent.length;
    const to = from + (entry.marker?.length ?? 0);
    return {from, to};
}

export function renumberOrderedLists(view, {preserveSelection = true} = {}) {
    const snapshot = getStructureSnapshot(view.state);
    if (!snapshot) return false;
    const doc = view.state.doc;
    const counters = new Map();
    const changes = [];
    for (const entry of snapshot.entries) {
        if (entry.kind !== "list" || !entry.ordered) continue;
        const parentKey = entry.parentLine ?? `root-${entry.indentLen ?? 0}`;
        const nextNumber = (counters.get(parentKey) ?? 0) + 1;
        counters.set(parentKey, nextNumber);
        const desiredMarker = `${nextNumber}. `;
        if (entry.marker === desiredMarker) continue;
        const {from, to} = markerRangeForEntry(entry, doc);
        changes.push({from, to, insert: desiredMarker});
    }
    if (changes.length === 0) return false;
    const transaction = {changes};
    if (preserveSelection) {
        transaction.selection = view.state.selection;
    }
    view.dispatch(transaction);
    return true;
}
