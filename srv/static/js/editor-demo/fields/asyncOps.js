import {StateField} from "../deps.js";

export function createAsyncOpsField() {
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
