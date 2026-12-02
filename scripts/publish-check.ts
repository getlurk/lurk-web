import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "@typescript/typescript6";

export type Pins = Readonly<Record<string, string>>;
export const integrity = (bytes: Uint8Array): string =>
  `sha384-${createHash("sha384").update(bytes).digest("base64")}`;

/** No exceptions today, including optional peers. Review a future exception explicitly. */
export function cleanManifest(pkg: Record<string, unknown>): void {
  for (const key of ["dependencies", "optionalDependencies", "peerDependencies", "bin"])
    if (Object.hasOwn(pkg, key)) throw new Error(`Packed manifest forbids ${key}`);
  const scripts = (pkg.scripts ?? {}) as Record<string, unknown>;
  for (const key of [
    "preinstall",
    "install",
    "postinstall",
    "preprepare",
    "prepare",
    "postprepare",
    "prepack",
    "postpack",
    "prepublish",
    "prepublishOnly",
    "publish",
    "postpublish",
  ])
    if (Object.hasOwn(scripts, key)) throw new Error(`Packed manifest forbids ${key}`);
}

export function checkPins(files: Record<string, Uint8Array>, pins: Pins | undefined): void {
  if (!pins) throw new Error("No API pins for this version");
  for (const name of ["lurk.js", "auto.js"]) {
    const bytes = files[name];
    if (
      !bytes ||
      !/^sha384-[A-Za-z0-9+/]{64}$/.test(pins[name] ?? "") ||
      integrity(bytes) !== pins[name]
    )
      throw new Error(`API pin mismatch: ${name}`);
  }
}

/** Parse emitted JavaScript (including computed property spellings), not comments or string contents. */
export function guardCode(code: string, name: string): void {
  const file = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const constantString = (node: ts.Node, seen = new Set<ts.Node>()): string | undefined => {
    if (seen.has(node)) return undefined;
    seen.add(node);
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isParenthesizedExpression(node)) return constantString(node.expression, seen);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = constantString(node.left, seen);
      const right = constantString(node.right, seen);
      if (left !== undefined && right !== undefined) return left + right;
    }
    if (ts.isIdentifier(node)) {
      const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
      if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer)
        return constantString(declaration.initializer, seen);
    }
    const type = checker.getTypeAtLocation(node);
    return type.isStringLiteral() ? type.value : undefined;
  };
  const property = (node: ts.Node): string | undefined => {
    if (ts.isIdentifier(node)) return node.text;
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    if (ts.isBindingElement(node) && node.propertyName)
      return ts.isComputedPropertyName(node.propertyName)
        ? constantString(node.propertyName.expression)
        : ts.isStringLiteralLike(node.propertyName)
          ? node.propertyName.text
          : property(node.propertyName);
    if (ts.isElementAccessExpression(node) && node.argumentExpression)
      return constantString(node.argumentExpression);
    return undefined;
  };
  const fail = (rule: string): never => {
    throw new Error(`${name}: forbidden ${rule}`);
  };
  let fetches = 0;
  // Resolve timer identifiers by binding, so minified names reused in other scopes do not look like strings.
  const host = ts.createCompilerHost({ allowJs: true, noLib: true });
  host.getSourceFile = (path) => (path === name ? file : undefined);
  const checker = ts.createProgram([name], { allowJs: true, noLib: true }, host).getTypeChecker();
  const visit = (node: ts.Node): void => {
    const prop = property(node);
    // Reject the capability at its source, before it can be aliased, destructured or called indirectly.
    // No browser entry needs a reference to either code generator.
    if (prop === "eval" || prop === "Function") fail(prop);
    if (["innerHTML", "outerHTML"].includes(prop ?? "")) fail(prop ?? "HTML sink");
    if (
      (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
      prop === "write" &&
      property(node.expression) === "document"
    )
      fail("document.write");
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = property(node.expression);
      if (["setTimeout", "setInterval"].includes(callee ?? "")) {
        const arg = node.arguments?.[0];
        // Fail closed: only literal function expressions or locally named callbacks; never strings/concatenations/templates.
        if (
          !arg ||
          (ts.isIdentifier(arg) &&
            (checker.getTypeAtLocation(arg).flags & ts.TypeFlags.StringLike) !== 0) ||
          !(ts.isArrowFunction(arg) || ts.isFunctionExpression(arg) || ts.isIdentifier(arg))
        )
          fail("string timer");
      }
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) fail("dynamic import");
      if (callee === "fetch") {
        fetches++;
        const options = node.arguments?.[1];
        // The collector is the only fetch: POST with a body. No GET, remote settings or alternate transport.
        const endpoint = node.arguments?.[0];
        if (
          !endpoint ||
          !ts.isPropertyAccessExpression(endpoint) ||
          endpoint.name.text !== "url" ||
          !options ||
          !ts.isObjectLiteralExpression(options) ||
          !options.properties.some(
            (p) =>
              ts.isPropertyAssignment(p) &&
              property(p.name) === "method" &&
              ts.isStringLiteralLike(p.initializer) &&
              p.initializer.text === "POST",
          ) ||
          !options.properties.some((p) => ts.isPropertyAssignment(p) && property(p.name) === "body")
        )
          fail("remote-config fetch");
      }
      if (["XMLHttpRequest", "WebSocket", "EventSource", "importScripts"].includes(callee ?? ""))
        fail("remote transport");
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  if (fetches > 1) fail("extra fetch (possible remote config)");
}

/** Inspect the actual npm tarball, including its manifest and built bytes. Does not execute package scripts. */
export function checkTarball(
  tarball: string,
  pins: Pins,
  expected: { name: string; version: string },
): void {
  const read = (path: string) => execFileSync("tar", ["-xOf", tarball, `package/${path}`]);
  const packed = JSON.parse(read("package.json").toString("utf8"));
  if (packed.name !== expected.name || packed.version !== expected.version)
    throw new Error(`Packed package differs from ${expected.name}@${expected.version}`);
  cleanManifest(packed);
  checkPins(
    Object.fromEntries(["lurk.js", "auto.js"].map((name) => [name, read(`dist/${name}`)])),
    pins,
  );
  for (const name of ["lurk.js", "auto.js", "index.js"])
    guardCode(read(`dist/${name}`).toString("utf8"), name);
}

export function checkPackage(pins: Pins | undefined, tarball?: string): void {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  if (pkg.name !== "@getlurk/web") throw new Error("Unexpected package identity");
  if (!pins) throw new Error(`No API pins for ${pkg.version}`);
  const work = mkdtempSync(join(tmpdir(), "web-pack-check-"));
  try {
    const result = tarball
      ? null
      : JSON.parse(
          execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", work], {
            encoding: "utf8",
          }),
        );
    checkTarball(tarball ? resolve(tarball) : join(work, result[0].filename), pins, {
      name: pkg.name,
      version: pkg.version,
    });
    console.info(
      `ok   packed @getlurk/web@${pkg.version}: API pins, clean manifest, built-code guard`,
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const record = JSON.parse(readFileSync(".lurk-export.json", "utf8"));
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  if (record.version !== pkg.version) throw new Error("Export version differs from package");
  const at = process.argv.indexOf("--tarball");
  checkPackage(record.webScriptPins, at >= 0 ? process.argv[at + 1] : undefined);
}
