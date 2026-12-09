/**
 * 搜索调用树。
 *
 * 可调用声明走 TypeScript 调用层级：向上看谁调用它，向下看它调用谁；
 * 对象、常量等不可调用声明回退到引用位置。
 * 支持按名字搜索，也支持随机抽样若干模块级声明，方便维护时随便看看。
 *
 * 用法：
 *   pnpm calltree dispatchInput
 *   pnpm calltree stateLock --depth=2
 *   pnpm calltree "lock|fingerprint" --direction=in --depth=3
 *   pnpm calltree --random=5
 *   pnpm calltree --random=3 --seed=42
 *
 * 参数：
 *   <pattern>                 符号名正则，按标识符词边界匹配；search 模式下必填
 *   --random[=N]              随机抽取 N 个变量/函数/方法/类，默认 3
 *   --seed=N                  随机种子；输出里会带上实际种子
 *   --depth=N                 调用树深度，默认 2
 *   --direction=in|out|both   看调用方 / 被调用方 / 两者，默认 both
 *   --max-children=N          每个节点最多显示 N 个子项，默认 10
 *   --max-refs=N              最多显示 N 个引用，默认 20
 *   --refs                    可调用声明也显示引用位置（覆盖作为回调传走的情况）
 *   --scope=module|function|all  声明范围，默认 module
 *   --limit=N                 搜索模式最多显示 N 个匹配符号，默认 8
 *   --json                    JSON 输出
 *   --config=<path>           tsconfig，默认 desktop/official/tsconfig.json
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

type Scope = "module" | "function" | "block";
type Direction = "in" | "out" | "both";

interface Declaration {
    name: string;
    kind: string;
    file: string;
    pos: number;
    line: number;
    scope: Scope;
    callable: boolean;
}

interface TreeNode {
    item: ts.CallHierarchyItem;
    callSites: number[];
    children: TreeNode[];
    cycle: boolean;
    truncated: number;
}

interface ReferenceInfo {
    file: string;
    line: number;
    context: string;
    snippet: string;
}

interface Options {
    pattern: string;
    random: number;
    seed: number;
    depth: number;
    direction: Direction;
    maxChildren: number;
    maxRefs: number;
    showRefs: boolean;
    scope: "module" | "function" | "all";
    limit: number;
    json: boolean;
    config: string;
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function die(message: string): never {
    console.error(message);
    process.exit(2);
}

function parseArgs(argv: string[]): Options {
    const options: Options = {
        pattern: "",
        random: 0,
        seed: Math.floor(Math.random() * 0x100000000) >>> 0,
        depth: 2,
        direction: "both",
        maxChildren: 10,
        maxRefs: 20,
        showRefs: false,
        scope: "module",
        limit: 8,
        json: false,
        config: "desktop/official/tsconfig.json",
    };
    for (const arg of argv) {
        if (arg === "--help" || arg === "-h") {
            console.log("用法见 script/call_tree/tree.ts 顶部注释");
            process.exit(0);
        }
        if (arg === "--json") {
            options.json = true;
            continue;
        }
        if (arg === "--refs") {
            options.showRefs = true;
            continue;
        }
        if (arg === "--random") {
            options.random = 3;
            continue;
        }
        const stringOption = (name: string): string | undefined => {
            if (!arg.startsWith(`--${name}=`)) return undefined;
            return arg.slice(name.length + 3);
        };
        const integerOption = (name: string, minimum: number): number | undefined => {
            const value = stringOption(name);
            if (value === undefined) return undefined;
            const parsed = Number(value);
            if (!Number.isInteger(parsed) || parsed < minimum) die(`--${name} 需要不小于 ${minimum} 的整数：${arg}`);
            return parsed;
        };

        let value = integerOption("random", 1);
        if (value !== undefined) {
            options.random = value;
            continue;
        }
        value = integerOption("seed", 0);
        if (value !== undefined) {
            options.seed = value >>> 0;
            continue;
        }
        value = integerOption("depth", 0);
        if (value !== undefined) {
            options.depth = value;
            continue;
        }
        value = integerOption("max-children", 1);
        if (value !== undefined) {
            options.maxChildren = value;
            continue;
        }
        value = integerOption("max-refs", 1);
        if (value !== undefined) {
            options.maxRefs = value;
            continue;
        }
        value = integerOption("limit", 1);
        if (value !== undefined) {
            options.limit = value;
            continue;
        }
        const direction = stringOption("direction");
        if (direction !== undefined) {
            if (direction !== "in" && direction !== "out" && direction !== "both") {
                die(`--direction 只能是 in/out/both：${arg}`);
            }
            options.direction = direction;
            continue;
        }
        const scope = stringOption("scope");
        if (scope !== undefined) {
            if (scope !== "module" && scope !== "function" && scope !== "all") {
                die(`--scope 只能是 module/function/all：${arg}`);
            }
            options.scope = scope;
            continue;
        }
        const config = stringOption("config");
        if (config !== undefined) {
            options.config = config;
            continue;
        }
        if (arg.startsWith("-")) die(`未知参数：${arg}`);
        if (options.pattern) die(`只能给一个名字模式：${arg}`);
        options.pattern = arg;
    }
    if (!options.random && !options.pattern) die("需要符号名模式，或使用 --random=N");
    return options;
}

function toWords(text: string): string {
    return text
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
        .replace(/[^A-Za-z0-9]+/g, " ")
        .trim();
}

function buildMatcher(pattern: string): (name: string) => boolean {
    const plainIdentifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(pattern);
    const source = plainIdentifier ? toWords(pattern) : pattern;
    const regex = new RegExp(`(?<![A-Za-z0-9])(?:${source})(?![A-Za-z0-9])`, "i");
    return (name) => regex.test(name) || regex.test(toWords(name));
}

function mulberry32(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function scopeOfDeclaration(node: ts.Node): Scope {
    let current: ts.Node | undefined = node.parent;
    while (current) {
        if (ts.isSourceFile(current)) return "module";
        if (ts.isFunctionLike(current)) return "function";
        current = current.parent;
    }
    return "block";
}

function declarationKind(node: ts.Node): string {
    if (ts.isVariableDeclaration(node)) return "var";
    if (ts.isFunctionDeclaration(node)) return "function";
    if (ts.isMethodDeclaration(node)) return "method";
    if (ts.isClassDeclaration(node)) return "class";
    if (ts.isInterfaceDeclaration(node)) return "interface";
    if (ts.isTypeAliasDeclaration(node)) return "type";
    if (ts.isEnumDeclaration(node)) return "enum";
    return "other";
}

function isCallableVariable(node: ts.VariableDeclaration): boolean {
    const init = node.initializer;
    if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) return true;
    return !!node.type && (ts.isFunctionTypeNode(node.type) || ts.isConstructorTypeNode(node.type));
}

function isProjectFile(file: string): boolean {
    return (
        file.startsWith(repoRoot + path.sep) &&
        !file.includes(`${path.sep}node_modules${path.sep}`) &&
        !file.endsWith(".d.ts")
    );
}

function nodeAtPosition(sourceFile: ts.SourceFile, position: number): ts.Node | undefined {
    let found: ts.Node | undefined;
    const visit = (node: ts.Node) => {
        if (position < node.getFullStart() || position >= node.getEnd()) return;
        found = node;
        ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return found;
}

function isImportOrExport(node: ts.Node | undefined): boolean {
    let current = node;
    while (current) {
        if (
            ts.isImportSpecifier(current) ||
            ts.isImportClause(current) ||
            ts.isNamespaceImport(current) ||
            ts.isExportSpecifier(current)
        ) {
            return true;
        }
        if (ts.isSourceFile(current)) return false;
        current = current.parent;
    }
    return false;
}

function findEnclosingFunction(sourceFile: ts.SourceFile, position: number): ts.Node | undefined {
    let found: ts.Node | undefined;
    const visit = (node: ts.Node) => {
        if (position < node.getFullStart() || position >= node.getEnd()) return;
        if (ts.isFunctionLike(node)) found = node;
        ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return found;
}

function lineSnippet(sourceFile: ts.SourceFile, position: number): string {
    const line = sourceFile.getLineAndCharacterOfPosition(position).line;
    const starts = sourceFile.getLineStarts();
    const end = starts[line + 1] ?? sourceFile.text.length;
    let text = sourceFile.text.slice(starts[line], end).trim();
    if (text.length > 120) text = `${text.slice(0, 117)}...`;
    return text;
}

function enclosingLabel(sourceFile: ts.SourceFile, position: number): string {
    const fn = findEnclosingFunction(sourceFile, position);
    if (!fn) return "module";
    let name = "";
    if ((ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) && fn.name) {
        name = fn.name.getText(sourceFile);
    } else if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) {
        const parent = fn.parent;
        if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) name = parent.name.text;
        else if (ts.isPropertyAssignment(parent)) name = parent.name.getText(sourceFile);
        else if (ts.isCallExpression(parent)) name = parent.expression.getText(sourceFile).slice(0, 40);
    }
    const line = sourceFile.getLineAndCharacterOfPosition(fn.getStart(sourceFile)).line + 1;
    return `${name || "匿名函数"}@${line}`;
}

function main() {
    const options = parseArgs(process.argv.slice(2));
    const matchesName = buildMatcher(options.pattern);
    const configPath = path.resolve(repoRoot, options.config);
    const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
    if (configFile.error) die(ts.flattenDiagnosticMessageText(configFile.error.messageText, "\n"));
    const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, path.dirname(configPath));

    const snapshots = new Map<string, ts.IScriptSnapshot | undefined>();
    const host: ts.LanguageServiceHost = {
        getScriptFileNames: () => parsed.fileNames,
        getScriptVersion: () => "0",
        getScriptSnapshot: (fileName) => {
            if (!snapshots.has(fileName)) {
                const text = ts.sys.readFile(fileName);
                snapshots.set(fileName, text === undefined ? undefined : ts.ScriptSnapshot.fromString(text));
            }
            return snapshots.get(fileName);
        },
        getCurrentDirectory: () => repoRoot,
        getCompilationSettings: () => parsed.options,
        getDefaultLibFileName: (compilerOptions) => ts.getDefaultLibFilePath(compilerOptions),
        fileExists: ts.sys.fileExists,
        readFile: ts.sys.readFile,
        readDirectory: ts.sys.readDirectory,
        directoryExists: ts.sys.directoryExists,
        getDirectories: ts.sys.getDirectories,
        getNewLine: () => ts.sys.newLine,
        useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
        getScriptKind: (fileName) => {
            if (fileName.endsWith(".tsx")) return ts.ScriptKind.TSX;
            if (fileName.endsWith(".jsx")) return ts.ScriptKind.JSX;
            if (fileName.endsWith(".js")) return ts.ScriptKind.JS;
            if (fileName.endsWith(".json")) return ts.ScriptKind.JSON;
            return ts.ScriptKind.TS;
        },
    };
    const languageService = ts.createLanguageService(host);
    const program = languageService.getProgram();
    if (!program) die("无法创建 TypeScript program");
    const checker = program.getTypeChecker();
    const targetDir = path.join(path.dirname(configPath), "src") + path.sep;

    const declarations = new Map<ts.Symbol, Declaration>();

    const addDeclaration = (nameNode: ts.Identifier, node: ts.Node) => {
        const symbol = checker.getSymbolAtLocation(nameNode);
        if (!symbol || declarations.has(symbol)) return;
        const sourceFile = nameNode.getSourceFile();
        declarations.set(symbol, {
            name: nameNode.text,
            kind: declarationKind(node),
            file: sourceFile.fileName,
            pos: nameNode.getStart(sourceFile),
            line: sourceFile.getLineAndCharacterOfPosition(nameNode.getStart(sourceFile)).line + 1,
            scope: scopeOfDeclaration(node),
            callable:
                ts.isFunctionDeclaration(node) ||
                ts.isMethodDeclaration(node) ||
                ts.isClassDeclaration(node) ||
                (ts.isVariableDeclaration(node) && isCallableVariable(node)),
        });
    };

    const collectDeclarations = (node: ts.Node, sourceFile: ts.SourceFile) => {
        if (!sourceFile.fileName.startsWith(targetDir)) return;
        if (ts.isVariableDeclaration(node) && node.name) {
            if (ts.isIdentifier(node.name)) {
                addDeclaration(node.name, node);
            } else {
                const collectBinding = (bindingName: ts.BindingName) => {
                    if (ts.isIdentifier(bindingName)) {
                        addDeclaration(bindingName, node);
                    } else if (ts.isObjectBindingPattern(bindingName) || ts.isArrayBindingPattern(bindingName)) {
                        for (const element of bindingName.elements) {
                            if (ts.isBindingElement(element)) collectBinding(element.name);
                        }
                    }
                };
                collectBinding(node.name);
            }
        } else if (
            (ts.isFunctionDeclaration(node) ||
                ts.isMethodDeclaration(node) ||
                ts.isClassDeclaration(node) ||
                ts.isInterfaceDeclaration(node) ||
                ts.isTypeAliasDeclaration(node) ||
                ts.isEnumDeclaration(node)) &&
            node.name &&
            ts.isIdentifier(node.name)
        ) {
            addDeclaration(node.name, node);
        }
        ts.forEachChild(node, (child) => collectDeclarations(child, sourceFile));
    };

    for (const sourceFile of program.getSourceFiles()) {
        if (sourceFile.fileName.startsWith(targetDir)) collectDeclarations(sourceFile, sourceFile);
    }

    const inScope = (declaration: Declaration) => options.scope === "all" || declaration.scope === options.scope;

    let candidates = [...declarations.values()]
        .filter((declaration) => inScope(declaration))
        .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
    if (options.pattern) candidates = candidates.filter((declaration) => matchesName(declaration.name));

    let selected: Declaration[];
    if (options.random > 0) {
        candidates = candidates.filter(
            (declaration) =>
                declaration.kind === "var" ||
                declaration.kind === "function" ||
                declaration.kind === "method" ||
                declaration.kind === "class",
        );
        if (!candidates.length) die("没有匹配的声明");
        const random = mulberry32(options.seed);
        for (let i = candidates.length - 1; i > 0; i--) {
            const j = Math.floor(random() * (i + 1));
            [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
        }
        selected = candidates.slice(0, options.random);
    } else {
        selected = candidates.slice(0, options.limit);
        if (!selected.length) die(`没有匹配的声明：${options.pattern}`);
        if (candidates.length > options.limit) {
            console.log(`匹配 ${candidates.length} 个，只显示前 ${options.limit} 个（--limit 调整）`);
        }
    }

    const formatFile = (file: string) => path.relative(repoRoot, file);
    const lineOf = (file: string, position: number) => {
        const sourceFile = program.getSourceFile(file);
        return sourceFile ? sourceFile.getLineAndCharacterOfPosition(position).line + 1 : 1;
    };
    const itemKey = (item: ts.CallHierarchyItem) => `${item.file}:${item.selectionSpan.start}`;
    const formatItem = (item: ts.CallHierarchyItem) => {
        const name =
            item.kind === "module"
                ? `[module] ${path.basename(item.file)}`
                : item.containerName
                  ? `${item.containerName}.${item.name}`
                  : item.name;
        return `${name}  ${formatFile(item.file)}:${lineOf(item.file, item.selectionSpan.start)}`;
    };
    const callSites = (file: string, spans: readonly ts.TextSpan[]): number[] => {
        const sourceFile = program.getSourceFile(file);
        if (!sourceFile) return [];
        const lines = new Set<number>();
        for (const span of spans) lines.add(sourceFile.getLineAndCharacterOfPosition(span.start).line + 1);
        return [...lines].sort((a, b) => a - b);
    };

    const buildNode = (
        item: ts.CallHierarchyItem,
        direction: "in" | "out",
        depth: number,
        ancestors: Set<string>,
        sites: number[] = [],
    ): TreeNode => {
        const key = itemKey(item);
        const node: TreeNode = { item, callSites: sites, children: [], cycle: false, truncated: 0 };
        if (depth <= 0) return node;
        if (ancestors.has(key)) {
            node.cycle = true;
            return node;
        }
        const nextAncestors = new Set(ancestors);
        nextAncestors.add(key);
        const grouped = new Map<string, { item: ts.CallHierarchyItem; sites: Set<number> }>();
        const calls: Array<{ item: ts.CallHierarchyItem; sites: number[] }> =
            direction === "in"
                ? languageService
                      .provideCallHierarchyIncomingCalls(item.file, item.selectionSpan.start)
                      .map((call) => ({
                          item: call.from,
                          sites: callSites(call.from.file, call.fromSpans),
                      }))
                : languageService
                      .provideCallHierarchyOutgoingCalls(item.file, item.selectionSpan.start)
                      .map((call) => ({ item: call.to, sites: callSites(item.file, call.fromSpans) }));
        for (const call of calls) {
            const child = call.item;
            if (!isProjectFile(child.file) || itemKey(child) === key) continue;
            const existing = grouped.get(itemKey(child));
            if (existing) {
                for (const line of call.sites) existing.sites.add(line);
            } else {
                grouped.set(itemKey(child), { item: child, sites: new Set(call.sites) });
            }
        }
        const entries = [...grouped.values()].sort((a, b) => {
            const fileCompare = a.item.file.localeCompare(b.item.file);
            if (fileCompare !== 0) return fileCompare;
            return a.item.selectionSpan.start - b.item.selectionSpan.start;
        });
        node.truncated = Math.max(0, entries.length - options.maxChildren);
        for (const entry of entries.slice(0, options.maxChildren)) {
            node.children.push(
                buildNode(
                    entry.item,
                    direction,
                    depth - 1,
                    nextAncestors,
                    [...entry.sites].sort((a, b) => a - b),
                ),
            );
        }
        return node;
    };

    const referencesFor = (declaration: Declaration): { items: ReferenceInfo[]; total: number } => {
        const refs = languageService.getReferencesAtPosition(declaration.file, declaration.pos) ?? [];
        const seen = new Set<string>();
        const result: ReferenceInfo[] = [];
        for (const ref of refs) {
            if (!isProjectFile(ref.fileName)) continue;
            if (ref.fileName === declaration.file && ref.textSpan.start === declaration.pos) continue;
            const sourceFile = program.getSourceFile(ref.fileName);
            if (!sourceFile) continue;
            const line = sourceFile.getLineAndCharacterOfPosition(ref.textSpan.start).line + 1;
            const key = `${ref.fileName}:${line}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const node = nodeAtPosition(sourceFile, ref.textSpan.start);
            if (isImportOrExport(node)) continue;
            result.push({
                file: ref.fileName,
                line,
                context: enclosingLabel(sourceFile, ref.textSpan.start),
                snippet: lineSnippet(sourceFile, ref.textSpan.start),
            });
        }
        const sorted = result.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
        return { items: sorted.slice(0, options.maxRefs), total: sorted.length };
    };

    const treeToJson = (node: TreeNode): object => ({
        name: node.item.name,
        kind: node.item.kind,
        containerName: node.item.containerName,
        file: formatFile(node.item.file),
        line: lineOf(node.item.file, node.item.selectionSpan.start),
        callSites: node.callSites.slice(0, 5),
        cycle: node.cycle,
        truncated: node.truncated,
        children: node.children.map(treeToJson),
    });

    const printNode = (node: TreeNode, direction: "in" | "out", indent: number) => {
        const arrow = direction === "in" ? "←" : "→";
        const siteText = node.callSites.length
            ? `  @${node.callSites.slice(0, 3).join(",")}${node.callSites.length > 3 ? "..." : ""}`
            : "";
        const cycleText = node.cycle ? "  [cycle]" : "";
        console.log(`${"  ".repeat(indent)}${arrow} ${formatItem(node.item)}${siteText}${cycleText}`);
        for (const child of node.children) printNode(child, direction, indent + 1);
        if (node.truncated) console.log(`${"  ".repeat(indent + 1)}… 还有 ${node.truncated} 个`);
    };

    const results = selected.map((declaration) => {
        const prepared = languageService.prepareCallHierarchy(declaration.file, declaration.pos);
        const item = Array.isArray(prepared) ? prepared[0] : prepared;
        const callers =
            item && options.direction !== "out" ? buildNode(item, "in", options.depth, new Set()) : undefined;
        const callees =
            item && options.direction !== "in" ? buildNode(item, "out", options.depth, new Set()) : undefined;
        const references = item && !options.showRefs ? { items: [], total: 0 } : referencesFor(declaration);
        return { declaration, item, callers, callees, references };
    });

    if (options.json) {
        console.log(
            JSON.stringify(
                {
                    seed: options.random ? options.seed : undefined,
                    pattern: options.pattern || undefined,
                    matched: candidates.length,
                    symbols: results.map((result) => ({
                        name: result.declaration.name,
                        kind: result.declaration.kind,
                        scope: result.declaration.scope,
                        file: formatFile(result.declaration.file),
                        line: result.declaration.line,
                        callable: !!result.item,
                        callers: result.callers ? treeToJson(result.callers) : null,
                        callees: result.callees ? treeToJson(result.callees) : null,
                        referenceTotal: result.references.total,
                        references: result.references.items.map((ref) => ({
                            file: formatFile(ref.file),
                            line: ref.line,
                            context: ref.context,
                            snippet: ref.snippet,
                        })),
                    })),
                },
                null,
                4,
            ),
        );
        return;
    }

    if (options.random) console.log(`seed=${options.seed}`);
    for (const result of results) {
        const { declaration } = result;
        console.log(
            `\n=== ${declaration.name}  ${formatFile(declaration.file)}:${declaration.line}  ` +
                `${declaration.kind} (${declaration.scope})`,
        );
        if (!result.item) {
            console.log("（不可调用，显示引用）");
            if (!result.references.items.length) console.log("  （没有引用）");
            for (const ref of result.references.items) {
                console.log(`  ${formatFile(ref.file)}:${ref.line}  [${ref.context}]  ${ref.snippet}`);
            }
            if (result.references.total > result.references.items.length) {
                console.log(`  … 还有 ${result.references.total - result.references.items.length} 处引用`);
            }
            continue;
        }
        if (result.callers) {
            console.log("callers:");
            if (!result.callers.children.length) {
                console.log(options.depth === 0 ? "  （depth=0，未展开）" : "  （无）");
            }
            for (const child of result.callers.children) printNode(child, "in", 1);
            if (result.callers.truncated) console.log(`  … 还有 ${result.callers.truncated} 个`);
        }
        if (result.callees) {
            console.log("callees:");
            if (!result.callees.children.length) {
                console.log(options.depth === 0 ? "  （depth=0，未展开）" : "  （无）");
            }
            for (const child of result.callees.children) printNode(child, "out", 1);
            if (result.callees.truncated) console.log(`  … 还有 ${result.callees.truncated} 个`);
        }
        if (options.showRefs) {
            console.log("references:");
            if (!result.references.items.length) console.log("  （没有引用）");
            for (const ref of result.references.items) {
                console.log(`  ${formatFile(ref.file)}:${ref.line}  [${ref.context}]  ${ref.snippet}`);
            }
            if (result.references.total > result.references.items.length) {
                console.log(`  … 还有 ${result.references.total - result.references.items.length} 处引用`);
            }
        }
    }
}

main();
