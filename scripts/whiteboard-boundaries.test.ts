import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";

const lib = resolve("src/lib");
const asy = resolve(lib, "asy");
const model = resolve(lib, "whiteboard/model");
const solver = resolve(lib, "whiteboard/solver");

function stripComments(source: string): string {
    return source.replace(
        /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
        (match) => (match.startsWith("/") ? " " : match),
    );
}

function extractImportedFiles(source: string): string[] {
    const cleaned = stripComments(source);
    const imports: string[] = [];
    const pattern =
        /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']|\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g;
    for (const match of cleaned.matchAll(pattern)) {
        const specifier = match[1] ?? match[2];
        if (specifier) imports.push(specifier);
    }
    return imports;
}

test("whiteboard core modules only import from their own or lower layers", () => {
    const layers = [
        { directory: asy, allowed: [asy] },
        { directory: solver, allowed: [solver] },
        { directory: model, allowed: [model, solver, asy] },
    ];
    const violations: string[] = [];

    for (const { directory, allowed } of layers) {
        const files = readdirSync(directory, { recursive: true, encoding: "utf8" });
        for (const file of files) {
            if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
            const source = resolve(directory, file);
            for (const fileName of extractImportedFiles(readFileSync(source, "utf8"))) {
                const imported = fileName.startsWith("#lib/")
                    ? resolve(lib, fileName.slice("#lib/".length))
                    : fileName.startsWith(".")
                      ? resolve(dirname(source), fileName)
                      : null;
                if (
                    !imported ||
                    !allowed.some((root) => imported === root || imported.startsWith(root + sep))
                ) {
                    violations.push(`${source} imports ${fileName}`);
                }
            }
        }
    }

    expect(violations).toEqual([]);
});
