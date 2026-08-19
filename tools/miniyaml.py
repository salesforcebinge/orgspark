#!/usr/bin/env python3
"""
orgscope — minimal YAML loader (stdlib only).

orgscope's promise is "anyone can run it, nothing to pip install." scorecard.yaml and
taxonomy.yaml are small, well-structured config files, so instead of depending on PyYAML we
parse the exact subset they use:

    - block maps (key: value), nested by indentation
    - block lists (- item), items may be scalars or maps
    - inline flow maps: rule: { worse: higher, amber: 11, red: 21 }
    - comments (# ...) and blank lines
    - scalars coerced to int / float / bool / str (quoted or bare)

This is NOT a general YAML parser. It is deliberately small and covered by fixtures. If you
feed it YAML beyond this subset (anchors, multi-line scalars, flow lists), it will not handle it.
"""
from __future__ import annotations


def _strip_comment(line: str) -> str:
    """Remove a trailing '# ...' comment, respecting quotes."""
    out, quote = [], None
    for ch in line:
        if quote:
            out.append(ch)
            if ch == quote:
                quote = None
        elif ch in ("'", '"'):
            quote = ch
            out.append(ch)
        elif ch == "#":
            break
        else:
            out.append(ch)
    return "".join(out).rstrip()


def _coerce(v):
    """Coerce a bare scalar string to int / float / bool / None / str."""
    if v is None:
        return None
    s = v.strip()
    if not s:
        return None
    if (s[0] == s[-1]) and s[0] in ("'", '"') and len(s) >= 2:
        return s[1:-1]
    low = s.lower()
    if low in ("true", "yes"):
        return True
    if low in ("false", "no"):
        return False
    if low in ("null", "~"):
        return None
    try:
        return int(s)
    except ValueError:
        pass
    try:
        return float(s)
    except ValueError:
        pass
    return s


def _split_top(s: str, sep: str):
    """Split on sep, but not when inside single/double quotes."""
    parts, buf, q = [], [], None
    for ch in s:
        if q:
            buf.append(ch)
            if ch == q:
                q = None
        elif ch in ("'", '"'):
            q = ch
            buf.append(ch)
        elif ch == sep:
            parts.append("".join(buf))
            buf = []
        else:
            buf.append(ch)
    parts.append("".join(buf))
    return parts


def _parse_flow_map(s: str) -> dict:
    """Parse an inline '{ k: v, k: v }' flow map (no nesting). Quote-aware, so values may
    contain commas and colons (e.g. detects: "a, b: c")."""
    inner = s.strip()[1:-1].strip()
    d = {}
    if not inner:
        return d
    for part in _split_top(inner, ","):
        if ":" not in part:
            continue
        k, _, val = part.partition(":")
        d[k.strip()] = _coerce(val.strip())
    return d


def _value(raw: str):
    """Coerce a value token that may be a flow map or a scalar."""
    s = raw.strip()
    if s.startswith("{") and s.endswith("}"):
        return _parse_flow_map(s)
    return _coerce(s)


def _rows(text: str):
    """Yield (indent, content) for each significant line."""
    rows = []
    for line in text.splitlines():
        stripped = _strip_comment(line)
        if not stripped.strip():
            continue
        indent = len(stripped) - len(stripped.lstrip(" "))
        rows.append((indent, stripped.strip()))
    return rows


def _parse_block(rows, i, indent):
    """Parse a block (map or list) at the given indent. Return (value, next_index)."""
    # List?
    if rows[i][1].startswith("- "):
        items = []
        while i < len(rows) and rows[i][0] == indent and rows[i][1].startswith("- "):
            body = rows[i][1][2:].strip()
            # Collect this item's deeper-indented lines.
            child_indent = indent + 2
            if ":" in body and not body.startswith("{"):
                # Item is a map whose first key is on the dash line.
                key, _, rest = body.partition(":")
                item = {}
                if rest.strip():
                    item[key.strip()] = _value(rest)
                else:
                    item[key.strip()] = None
                i += 1
                # Remaining keys of this map item live at child_indent.
                while i < len(rows) and rows[i][0] >= child_indent:
                    sub_val, i = _parse_block(rows, i, child_indent)
                    if isinstance(sub_val, dict):
                        item.update(sub_val)
                    # (list-in-list not needed for our configs)
                    else:
                        break
                # Fill nested value for a key that had no inline value.
                items.append(item)
            else:
                items.append(_value(body))
                i += 1
        return items, i

    # Map.
    result = {}
    while i < len(rows) and rows[i][0] == indent:
        content = rows[i][1]
        if content.startswith("- "):
            break
        key, _, rest = content.partition(":")
        key = key.strip()
        rest = rest.strip()
        if rest:
            result[key] = _value(rest)
            i += 1
        else:
            # Nested block on following deeper lines (map or list), else null.
            if i + 1 < len(rows) and rows[i + 1][0] > indent:
                child_indent = rows[i + 1][0]
                # A list child may sit at the SAME indent as the key in some styles;
                # here our files always indent deeper, so use the child's indent.
                val, i = _parse_block(rows, i + 1, child_indent)
                result[key] = val
            else:
                result[key] = None
                i += 1
    return result, i


def loads(text: str):
    rows = _rows(text)
    if not rows:
        return {}
    val, _ = _parse_block(rows, 0, rows[0][0])
    return val


def load(path: str):
    with open(path, "r", encoding="utf-8") as fh:
        return loads(fh.read())


if __name__ == "__main__":
    import json
    import sys

    if len(sys.argv) < 2:
        print("usage: miniyaml.py <file.yaml>", file=sys.stderr)
        sys.exit(2)
    print(json.dumps(load(sys.argv[1]), indent=2))
