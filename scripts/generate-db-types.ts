const generated = Bun.spawnSync(["supabase", "gen", "types", "typescript", "--local"], { stderr: "inherit" });

if (!generated.success || generated.stdout.length === 0) {
    process.exit(generated.exitCode || 1);
}

// Supabase CLI v3.7+ quotes every object key (`"weight": number`), which trips
// `scripts/icon-subset.ts` string-literal scanning (`"variables"`, `"weight"`).
// Unquoting valid JS identifier keys matches the repo's formatted output.
const text = new TextDecoder()
    .decode(generated.stdout)
    .replace(/(^|[{,;\s])"([A-Za-z_$][A-Za-z0-9_$]*)"(\??):/gm, "$1$2$3:");

await Bun.write(new URL("../src/lib/types/database.types.ts", import.meta.url), text);
