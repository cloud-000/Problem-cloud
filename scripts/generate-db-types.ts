const generated = Bun.spawnSync(
    ["supabase", "gen", "types", "typescript", "--local"],
    { stderr: "inherit" },
);

if (!generated.success || generated.stdout.length === 0) {
    process.exit(generated.exitCode || 1);
}

await Bun.write(new URL("../src/lib/types/database.types.ts", import.meta.url), generated.stdout);
