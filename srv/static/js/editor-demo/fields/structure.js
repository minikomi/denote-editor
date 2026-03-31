import {StateField} from "@codemirror/state";
import {parseOrgStructure, getStructureInfo} from "../parser/orgStructure.js";

const structureField = StateField.define({
    create(state) {
        return parseOrgStructure(state);
    },
    update(value, tr) {
        if (!tr.docChanged) return value;
        return parseOrgStructure(tr.state);
    },
});

export function createStructureField() {
    return [structureField];
}

export function getStructureSnapshot(state) {
    return state.field(structureField, false);
}

export function getLineStructure(state, pos) {
    const snapshot = getStructureSnapshot(state);
    if (!snapshot) return null;
    const line = state.doc.lineAt(pos);
    return getStructureInfo(snapshot, line.from);
}

export function getLinkAtPos(state, pos) {
    const snapshot = getStructureSnapshot(state);
    if (!snapshot?.links) return null;
    return snapshot.links.find((link) => pos >= link.from && pos <= link.to) ?? null;
}
