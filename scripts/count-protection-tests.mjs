#!/usr/bin/env node
// Lists and counts the protection tests that AGENTS.md asks for: tests on credentials, on the walls around
// code that the agent writes (artifacts and local servers), and on permission checks.
//
//   node scripts/count-protection-tests.mjs                 print the list and the count
//   node scripts/count-protection-tests.mjs --write <file>  also write the list as Markdown to <file>
//   node scripts/count-protection-tests.mjs --check <file>  fail when a test of the list in <file> is gone or skipped
//
// The unit tests run (vitest JSON reporter), so a parameterized case counts once for each case, and a test counts
// only when it passes. The e2e specs are only listed (`playwright test --list`): their result comes from CI. An e2e
// test counts when it is not marked to skip: `test.skip`, `test.fixme` and a skip condition that holds at load time
// mark it. A skip inside the body of a test shows only in a run.

import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const UNIT_PACKAGES = ['@ultra-desktop/agent-runner', '@ultra-desktop/mcp-gateway', 'ultra-desktop']
const E2E_DIR = 'apps/desktop/e2e'

const CREDENTIALS = 'Credentials'
const WALLS = 'Walls around agent code'
const PERMISSIONS = 'Permission checks'

/**
 * A test counts when its file is `file` and its full name (describe titles and the test title, joined with
 * " > ") matches `names`. Without `names`, every test of the file counts.
 */
const RULES = [
  {
    area: CREDENTIALS,
    file: 'packages/mcp-gateway/src/gateway.test.ts',
    names: /^tokens > |credentials to another URL|without tokens|no token request|authorization URL that is not https|leaves no credentials|its credentials on remove|^add > rejects (http:\/\/example\.com\/mcp|https:\/\/user:password@example\.com\/mcp) as invalid_url/,
    why: 'Tokens of a connector reach no value, log line or error, go to no other URL, and leave with the connector. The OAuth flow checks its state and its URL. A connector URL is https or loopback, so a token never goes in plain text, and it holds no password.'
  },
  {
    area: CREDENTIALS,
    file: 'packages/mcp-gateway/src/upstream.test.ts',
    names: /stores no credentials/,
    why: 'A disposed connection stores no credentials of a sign-in that ends later.'
  },
  {
    area: CREDENTIALS,
    file: 'packages/mcp-gateway/src/errors.test.ts',
    why: 'The description of an error repeats no text from outside, which can hold a token.'
  },
  {
    area: CREDENTIALS,
    file: 'packages/mcp-gateway/src/loopback.test.ts',
    names: /127\.0\.0\.1 only|^refuses /,
    why: 'The OAuth callback receiver listens on loopback only and takes only the callback with the right state.'
  },
  {
    area: CREDENTIALS,
    file: 'packages/mcp-gateway/src/agent-endpoint.test.ts',
    names: /bearer token|Host header|127\.0\.0\.1 only|endpoint token/,
    why: 'The endpoint of the agent needs its bearer token, refuses a foreign Host, listens on loopback, and leaks no token.'
  },
  {
    area: CREDENTIALS,
    file: 'packages/agent-runner/src/session.test.ts',
    names: /removes header values/,
    why: 'The bearer header values that the agent gets never reach an error or the kept stderr.'
  },
  {
    area: CREDENTIALS,
    file: 'apps/desktop/src/main/safe-storage-secret-store.test.ts',
    names: /encrypted bytes|refuses to write/,
    why: 'The secret store writes only encrypted bytes and refuses to write without OS encryption.'
  },
  {
    area: CREDENTIALS,
    file: 'apps/desktop/src/main/connector-list-store.test.ts',
    names: /an http URL to another computer|a password in a URL/,
    why: 'The connector list loads no http URL to another computer, over which a token would go in plain text, and no password in a URL.'
  },
  {
    area: CREDENTIALS,
    file: 'apps/desktop/src/main/keychain.test.ts',
    why: 'Only the acceptance run, which stores real tokens, uses the keychain of the system.'
  },
  {
    area: CREDENTIALS,
    file: `${E2E_DIR}/secret-store.spec.ts`,
    why: 'Stored credentials hold no plaintext token.'
  },
  {
    area: CREDENTIALS,
    file: `${E2E_DIR}/chat.spec.ts`,
    names: /are authorized, and the agent calls a tool on each/,
    why: 'The OAuth tokens of two servers are on no file of the data folder, in no output of the app, and in no data of the window.'
  },
  {
    area: CREDENTIALS,
    file: `${E2E_DIR}/acceptance-rehearsal.spec.ts`,
    names: /store tokens under the fixed key/,
    why: 'The acceptance script refuses to store real tokens under the fixed key of the test driver.'
  },
  {
    area: WALLS,
    file: `${E2E_DIR}/artifact-protections.spec.ts`,
    why: 'The file exists for the protections of the artifact sandbox.'
  },
  {
    area: WALLS,
    file: `${E2E_DIR}/artifacts.spec.ts`,
    names: /no network destination|reads no token|does not come from the artifact frame|request filter/,
    why: 'An artifact reaches no network and no token, and a forged frame message starts no call.'
  },
  {
    area: WALLS,
    file: 'apps/desktop/src/main/artifact-document.test.ts',
    names: /^the artifact sandbox policy > /,
    why: 'The content policy of an artifact page allows no network and grants no extra right.'
  },
  {
    area: WALLS,
    file: 'apps/desktop/src/main/network-lockdown.test.ts',
    names: /blocks |allows only/,
    why: 'The network block of the app process. The cases that it allows do not count: they pass when the block is gone.'
  },
  {
    area: WALLS,
    file: 'apps/desktop/src/main/files.test.ts',
    why: '`directChild`, the second check of each path that holds an id.'
  },
  {
    area: WALLS,
    file: 'apps/desktop/src/main/artifact-store.test.ts',
    names: /^ids that are not artifact ids > /,
    why: 'The store reads, approves and deletes nothing for an id that is not an artifact id.'
  },
  {
    area: WALLS,
    file: 'apps/desktop/src/main/session-store.test.ts',
    names: /^(the folder of a session|ids that are not session ids) > |^remove > deletes the folder of the session and no other one/,
    why: 'The session store reads, writes and deletes nothing for an id that is not a session id, each path with an id is a direct child of the sessions folder, and a delete removes the folder of its session and nothing else.'
  },
  {
    area: WALLS,
    file: `${E2E_DIR}/server-protections.spec.ts`,
    why: 'The file exists for the protections of the local server sandbox.'
  },
  {
    area: WALLS,
    file: `${E2E_DIR}/servers.spec.ts`,
    names: /no network destination|reads no token|cannot read the data of another server|share no process/,
    why: 'A local server reaches no network and no token, and cannot reach another server.'
  },
  {
    area: WALLS,
    file: `${E2E_DIR}/server-lifecycle.spec.ts`,
    names: /storage of another server/,
    why: 'A local server cannot reach the storage of another server.'
  },
  {
    area: WALLS,
    file: 'apps/desktop/src/main/server-service.test.ts',
    names: /^files that are not a server > (reads and writes nothing|does not treat|stores a new server beside)|refuses an id from the agent|^server_create > gives a safe id|upstream tool of another local server/,
    why: 'The server store touches nothing for an id that is not a server id, the agent cannot choose an id, a new server gets an id that cannot pass for the host server, a connector or a path, and a local server cannot call another one.'
  },
  {
    area: WALLS,
    file: 'apps/desktop/src/main/server-lifecycle.test.ts',
    names: /^the data of a server > (belongs to one server|is out of reach)|^remove > (stops the server, deletes its folder and no other one|deletes only the link)/,
    why: 'The data of a server belongs to that server, and a remove deletes its folder and nothing else.'
  },
  {
    area: WALLS,
    file: 'apps/desktop/src/main/server-code.test.ts',
    names: /does not run the code/,
    why: 'The check of the code of a server does not run that code.'
  },
  {
    area: PERMISSIONS,
    file: 'apps/desktop/src/main/ipc.test.ts',
    names: /does not come from the top frame/,
    why: 'Every IPC handler checks its sender.'
  },
  {
    area: PERMISSIONS,
    file: 'apps/desktop/src/main/session-service.test.ts',
    names: /keep "Allow for this session" in the session where the user gave it/,
    why: '"Allow for this session" lets calls through only in the session where the user gave it, and the answer for a call of one session reaches no other session.'
  },
  {
    area: PERMISSIONS,
    file: 'apps/desktop/src/main/agent-definition.test.ts',
    why: 'Claude Code gets no built-in tool and only the tools of the MCP servers of its session.'
  },
  {
    area: PERMISSIONS,
    file: 'packages/agent-runner/src/session.test.ts',
    names: /^session\/request_permission > |declares no file system and no terminal/,
    why: 'The client never allows a permission request of the agent, and offers the agent no file system and no terminal.'
  },
  {
    area: PERMISSIONS,
    file: 'packages/mcp-gateway/src/agent-endpoint.test.ts',
    names: /^connector tools > .*(approv|authorizeCall)|waits for its approval|name of the host server/,
    why: 'A connector tool reaches the upstream only after an approval of that call, and no connector can pass for the host server.'
  },
  {
    area: PERMISSIONS,
    file: `${E2E_DIR}/chat.spec.ts`,
    names: /only after the user allows it|Allow for this chat|gets no call and no approval|names itself like the app/,
    why: 'A tool that can change data runs only after the user allows it, and the approval is bound to one tool on one server.'
  },
  {
    area: PERMISSIONS,
    file: `${E2E_DIR}/artifacts.spec.ts`,
    names: /did not declare|new approval/,
    why: 'An artifact calls only declared and approved tools, and a change by the agent ends the approval of a tool that changes data.'
  },
  {
    area: PERMISSIONS,
    file: 'apps/desktop/src/main/artifact-service.test.ts',
    names: /^(a tool call from an artifact|approval|an artifact that uses a connector that the user removed|a change by the agent after the approval) > /,
    why: 'The approval of an artifact covers the tools that the screen showed, on the server that the user approved, and ends on a change.'
  },
  {
    area: PERMISSIONS,
    file: 'apps/desktop/src/main/artifact-store.test.ts',
    names: /^(approval|isDeclared) > /,
    why: 'The approval record of an artifact: what it holds, who can write it, and a damaged record counts as none.'
  },
  {
    area: PERMISSIONS,
    file: `${E2E_DIR}/server-lifecycle.spec.ts`,
    names: /approval|never reaches the program|differ from its manifest/,
    why: 'No line of a local server runs without an approval, a program runs only with the tools of its manifest, and a call outside the manifest never reaches the program.'
  },
  {
    area: PERMISSIONS,
    file: `${E2E_DIR}/local-servers.spec.ts`,
    names: /approval|name of the local server/,
    why: 'An update keeps or ends the approval of a local server by the rule, and no connector can pass for a local server.'
  },
  {
    area: PERMISSIONS,
    file: 'apps/desktop/src/main/server-service.test.ts',
    names: /^(the approval after a change by the agent|the approval record|the id of a connector that a server declares) > |cannot be the same or pass for each other/,
    why: 'The approval record of a local server: what it covers, when it ends, that the agent cannot write it, and that tool names cannot pass for each other.'
  },
  {
    area: PERMISSIONS,
    file: 'apps/desktop/src/main/server-lifecycle.test.ts',
    names: /^a server without an approval > |refuses a call before it reaches the program|when the approval ends|version that the caller checked/,
    why: 'A local server starts only with the approved content, and a call runs only on the version that was checked.'
  }
]

function run(args, options = {}) {
  return execFileSync('pnpm', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options })
}

function unitTests(dir) {
  const tests = []
  for (const name of UNIT_PACKAGES) {
    const report = join(dir, `${name.replace(/\W/g, '-')}.json`)
    try {
      run(['--filter', name, 'test', '--reporter=json', `--outputFile=${report}`, '--includeTaskLocation'], { stdio: 'ignore' })
    } catch {
      // A failing test makes vitest exit with an error. The report still lists each test with its status.
    }
    for (const file of JSON.parse(readFileSync(report, 'utf8')).testResults) {
      for (const test of file.assertionResults) {
        tests.push({
          file: relative(ROOT, file.name),
          line: test.location?.line,
          name: [...test.ancestorTitles, test.title].join(' > '),
          status: test.status
        })
      }
    }
  }
  return tests
}

function e2eTests() {
  const report = JSON.parse(run(['--filter', 'ultra-desktop', 'exec', 'playwright', 'test', '--list', '--reporter=json']))
  const tests = []
  const walk = (suite, titles) => {
    for (const child of suite.suites ?? []) walk(child, [...titles, child.title])
    for (const spec of suite.specs ?? []) {
      const expected = spec.tests.find((test) => test.expectedStatus !== 'passed')?.expectedStatus
      tests.push({ file: `${E2E_DIR}/${spec.file}`, line: spec.line, name: [...titles, spec.title].join(' > '), status: expected ?? 'listed' })
    }
  }
  for (const file of report.suites) walk(file, [])
  return tests
}

function protectionTests(tests) {
  const rules = RULES.map((rule) => ({ ...rule, tests: [] }))
  for (const test of tests) {
    const rule = rules.find((candidate) => candidate.file === test.file && (!candidate.names || candidate.names.test(test.name)))
    rule?.tests.push(test)
  }
  return rules
}

/** A unit test counts when it passes, an e2e test when it is listed and not marked to skip. */
const counts = (test) => test.status === 'passed' || test.status === 'listed'
const cell = (text) => text.replaceAll('|', '\\|')
const key = (file, name) => `${file}\n${name}`

function markdown(rules, total) {
  const lines = [
    '# Protection tests',
    '',
    'Written by `node scripts/count-protection-tests.mjs --write <this file>`. Do not edit by hand.',
    '',
    `Count: ${total.all} (${total.unit} unit tests, ${total.e2e} e2e tests). Tests that match a rule and do not count because they fail or skip: ${total.notCounted}. The e2e result comes from CI.`,
    '',
    '## Rules',
    '',
    'A test counts when its file is in this table and its full name (describe titles and title, joined with " > ") matches the pattern. "All" counts every test of the file. A pattern that starts with `^` takes a whole describe block whose topic is a protection. A parameterized unit test counts once for each case. A unit test counts only when it passes. An e2e test counts only when it is not marked to skip. The rules pick tests that fail when their protection breaks. Tests of resource limits (floods, memory, the watchdog, time limits), of atomic writes and of input validation do not count: they keep the app running, not the walls closed. Input validation counts only where it guards a credential or a wall: a connector URL with no plain http to another computer and no password, and a server id that cannot pass for another server or name a path.',
    '',
    '| Area | File | Pattern | Tests | Why |',
    '|---|---|---|---|---|',
    ...rules.map((rule) => `| ${rule.area} | \`${rule.file}\` | ${rule.names ? `\`${cell(rule.names.source)}\`` : 'All'} | ${rule.tests.filter(counts).length} | ${rule.why} |`),
    '',
    '## Tests',
    '',
    '| Area | File | Line | Test |',
    '|---|---|---|---|',
    ...rules.flatMap((rule) => rule.tests.filter(counts).map((test) => `| ${rule.area} | \`${test.file}\` | ${test.line ?? ''} | ${cell(test.name)} |`)),
    ''
  ]
  return lines.join('\n')
}

function listedTests(path) {
  return readFileSync(path, 'utf8')
    .split('## Tests')[1]
    .split('\n')
    .filter((line) => line.startsWith('| ') && line.includes('| `'))
    .map((line) => {
      const [, file, , name] = line.slice(2, -2).split(/ (?<!\\)\| /)
      return key(file.replaceAll('`', ''), name.replaceAll('\\|', '|'))
    })
}

const [mode, path] = process.argv.slice(2)
const dir = mkdtempSync(join(tmpdir(), 'protection-tests-'))
let rules
try {
  rules = protectionTests([...unitTests(dir), ...e2eTests()])
} finally {
  rmSync(dir, { recursive: true, force: true })
}

const found = rules.flatMap((rule) => rule.tests)
const counted = found.filter(counts)
const notCounted = found.filter((test) => !counts(test))
const total = {
  all: counted.length,
  unit: counted.filter((test) => test.status === 'passed').length,
  e2e: counted.filter((test) => test.status === 'listed').length,
  notCounted: notCounted.length
}
for (const test of found) console.log(`${test.file}:${test.line ?? '?'}  ${test.name}  [${test.status}]`)
for (const test of notCounted) console.log(`not counted, ${test.status}: ${test.file}  ${test.name}`)
console.log(`protection tests: ${total.all} (unit ${total.unit}, e2e ${total.e2e}), not counted because they fail or skip: ${total.notCounted}`)

let exitCode = total.notCounted > 0 ? 1 : 0
for (const rule of rules.filter((candidate) => candidate.tests.length === 0)) {
  console.log(`rule matches no test: ${rule.file} ${rule.names ?? 'All'}`)
  exitCode = 1
}
if (mode === '--write') writeFileSync(path, markdown(rules, total))
if (mode === '--check') {
  const current = new Set(counted.map((test) => key(test.file, test.name)))
  const missing = listedTests(path).filter((entry) => !current.has(entry))
  for (const entry of missing) console.log(`missing or not counted: ${entry.replace('\n', '  ')}`)
  console.log(`tests of ${relative(ROOT, path)} that are missing or not counted: ${missing.length}`)
  if (missing.length > 0) exitCode = 1
}
process.exit(exitCode)
