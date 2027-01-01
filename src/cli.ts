#!/usr/bin/env node
// diffsweep CLI. Exit codes: 0 CLEAR, 1 REVIEW, 2 EXPOSED,
// 3 usage/input error (including "not a git repo"), so a gate can
// tell a verdict apart from a broken invocation.

import * as fs from "node:fs";
import * as path from "node:path";
import { VERSION } from "./core.js";
import { NotAGitRepoError, ScanInputError, scanRepo, type ScanOptions } from "./scan.js";
import { renderSarif, renderText } from "./report.js";
import { explainText, initActionText, initPolicyText, playbookText } from "./texts.js";
import { runReplay } from "./replay.js";
import { runMcp } from "./mcp.js";

const USAGE = `diffsweep ${VERSION} - simulate the AI desktop diff sweep before it leaves your machine

Usage:
  diffsweep scan|check [path] [--json|--sarif] [--out receipt.json]
                        [--policy file] [--baseline receipt.json]
                        [--home dir] [--skip-optout] [--max-entries N]
  diffsweep inventory [path] [--json] [--home dir] [--skip-optout]
  diffsweep explain [model|names|optout|limits]
  diffsweep init [--force]        write diffsweep.policy.json sample
  diffsweep playbook              first-hour steps after an EXPOSED verdict
  diffsweep replay                synthetic repos: EXPOSED -> protected -> CLEAR
  diffsweep mcp                   stdio MCP server (scan/check/explain)

Verdicts: EXPOSED exit 2, REVIEW exit 1, CLEAR exit 0, input error exit 3.
File contents are never read; the simulation uses names and sizes only.
`;

interface Flags {
  json: boolean;
  sarif: boolean;
  out?: string;
  policy?: string;
  baseline?: string;
  home?: string;
  skipOptout: boolean;
  maxEntries?: number;
  force: boolean;
  positional: string[];
}

function parseFlags(args: string[]): Flags {
  const flags: Flags = { json: false, sarif: false, skipOptout: false, force: false, positional: [] };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    const next = () => {
      const v = args[++i];
      if (v === undefined) throw new ScanInputError(`flag ${arg} needs a value`);
      return v;
    };
    switch (arg) {
      case "--json": flags.json = true; break;
      case "--sarif": flags.sarif = true; break;
      case "--out": flags.out = next(); break;
      case "--policy": flags.policy = next(); break;
      case "--baseline": flags.baseline = next(); break;
      case "--home": flags.home = next(); break;
      case "--skip-optout": flags.skipOptout = true; break;
      case "--force": flags.force = true; break;
      case "--max-entries": {
        const n = Number(next());
        if (!Number.isInteger(n) || n <= 0) throw new ScanInputError("--max-entries must be a positive integer");
        flags.maxEntries = n;
        break;
      }
      case "--path": flags.positional.push(next()); break;
      default:
        if (arg.startsWith("--")) throw new ScanInputError(`unknown flag: ${arg}`);
        flags.positional.push(arg);
    }
  }
  return flags;
}

function scanOptions(flags: Flags): ScanOptions {
  return {
    repoPath: flags.positional[0] ?? process.cwd(),
    homeDir: flags.home,
    skipOptout: flags.skipOptout,
    policyPath: flags.policy,
    baselinePath: flags.baseline,
    maxEntries: flags.maxEntries,
  };
}

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  switch (command) {
    case undefined:
    case "--help":
    case "-h":
    case "help":
      process.stdout.write(USAGE);
      return 0;
    case "--version":
    case "-V":
      process.stdout.write(`diffsweep ${VERSION}\n`);
      return 0;
    case "scan":
    case "check": {
      const flags = parseFlags(rest);
      const receipt = scanRepo(scanOptions(flags));
      if (flags.out) {
        fs.writeFileSync(path.resolve(flags.out), JSON.stringify(receipt, null, 2) + "\n");
      }
      if (flags.sarif) process.stdout.write(renderSarif(receipt));
      else if (flags.json) process.stdout.write(JSON.stringify(receipt, null, 2) + "\n");
      else process.stdout.write(renderText(receipt, false));
      return receipt.exitCode;
    }
    case "inventory": {
      const flags = parseFlags(rest);
      const receipt = scanRepo(scanOptions(flags));
      if (flags.json) process.stdout.write(JSON.stringify(receipt, null, 2) + "\n");
      else process.stdout.write(renderText(receipt, true));
      return 0;
    }
    case "explain": {
      process.stdout.write(explainText(rest[0]));
      return 0;
    }
    case "playbook": {
      process.stdout.write(playbookText());
      return 0;
    }
    case "init": {
      const flags = parseFlags(rest);
      const target = path.join(process.cwd(), "diffsweep.policy.json");
      if (fs.existsSync(target) && !flags.force) {
        throw new ScanInputError(`${target} already exists; pass --force to overwrite`);
      }
      fs.writeFileSync(target, initPolicyText());
      process.stdout.write(`wrote ${target}\n\n${initActionText()}`);
      return 0;
    }
    case "replay": {
      const cases = runReplay((s) => process.stdout.write(s.endsWith("\n") ? s : s + "\n"));
      return cases.every((c) => c.ok) ? 0 : 1;
    }
    case "mcp": {
      runMcp();
      return 0;
    }
    default:
      process.stderr.write(`unknown command: ${command}\n\n${USAGE}`);
      return 3;
  }
}

try {
  const code = main(process.argv.slice(2));
  if (process.argv[2] !== "mcp") process.exit(code);
} catch (err) {
  if (err instanceof NotAGitRepoError || err instanceof ScanInputError) {
    process.stderr.write(`diffsweep: ${err.message}\n`);
    process.exit(3);
  }
  throw err;
}
