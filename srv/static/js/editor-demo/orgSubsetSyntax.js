import {
    HighlightStyle,
    LanguageSupport,
    syntaxHighlighting,
    tags,
} from "./deps.js";
import {org, tags as orgaTags} from "@orgajs/cm-lang";

const {language} = org();

// Custom underline tag defined by @orgajs/lezer
const underline = orgaTags.underline;

export function orgSubsetSyntax() {
    return new LanguageSupport(language, [
        syntaxHighlighting(HighlightStyle.define([
            {tag: tags.heading, color: "#2c4c6f", fontWeight: "bold"},
            {tag: tags.list, color: "#574a3a"},
            {tag: tags.strong, color: "#4f4335", fontWeight: "bold"},
            {tag: tags.emphasis, color: "#574a3a", fontStyle: "italic"},
            {tag: tags.strikethrough, color: "#8a8577", textDecoration: "line-through"},
            {tag: tags.monospace, color: "#2563eb", fontFamily: "monospace"},
            {tag: underline, color: "#574a3a", textDecoration: "underline"},
            {tag: tags.link, color: "#2563eb", textDecoration: "underline"},
            {tag: tags.attributeName, color: "#8a6100", fontWeight: "bold"},
            {tag: tags.processingInstruction, color: "#b0a999"},
            {tag: tags.content, color: "#26221e"},
        ])),
    ]);
}
