import {StateField} from "../deps.js";

export function createFoldState() {
    const field = StateField.define({
        create() {
            return {folds: []};
        },
        update(value) {
            return value;
        },
    });
    return [field];
}
