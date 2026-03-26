import {StateField} from "../deps.js";

export function createPlaceholdersField() {
    const field = StateField.define({
        create() {
            return [];
        },
        update(value) {
            return value;
        },
    });
    return [field];
}
