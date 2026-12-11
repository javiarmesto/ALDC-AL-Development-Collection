#!/usr/bin/env node
'use strict';
// SessionStart: BCQuality compatibility notice (it was tools/bcquality/precondition_hook.sh until
// 6.0.5). In Node because a hook must not need a shell of its own: Copilot CLI on Windows runs
// hooks in PowerShell, where `bash` is not a command. It probes no provider and reads no catalog.
const fs = require('fs');
const path = require('path');
const runtime = require('./aldc-runtime');

const NOTICE = 'For an authorized review, read the packaged docs/templates/bcquality-provider-contract.md and current project external.bcquality configuration. Disabled means no probe. Select plugin or external-multiroot explicitly. Discovery, loading, execution and index generation need separate observations. This hook has not probed any provider; keep native coverage until completed results establish coverage.';

/** The notice for a project with an aldc.yaml; nothing anywhere else. */
function notice(input) {
  const cwd = input?.cwd || process.cwd();
  if (!fs.existsSync(path.join(cwd, 'aldc.yaml'))) return null;
  return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: NOTICE } };
}

if (require.main === module) {
  try { const result = notice(runtime.readStdin()); if (result) console.log(JSON.stringify(runtime.forHost(result))); }
  catch { /* Malformed hook input is not a reason to fail the session start. */ }
}

module.exports = { notice, NOTICE };
