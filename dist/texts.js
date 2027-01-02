// explain / playbook / init texts. Plain English, matched to the code.
export function explainText(topic) {
    switch ((topic ?? "model").toLowerCase()) {
        case "names":
            return `Sensitive filename rules (name and path only, contents are never read):

  env-file             .env and .env.* (but not .env.example/.sample/.template)
  private-key          *.pem *.key *.p12 *.pfx *.keystore *.jks *.ppk, id_rsa*,
                       id_ed25519*, id_ecdsa*, id_dsa* (but not *.pub)
  credentials-file     credentials, credentials.*, .netrc
  package-registry-auth .npmrc, .pypirc
  cloud-credentials    .aws/credentials, .kube/config, kubeconfig,
                       .docker/config.json, service-account*.json
  ssh-dir              anything under a .ssh/ directory
  terraform-state      *.tfstate, *.tfstate.*, *.tfvars
  secret-named         filename contains secret/token/password as a word part
  known-tool-config    .mcp.json, supabase/config.toml (INFO only, see below)

Split severity: known-tool-config paths exist to be committed and are
usually clean, so a name match is an INFO finding (DS007) that never
changes the verdict or exit code, one notch below .env. Escalation to
.env severity belongs to a content scanner that finds a live-looking
token in the file; diffsweep never reads contents, so it names the
path and leaves that call to the scanner. Untracked is the decision
point, the cheap moment before the file first enters the repo, so an
untracked DS007 is surfaced louder as a pre-commit warning in the text
report (preCommit: true in the JSON receipt), and the count is repeated
on the verdict summary line so it survives a skim - still labelled INFO,
never dressed up as an error; tracked-and-changed stays plain INFO and
is not repeated. Neither changes the verdict or exit code.

Example, sample, template and .dist variants are treated as shareable
and are not flagged. A name match is not proof a file holds a live
secret, and no match is not proof it does not. For content, run a
secret scanner such as gitleaks or trufflehog; diffsweep answers the
earlier question: what would leave the machine at all?
`;
        case "optout":
            return `Opt-out evidence:

diffsweep looks for [analytics] enabled = false in ~/.codex/config.toml
(--home overrides the home directory) and reports which known telemetry
environment variable names are set: DO_NOT_TRACK, DISABLE_TELEMETRY,
OTEL_SDK_DISABLED, CLAUDE_CODE_DISABLE_TELEMETRY, CODEX_DISABLE_TELEMETRY.
Only names and states are reported, never values.

States: disabled (evidence found), enabled (switch is on),
missing-section / missing-file / unreadable (no evidence). Anything but
disabled is a REVIEW finding, because the December 2026 incident that
motivated this tool was exactly a switch that said no while a separate
pipeline sent the diff anyway. Use --skip-optout when you only want the
sweep simulation, for example in CI where no desktop client exists.
`;
        case "limits":
            return `Limits, stated plainly:

- Simulation, not capture. diffsweep models the sweep from git state;
  it does not observe network traffic and cannot prove what a specific
  client build sent. Pair it with a packet capture when proof matters.
- File size is an upper-bound proxy for diff payload. A one-line edit
  to a 900 KiB file sweeps a small diff, not 900 KiB. Totals near or
  over the 1 MiB cap mean "the client decides what fits", which is the
  REVIEW condition, not a byte-exact prediction.
- Names only. Contents are never read, so a secret inside notes.txt is
  invisible here. That is the secret scanners' job.
- One repo, one working tree. Submodules, nested repos and other
  checkouts need their own run.
- The 1 MiB cap and the untracked-file behaviour come from the public
  December 2026 report on one desktop client. Other clients may sweep
  differently; the inventory is still the right starting point.
`;
        case "model":
        default:
            return `The sweep model:

Some AI desktop clients compute a diff of the repo you opened and send
it with each turn, up to 1 MiB (1048576 bytes) of plaintext. In the
December 2026 report that motivated this tool, the payload included
uncommitted edits and untracked files that .gitignore did not cover,
such as .env.local, with no filename filtering, even when training and
analytics opt-outs were set.

diffsweep simulates that sweep before anything leaves the machine:

  sweep set   = tracked files with staged or unstaged changes
              + untracked files not covered by .gitignore
              (from git status --porcelain=v2, --untracked-files=all)
  verdict     = EXPOSED (exit 2) a sensitive filename is in the sweep set
                REVIEW  (exit 1) sweep total over the 1 MiB cap, opt-out
                        evidence missing/enabled, expired policy entry,
                        truncated inventory, or a tracked sensitive name
                CLEAR   (exit 0) none of the above

Ignored sensitive files are listed with the .gitignore rule that
protects them (git check-ignore). Missing .gitignore lines are
suggested, never written. Policy allowlists need an expiry date.
A baseline receipt is optional: the default path needs no baseline to
maintain, because the diff itself is the receipt and the variance
check earns its keep at the commit boundary (untracked to tracked),
not on a timer. Where a baseline does exist, treat it like a lockfile:
committed, regenerated deliberately, reviewed as a diff. An unreviewed
baseline is how suppression becomes invisible. With one, known
findings are suppressed so CI only fails on new exposure.

Topics: diffsweep explain names | optout | limits
`;
    }
}
export function playbookText() {
    return `First hour after diffsweep says EXPOSED, or after you learn a client
already swept your tree:

1. Stop the bleed (minutes)
   - Quit the desktop client, or at minimum close the repo in it.
   - Do not "fix" it by committing the sensitive file. Committing makes
     it permanent and still leaves it in the sweep whenever it changes.
   - Add the suggested .gitignore lines, then re-run: diffsweep check
     should drop the file from the sweep set and list it as protected.

2. Assume the content left the machine
   - List what was in the sweep: diffsweep inventory --json > receipt.json
   - Every credential in those files is now a rotation candidate:
     API keys, database passwords, registry tokens, private keys.
     Rotate first, investigate second. Rotation is cheap; doubt is not.
   - Check provider dashboards for use of the old credentials from
     unfamiliar addresses, and revoke sessions minted from them.

3. Establish the facts for the record
   - Which machines, which client version, which account type
     (consumer, team without zero-data-retention, enterprise ZDR)?
   - What do the opt-out switches on those machines actually say?
     diffsweep check records the config state as evidence.
   - Ask the vendor one precise question: which code paths can send
     workspace content, and which switch governs each path? Keep the
     answer with the incident record.

4. Prevent the repeat
   - Put diffsweep in CI (the composite Action) and in a pre-push or
     scheduled local job for repos opened in desktop clients.
   - A baseline is optional; if you keep one so only new exposure
     fails the gate, treat it like a lockfile: committed, regenerated
     deliberately, reviewed as a diff, never refreshed silently.
   - Policy allowlists must carry an expiry; review them when they lapse.
   - Run a content secret scanner (gitleaks, trufflehog) alongside:
     diffsweep sees names and sizes, scanners see contents.

5. Communicate
   - Tell affected owners what left, when, and what was rotated.
     "The toggle was off" is context, not a defence; say what you
     verified and what you could not.
`;
}
export function initPolicyText() {
    return JSON.stringify({
        allow: [
            {
                pattern: "fixtures/*.pem",
                reason: "synthetic test keys, generated in CI, never real",
                expires: "2027-06-30",
            },
        ],
    }, null, 2) + "\n";
}
export function initActionText() {
    return `Add this step to a workflow to gate pull requests on new sweep exposure:

  - uses: actions/checkout@v4
  - uses: techdevfun/diffsweep@v0.1.1
    with:
      path: .
      fail-on: review

In CI there is no desktop client, so the Action skips the opt-out
evidence check by default and gates on the sweep simulation only.
`;
}
