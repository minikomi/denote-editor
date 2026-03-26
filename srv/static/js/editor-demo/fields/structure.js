import {StateField} from "@codemirror/state";
import {parseOrgStructure, getStructureInfo} from "../parser/orgStructure.js";

const structureField = StateField.define({
    create(state) {
        return parseOrgStructure(state.doc);
    },
    update(value, tr) {
        if (!tr.docChanged) return value;
        return parseOrgStructure(tr.newDoc);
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
