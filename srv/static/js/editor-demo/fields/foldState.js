import {foldService, foldState as cmFoldState, foldEffect, unfoldEffect, StateField, StateEffect} from "../deps.js";
import {getLineStructure, getStructureSnapshot} from "./structure.js";

export const FoldCycleModes = ["level1", "level2", "open"];
const setFoldCycleEffect = StateEffect.define();

const foldCycleField = StateField.define({
    create() {
        return "open";
    },
    update(value, tr) {
        for (const effect of tr.effects) {
            if (effect.is(setFoldCycleEffect)) return effect.value;
        }
        return value;
    },
});

function collectExistingFolds(state) {
    const effects = [];
    const field = state.field(cmFoldState, false);
    if (!field) return effects;
    field.between(0, state.doc.length, (from, to) => {
        effects.push(unfoldEffect.of({from, to}));
    });
    return effects;
}

function headingFoldRanges(state, level) {
    const snapshot = getStructureSnapshot(state);
    if (!snapshot) return [];
    const ranges = [];
    for (const entry of snapshot.entries) {
        if (entry.kind !== "heading") continue;
        if (entry.level !== level) continue;
        const subtreeEnd = entry.subtree?.to;
        if (typeof subtreeEnd !== "number") continue;
        const from = entry.to;
        const to = subtreeEnd;
        if (to > from) {
            ranges.push({from, to});
        }
    }
    return ranges;
}

function rangesForMode(state, mode) {
    if (mode === "level1") return headingFoldRanges(state, 1);
    if (mode === "level2") return headingFoldRanges(state, 2);
    return [];
}

function applyFoldMode(view, mode) {
    const effects = [];
    effects.push(...collectExistingFolds(view.state));
    const targetRanges = rangesForMode(view.state, mode);
    for (const range of targetRanges) {
        effects.push(foldEffect.of(range));
    }
    effects.push(setFoldCycleEffect.of(mode));
    view.dispatch({effects});
    return true;
}

export function getFoldCycleMode(state) {
    return state.field(foldCycleField, false) ?? "open";
}

export function cycleFoldMode(view) {
    const current = getFoldCycleMode(view.state);
    const index = FoldCycleModes.indexOf(current);
    const next = FoldCycleModes[(index + 1) % FoldCycleModes.length];
    return applyFoldMode(view, next);
}

export function createFoldState() {
    const indentLength = (text) => text.replace(/\t/g, "    ").match(/^\s*/)[0].length;

    const listFoldRange = (state, info) => {
        const startLine = state.doc.line(info.line);
        const baseIndent = info.indentLen ?? 0;
        let endLine = startLine;
        for (let lineNumber = startLine.number + 1; lineNumber <= state.doc.lines; lineNumber++) {
            const line = state.doc.line(lineNumber);
            const next = getLineStructure(state, line.from);
            if (next?.kind === "heading") break;
            if (next?.kind === "list") {
                if ((next.indentLen ?? 0) <= baseIndent) break;
                endLine = line;
                continue;
            }
            if (!line.text.trim()) {
                endLine = line;
                continue;
            }
            if (indentLength(line.text) > baseIndent) {
                endLine = line;
                continue;
            }
            break;
        }
        const from = info.to;
        const to = endLine.to;
        if (to > from) return {from, to};
        return null;
    };

    const foldFromStructure = foldService.of((state, lineStart) => {
        const info = getLineStructure(state, lineStart);
        if (!info) return null;
        if (info.kind === "heading" && info.subtree) {
            const from = info.to;
            const to = info.subtree.to;
            if (to > from) {
                return {from, to};
            }
        }
        if (info.kind === "blockStart" && info.pairedLine) {
            const from = info.to;
            const blockEndLine = state.doc.line(info.pairedLine);
            const to = blockEndLine.from;
            if (to > from) {
                return {from, to};
            }
        }
        if (info.kind === "list") {
            return listFoldRange(state, info);
        }
        return null;
    });
    return [foldFromStructure, foldCycleField];
}
