/**
 * 按名字模式查看符号的声明/引用位置，并把相近的行聚成区间。
 *
 * 用来判断一组功能代码是否被拆散：例如 `pnpm ref:map lock` 会列出所有名字含
 * lock 的变量/函数/类/接口/类型/枚举，以及每个符号的引用聚簇和整个功能的区间分布。
 *
 * 用法：
 *   pnpm ref:map lock
 *   pnpm ref:map "lock|fingerprint" --gap=80
 *   pnpm ref:map "^lockScreen$" --json
 *
 * 参数：
 *   <pattern>              必填，符号名的正则（默认忽略大小写）
 *   --gap=N                相邻引用间隔不超过 N 行就并入同一区间，默认 80
 *   --min-span=N           只显示在某个文件中跨度至少 N 行的符号
 *   --min-clusters=N       只显示至少分成 N 个区间的符号
 *   --case-sensitive       区分大小写
 *   --json                 JSON 输出
 *   --config=<path>        tsconfig，默认 desktop/official/tsconfig.json
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

interface Occurrence {
    file: string;
    pos: number;
    line: number;
    kind: "decl" | "ref";
    symbol: string;
}

interface Cluster {
    start: number;
    end: number;
    occurrences: Occurrence[];
}

interface Options {
    pattern: string;
    gap: number;
    minSpan: number;
    minClusters: number;
    caseSensitive: boolean;
    json: boolean;
    config: string;
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** 把标识符拆成词：stateLock → "state Lock"，clock 保持一个词 */
function toWords(text: string): string {
    return text
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
        .replace(/[^A-Za-z0-9]+/g, " ")
        .trim();
}

function buildMatcher(pattern: string, caseSensitive: boolean): (name: string) => boolean {
    const plainIdentifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(pattern);
    const source = plainIdentifier ? toWords(pattern) : pattern;
    const regex = new RegExp(`(?<![A-Za-z0-9])(?:${source})(?![A-Za-z0-9])`, caseSensitive ? "" : "i");
    return (name) => regex.test(name) || regex.test(toWords(name));
}

function die(message: string): never {
    console.error(message);
    process.exit(2);
}

function parseArgs(argv: string[]): Options {
    const options: Options = {
        pattern: "",
        gap: 80,
        minSpan: 0,
        minClusters: 1,
        caseSensitive: false,
        json: false,
        config: "desktop/official/tsconfig.json",
    };
    for (const arg of argv) {
        if (arg === "--help" || arg === "-h") {
            console.log("用法见 script/ref_map/map.ts 顶部注释");
            process.exit(0);
        }
        if (arg === "--json") {
            options.json = true;
            continue;
        }
        if (arg === "--case-sensitive") {
            options.caseSensitive = true;
            continue;
        }
        if (arg.startsWith("--gap=")) {
            const value = Number(arg.slice("--gap=".length));
            if (!Number.isInteger(value) || value < 0) die(`--gap 需要非负整数：${arg}`);
            options.gap = value;
            continue;
        }
        if (arg.startsWith("--min-span=")) {
            const value = Number(arg.slice("--min-span=".length));
            if (!Number.isInteger(value) || value < 0) die(`--min-span 需要非负整数：${arg}`);
            options.minSpan = value;
            continue;
        }
        if (arg.startsWith("--min-clusters=")) {
            const value = Number(arg.slice("--min-clusters=".length));
            if (!Number.isInteger(value) || value < 1) die(`--min-clusters 需要正整数：${arg}`);
            options.minClusters = value;
            continue;
        }
        if (arg.startsWith("--config=")) {
            options.config = arg.slice("--config=".length);
            continue;
        }
        if (arg.startsWith("-")) die(`未知参数：${arg}`);
        if (options.pattern) die(`只能给一个名字模式：${arg}`);
        options.pattern = arg;
    }
    if (!options.pattern) die("需要符号名模式，例如：pnpm ref:map lock");
    return options;
}

function makeOccurrence(
    sourceFile: ts.SourceFile,
    node: ts.Node,
    kind: Occurrence["kind"],
    symbol: string,
): Occurrence {
    const pos = node.getStart(sourceFile);
    return {
        file: sourceFile.fileName,
        pos,
        line: sourceFile.getLineAndCharacterOfPosition(pos).line + 1,
        kind,
        symbol,
    };
}

function declarationKind(node: ts.Node): string {
    if (ts.isVariableDeclaration(node)) return "var";
    if (ts.isFunctionDeclaration(node)) return "function";
    if (ts.isClassDeclaration(node)) return "class";
    if (ts.isInterfaceDeclaration(node)) return "interface";
    if (ts.isTypeAliasDeclaration(node)) return "type";
    if (ts.isEnumDeclaration(node)) return "enum";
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
    if (ts.isInterfaceDeclaration(parent) && parent.name === node) return false;
    if (ts.isTypeAliasDeclaration(parent) && parent.name === node) return false;
    if (ts.isEnumDeclaration(parent) && parent.name === node) return false;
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

function clusterLines(occurrences: Occurrence[], gap: number): Cluster[] {
    const sorted = [...occurrences].sort((a, b) => a.line - b.line);
    const clusters: Cluster[] = [];
    for (const occurrence of sorted) {
        const current = clusters.at(-1);
        if (!current) {
            clusters.push({ start: occurrence.line, end: occurrence.line, occurrences: [occurrence] });
            continue;
        }
        if (occurrence.line - current.end <= gap) {
            current.end = occurrence.line;
            current.occurrences.push(occurrence);
            continue;
        }
        clusters.push({ start: occurrence.line, end: occurrence.line, occurrences: [occurrence] });
    }
    return clusters;
}

function groupByFile(occurrences: Occurrence[]): Map<string, Occurrence[]> {
    const byFile = new Map<string, Occurrence[]>();
    for (const occurrence of occurrences) {
        const list = byFile.get(occurrence.file) ?? [];
        list.push(occurrence);
        byFile.set(occurrence.file, list);
    }
    return byFile;
}

function main() {
    const options = parseArgs(process.argv.slice(2));
    const flags = options.caseSensitive ? "" : "i";
    let matches: (name: string) => boolean;
    try {
        matches = buildMatcher(options.pattern, options.caseSensitive);
    } catch {
        die(`名字模式不是合法正则：${options.pattern}`);
    }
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

    interface SymbolInfo {
        name: string;
        kind: string;
        decls: Occurrence[];
        refs: Occurrence[];
    }

    const targets = new Map<ts.Symbol, SymbolInfo>();

    const addDeclaration = (nameNode: ts.Identifier, node: ts.Node) => {
        if (!matches(nameNode.text)) return;
        const symbol = checker.getSymbolAtLocation(nameNode);
        if (!symbol) return;
        const sourceFile = nameNode.getSourceFile();
        const existing = targets.get(symbol);
        if (existing) {
            existing.decls.push(makeOccurrence(sourceFile, nameNode, "decl", existing.name));
            return;
        }
        targets.set(symbol, {
            name: nameNode.text,
            kind: declarationKind(node),
            decls: [makeOccurrence(sourceFile, nameNode, "decl", nameNode.text)],
            refs: [],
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
                ts.isClassDeclaration(node) ||
                ts.isInterfaceDeclaration(node) ||
                ts.isTypeAliasDeclaration(node) ||
                ts.isEnumDeclaration(node)) &&
            node.name
        ) {
            addDeclaration(node.name, node);
        }
        ts.forEachChild(node, (child) => collectDeclarations(child, sourceFile));
    };

    for (const sourceFile of projectFiles) {
        if (sourceFile.fileName.startsWith(targetDir)) collectDeclarations(sourceFile, sourceFile);
    }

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
                if (target) target.refs.push(makeOccurrence(sourceFile, node, "ref", target.name));
            }
            ts.forEachChild(node, walk);
        };
        walk(sourceFile);
    }

    const formatFile = (file: string) => path.relative(repoRoot, file);
    const formatLocation = (file: string, line: number) => `${formatFile(file)}:${line}`;

    const rows = [...targets.values()]
        .map((info) => {
            const byFile = groupByFile([...info.decls, ...info.refs]);
            let span = 0;
            let clusterCount = 0;
            const fileClusters: Array<{ file: string; clusters: Cluster[] }> = [];
            for (const [file, occurrences] of byFile) {
                const clusters = clusterLines(occurrences, options.gap);
                const fileSpan =
                    occurrences.reduce((max, occurrence) => Math.max(max, occurrence.line), 0) -
                    occurrences.reduce((min, occurrence) => Math.min(min, occurrence.line), Number.POSITIVE_INFINITY);
                span = Math.max(span, fileSpan);
                clusterCount = Math.max(clusterCount, clusters.length);
                fileClusters.push({ file, clusters });
            }
            return { info, span, clusterCount, fileClusters };
        })
        .filter((row) => row.span >= options.minSpan)
        .filter((row) => row.clusterCount >= options.minClusters)
        .sort((a, b) => {
            if (a.span !== b.span) return b.span - a.span;
            return a.info.name.localeCompare(b.info.name);
        });

    if (options.json) {
        console.log(
            JSON.stringify(
                rows.map((row) => ({
                    name: row.info.name,
                    kind: row.info.kind,
                    refs: row.info.refs.length,
                    span: row.span,
                    maxClusters: row.clusterCount,
                    files: row.fileClusters.map((entry) => ({
                        file: formatFile(entry.file),
                        clusters: entry.clusters.map((cluster) => ({
                            start: cluster.start,
                            end: cluster.end,
                            count: cluster.occurrences.length,
                            declarations: cluster.occurrences
                                .filter((occurrence) => occurrence.kind === "decl")
                                .map((occurrence) => occurrence.symbol),
                        })),
                    })),
                })),
                null,
                4,
            ),
        );
        return;
    }

    console.log(`模式 /${options.pattern}/${flags || ""}，gap=${options.gap} 行：匹配 ${rows.length} 个符号`);
    if (rows.length === 0) return;

    for (const row of rows) {
        const refs = row.info.refs.length;
        const clusterText = row.fileClusters
            .map((entry) => {
                const ranges = entry.clusters
                    .map((cluster) => {
                        const hasDecl = cluster.occurrences.some((occurrence) => occurrence.kind === "decl");
                        const range =
                            cluster.start === cluster.end ? `${cluster.start}` : `${cluster.start}-${cluster.end}`;
                        return `${range}${hasDecl ? "*" : ""}(${cluster.occurrences.length})`;
                    })
                    .join(", ");
                return row.fileClusters.length > 1 ? `${formatFile(entry.file)}: ${ranges}` : ranges;
            })
            .join(" | ");
        const first = row.info.decls[0] ?? row.info.refs[0];
        const location = first ? formatLocation(first.file, first.line) : "?";
        console.log(
            `${location}\t${row.info.name}\t${row.info.kind}\trefs=${refs}\tspan=${row.span}\tclusters=${row.clusterCount}\t${clusterText}`,
        );
    }

    // 整个名字模式的区间分布：把匹配到的所有符号的声明和引用放在一起聚类
    const allOccurrences = rows.flatMap((row) => [...row.info.decls, ...row.info.refs]);
    const featureFiles = groupByFile(allOccurrences);
    console.log("\n按文件聚合（* 表示区间内含声明）：");
    const fileEntries = [...featureFiles.entries()]
        .map(([file, occurrences]) => {
            const clusters = clusterLines(occurrences, options.gap);
            const span =
                Math.max(...occurrences.map((occurrence) => occurrence.line)) -
                Math.min(...occurrences.map((occurrence) => occurrence.line));
            return { file, clusters, span };
        })
        .sort((a, b) => b.span - a.span || a.file.localeCompare(b.file));

    for (const entry of fileEntries) {
        console.log(`${formatFile(entry.file)}\t跨度 ${entry.span} 行 / ${entry.clusters.length} 个区间`);
        for (const cluster of entry.clusters) {
            const names = [...new Set(cluster.occurrences.map((occurrence) => occurrence.symbol))];
            const hasDecl = cluster.occurrences.some((occurrence) => occurrence.kind === "decl");
            const range = cluster.start === cluster.end ? `${cluster.start}` : `${cluster.start}-${cluster.end}`;
            const shown = names.slice(0, 6).join(", ") + (names.length > 6 ? ` 等 ${names.length} 个` : "");
            console.log(`  ${range}${hasDecl ? "*" : ""}\t${shown}`);
        }
    }
}

main();
