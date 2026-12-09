/**
 * 全局内聚度报告：统计每个符号的引用聚簇、跨度、集中度，以及文件级和区间级内聚情况。
 *
 * 集中度 = 最大引用聚簇内的引用数 / 同文件内引用数。
 * 引用越集中在少数区域，集中度越高；再用文件级加权平均和远距离相似区间找分散代码。
 *
 * 用法：
 *   pnpm cohesion
 *   pnpm cohesion --top=40 --min-refs=3
 *   pnpm cohesion --file=main.ts --json
 *
 * 参数：
 *   --gap=N             引用聚簇间隔，默认 80 行
 *   --scope=module|function|all  统计范围，默认 module（只看模块级声明）
 *   --min-refs=N        参与统计的最少引用数，默认 3
 *   --hub-refs=N        引用数超过该值的符号视为全局基础设施，不参与分散排名，默认 60
 *   --window=N          区间相似度的窗口大小，默认 150 行
 *   --min-distance=N    只报告相距至少 N 行的区间，默认 900
 *   --min-similarity=N  区间相似度阈值，默认 0.10
 *   --top=N             分散符号和相似区间的输出条数，默认 30
 *   --file=<substr>     只看路径包含该字符串的文件
 *   --max-df=N          区间相似度里排除出现在超过 N 个窗口的符号，默认 8
 *   --no-regions        不计算远距离相似区间
 *   --json              JSON 输出
 *   --config=<path>     tsconfig，默认 desktop/official/tsconfig.json
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

interface Occurrence {
    file: string;
    line: number;
    kind: "decl" | "ref";
    symbol: string;
}

interface Cluster {
    start: number;
    end: number;
    occurrences: Occurrence[];
}

interface SymbolInfo {
    name: string;
    kind: string;
    scope: Scope;
    decls: Occurrence[];
    refs: Occurrence[];
}

interface SymbolRow {
    info: SymbolInfo;
    refs: number;
    internalRefs: number;
    clusters: number;
    span: number;
    concentration: number;
    scatteredRefs: number;
    fileCount: number;
    hub: boolean;
}

interface WindowInfo {
    file: string;
    start: number;
    end: number;
    symbols: Set<string>;
}

interface RegionPair {
    file: string;
    aStart: number;
    aEnd: number;
    bStart: number;
    bEnd: number;
    similarity: number;
    shared: string[];
}

interface MergedPair {
    file: string;
    aStart: number;
    aEnd: number;
    bStart: number;
    bEnd: number;
    similarity: number;
    shared: Set<string>;
}

type Scope = "module" | "function" | "block";

interface Options {
    config: string;
    gap: number;
    scope: "module" | "function" | "all";
    minRefs: number;
    hubRefs: number;
    window: number;
    minDistance: number;
    minSimilarity: number;
    top: number;
    file: string;
    maxDf: number;
    noRegions: boolean;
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
        gap: 80,
        scope: "module",
        minRefs: 3,
        hubRefs: 60,
        window: 150,
        minDistance: 900,
        minSimilarity: 0.1,
        top: 30,
        file: "",
        maxDf: 8,
        noRegions: false,
        json: false,
    };
    for (const arg of argv) {
        if (arg === "--help" || arg === "-h") {
            console.log("用法见 script/cohesion/report.ts 顶部注释");
            process.exit(0);
        }
        if (arg === "--no-regions") {
            options.noRegions = true;
            continue;
        }
        if (arg === "--json") {
            options.json = true;
            continue;
        }
        const integerOption = (name: string, minimum: number): number | undefined => {
            if (!arg.startsWith(`--${name}=`)) return undefined;
            const value = Number(arg.slice(name.length + 3));
            if (!Number.isInteger(value) || value < minimum) die(`--${name} 需要不小于 ${minimum} 的整数：${arg}`);
            return value;
        };
        const stringOption = (name: string): string | undefined => {
            if (!arg.startsWith(`--${name}=`)) return undefined;
            return arg.slice(name.length + 3);
        };
        const scopeValue = stringOption("scope");
        if (scopeValue !== undefined) {
            if (scopeValue !== "module" && scopeValue !== "function" && scopeValue !== "all") {
                die(`--scope 只能是 module/function/all：${arg}`);
            }
            options.scope = scopeValue;
            continue;
        }
        let value = integerOption("gap", 0);
        if (value !== undefined) {
            options.gap = value;
            continue;
        }
        value = integerOption("min-refs", 1);
        if (value !== undefined) {
            options.minRefs = value;
            continue;
        }
        value = integerOption("hub-refs", 1);
        if (value !== undefined) {
            options.hubRefs = value;
            continue;
        }
        value = integerOption("window", 50);
        if (value !== undefined) {
            options.window = value;
            continue;
        }
        value = integerOption("min-distance", 0);
        if (value !== undefined) {
            options.minDistance = value;
            continue;
        }
        value = integerOption("top", 1);
        if (value !== undefined) {
            options.top = value;
            continue;
        }
        value = integerOption("max-df", 1);
        if (value !== undefined) {
            options.maxDf = value;
            continue;
        }
        const similarity = stringOption("min-similarity");
        if (similarity !== undefined) {
            const parsed = Number(similarity);
            if (!Number.isFinite(parsed) || parsed < 0) die(`--min-similarity 需要非负数：${arg}`);
            options.minSimilarity = parsed;
            continue;
        }
        const file = stringOption("file");
        if (file !== undefined) {
            options.file = file;
            continue;
        }
        const config = stringOption("config");
        if (config !== undefined) {
            options.config = config;
            continue;
        }
        die(`未知参数：${arg}`);
    }
    return options;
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

function clusterOccurrences(occurrences: Occurrence[], gap: number): Cluster[] {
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

function createOccurrence(
    sourceFile: ts.SourceFile,
    node: ts.Node,
    kind: Occurrence["kind"],
    symbol: string,
): Occurrence {
    return {
        file: sourceFile.fileName,
        line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
        kind,
        symbol,
    };
}

function main() {
    const options = parseArgs(process.argv.slice(2));
    const configPath = path.resolve(repoRoot, options.config);
    const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
    if (configFile.error) die(ts.flattenDiagnosticMessageText(configFile.error.messageText, "\n"));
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

    const targets = new Map<ts.Symbol, SymbolInfo>();

    const addDeclaration = (nameNode: ts.Identifier, node: ts.Node) => {
        const symbol = checker.getSymbolAtLocation(nameNode);
        if (!symbol) return;
        const existing = targets.get(symbol);
        if (existing) {
            existing.decls.push(createOccurrence(nameNode.getSourceFile(), nameNode, "decl", existing.name));
            return;
        }
        targets.set(symbol, {
            name: nameNode.text,
            kind: declarationKind(node),
            scope: scopeOfDeclaration(node),
            decls: [createOccurrence(nameNode.getSourceFile(), nameNode, "decl", nameNode.text)],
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
        if (symbol.flags & ts.SymbolFlags.Alias) return checker.getAliasedSymbol(symbol);
        return symbol;
    };

    for (const sourceFile of projectFiles) {
        const walk = (node: ts.Node) => {
            if (ts.isIdentifier(node) && isReferenceName(node)) {
                const symbol = symbolForReference(node);
                const target = symbol ? targets.get(symbol) : undefined;
                if (target) target.refs.push(createOccurrence(sourceFile, node, "ref", target.name));
            }
            ts.forEachChild(node, walk);
        };
        walk(sourceFile);
    }

    const formatFile = (file: string) => path.relative(repoRoot, file);
    const matchesFile = (file: string) => !options.file || formatFile(file).includes(options.file);

    const rows: SymbolRow[] = [...targets.values()].map((info) => {
        const byFile = groupByFile([...info.decls, ...info.refs]);
        const declarationFile = info.decls[0]?.file;
        const internalRefsByFile = declarationFile
            ? info.refs.filter((occurrence) => occurrence.file === declarationFile)
            : [];
        const refClusters = clusterOccurrences(internalRefsByFile, options.gap);
        const maxClusterRefs = refClusters.reduce((max, cluster) => Math.max(max, cluster.occurrences.length), 0);
        const internalRefs = internalRefsByFile.length;
        const lines = internalRefsByFile.map((occurrence) => occurrence.line);
        const span = lines.length ? Math.max(...lines) - Math.min(...lines) : 0;
        const concentration = internalRefs === 0 ? 1 : maxClusterRefs / internalRefs;

        return {
            info,
            refs: info.refs.length,
            internalRefs,
            clusters: refClusters.length,
            span,
            concentration,
            scatteredRefs: internalRefs - maxClusterRefs,
            fileCount: byFile.size,
            hub: info.refs.length > options.hubRefs,
        };
    });

    const analyzed = rows.filter(
        (row) =>
            row.refs >= options.minRefs &&
            matchesFile(row.info.decls[0]?.file ?? "") &&
            (options.scope === "all" || row.info.scope === options.scope),
    );
    const byConcentration = analyzed.filter((row) => !row.hub);
    const concentrated = byConcentration.filter((row) => row.concentration >= 0.9).length;
    const semi = byConcentration.filter((row) => row.concentration >= 0.5 && row.concentration < 0.9).length;
    const scattered = byConcentration.filter((row) => row.concentration < 0.5).length;
    const totalInternalRefs = analyzed.reduce((sum, row) => sum + row.internalRefs, 0);
    const weightedConcentration = totalInternalRefs
        ? analyzed.reduce((sum, row) => sum + row.concentration * row.internalRefs, 0) / totalInternalRefs
        : 1;

    const sparseTop = [...byConcentration]
        .filter((row) => row.scatteredRefs > 0)
        .sort((a, b) => b.scatteredRefs * Math.log2(b.span + 2) - a.scatteredRefs * Math.log2(a.span + 2))
        .slice(0, options.top);

    const fileStats = new Map<
        string,
        {
            symbols: number;
            refs: number;
            internalRefs: number;
            concentrationSum: number;
            scattered: number;
            externalRefs: number;
        }
    >();
    for (const row of analyzed) {
        const file = row.info.decls[0]?.file;
        if (!file) continue;
        const stats = fileStats.get(file) ?? {
            symbols: 0,
            refs: 0,
            internalRefs: 0,
            concentrationSum: 0,
            scattered: 0,
            externalRefs: 0,
        };
        stats.symbols++;
        stats.refs += row.refs;
        stats.internalRefs += row.internalRefs;
        stats.concentrationSum += row.concentration * row.internalRefs;
        if (row.concentration < 0.5) stats.scattered++;
        stats.externalRefs += row.refs - row.internalRefs;
        fileStats.set(file, stats);
    }

    let regionPairs: RegionPair[] = [];
    if (!options.noRegions) {
        const windows: WindowInfo[] = [];
        const occurrencesByFile = groupByFile(rows.flatMap((row) => [...row.info.decls, ...row.info.refs]));
        for (const [file, occurrences] of occurrencesByFile) {
            if (!file.startsWith(targetDir) || !matchesFile(file)) continue;
            const sourceFile = program.getSourceFile(file);
            if (!sourceFile) continue;
            const lineCount = sourceFile.getLineAndCharacterOfPosition(sourceFile.end).line + 1;
            for (let start = 1; start <= lineCount; start += options.window) {
                const end = start + options.window - 1;
                const symbols = new Set<string>();
                for (const occurrence of occurrences) {
                    if (occurrence.line >= start && occurrence.line <= end) symbols.add(occurrence.symbol);
                }
                if (symbols.size) windows.push({ file, start, end, symbols });
            }
        }

        const documentFrequency = new Map<string, number>();
        for (const window of windows) {
            for (const symbol of window.symbols) {
                documentFrequency.set(symbol, (documentFrequency.get(symbol) ?? 0) + 1);
            }
        }
        const idf = (symbol: string) => Math.log((windows.length + 1) / ((documentFrequency.get(symbol) ?? 1) + 1)) + 1;
        const filtered = windows.map((window) => {
            const symbols = new Set(
                [...window.symbols].filter((symbol) => (documentFrequency.get(symbol) ?? 0) <= options.maxDf),
            );
            const weight = [...symbols].reduce((sum, symbol) => sum + idf(symbol), 0);
            return { ...window, symbols, weight };
        });

        const candidates: RegionPair[] = [];
        for (let i = 0; i < filtered.length; i++) {
            const a = filtered[i];
            for (let j = i + 1; j < filtered.length; j++) {
                const b = filtered[j];
                if (a.file !== b.file) continue;
                if (Math.abs(a.start - b.start) < options.minDistance) continue;
                const shared: string[] = [];
                let intersection = 0;
                const [small, large] =
                    a.symbols.size <= b.symbols.size ? [a.symbols, b.symbols] : [b.symbols, a.symbols];
                for (const symbol of small) {
                    if (large.has(symbol)) {
                        shared.push(symbol);
                        intersection += idf(symbol);
                    }
                }
                const union = a.weight + b.weight - intersection;
                if (!union) continue;
                const similarity = intersection / union;
                if (similarity < options.minSimilarity) continue;
                shared.sort((x, y) => idf(y) - idf(x));
                candidates.push({
                    file: a.file,
                    aStart: a.start,
                    aEnd: a.end,
                    bStart: b.start,
                    bEnd: b.end,
                    similarity,
                    shared,
                });
            }
        }

        const intervalDistance = (aStart: number, aEnd: number, bStart: number, bEnd: number) => {
            if (aEnd < bStart) return bStart - aEnd;
            if (bEnd < aStart) return aStart - bEnd;
            return 0;
        };
        const close = (aStart: number, aEnd: number, bStart: number, bEnd: number) =>
            intervalDistance(aStart, aEnd, bStart, bEnd) <= options.window;

        const merged: MergedPair[] = [];
        for (const candidate of candidates.sort((x, y) => y.similarity - x.similarity)) {
            let target: MergedPair | undefined;
            for (const existing of merged) {
                if (existing.file !== candidate.file) continue;
                const sameOrientation =
                    close(existing.aStart, existing.aEnd, candidate.aStart, candidate.aEnd) &&
                    close(existing.bStart, existing.bEnd, candidate.bStart, candidate.bEnd);
                const swappedOrientation =
                    close(existing.aStart, existing.aEnd, candidate.bStart, candidate.bEnd) &&
                    close(existing.bStart, existing.bEnd, candidate.aStart, candidate.aEnd);
                if (!sameOrientation && !swappedOrientation) continue;
                target = existing;
                if (sameOrientation) {
                    existing.aStart = Math.min(existing.aStart, candidate.aStart);
                    existing.aEnd = Math.max(existing.aEnd, candidate.aEnd);
                    existing.bStart = Math.min(existing.bStart, candidate.bStart);
                    existing.bEnd = Math.max(existing.bEnd, candidate.bEnd);
                } else {
                    existing.aStart = Math.min(existing.aStart, candidate.bStart);
                    existing.aEnd = Math.max(existing.aEnd, candidate.bEnd);
                    existing.bStart = Math.min(existing.bStart, candidate.aStart);
                    existing.bEnd = Math.max(existing.bEnd, candidate.aEnd);
                }
                existing.similarity = Math.max(existing.similarity, candidate.similarity);
                for (const symbol of candidate.shared) existing.shared.add(symbol);
                break;
            }
            if (target) continue;
            merged.push({
                file: candidate.file,
                aStart: candidate.aStart,
                aEnd: candidate.aEnd,
                bStart: candidate.bStart,
                bEnd: candidate.bEnd,
                similarity: candidate.similarity,
                shared: new Set(candidate.shared),
            });
        }
        regionPairs = merged
            .sort((x, y) => y.similarity - x.similarity)
            .slice(0, options.top)
            .map((pair) => ({ ...pair, shared: [...pair.shared] }));
    }

    if (options.json) {
        console.log(
            JSON.stringify(
                {
                    summary: {
                        symbols: analyzed.length,
                        weightedConcentration,
                        concentrated,
                        semi,
                        scattered,
                        hubs: analyzed.filter((row) => row.hub).length,
                    },
                    files: [...fileStats.entries()].map(([file, stats]) => ({
                        file: formatFile(file),
                        symbols: stats.symbols,
                        refs: stats.refs,
                        concentration: stats.internalRefs ? stats.concentrationSum / stats.internalRefs : 1,
                        scattered: stats.scattered,
                        externalRefs: stats.externalRefs,
                    })),
                    scatteredSymbols: sparseTop.map((row) => ({
                        name: row.info.name,
                        file: formatFile(row.info.decls[0]?.file ?? ""),
                        line: row.info.decls[0]?.line,
                        refs: row.refs,
                        clusters: row.clusters,
                        span: row.span,
                        concentration: row.concentration,
                        scatteredRefs: row.scatteredRefs,
                    })),
                    regions: regionPairs.map((pair) => ({
                        a: `${formatFile(pair.file)}:${pair.aStart}-${pair.aEnd}`,
                        b: `${formatFile(pair.file)}:${pair.bStart}-${pair.bEnd}`,
                        similarity: pair.similarity,
                        shared: pair.shared.slice(0, 12),
                    })),
                },
                null,
                4,
            ),
        );
        return;
    }

    console.log(
        `符号 ${analyzed.length} 个（refs>=${options.minRefs}，hub>${options.hubRefs} 单列），` +
            `加权集中度（仅文件内引用）${weightedConcentration.toFixed(3)}`,
    );
    console.log(
        `非 hub 符号：集中>=0.9 ${concentrated}，半分散 0.5-0.9 ${semi}，分散<0.5 ${scattered}，` +
            `hub ${analyzed.filter((row) => row.hub).length}`,
    );

    console.log("\n按文件（按集中度升序）：");
    const fileRows = [...fileStats.entries()]
        .map(([file, stats]) => ({
            file,
            ...stats,
            concentration: stats.internalRefs ? stats.concentrationSum / stats.internalRefs : 1,
        }))
        .sort((a, b) => a.concentration - b.concentration || b.refs - a.refs);
    for (const row of fileRows) {
        console.log(
            `${formatFile(row.file)}\t符号=${row.symbols}\t引用=${row.refs}\t集中度=${row.concentration.toFixed(3)}\t` +
                `分散符号=${row.scattered}\t跨文件引用=${row.externalRefs}`,
        );
    }

    console.log("\n分散符号（排除 hub）：");
    for (const row of sparseTop) {
        const location = row.info.decls[0] ? `${formatFile(row.info.decls[0].file)}:${row.info.decls[0].line}` : "?";
        console.log(
            `${location}\t${row.info.name}\trefs=${row.refs}\tfiles=${row.fileCount}\tclusters=${row.clusters}\t` +
                `span=${row.span}\tconcentration=${row.concentration.toFixed(2)}\tscattered=${row.scatteredRefs}`,
        );
    }

    if (!options.noRegions) {
        console.log(`\n远距离相似区间（>=${options.minDistance} 行，相似度>=${options.minSimilarity}）：`);
        if (!regionPairs.length) console.log("无");
        for (const pair of regionPairs) {
            console.log(
                `${formatFile(pair.file)}:${pair.aStart}-${pair.aEnd} ↔ ` +
                    `${formatFile(pair.file)}:${pair.bStart}-${pair.bEnd}\tsim=${pair.similarity.toFixed(3)}`,
            );
            console.log(`  ${pair.shared.slice(0, 10).join(", ")}`);
        }
    }
}

main();
