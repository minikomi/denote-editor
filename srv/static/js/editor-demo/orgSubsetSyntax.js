import {
    LRLanguage,
    LanguageSupport,
    syntaxHighlighting,
    HighlightStyle,
    styleTags,
    tags,
} from "./deps.js";
import {parser} from "./lang/orgSubsetParser.js";

export const orgSubsetLanguage = LRLanguage.define({
    parser: parser.configure({
        props: [
            styleTags({
                HeadingLine: tags.heading,
                BlockBeginLine: tags.strong,
                BlockEndLine: tags.strong,
                ListItemLine: tags.list,
            }),
        ],
    }),
});

export function orgSubsetSyntax() {
    return new LanguageSupport(orgSubsetLanguage, [
        syntaxHighlighting(HighlightStyle.define([
            {tag: tags.heading, color: "#2c4c6f", fontWeight: "bold"},
            {tag: tags.list, color: "#574a3a"},
            {tag: tags.strong, color: "#4f4335", fontStyle: "italic"},
        ])),
    ]);
}
