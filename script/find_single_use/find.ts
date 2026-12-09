/**
 * 找出只被引用一次的变量声明。
 *
 * 按 TypeScript 符号统计引用，不按文本匹配：同名不同作用域的变量不会混在一起，
 * `{ x }` 简写属性、跨文件引用也会算进去。
 * 只统计变量声明（const/let/var），不含函数、类、参数；导出的声明默认跳过。
 *
 * 用法：
 *   pnpm find:single-use
 *   pnpm find:single-use --scope=all --min-span=5
 *   pnpm find:single-use --zero
 *
 * 参数：
 *   --scope=module|function|all  统计范围，默认 module
 *   --min-span=N                 只显示声明至少占 N 行的结果
 *   --zero                       只显示零引用（未被使用）的声明
 *   --json                       JSON 输出
 *   --config=<path>              tsconfig，默认 desktop/official/tsconfig.json
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

type Scope = "module" | "function" | "block";

interface Target {
    decl: ts.Identifier;
    node: ts.VariableDeclaration;
    name: string;
    kind: "identifier" | "binding-pattern";
    refs: Array<{ file: string; pos: number }>;
    scope: Scope;
    declSpan: number;
    dist: number;
    initKind: string;
    props: number;
}

interface Options {
    config: string;
    scope: "module" | "function" | "all";
    minSpan: number;
    onlyZero: boolean;
    json: boolean;
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function die(message: string): never {
    console.error(message);
    process.exit(2);
}

function parseArgs(argv: string[]): Options {
    const options: Options = {
        config: "desktop/official/tsconfig.json",
        scope: "module",
        minSpan: 0,
        onlyZero: false,
        json: false,
    };
    for (const arg of argv) {
        if (arg === "--help" || arg === "-h") {
            console.log("用法见 script/find_single_use/find.ts 顶部注释");
            process.exit(0);
        }
        if (arg === "--json") {
            options.json = true;
            continue;
        }
        if (arg === "--zero") {
            options.onlyZero = true;
            continue;
        }
        if (arg.startsWith("--scope=")) {
            const value = arg.slice("--scope=".length);
            if (value !== "module" && value !== "function" && value !== "all") {
                die(`未知 --scope：${value}`);
            }
            options.scope = value;
            continue;
        }
        if (arg.startsWith("--min-span=")) {
            const value = Number(arg.slice("--min-span=".length));
            if (!Number.isInteger(value) || value < 0) die(`--min-span 需要非负整数：${arg}`);
            options.minSpan = value;
            continue;
        }
        if (arg.startsWith("--config=")) {
            options.config = arg.slice("--config=".length);
            continue;
        }
        die(`未知参数：${arg}`);
    }
    return options;
}

function isExported(node: ts.Node): boolean {
    let current: ts.Node | undefined = node;
    while (current && !ts.isSourceFile(current)) {
        const modifiers = ts.canHaveModifiers(current) ? ts.getModifiers(current) : undefined;
        if (modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) return true;
        current = current.parent;
    }
    return false;
}

function scopeOf(node: ts.Node): Scope {
    let current: ts.Node | undefined = node.parent;
    while (current) {
        if (ts.isSourceFile(current)) return "module";
        if (ts.isFunctionLike(current)) return "function";
        current = current.parent;
    }
    return "block";
}

function initKindOf(node: ts.VariableDeclaration): string {
    const init = node.initializer;
    if (!init) return "none";
    if (ts.isObjectLiteralExpression(init)) return "object";
    if (ts.isArrayLiteralExpression(init)) return "array";
    if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return "function";
    if (ts.isClassExpression(init)) return "class";
    if (ts.isCallExpression(init)) return "call";
    if (ts.isNewExpression(init)) return "new";
    if (ts.isIdentifier(init) || ts.isPropertyAccessExpression(init)) return "ref";
    return "other";
}

function isReferenceName(node: ts.Identifier): boolean {
    const parent = node.parent;
    if (!parent) return false;
    if (ts.isVariableDeclaration(parent) && parent.name === node) return false;
    if (ts.isBindingElement(parent) && parent.name === node) return false;
    if (ts.isParameter(parent) && parent.name === node) return false;
    if (ts.isFunctionDeclaration(parent) && parent.name === node) return false;
    if (ts.isClassDeclaration(parent) && parent.name === node) return false;
    if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
    if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
    if (ts.isMethodDeclaration(parent) && parent.name === node) return false;
    if (ts.isPropertySignature(parent) && parent.name === node) return false;
    if (ts.isPropertyDeclaration(parent) && parent.name === node) return false;
    if (ts.isEnumMember(parent) && parent.name === node) return false;
    if (ts.isMethodSignature(parent) && parent.name === node) return false;
    if (ts.isQualifiedName(parent) && parent.right === node) return false;
    if (ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent)) return false;
    if (ts.isExportSpecifier(parent) && parent.name === node) return false;
    return true;
}

function lineDistance(
    target: Target,
    refFile: string,
    refPos: number,
    sourceFiles: Map<string, ts.SourceFile>,
): number {
    const declFile = target.decl.getSourceFile();
    if (refFile !== declFile.fileName) return Number.POSITIVE_INFINITY;
    const declLine = declFile.getLineAndCharacterOfPosition(target.node.getStart()).line;
    const refSource = sourceFiles.get(refFile);
    if (!refSource) return Number.POSITIVE_INFINITY;
    return Math.abs(declLine - refSource.getLineAndCharacterOfPosition(refPos).line);
}

function main() {
    const options = parseArgs(process.argv.slice(2));
    const configPath = path.resolve(repoRoot, options.config);
    const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
    if (configFile.error) {
        die(ts.flattenDiagnosticMessageText(configFile.error.messageText, "\n"));
    }
    const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, path.dirname(configPath));
    const program = ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options });
    const checker = program.getTypeChecker();
    const targetDir = path.join(path.dirname(configPath), "src") + path.sep;

    const projectFiles = program.getSourceFiles().filter((sourceFile) => {
        const name = sourceFile.fileName;
        if (name.includes(`${path.sep}node_modules${path.sep}`)) return false;
        if (name.endsWith(".d.ts")) return false;
        return true;
    });
    const sourceFiles = new Map(projectFiles.map((sourceFile) => [sourceFile.fileName, sourceFile]));

    const targets = new Map<ts.Symbol, Target>();

    const addTarget = (nameNode: ts.Identifier, decl: ts.VariableDeclaration, kind: Target["kind"]) => {
        const symbol = checker.getSymbolAtLocation(nameNode);
        if (!symbol) return;
        targets.set(symbol, {
            decl: nameNode,
            node: decl,
            name: nameNode.text,
            kind,
            refs: [],
            scope: scopeOf(decl),
            declSpan: 0,
            dist: 0,
            initKind: initKindOf(decl),
            props:
                decl.initializer && ts.isObjectLiteralExpression(decl.initializer)
                    ? decl.initializer.properties.length
                    : -1,
        });
    };

    const collectDeclarations = (node: ts.Node, sourceFile: ts.SourceFile) => {
        if (
            ts.isVariableDeclaration(node) &&
            node.name &&
            sourceFile.fileName.startsWith(targetDir) &&
            !isExported(node)
        ) {
            if (ts.isIdentifier(node.name)) {
                addTarget(node.name, node, "identifier");
            } else {
                const collectBinding = (bindingName: ts.BindingName) => {
                    if (ts.isIdentifier(bindingName)) {
                        addTarget(bindingName, node, "binding-pattern");
                    } else if (ts.isObjectBindingPattern(bindingName) || ts.isArrayBindingPattern(bindingName)) {
                        for (const element of bindingName.elements) {
                            if (ts.isBindingElement(element)) collectBinding(element.name);
                        }
                    }
                };
                collectBinding(node.name);
            }
        }
        ts.forEachChild(node, (child) => collectDeclarations(child, sourceFile));
    };

    for (const sourceFile of projectFiles) {
        if (sourceFile.fileName.startsWith(targetDir)) collectDeclarations(sourceFile, sourceFile);
    }

    const exportedSymbols = new Set<ts.Symbol>();
    const collectExports = (node: ts.Node) => {
        if (ts.isExportSpecifier(node) && node.propertyName === undefined) {
            const symbol = checker.getExportSpecifierLocalTargetSymbol(node);
            if (symbol) exportedSymbols.add(symbol);
        }
        if (ts.isExportAssignment(node) && ts.isIdentifier(node.expression)) {
            const symbol = checker.getSymbolAtLocation(node.expression);
            if (symbol) exportedSymbols.add(symbol);
        }
        ts.forEachChild(node, collectExports);
    };
    for (const sourceFile of projectFiles) collectExports(sourceFile);

    const symbolForReference = (node: ts.Identifier): ts.Symbol | undefined => {
        const parent = node.parent;
        if (ts.isShorthandPropertyAssignment(parent) && parent.name === node) {
            const symbol = checker.getShorthandAssignmentValueSymbol(parent);
            if (symbol) return symbol;
        }
        const symbol = checker.getSymbolAtLocation(node);
        if (!symbol) return undefined;
        if (symbol.flags & ts.SymbolFlags.Alias) {
            return checker.getAliasedSymbol(symbol);
        }
        return symbol;
    };

    for (const sourceFile of projectFiles) {
        const walk = (node: ts.Node) => {
            if (ts.isIdentifier(node) && isReferenceName(node)) {
                const symbol = symbolForReference(node);
                const target = symbol ? targets.get(symbol) : undefined;
                if (target) target.refs.push({ file: sourceFile.fileName, pos: node.getStart(sourceFile) });
            }
            ts.forEachChild(node, walk);
        };
        walk(sourceFile);
    }

    const results = [...targets.entries()]
        .filter(([symbol]) => !exportedSymbols.has(symbol))
        .map(([, target]) => {
            const declStart = target.decl.getSourceFile().getLineAndCharacterOfPosition(target.node.getStart()).line;
            const declEnd = target.decl.getSourceFile().getLineAndCharacterOfPosition(target.node.getEnd()).line;
            target.declSpan = declEnd - declStart + 1;
            target.dist = target.refs.length
                ? Math.max(...target.refs.map((ref) => lineDistance(target, ref.file, ref.pos, sourceFiles)))
                : 0;
            return target;
        })
        .filter((target) => target.refs.length <= 1)
        .filter((target) => (options.onlyZero ? target.refs.length === 0 : true))
        .filter((target) => (options.scope === "all" ? true : target.scope === options.scope))
        .filter((target) => target.declSpan >= options.minSpan)
        .sort((a, b) => {
            const fileCompare = a.decl.getSourceFile().fileName.localeCompare(b.decl.getSourceFile().fileName);
            if (fileCompare !== 0) return fileCompare;
            return a.decl.getStart() - b.decl.getStart();
        });

    const formatLocation = (file: string, pos: number) => {
        const sourceFile = sourceFiles.get(file);
        if (!sourceFile) return `${path.relative(repoRoot, file)}:?`;
        const line = sourceFile.getLineAndCharacterOfPosition(pos).line + 1;
        return `${path.relative(repoRoot, file)}:${line}`;
    };

    const allTargets = [...targets.values()];
    const underTwo = allTargets.filter((target) => target.refs.length <= 1);
    const summary = {
        scanned: targets.size,
        zero: allTargets.filter((target) => target.refs.length === 0).length,
        one: allTargets.filter((target) => target.refs.length === 1).length,
        module: underTwo.filter((target) => target.scope === "module").length,
        function: underTwo.filter((target) => target.scope === "function").length,
        block: underTwo.filter((target) => target.scope === "block").length,
    };
    console.error(
        `扫描 ${summary.scanned} 个变量声明：零引用 ${summary.zero}，单次引用 ${summary.one}；` +
            `两者中模块级 ${summary.module}、函数内 ${summary.function}、块内 ${summary.block}`,
    );

    if (options.json) {
        console.log(
            JSON.stringify(
                results.map((target) => ({
                    location: formatLocation(target.decl.getSourceFile().fileName, target.decl.getStart()),
                    file: path.relative(repoRoot, target.decl.getSourceFile().fileName),
                    name: target.name,
                    refs: target.refs.length,
                    scope: target.scope,
                    kind: target.kind,
                    initKind: target.initKind,
                    props: target.props,
                    declSpan: target.declSpan,
                    distance: Number.isFinite(target.dist) ? target.dist : null,
                    declaration: target.node.getText().replace(/\s+/g, " ").slice(0, 300),
                    usedAt: target.refs.map((ref) => formatLocation(ref.file, ref.pos)),
                })),
                null,
                4,
            ),
        );
        return;
    }

    for (const target of results) {
        const usedAt = target.refs.map((ref) => formatLocation(ref.file, ref.pos)).join(", ");
        const distance = Number.isFinite(target.dist) ? target.dist : "跨文件";
        console.log(
            [
                formatLocation(target.decl.getSourceFile().fileName, target.decl.getStart()),
                `refs=${target.refs.length}`,
                `scope=${target.scope}`,
                `span=${target.declSpan}`,
                `dist=${distance}`,
                `init=${target.initKind}`,
                target.props >= 0 ? `props=${target.props}` : "",
                target.name,
                usedAt ? `use: ${usedAt}` : "",
            ]
                .filter(Boolean)
                .join("\t"),
        );
    }
}

main();
