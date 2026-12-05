// Lives in a subdirectory on purpose: ts-node always injects `outDir`, and the
// native compiler computes the common source directory of the file against the
// project file list, which reported TS5011 before `outDir` was dropped from
// single-file emit.
const nested: string = 'nested';
console.log(`Hello, TypeScript 7 ${nested}!`);
