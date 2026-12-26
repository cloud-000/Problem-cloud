/**
 * Deterministically sync the pure-TypeScript browser engine from `manim-clone`
 * into `src/lib/manim/engine/` so `problem-cloud` stays 100% self-contained for
 * offline builds and Cloudflare Pages deploys while keeping `manim-clone` as
 * the single upstream source of truth.
 *
 * Usage:
 *   bun run manim:sync                          # Sync from default sibling checkout
 *   bun run manim:sync -- --check               # Verify zero drift (exit 1 on diff)
 *   bun run manim:sync -- --source /path/to/manim-clone
 *   MANIM_CLONE_DIR=/path/to/manim-clone bun run manim:sync
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const PROBLEM_CLOUD_ROOT = resolve(here, "..");
export const ENGINE_DEST_DIR = join(PROBLEM_CLOUD_ROOT, "src/lib/manim/engine");
export const MANIFEST_FILE = "SYNCED_FROM.json";
export const DEFAULT_SOURCE_DIR = resolve(PROBLEM_CLOUD_ROOT, "../../lab/misc/manim-clone");

export interface SyncEntry {
    readonly from: string;
    readonly to: string;
    readonly rewriteImports?: (content: string) => string;
}

export const ENGINE_SYNC_MAP: readonly SyncEntry[] = [
    { from: "src/core/color.ts", to: "color.ts" },
    { from: "src/core/drawing.ts", to: "drawing.ts" },
    { from: "src/core/fields.ts", to: "fields.ts" },
    { from: "src/core/geometry.ts", to: "geometry.ts" },
    { from: "src/core/layout.ts", to: "layout.ts" },
    { from: "src/core/morph.ts", to: "morph.ts" },
    { from: "src/core/movable.ts", to: "movable.ts" },
    { from: "src/core/prepare.ts", to: "prepare.ts" },
    { from: "src/core/reactive.ts", to: "reactive.ts" },
    { from: "src/core/render.ts", to: "render.ts" },
    { from: "src/core/scene.ts", to: "scene.ts" },
    { from: "src/core/shapes.ts", to: "shapes.ts" },
    { from: "src/core/svg-painter.ts", to: "svg-painter.ts" },
    {
        from: "src/player/canvas.ts",
        to: "canvas-painter.ts",
        rewriteImports: (content) => content.replaceAll('from "../core/', 'from "./'),
    },
];

export interface SyncManifest {
    readonly source: "manim-clone";
    readonly commit: string;
    readonly dirty: boolean;
    readonly files: Readonly<Record<string, string>>;
}

function sha256(content: string): string {
    return createHash("sha256").update(content, "utf8").digest("hex");
}

function readGitInfo(sourceDir: string): { commit: string; dirty: boolean } {
    try {
        // Track the latest commit affecting synced engine files so unrelated CLI/editor commits don't cause false drift.
        const commit = execFileSync(
            "git",
            ["-C", sourceDir, "log", "-n", "1", "--format=%H", "--", "src/core", "src/player/canvas.ts"],
            {
                encoding: "utf8",
                stdio: ["ignore", "pipe", "ignore"],
            },
        ).trim();
        const status = execFileSync(
            "git",
            ["-C", sourceDir, "status", "--porcelain", "--", "src/core", "src/player/canvas.ts"],
            {
                encoding: "utf8",
                stdio: ["ignore", "pipe", "ignore"],
            },
        ).trim();
        return { commit: commit || "unknown", dirty: status.length > 0 };
    } catch {
        return { commit: "unknown", dirty: true };
    }
}

export function formatSyncedFile(entry: SyncEntry, rawSource: string): string {
    const transformed = entry.rewriteImports ? entry.rewriteImports(rawSource) : rawSource;
    const normalized = transformed.endsWith("\n") ? transformed : `${transformed}\n`;
    return `// AUTO-SYNCED from manim-clone/${entry.from} — do not edit directly; run \`bun run manim:sync\`.\n${normalized}`;
}

export interface SyncResult {
    readonly sourceDir: string;
    readonly commit: string;
    readonly dirty: boolean;
    readonly changed: readonly string[];
    readonly removed: readonly string[];
}

export function syncManimEngine(options: { sourceDir?: string; check?: boolean } = {}): SyncResult {
    const sourceDir = resolve(options.sourceDir ?? process.env.MANIM_CLONE_DIR ?? DEFAULT_SOURCE_DIR);
    const check = options.check ?? false;

    if (!existsSync(join(sourceDir, "src/core/scene.ts"))) {
        throw new Error(
            `manim-clone checkout not found at ${sourceDir}. Pass --source <path> or set MANIM_CLONE_DIR.`,
        );
    }

    const { commit, dirty } = readGitInfo(sourceDir);
    const desired = new Map<string, string>();
    const hashes: Record<string, string> = {};

    for (const entry of ENGINE_SYNC_MAP) {
        const srcPath = join(sourceDir, entry.from);
        if (!existsSync(srcPath)) {
            throw new Error(`Missing upstream file: ${srcPath}`);
        }
        const raw = readFileSync(srcPath, "utf8");
        const content = formatSyncedFile(entry, raw);
        desired.set(entry.to, content);
        hashes[entry.to] = sha256(content);
    }

    const sortedHashes: Record<string, string> = {};
    for (const key of Object.keys(hashes).sort()) {
        sortedHashes[key] = hashes[key]!;
    }
    const manifest: SyncManifest = {
        source: "manim-clone",
        commit,
        dirty,
        files: sortedHashes,
    };
    desired.set(MANIFEST_FILE, `${JSON.stringify(manifest, null, 4)}\n`);

    const changed: string[] = [];
    const removed: string[] = [];

    if (!check) {
        mkdirSync(ENGINE_DEST_DIR, { recursive: true });
    }

    for (const [name, expected] of desired) {
        const destPath = join(ENGINE_DEST_DIR, name);
        const current = existsSync(destPath) ? readFileSync(destPath, "utf8") : undefined;
        if (current !== expected) {
            changed.push(name);
            if (!check) {
                writeFileSync(destPath, expected, "utf8");
            }
        }
    }

    if (existsSync(ENGINE_DEST_DIR)) {
        for (const existing of readdirSync(ENGINE_DEST_DIR)) {
            if (!desired.has(existing)) {
                removed.push(existing);
                if (!check) {
                    rmSync(join(ENGINE_DEST_DIR, existing), { recursive: true, force: true });
                }
            }
        }
    }

    return { sourceDir, commit, dirty, changed, removed };
}

function parseCliArgs(argv: readonly string[]): { sourceDir?: string; check: boolean } {
    let sourceDir: string | undefined;
    let check = false;
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]!;
        if (arg === "--check") {
            check = true;
        } else if (arg === "--source") {
            const next = argv[++i];
            if (!next) throw new Error("--source requires a directory path.");
            sourceDir = next;
        } else if (arg.startsWith("--source=")) {
            sourceDir = arg.slice("--source=".length);
        } else {
            throw new Error(`Unknown argument: ${arg}`);
        }
    }
    return { sourceDir, check };
}

if (import.meta.main) {
    const { sourceDir, check } = parseCliArgs(Bun.argv.slice(2));
    const result = syncManimEngine({ sourceDir, check });
    const shortSha = result.commit.slice(0, 7);
    const dirtyTag = result.dirty ? " (dirty)" : "";

    if (check) {
        if (result.changed.length > 0 || result.removed.length > 0) {
            console.error(`Manim engine is out of sync with ${result.sourceDir} (${shortSha}${dirtyTag}):`);
            for (const f of result.changed) console.error(`  changed: ${f}`);
            for (const f of result.removed) console.error(`  extra:   ${f}`);
            console.error("Run `bun run manim:sync` to update.");
            process.exit(1);
        }
        console.log(`Manim engine is in sync with manim-clone @ ${shortSha}${dirtyTag} (${ENGINE_SYNC_MAP.length} files).`);
    } else {
        const totalUpdates = result.changed.length + result.removed.length;
        console.log(
            `Synced ${ENGINE_SYNC_MAP.length} engine files from manim-clone @ ${shortSha}${dirtyTag} (${totalUpdates} updated).`,
        );
    }
}
