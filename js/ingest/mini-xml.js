// Minimal XML tree parser for Salesforce metadata files. Dependency-free and
// environment-free (no DOMParser), so it runs identically in the browser main
// thread, Web Workers, and node — validated against real retrieved metadata.
//
// Produces ElementTree-like nodes: { tag, children[], text } where `tag` is the
// local name (namespace prefix stripped) and `text` is the text before the
// first child element (ElementTree .text semantics — all our extractors only
// read leaf text). Attributes are skipped past, not captured. Throws on
// malformed input (callers skip the file, like ET.ParseError).

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeEntities(s) {
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, body) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X"
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      return Number.isNaN(code) ? m : String.fromCodePoint(code);
    }
    return ENTITIES[body] ?? m;
  });
}

function localName(raw) {
  const i = raw.indexOf(":");
  return i === -1 ? raw : raw.slice(i + 1);
}

export function parseXML(input) {
  let i = 0;
  const n = input.length;
  const root = { tag: null, children: [], text: "" };
  const stack = [root];
  let sawFirstChild = [false];

  const fail = (msg) => { throw new Error(`XML parse error at ${i}: ${msg}`); };

  while (i < n) {
    const lt = input.indexOf("<", i);
    if (lt === -1) {
      if (input.slice(i).trim() !== "") fail("text outside root");
      break;
    }
    // Text between tags belongs to the current element (before-first-child only).
    if (lt > i) {
      const text = input.slice(i, lt);
      const top = stack[stack.length - 1];
      if (top !== root && !sawFirstChild[sawFirstChild.length - 1]) {
        top.text += decodeEntities(text);
      }
    }
    i = lt;
    if (input.startsWith("<?", i)) {                    // declaration / PI
      const end = input.indexOf("?>", i);
      if (end === -1) fail("unterminated processing instruction");
      i = end + 2;
    } else if (input.startsWith("<!--", i)) {           // comment
      const end = input.indexOf("-->", i);
      if (end === -1) fail("unterminated comment");
      i = end + 3;
    } else if (input.startsWith("<![CDATA[", i)) {      // CDATA
      const end = input.indexOf("]]>", i);
      if (end === -1) fail("unterminated CDATA");
      const top = stack[stack.length - 1];
      if (top !== root && !sawFirstChild[sawFirstChild.length - 1]) {
        top.text += input.slice(i + 9, end);
      }
      i = end + 3;
    } else if (input.startsWith("</", i)) {             // closing tag
      const end = input.indexOf(">", i);
      if (end === -1) fail("unterminated closing tag");
      const name = localName(input.slice(i + 2, end).trim());
      const top = stack.pop();
      sawFirstChild.pop();
      if (top === root || top.tag !== name) fail(`mismatched </${name}>`);
      i = end + 1;
    } else {                                            // opening tag
      const end = input.indexOf(">", i);
      if (end === -1) fail("unterminated tag");
      let inner = input.slice(i + 1, end);
      const selfClosing = inner.endsWith("/");
      if (selfClosing) inner = inner.slice(0, -1);
      const nameEnd = inner.search(/[\s/]/);
      const name = localName((nameEnd === -1 ? inner : inner.slice(0, nameEnd)).trim());
      if (!name) fail("empty tag name");
      const node = { tag: name, children: [], text: "" };
      const top = stack[stack.length - 1];
      if (top === root && root.children.length) fail("multiple root elements");
      top.children.push(node);
      sawFirstChild[sawFirstChild.length - 1] = true;
      if (!selfClosing) {
        stack.push(node);
        sawFirstChild.push(false);
      }
      i = end + 1;
    }
  }
  if (stack.length !== 1) fail(`unclosed <${stack[stack.length - 1].tag}>`);
  if (!root.children.length) fail("no root element");
  return root.children[0];
}

// ElementTree-style helpers used by the extractors.
export function findChildren(el, name) {
  return el.children.filter((c) => c.tag === name);
}

export function childText(el, name, fallback = null) {
  for (const c of el.children) {
    if (c.tag === name) return (c.text ?? "").trim();
  }
  return fallback;
}
