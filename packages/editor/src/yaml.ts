// YAML highlighting for the config files (ROAD.md M33): comments, keys, strings, numbers, booleans,
// anchors and list markers, as a CodeMirror stream language (no extra package).
import { StreamLanguage, type StreamParser } from "@codemirror/language";

const parser: StreamParser<{ inValue: boolean }> = {
  name: "yaml",
  startState: () => ({ inValue: false }),
  token(stream, state) {
    if (stream.sol()) state.inValue = false;
    if (stream.eatSpace()) return null;
    if (stream.match(/^#.*/)) return "comment";
    if (stream.sol() && stream.match(/^(---|\.\.\.)\s*$/)) return "meta";
    if (stream.match(/^-(?=\s|$)/)) return "punctuation";
    if (!state.inValue && stream.match(/^("[^"]*"|'[^']*'|[^\s:#][^:#]*?)(?=:(\s|$))/)) return "propertyName";
    if (stream.match(/^:(?=\s|$)/)) {
      state.inValue = true;
      return "punctuation";
    }
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/) || stream.match(/^'(?:[^']|'')*'?/)) return "string";
    if (stream.match(/^[&*][\w-]+/)) return "labelName";
    if (stream.match(/^!\S+/)) return "typeName";
    if (stream.match(/^(true|false|yes|no|on|off|null|~)(?=[\s,\]}]|$)/i)) return "bool";
    if (stream.match(/^[-+]?(\d[\d_]*(\.\d+)?([eE][-+]?\d+)?|\.inf|\.nan)(?=[\s,\]}]|$)/i)) return "number";
    if (stream.match(/^[|>][-+]?\d*\s*$/)) return "meta";
    if (stream.match(/^[[\]{},]/)) return "punctuation";
    stream.next();
    return state.inValue ? "string" : null;
  },
};

export const yamlLanguage = StreamLanguage.define(parser);
