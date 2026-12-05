// `module: nodenext` + `moduleResolution: nodenext` is the pairing TypeScript 7
// demands, while ts-node must emit CommonJS because the package is CommonJS.
// Before the fix that combination made the native compiler report TS5110.
const label: string = 'nodenext';
console.log(`Hello, TypeScript 7 ${label}!`);
