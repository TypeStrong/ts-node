---
title: Installation
---

## When Node.js is enough

If your Node.js version enables [built-in TypeScript type stripping](https://nodejs.org/api/typescript.html#type-stripping)
by default (for example, Node.js 24), you may not need to install ts-node for a script
that uses only erasable TypeScript syntax:

```ts
// greet.ts
const person: string = 'Ada';
console.log(`Hello, ${person}!`);
```

```shell
node greet.ts
```

Type stripping does not type-check the script or read `tsconfig.json`.
ts-node can compile syntax that needs a JavaScript transform, such as an `enum`
declaration, and reads your project's `tsconfig.json`.
You can also keep running the script with Node.js and type-check separately
with `tsc --noEmit`.

## Install ts-node

```shell
# Locally in your project.
npm install -D typescript
npm install -D ts-node

# Or globally with TypeScript.
npm install -g typescript
npm install -g ts-node

# Depending on configuration, you may also need these
npm install -D tslib @types/node
```

**Tip:** Installing modules locally allows you to control and share the versions through `package.json`. ts-node will always resolve the compiler from `cwd` before checking relative to its own installation.
