export type PatchPath = (string | number)[];
export type PatchOp = [path: PatchPath, replacement: unknown] | [pathToDelete: PatchPath];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** why: View patches operate on plain JSON. */
export function diffView(prev: unknown, next: unknown): PatchOp[] {
  const ops: PatchOp[] = [];
  diff(prev, next, [], ops);
  return ops;
}

function diff(a: unknown, b: unknown, path: PatchPath, ops: PatchOp[]): void {
  if (a === b) return;
  if (isObject(a) && isObject(b)) {
    for (const k of Object.keys(a)) if (!Object.hasOwn(b, k)) ops.push([[...path, k]]);
    for (const k of Object.keys(b)) {
      if (Object.hasOwn(a, k)) diff(a[k], b[k], [...path, k], ops);
      else ops.push([[...path, k], b[k]]);
    }
    return;
  }
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
    const inner: PatchOp[] = [];
    let changed = 0;
    for (let i = 0; i < b.length; i++) {
      const before = inner.length;
      diff(a[i], b[i], [...path, i], inner);
      if (inner.length > before) changed++;
    }
    if (changed * 2 <= b.length) ops.push(...inner);
    else ops.push([path, b]);
    return;
  }
  ops.push([path, b]);
}

function copyContainer(value: unknown): object | null {
  if (Array.isArray(value)) return [...value];
  return isObject(value) ? { ...value } : null;
}

type PatchResult = { kind: "applied"; view: unknown } | { kind: "invalid" };
const invalidPatch: PatchResult = { kind: "invalid" };

export function applyPatch(view: unknown, ops: PatchOp[]): PatchResult {
  let root: unknown = copyContainer(view) ?? view;
  const copies = new Set<unknown>([root]);
  for (const op of ops) {
    const [path] = op;
    const last = path.at(-1);
    if (last === undefined) {
      if (op.length !== 2) return invalidPatch;
      root = copyContainer(op[1]) ?? op[1];
      copies.add(root);
      continue;
    }
    if (typeof root !== "object" || root === null) return invalidPatch;
    let node = root;
    for (const key of path.slice(0, -1)) {
      if (!Object.hasOwn(node, key)) return invalidPatch;
      const child: unknown = Reflect.get(node, key);
      if (typeof child !== "object" || child === null) return invalidPatch;
      if (copies.has(child)) {
        node = child;
        continue;
      }
      const copy = copyContainer(child);
      if (!copy) return invalidPatch;
      Object.defineProperty(node, key, { value: copy, enumerable: true, configurable: true, writable: true });
      copies.add(copy);
      node = copy;
    }
    if (Array.isArray(node) && (typeof last !== "number" || !Number.isInteger(last) || last < 0 || last >= node.length)) return invalidPatch;
    if (op.length === 1) {
      if (Array.isArray(node) || !Object.hasOwn(node, last)) return invalidPatch;
      Reflect.deleteProperty(node, last);
    } else {
      Object.defineProperty(node, last, { value: op[1], enumerable: true, configurable: true, writable: true });
    }
  }
  return { kind: "applied", view: root };
}
