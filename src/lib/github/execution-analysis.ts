// Dependency-free lexical review: repository code is never loaded or executed.
type Token = { text: string; offset: number; literal?: string };
type Target = "process" | "exec" | "spawn" | "eval" | "global";
type Binding = { start?: number; end?: number; scope: Scope; member?: string; kind?: Target };
type Scope = { parent?: Scope; bindings: Map<string, Binding> };
const memberTarget = (name: string): Target | undefined =>
  /^(exec|execSync)$/.test(name) ? "exec" : /^(spawn|spawnSync)$/.test(name) ? "spawn" : undefined;

/** The review shares the web server's only thread. Every pass below is close to
 * linear; these limits stop a file crafted to need far more than real source. */
const MAX_STEPS = 2_000_000;
const MAX_DEPTH = 500;
class TooComplex extends Error {}

/** 1-based line of an offset, without rescanning the file for every match. */
function lineFinder(text: string) {
  const breaks: number[] = [];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) breaks.push(i);
  return (offset: number) => {
    let low = 0, high = breaks.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (breaks[middle] < offset) low = middle + 1; else high = middle;
    }
    return low + 1;
  };
}

/** Strip comments/literal bodies; retain literal metadata only for import/options matching. */
function scan(text: string): Token[] {
  const tokens: Token[] = [];
  const emit = (value: string, offset: number, literal?: string) => tokens.push({ text: value, offset, literal });
  // One entry per open `${`: the brace depth to return to in the code around it.
  const interpolations: number[] = [];
  let i = 0, depth = 0, inTemplate = false;
  while (i < text.length) {
    if (inTemplate) {
      if (text[i] === "\\") i += 2;
      else if (text[i] === "`") { inTemplate = false; i++; }
      else if (text.startsWith("${", i)) {
        emit("(", i);
        interpolations.push(depth);
        depth = 0; inTemplate = false; i += 2;
      } else i++;
      continue;
    }
    const offset = i, ch = text[i];
    if (ch === "}" && depth === 0 && interpolations.length) {
      emit(")", i);
      depth = interpolations.pop()!;
      inTemplate = true; i++;
      continue;
    }
    if (/\s/.test(ch)) { i++; continue; }
    if (text.startsWith("//", i) || text.startsWith("#!", i)) {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (text.startsWith("/*", i)) { const end = text.indexOf("*/", i + 2); i = end < 0 ? text.length : end + 2; continue; }
    if (ch === "`") { inTemplate = true; i++; continue; }
    if (ch === '"' || ch === "'") {
      let value = "";
      i++;
      // A quote cannot span lines, so an apostrophe in JSX text ends here too.
      while (i < text.length && text[i] !== ch && text[i] !== "\n") {
        if (text[i] === "\\") { i++; if (i < text.length) value += text[i++]; }
        else value += text[i++];
      }
      i++;
      emit("literal", offset, value);
      continue;
    }
    // A regex literal can itself contain text resembling a function call.
    if (ch === "/" && (!tokens.length || /^(=|\(|\[|,|:|return|=>|!|\?|;)$/.test(tokens.at(-1)!.text))) {
      let inClass = false;
      i++;
      while (i < text.length) {
        if (text[i] === "\\") { i += 2; continue; }
        if (text[i] === "[") inClass = true;
        if (text[i] === "]") inClass = false;
        if (text[i++] === "/" && !inClass) break;
      }
      while (i < text.length && /[a-z]/i.test(text[i])) i++;
      emit("literal", offset, "");
      continue;
    }
    const word = /^[\w$]+/.exec(text.slice(i));
    const value = word?.[0] ?? (text.startsWith("...", i) ? "..." : text.startsWith("=>", i) ? "=>" : ch);
    emit(value, offset);
    if (ch === "{") depth++;
    if (ch === "}") depth--;
    i += value.length;
  }
  while (interpolations.pop() !== undefined) emit(")", text.length - 1);
  return tokens;
}

function javascriptExecutionLines(text: string): number[] {
  const tokens = scan(text), pairs = new Map<number, number>(), scopes: Scope[] = [];
  const root: Scope = { bindings: new Map() };
  let scope = root;
  const stack: number[] = [];
  tokens.forEach((token, i) => {
    scopes[i] = scope;
    if ("([{".includes(token.text) && token.text.length === 1) {
      stack.push(i);
      if (token.text === "{") scope = { parent: scope, bindings: new Map() };
    } else if (")]}".includes(token.text) && token.text.length === 1) {
      const opening = stack.pop();
      if (opening !== undefined) { pairs.set(opening, i); pairs.set(i, opening); }
      if (token.text === "}") scope = scope.parent ?? root;
    }
  });
  const name = (i: number) => tokens[i]?.text ?? "";
  let steps = 0;
  const step = (nesting = 0) => { if (++steps > MAX_STEPS || nesting > MAX_DEPTH) throw new TooComplex(); };
  const lookup = (value: string, environment: Scope): Binding | undefined => {
    for (let current: Scope | undefined = environment; current; current = current.parent) {
      step();
      if (current.bindings.has(value)) return current.bindings.get(value);
    }
  };
  const ranges = (start: number, end: number): [number, number][] => {
    const result: [number, number][] = [];
    let first = start;
    for (let i = start; i < end; i++) {
      step();
      if (name(i) === ",") { result.push([first, i]); first = i + 1; }
      else if ((pairs.get(i) ?? i) > i) i = pairs.get(i)!;
    }
    if (first < end) result.push([first, end]);
    return result;
  };
  // Where the expression starting at each token ends, and the next `from` or `;`
  // after it. Filled from the back so that no declaration rescans the file.
  const expressionEnd = new Array<number>(tokens.length + 2).fill(tokens.length);
  const importEnd = new Array<number>(tokens.length + 2).fill(tokens.length);
  for (let i = tokens.length - 1; i >= 0; i--) {
    const closing = pairs.get(i) ?? i;
    expressionEnd[i] = /^[;,}]$/.test(name(i)) ? i : expressionEnd[(closing > i ? closing : i) + 1];
    importEnd[i] = name(i) === ";" || name(i) === "from" ? i : importEnd[i + 1];
  }
  const moduleAt = (i: number) => /^(?:node:)?child_process$/.test(tokens[i]?.literal ?? "");
  // Collect declarations first so parameters/local bindings shadow imported names.
  tokens.forEach((token, i) => {
    const environment = scopes[i];
    if (token.text === "import" && name(i + 1) !== "(") {
      const end = importEnd[i + 1];
      if (name(end) === "from" && moduleAt(end + 1)) {
        if (name(i + 1) === "{") {
          for (const [a] of ranges(i + 2, pairs.get(i + 1) ?? end)) {
            const local = name(a + 1) === "as" ? name(a + 2) : name(a);
            environment.bindings.set(local, { scope: environment, kind: memberTarget(name(a)) });
          }
        } else {
          const local = name(i + 1) === "*" ? name(i + 3) : name(i + 1);
          environment.bindings.set(local, { scope: environment, kind: "process" });
        }
      }
    }
    if (/^(const|let|var)$/.test(token.text)) {
      const opening = name(i + 1) === "{" ? pairs.get(i + 1) : undefined;
      const equals = opening === undefined ? i + 2 : opening + 1;
      if (name(equals) !== "=") return;
      const binding: Binding = { scope: environment, start: equals + 1, end: expressionEnd[equals + 1] };
      if (opening !== undefined) {
        for (const [a] of ranges(i + 2, opening)) {
          environment.bindings.set(name(a + 1) === ":" ? name(a + 2) : name(a), { ...binding, member: name(a) });
        }
      } else environment.bindings.set(name(i + 1), binding);
    }
    if (token.text === "function") {
      let opening = i + 1;
      if (name(opening) !== "(") {
        environment.bindings.set(name(opening), { scope: environment });
        opening++;
      }
      const closing = pairs.get(opening);
      if (closing === undefined || name(closing + 1) !== "{") return;
      const body = scopes[closing + 2];
      for (const [a] of ranges(opening + 1, closing)) body?.bindings.set(name(a), { scope: body });
    }
  });
  const active = new Set<Binding>();
  let cycleFound = false;
  /** Works out each binding once. A result that a cycle cut short depends on
   * where the cycle was entered, so only that entry point keeps its result. */
  function once<T>(known: Map<Binding, T>, binding: Binding, find: () => T): T | undefined {
    if (known.has(binding)) return known.get(binding);
    if (active.has(binding)) { cycleFound = true; return undefined; }
    active.add(binding);
    const found = find();
    active.delete(binding);
    if (!cycleFound || active.size === 0) known.set(binding, found);
    if (active.size === 0) cycleFound = false;
    return found;
  }
  const targets = new Map<Binding, Target | undefined>(), shells = new Map<Binding, boolean | undefined>();
  function target(start: number, end: number, environment: Scope, nesting = 0): Target | undefined {
    step(nesting);
    for (;;) {
      if (name(start) === "await") start++;
      if (name(start) !== "(" || pairs.get(start) !== end - 1) break;
      start++; end--;
    }
    let result: Target | undefined, next = start + 1;
    if (/^(require|import)$/.test(name(start)) && name(next) === "(" && moduleAt(next + 1)
      && (name(start) === "import" || !lookup("require", environment))) {
      result = "process"; next = (pairs.get(next) ?? next) + 1;
    } else {
      const binding = lookup(name(start), environment);
      if (binding) {
        result = once(targets, binding, () => {
          const value = binding.kind ?? (binding.start === undefined ? undefined
            : target(binding.start, binding.end!, binding.scope, nesting + 1));
          return !binding.member ? value : value === "process" ? memberTarget(binding.member) : undefined;
        });
      } else if (/^(eval|Function)$/.test(name(start))) result = "eval";
      else if (/^(globalThis|global|window)$/.test(name(start))) result = "global";
    }
    while (result && next < end) {
      let member: string;
      if (name(next) === ".") { member = name(next + 1); next += 2; }
      else if (name(next) === "[" && tokens[next + 1]?.literal !== undefined) { member = tokens[next + 1].literal!; next = (pairs.get(next) ?? next) + 1; }
      else return undefined;
      result = result === "process" ? memberTarget(member)
        : result === "global" && /^(eval|Function)$/.test(member) ? "eval"
          : /^(call|apply)$/.test(member) && (result === "exec" || result === "eval") ? result : undefined;
    }
    return result;
  }
  function shell(start: number, end: number, environment: Scope, nesting = 0): boolean | undefined {
    step(nesting);
    const binding = lookup(name(start), environment);
    if (binding && end === start + 1) {
      return binding.start === undefined ? undefined
        : once(shells, binding, () => shell(binding.start!, binding.end!, binding.scope, nesting + 1));
    }
    if (name(start) === "true") return true;
    if (name(start) === "false") return false;
    if (tokens[start]?.literal !== undefined) return Boolean(tokens[start].literal);
    if (name(start) !== "{") return;
    let enabled: boolean | undefined;
    for (const [a, b] of ranges(start + 1, pairs.get(start) ?? end)) {
      if (name(a) === "...") {
        const spread = shell(a + 1, b, environment, nesting + 1);
        if (spread !== undefined) enabled = spread;
      } else if (name(a) === "shell" || tokens[a]?.literal === "shell") {
        enabled = shell(name(a + 1) === ":" ? a + 2 : a, b, environment, nesting + 1);
      }
    }
    return enabled;
  }
  const chainStarts = new Map<number, number>();
  function calleeStart(end: number): number {
    let start = end, first: number | undefined;
    for (;;) {
      if (name(start) === ")" || name(start) === "]") start = (pairs.get(start) ?? start) - 1;
      first ??= start;
      const known = chainStarts.get(start);
      if (known !== undefined) { start = known; break; }
      if (name(start - 1) !== ".") break;
      start -= 2;
    }
    chainStarts.set(first, start);
    return Math.max(0, start);
  }
  const lineAt = lineFinder(text);
  const lines = new Set<number>();
  tokens.forEach((token, i) => {
    if (token.text !== "(" || i === 0) return;
    const start = calleeStart(i - 1), kind = target(start, i, scopes[i]);
    if (kind === "exec" || kind === "eval" || (kind === "spawn"
      && ranges(i + 1, pairs.get(i) ?? i).slice(1).some(([a, b]) => shell(a, b, scopes[i]) === true))) {
      lines.add(lineAt(tokens[start].offset));
    }
  });
  return [...lines].sort((a, b) => a - b);
}

// Every literal also ends at the end of the file, and a one-line string at the end
// of its line. Without that, each unclosed quote is tried again from the next one.
const LITERALS = String.raw`"""(?:\\[\s\S]|(?!""")[\s\S])*(?:"""|$)|'''(?:\\[\s\S]|(?!''')[\s\S])*(?:'''|$)|"(?:\\(?:\r\n|[\s\S])|[^"\\\r\n])*"?|'(?:\\(?:\r\n|[\s\S])|[^'\\\r\n])*'?`;
const PYTHON_NON_CODE = new RegExp(String.raw`#[^\r\n]*|${LITERALS}`, "g");
const JAVA_NON_CODE = new RegExp(String.raw`\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|${LITERALS}`, "g");

function executionLines(text: string, python: boolean): number[] {
  const code = text.replace(python ? PYTHON_NON_CODE : JAVA_NON_CODE, (literal) => literal.replace(/[^\r\n]/g, " "));
  const lines = new Set<number>(), lineAt = lineFinder(code);
  if (!python) {
    for (const match of code.matchAll(/\b(?:java\s*\.\s*lang\s*\.\s*)?Runtime\s*\.\s*getRuntime\s*\(\s*\)\s*\.\s*exec\s*\(/g)) lines.add(lineAt(match.index));
  } else {
    for (const match of code.matchAll(/\bos\s*\.\s*system\s*\(|\b(?:eval|exec)\s*\(/g)) {
      if (!code.slice(0, match.index).trimEnd().endsWith(".")) lines.add(lineAt(match.index));
    }
    const calls = new Map<number, number>();
    for (const match of code.matchAll(/\bsubprocess(?:\s*\.\s*(?:run|call|Popen|check_call|check_output))?\s*\(/g)) {
      calls.set(match.index + match[0].length - 1, match.index);
    }
    // One pass over the brackets; each open call looks only at its own arguments.
    const open: { call?: number; argument: number }[] = [];
    for (let i = 0; calls.size && i < code.length; i++) {
      if ("([{".includes(code[i])) open.push({ call: calls.get(i), argument: i + 1 });
      else if (",)]}".includes(code[i])) {
        const current = open.at(-1);
        if (current?.call !== undefined && /^\s*shell\s*=\s*True\s*$/.test(code.slice(current.argument, i))) lines.add(lineAt(current.call));
        if (code[i] !== ",") open.pop();
        else if (current) current.argument = i + 1;
      }
    }
  }
  return [...lines].sort((a, b) => a - b);
}

/** Lines that execute dynamic code, or null when the file is too complex to check. */
export function dynamicExecutionLines(pathname: string, text: string): number[] | null {
  const extension = pathname.slice(pathname.lastIndexOf(".")).toLowerCase();
  if (extension === ".py" || extension === ".java") return executionLines(text, extension === ".py");
  if (![".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx"].includes(extension)) return [];
  try {
    return javascriptExecutionLines(text);
  } catch (error) {
    if (error instanceof TooComplex) return null;
    throw error;
  }
}
