// Type-checks everything tsconfig.json includes, a slice at a time.
//
// One pass over the whole repo needs about 6 GB: each Supabase query builds its
// own large set of types, and TypeScript frees none of them until it exits. On
// Vercel's 8 GB build machine that got the build killed. Each slice here runs in
// its own process, one after another, so the memory is returned in between.
// Every slice loads the same full program, so the errors reported are the same
// ones `tsc --noEmit` reports.
//
// Usage: node scripts/typecheck.mjs   (`npm run typecheck` also refreshes
// Next.js' generated route types first)

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// The last slice holds only Next's generated route validator. That one file makes
// TypeScript work out the types of every route, about 3.4 GB on its own, so
// sharing a slice with it would bring the memory problem back.
const SLICES = 4;
const VALIDATOR_SLICE = SLICES - 1;
const HEAP_MB = 5120;

const self = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(self), "..");

function checkSlice(slice) {
  const config = ts.getParsedCommandLineOfConfigFile(
    path.join(root, "tsconfig.json"),
    { noEmit: true, incremental: false },
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic(diagnostic) {
        throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
      },
    },
  );
  // Left over from `next dev`, these can name routes that no longer exist.
  // `next build` skips them for the same reason.
  const nextDir = `${root.split(path.sep).join("/")}/.next`;
  const devTypes = `${nextDir}/dev/types/`;
  const validator = `${nextDir}/types/validator.ts`;
  const program = ts.createProgram({
    rootNames: config.fileNames.filter((name) => !name.startsWith(devTypes)),
    options: config.options,
    configFileParsingDiagnostics: config.errors,
  });

  // Repo-wide problems (bad config, missing type packages) belong to no file;
  // the first slice reports them once.
  const diagnostics =
    slice === 0
      ? [
          ...program.getConfigFileParsingDiagnostics(),
          ...program.getOptionsDiagnostics(),
          ...program.getGlobalDiagnostics(),
        ]
      : [];

  // Dealt out in turn rather than in blocks, so heavy folders spread evenly.
  const files = program
    .getSourceFiles()
    .filter((file, index) =>
      file.fileName === validator ? slice === VALIDATOR_SLICE : index % VALIDATOR_SLICE === slice,
    );
  for (const file of files) {
    diagnostics.push(...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file));
  }

  if (diagnostics.length > 0) {
    const host = {
      getCurrentDirectory: () => root,
      getCanonicalFileName: (name) => name,
      getNewLine: () => "\n",
    };
    console.error(ts.formatDiagnosticsWithColorAndContext(ts.sortAndDeduplicateDiagnostics(diagnostics), host));
  }
  const memoryMb = Math.round(process.resourceUsage().maxRSS / 1024);
  console.log(`Type check ${slice + 1}/${SLICES}: ${files.length} files, ${diagnostics.length} errors, peak ${memoryMb} MB`);
  return diagnostics.length === 0;
}

if (process.argv[2] !== undefined) {
  process.exitCode = checkSlice(Number(process.argv[2])) ? 0 : 1;
} else {
  let failed = false;
  for (let slice = 0; slice < SLICES; slice++) {
    // The heap limit goes on the command line so it wins over NODE_OPTIONS.
    const run = spawnSync(process.execPath, [`--max-old-space-size=${HEAP_MB}`, self, String(slice)], {
      cwd: root,
      stdio: "inherit",
    });
    if (run.error) throw run.error;
    if (run.status !== 0) {
      failed = true;
      // No exit code means the process was killed, so it never printed why.
      if (run.status === null) console.error(`Type check ${slice + 1}/${SLICES} was killed (${run.signal})`);
    }
  }
  process.exitCode = failed ? 1 : 0;
}
