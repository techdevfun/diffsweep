// Text table and SARIF rendering of a scan receipt.
import { formatBytes } from "./core.js";
export function renderText(receipt, fullInventory) {
    const lines = [];
    lines.push(`diffsweep ${receipt.version} - pre-egress diff sweep simulation`);
    lines.push(`repo: ${receipt.repo}`);
    lines.push(`sweep: ${receipt.counts.sweepEntries} files (${receipt.counts.trackedChanged} tracked changed, ${receipt.counts.untracked} untracked), ${receipt.cap.totalBytes} bytes (${formatBytes(receipt.cap.totalBytes)}) of ${receipt.cap.capBytes} byte cap` +
        (receipt.cap.overCap
            ? ` - OVER CAP by ${receipt.cap.overflowBytes} bytes`
            : ` - headroom ${receipt.cap.headroomBytes} bytes`));
    if (receipt.counts.truncated)
        lines.push("inventory: TRUNCATED (see findings)");
    lines.push("");
    const shown = fullInventory
        ? receipt.entries
        : receipt.entries.filter((e) => e.sensitive || e.category === "untracked");
    if (shown.length > 0) {
        lines.push(fullInventory ? "inventory (name and size only, contents never read):" : "untracked and sensitive entries:");
        const width = Math.min(64, Math.max(...shown.map((e) => e.path.length), 4));
        for (const e of shown) {
            const flags = [
                e.sensitive
                    ? e.sensitive.level === "info"
                        ? `INFO:${e.sensitive.rule}`
                        : `SENSITIVE:${e.sensitive.rule}`
                    : "",
                e.symlink ? "symlink(not followed)" : "",
                e.inSweep ? "" : "not-in-sweep",
            ]
                .filter(Boolean)
                .join(" ");
            lines.push(`  ${e.path.padEnd(width)}  ${e.category.padEnd(16)} ${String(e.bytes).padStart(9)} B  ${flags}`.trimEnd());
        }
        lines.push("");
    }
    if (receipt.ignoredSensitive.length > 0) {
        lines.push("sensitive names protected by .gitignore (not swept):");
        for (const i of receipt.ignoredSensitive) {
            lines.push(`  ${i.path}  (${i.rule}${i.protectedBy ? `, protected by ${i.protectedBy}` : ""})`);
        }
        if (receipt.counts.ignoredSensitive > receipt.ignoredSensitive.length) {
            lines.push(`  ... and ${receipt.counts.ignoredSensitive - receipt.ignoredSensitive.length} more (list capped, count exact)`);
        }
        lines.push("");
    }
    if (receipt.optout.checked) {
        lines.push(`opt-out evidence: ${receipt.optout.codexConfig.path} [analytics] state=${receipt.optout.codexConfig.state}`);
        const setVars = receipt.optout.telemetryEnv.filter((v) => v.state === "set").map((v) => v.name);
        lines.push(`telemetry env names set: ${setVars.length > 0 ? setVars.join(", ") : "(none of the known names)"}`);
        lines.push("");
    }
    if (receipt.findings.length > 0) {
        lines.push("findings:");
        for (const f of receipt.findings) {
            const tag = f.suppressedBy
                ? `suppressed by policy "${f.suppressedBy}"`
                : f.knownFromBaseline
                    ? "known from baseline"
                    : f.preCommit
                        ? "INFO (pre-commit)"
                        : f.severity.toUpperCase();
            lines.push(`  [${f.id}] ${tag}${f.path ? ` ${f.path}` : ""}: ${f.message}`);
        }
        lines.push("");
    }
    if (receipt.suggestions.length > 0) {
        lines.push("suggested .gitignore lines (advice only, diffsweep never edits .gitignore):");
        for (const s of receipt.suggestions)
            lines.push(`  ${s}`);
        lines.push("");
    }
    if (receipt.baseline) {
        lines.push(`baseline: ${receipt.baseline.newFindings} new findings, ${receipt.baseline.knownFindings} known from ${receipt.baseline.path}`);
    }
    const preCommitCount = receipt.findings.filter((f) => f.preCommit && !f.suppressedBy && !f.knownFromBaseline).length;
    lines.push(`verdict: ${receipt.verdict} (exit ${receipt.exitCode})` +
        (preCommitCount > 0
            ? ` - INFO (pre-commit): ${preCommitCount} known tool config file(s) about to enter the repo unreviewed, see findings above`
            : ""));
    return lines.join("\n") + "\n";
}
const SARIF_RULES = [
    { id: "DS001", name: "SensitiveNameInSweep", short: "Sensitive filename would be swept into the diff payload" },
    { id: "DS002", name: "SweepOverCap", short: "Sweep total exceeds the 1 MiB payload cap" },
    { id: "DS003", name: "OptoutEvidenceMissing", short: "Opt-out config evidence missing, unreadable or enabled" },
    { id: "DS004", name: "PolicyEntryExpired", short: "Policy allowlist entry expired and no longer suppresses" },
    { id: "DS005", name: "InventoryTruncated", short: "Inventory truncated at the entry cap" },
    { id: "DS006", name: "TrackedSensitiveName", short: "Tracked file with a sensitive name is already committed" },
    { id: "DS007", name: "KnownToolConfigInSweep", short: "Known tool config path in the sweep, informational only" },
];
export function renderSarif(receipt) {
    const results = receipt.findings
        .filter((f) => !f.suppressedBy && !f.knownFromBaseline && f.severity !== "info")
        .map((f) => ({
        ruleId: f.id,
        level: f.severity === "exposed" ? "error" : "warning",
        message: { text: f.message },
        locations: [
            {
                physicalLocation: {
                    artifactLocation: { uri: f.path ?? "." },
                },
            },
        ],
    }));
    const sarif = {
        $schema: "https://json.schemastore.org/sarif-2.1.0.json",
        version: "2.1.0",
        runs: [
            {
                tool: {
                    driver: {
                        name: "diffsweep",
                        version: receipt.version,
                        informationUri: "https://github.com/techdevfun/diffsweep",
                        rules: SARIF_RULES.map((r) => ({
                            id: r.id,
                            name: r.name,
                            shortDescription: { text: r.short },
                        })),
                    },
                },
                results,
            },
        ],
    };
    return JSON.stringify(sarif, null, 2) + "\n";
}
