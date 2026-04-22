import {createEditor} from "./createEditor.js";
import {createCommandRegistry, registerDemoCommands} from "./commands.js";

const mount = document.getElementById("codemirror-editor");
if (!mount) {
    throw new Error("Missing CodeMirror mount");
}

const initialDoc = window.DENOTE_CONFIG?.initialContent ?? "";
const registry = createCommandRegistry();
registerDemoCommands(registry);

const editor = createEditor({
    doc: initialDoc,
    parent: mount,
    registry,
});

const run = (command) => {
    if (!command) return;
    registry.run(command, {view: editor.view});
};

const actionToCommand = new Map([
    ["heading", "demo.toggleHeadingLevel"],
    ["list", "demo.toggleList"],
    ["link", "demo.openLinkModal"],
    ["todo-cycle", "demo.cycleTodo"],
    ["move-up", "demo.moveBlockUp"],
    ["move-down", "demo.moveBlockDown"],
    ["cycle-fold", "demo.cycleFold"],
]);

document.querySelectorAll("[data-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
        const action = btn.getAttribute("data-action");
        const command = actionToCommand.get(action);
        if (command) {
            run(command);
            editor.view.focus();
        }
    });
});

export default editor;
