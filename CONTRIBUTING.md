# Contributing

Issues and pull requests are welcome.

- Keep the core promise: diffsweep never reads file contents in the
  scanned tree, never edits .gitignore, and never prints environment
  variable values. A change that breaks any of those will not merge.
- New sensitive filename rules need a test in test/unit.test.js and a
  line in `diffsweep explain names` (src/texts.ts).
- Run `npm test` and `npm run preflight` before opening a pull request.
  Tests use an explicit file list so Node 20 runs the same suite as CI.
- Public text is plain English, ASCII only, hyphens instead of em dashes.
