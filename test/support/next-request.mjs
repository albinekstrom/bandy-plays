// For tests only: stand-ins for next/headers (cookies(), headers()) and next/cache
// (revalidatePath) outside a request, so route handlers, server actions and pages can be
// called directly. The cookie jar and headers are plain Maps the test sets. Installed by a
// test with a module hook (as test/support/neon-pglite.mjs).
export const jar = (globalThis.__testJar ??= new Map());
export const hdrs = (globalThis.__testHeaders ??= new Map());

export async function cookies() {
  return {
    get: name => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    has: name => jar.has(name),
    set: (name, value) => { if (typeof name === "object") jar.set(name.name, name.value); else jar.set(name, value); },
    delete: name => { jar.delete(typeof name === "object" ? name.name : name); },
  };
}

export async function headers() {
  return new Headers([...hdrs]);
}

export function revalidatePath() {}
export function revalidateTag() {}
