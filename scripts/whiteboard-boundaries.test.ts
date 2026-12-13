import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { preProcessFile } from "typescript";

const lib = resolve("src/lib");
const asy = resolve(lib, "asy");
const model = resolve(lib, "whiteboard/model");
const solver = resolve(lib, "whiteboard/solver");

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
            const { importedFiles } = preProcessFile(readFileSync(source, "utf8"), true, true);
            for (const { fileName } of importedFiles) {
                const imported = fileName.startsWith("#lib/")
                    ? resolve(lib, fileName.slice("#lib/".length))
                    : fileName.startsWith(".")
                      ? resolve(dirname(source), fileName)
                      : null;
                if (!imported || !allowed.some((root) => imported === root || imported.startsWith(root + sep))) {
                    violations.push(`${source} imports ${fileName}`);
                }
            }
        }
    }

    expect(violations).toEqual([]);
});
