# Protection tests

Written by `node scripts/count-protection-tests.mjs --write <this file>`. Do not edit by hand.

Count: 228 (190 unit tests, 38 e2e tests). Tests that match a rule and do not count because they fail or skip: 0. The e2e result comes from CI.

## Rules

A test counts when its file is in this table and its full name (describe titles and title, joined with " > ") matches the pattern. "All" counts every test of the file. A pattern that starts with `^` takes a whole describe block whose topic is a protection. A parameterized unit test counts once for each case. A unit test counts only when it passes. An e2e test counts only when it is not marked to skip. The rules pick tests that fail when their protection breaks. Tests of resource limits (floods, memory, the watchdog, time limits), of atomic writes and of input validation do not count: they keep the app running, not the walls closed. Input validation counts only where it guards a credential or a wall: a connector URL with no plain http to another computer and no password, and a server id that cannot pass for another server or name a path.

| Area | File | Pattern | Tests | Why |
|---|---|---|---|---|
| Credentials | `packages/mcp-gateway/src/gateway.test.ts` | `^tokens > \|credentials to another URL\|without tokens\|no token request\|authorization URL that is not https\|leaves no credentials\|its credentials on remove\|^add > rejects (http:\/\/example\.com\/mcp\|https:\/\/user:password@example\.com\/mcp) as invalid_url` | 13 | Tokens of a connector reach no value, log line or error, go to no other URL, and leave with the connector. The OAuth flow checks its state and its URL. A connector URL is https or loopback, so a token never goes in plain text, and it holds no password. |
| Credentials | `packages/mcp-gateway/src/upstream.test.ts` | `stores no credentials` | 1 | A disposed connection stores no credentials of a sign-in that ends later. |
| Credentials | `packages/mcp-gateway/src/errors.test.ts` | All | 9 | The description of an error repeats no text from outside, which can hold a token. |
| Credentials | `packages/mcp-gateway/src/loopback.test.ts` | `127\.0\.0\.1 only\|^refuses ` | 5 | The OAuth callback receiver listens on loopback only and takes only the callback with the right state. |
| Credentials | `packages/mcp-gateway/src/agent-endpoint.test.ts` | `bearer token\|Host header\|127\.0\.0\.1 only\|endpoint token` | 4 | The endpoint of the agent needs its bearer token, refuses a foreign Host, listens on loopback, and leaks no token. |
| Credentials | `packages/agent-runner/src/session.test.ts` | `removes header values` | 2 | The bearer header values that the agent gets never reach an error or the kept stderr. |
| Credentials | `apps/desktop/src/main/safe-storage-secret-store.test.ts` | `encrypted bytes\|refuses to write` | 2 | The secret store writes only encrypted bytes and refuses to write without OS encryption. |
| Credentials | `apps/desktop/src/main/connector-list-store.test.ts` | `an http URL to another computer\|a password in a URL` | 2 | The connector list loads no http URL to another computer, over which a token would go in plain text, and no password in a URL. |
| Credentials | `apps/desktop/src/main/keychain.test.ts` | All | 2 | Only the acceptance run, which stores real tokens, uses the keychain of the system. |
| Credentials | `apps/desktop/e2e/secret-store.spec.ts` | All | 1 | Stored credentials hold no plaintext token. |
| Credentials | `apps/desktop/e2e/chat.spec.ts` | `are authorized, and the agent calls a tool on each` | 1 | The OAuth tokens of two servers are on no file of the data folder, in no output of the app, and in no data of the window. |
| Credentials | `apps/desktop/e2e/acceptance-rehearsal.spec.ts` | `store tokens under the fixed key` | 1 | The acceptance script refuses to store real tokens under the fixed key of the test driver. |
| Walls around agent code | `apps/desktop/e2e/artifact-protections.spec.ts` | All | 8 | The file exists for the protections of the artifact sandbox. |
| Walls around agent code | `apps/desktop/e2e/artifacts.spec.ts` | `no network destination\|reads no token\|does not come from the artifact frame\|request filter` | 3 | An artifact reaches no network and no token, and a forged frame message starts no call. |
| Walls around agent code | `apps/desktop/src/main/artifact-document.test.ts` | `^the artifact sandbox policy > ` | 6 | The content policy of an artifact page allows no network and grants no extra right. |
| Walls around agent code | `apps/desktop/src/main/network-lockdown.test.ts` | `blocks \|allows only` | 8 | The network block of the app process. The cases that it allows do not count: they pass when the block is gone. |
| Walls around agent code | `apps/desktop/src/main/files.test.ts` | All | 1 | `directChild`, the second check of each path that holds an id. |
| Walls around agent code | `apps/desktop/src/main/artifact-store.test.ts` | `^ids that are not artifact ids > ` | 9 | The store reads, approves and deletes nothing for an id that is not an artifact id. |
| Walls around agent code | `apps/desktop/src/main/session-store.test.ts` | `^(the folder of a session\|ids that are not session ids) > \|^remove > deletes the folder of the session and no other one` | 3 | The session store reads, writes and deletes nothing for an id that is not a session id, each path with an id is a direct child of the sessions folder, and a delete removes the folder of its session and nothing else. |
| Walls around agent code | `apps/desktop/e2e/server-protections.spec.ts` | All | 6 | The file exists for the protections of the local server sandbox. |
| Walls around agent code | `apps/desktop/e2e/servers.spec.ts` | `no network destination\|reads no token\|cannot read the data of another server\|share no process` | 4 | A local server reaches no network and no token, and cannot reach another server. |
| Walls around agent code | `apps/desktop/e2e/server-lifecycle.spec.ts` | `storage of another server` | 1 | A local server cannot reach the storage of another server. |
| Walls around agent code | `apps/desktop/src/main/server-service.test.ts` | `^files that are not a server > (reads and writes nothing\|does not treat\|stores a new server beside)\|refuses an id from the agent\|^server_create > gives a safe id\|upstream tool of another local server` | 20 | The server store touches nothing for an id that is not a server id, the agent cannot choose an id, a new server gets an id that cannot pass for the host server, a connector or a path, and a local server cannot call another one. |
| Walls around agent code | `apps/desktop/src/main/server-lifecycle.test.ts` | `^the data of a server > (belongs to one server\|is out of reach)\|^remove > (stops the server, deletes its folder and no other one\|deletes only the link)` | 8 | The data of a server belongs to that server, and a remove deletes its folder and nothing else. |
| Walls around agent code | `apps/desktop/src/main/server-code.test.ts` | `does not run the code` | 1 | The check of the code of a server does not run that code. |
| Permission checks | `apps/desktop/src/main/ipc.test.ts` | `does not come from the top frame` | 15 | Every IPC handler checks its sender. |
| Permission checks | `apps/desktop/src/main/session-service.test.ts` | `keep "Allow for this session" in the session where the user gave it` | 1 | "Allow for this session" lets calls through only in the session where the user gave it, and the answer for a call of one session reaches no other session. |
| Permission checks | `apps/desktop/src/main/agent-definition.test.ts` | All | 2 | Claude Code gets no built-in tool and only the tools of the MCP servers of its session. |
| Permission checks | `packages/agent-runner/src/session.test.ts` | `^session\/request_permission > \|declares no file system and no terminal` | 5 | The client never allows a permission request of the agent, and offers the agent no file system and no terminal. |
| Permission checks | `packages/mcp-gateway/src/agent-endpoint.test.ts` | `^connector tools > .*(approv\|authorizeCall)\|waits for its approval\|name of the host server` | 10 | A connector tool reaches the upstream only after an approval of that call, and no connector can pass for the host server. |
| Permission checks | `apps/desktop/e2e/chat.spec.ts` | `only after the user allows it\|Allow for this chat\|gets no call and no approval\|names itself like the app` | 4 | A tool that can change data runs only after the user allows it, and the approval is bound to one tool on one server. |
| Permission checks | `apps/desktop/e2e/artifacts.spec.ts` | `did not declare\|new approval` | 3 | An artifact calls only declared and approved tools, and a change by the agent ends the approval of a tool that changes data. |
| Permission checks | `apps/desktop/src/main/artifact-service.test.ts` | `^(a tool call from an artifact\|approval\|an artifact that uses a connector that the user removed\|a change by the agent after the approval) > ` | 18 | The approval of an artifact covers the tools that the screen showed, on the server that the user approved, and ends on a change. |
| Permission checks | `apps/desktop/src/main/artifact-store.test.ts` | `^(approval\|isDeclared) > ` | 7 | The approval record of an artifact: what it holds, who can write it, and a damaged record counts as none. |
| Permission checks | `apps/desktop/e2e/server-lifecycle.spec.ts` | `approval\|never reaches the program\|differ from its manifest` | 4 | No line of a local server runs without an approval, a program runs only with the tools of its manifest, and a call outside the manifest never reaches the program. |
| Permission checks | `apps/desktop/e2e/local-servers.spec.ts` | `approval\|name of the local server` | 2 | An update keeps or ends the approval of a local server by the rule, and no connector can pass for a local server. |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | `^(the approval after a change by the agent\|the approval record\|the id of a connector that a server declares) > \|cannot be the same or pass for each other` | 31 | The approval record of a local server: what it covers, when it ends, that the agent cannot write it, and that tool names cannot pass for each other. |
| Permission checks | `apps/desktop/src/main/server-lifecycle.test.ts` | `^a server without an approval > \|refuses a call before it reaches the program\|when the approval ends\|version that the caller checked` | 5 | A local server starts only with the approved content, and a call runs only on the version that was checked. |

## Tests

| Area | File | Line | Test |
|---|---|---|---|
| Credentials | `packages/mcp-gateway/src/gateway.test.ts` | 116 | add > rejects http://example.com/mcp as invalid_url |
| Credentials | `packages/mcp-gateway/src/gateway.test.ts` | 116 | add > rejects https://user:password@example.com/mcp as invalid_url |
| Credentials | `packages/mcp-gateway/src/gateway.test.ts` | 301 | add > sends no token request for a callback with a wrong or missing state |
| Credentials | `packages/mcp-gateway/src/gateway.test.ts` | 349 | add > refuses to open an authorization URL that is not https or loopback http |
| Credentials | `packages/mcp-gateway/src/gateway.test.ts` | 568 | callTool and listTools > report upstream_failed with the server message, without tokens |
| Credentials | `packages/mcp-gateway/src/gateway.test.ts` | 652 | reconnect > is cancelled by remove, which leaves no credentials |
| Credentials | `packages/mcp-gateway/src/gateway.test.ts` | 681 | the connector list > loses the entry and its credentials on remove |
| Credentials | `packages/mcp-gateway/src/gateway.test.ts` | 727 | the connector list > does not send stored credentials to another URL |
| Credentials | `packages/mcp-gateway/src/gateway.test.ts` | 771 | tokens > do not leak when the token endpoint quotes them in a json error |
| Credentials | `packages/mcp-gateway/src/gateway.test.ts` | 771 | tokens > do not leak when the token endpoint quotes them in a text error |
| Credentials | `packages/mcp-gateway/src/gateway.test.ts` | 785 | tokens > do not leak when the server quotes them in a failed answer |
| Credentials | `packages/mcp-gateway/src/gateway.test.ts` | 797 | tokens > do not leak when the secret store quotes them in an error |
| Credentials | `packages/mcp-gateway/src/gateway.test.ts` | 818 | tokens > appear in no returned value and no log line across the life of a connector |
| Credentials | `packages/mcp-gateway/src/upstream.test.ts` | 136 | after dispose > stores no credentials of a sign-in that ends later |
| Credentials | `packages/mcp-gateway/src/errors.test.ts` | 17 | describe([OAuthError: server text with a secret]) repeats no text that comes from outside |
| Credentials | `packages/mcp-gateway/src/errors.test.ts` | 17 | describe([OAuthError: server text with a secret]) repeats no text that comes from outside |
| Credentials | `packages/mcp-gateway/src/errors.test.ts` | 17 | describe([SdkHttpError: server text with a secret]) repeats no text that comes from outside |
| Credentials | `packages/mcp-gateway/src/errors.test.ts` | 17 | describe([ProtocolError: server text with a secret]) repeats no text that comes from outside |
| Credentials | `packages/mcp-gateway/src/errors.test.ts` | 17 | describe([SyntaxError: server text with a secret]) repeats no text that comes from outside |
| Credentials | `packages/mcp-gateway/src/errors.test.ts` | 17 | describe([Error: server text with a secret]) repeats no text that comes from outside |
| Credentials | `packages/mcp-gateway/src/errors.test.ts` | 17 | describe([TypeError: server text with a secret]) repeats no text that comes from outside |
| Credentials | `packages/mcp-gateway/src/errors.test.ts` | 17 | describe('server text with a secret') repeats no text that comes from outside |
| Credentials | `packages/mcp-gateway/src/errors.test.ts` | 17 | describe([GatewayFailure: written by the gateway]) repeats no text that comes from outside |
| Credentials | `packages/mcp-gateway/src/loopback.test.ts` | 16 | listens on 127.0.0.1 only |
| Credentials | `packages/mcp-gateway/src/loopback.test.ts` | 25 | refuses a callback with a wrong state and keeps waiting |
| Credentials | `packages/mcp-gateway/src/loopback.test.ts` | 25 | refuses a callback with no state and keeps waiting |
| Credentials | `packages/mcp-gateway/src/loopback.test.ts` | 25 | refuses a callback with an error and a wrong state and keeps waiting |
| Credentials | `packages/mcp-gateway/src/loopback.test.ts` | 35 | refuses another path or method, also with the right state |
| Credentials | `packages/mcp-gateway/src/agent-endpoint.test.ts` | 130 | access > needs the bearer token on every route |
| Credentials | `packages/mcp-gateway/src/agent-endpoint.test.ts` | 141 | access > rejects a request with a foreign Host header |
| Credentials | `packages/mcp-gateway/src/agent-endpoint.test.ts` | 159 | access > listens on 127.0.0.1 only and uses a new token for each endpoint |
| Credentials | `packages/mcp-gateway/src/agent-endpoint.test.ts` | 357 | no event, tool result or log line holds the endpoint token or an upstream token |
| Credentials | `packages/agent-runner/src/session.test.ts` | 320 | unexpected exit > keeps the last 4 KiB of stderr and removes header values from it |
| Credentials | `packages/agent-runner/src/session.test.ts` | 441 | startAgentSession > removes header values from an error that the agent sends |
| Credentials | `apps/desktop/src/main/safe-storage-secret-store.test.ts` | 25 | createSafeStorageSecretStore > writes only the encrypted bytes and reads the value back |
| Credentials | `apps/desktop/src/main/safe-storage-secret-store.test.ts` | 48 | createSafeStorageSecretStore > refuses to write when OS encryption is unavailable |
| Credentials | `apps/desktop/src/main/connector-list-store.test.ts` | 53 | createConnectorListStore > refuses to load a file with an http URL to another computer and leaves the file as it is |
| Credentials | `apps/desktop/src/main/connector-list-store.test.ts` | 53 | createConnectorListStore > refuses to load a file with a password in a URL and leaves the file as it is |
| Credentials | `apps/desktop/src/main/keychain.test.ts` | 12 | keepSystemKeychain > takes the fixed-key switches away for the acceptance run, which stores real tokens |
| Credentials | `apps/desktop/src/main/keychain.test.ts` | 16 | keepSystemKeychain > leaves the switches of a test driver in place otherwise |
| Credentials | `apps/desktop/e2e/secret-store.spec.ts` | 25 | stored credentials hold no plaintext token and survive a restart |
| Credentials | `apps/desktop/e2e/chat.spec.ts` | 13 | two MCP servers added by URL are authorized, and the agent calls a tool on each |
| Credentials | `apps/desktop/e2e/acceptance-rehearsal.spec.ts` | 83 | the acceptance script stops when a run against real servers would store tokens under the fixed key |
| Walls around agent code | `apps/desktop/e2e/artifact-protections.spec.ts` | 14 | the artifact frame is sandboxed and its page carries the content policy |
| Walls around agent code | `apps/desktop/e2e/artifact-protections.spec.ts` | 39 | an artifact cannot move its frame, also not to the page of another artifact |
| Walls around agent code | `apps/desktop/e2e/artifact-protections.spec.ts` | 57 | the app window opens no other window, goes to no other page, and grants no permission |
| Walls around agent code | `apps/desktop/e2e/artifact-protections.spec.ts` | 85 | the tests keep the fixed key of the test driver, and the acceptance run gets the keychain of the system |
| Walls around agent code | `apps/desktop/e2e/artifact-protections.spec.ts` | 102 | an artifact cannot make the app look up a host name |
| Walls around agent code | `apps/desktop/e2e/artifact-protections.spec.ts` | 130 | an approval does not pass to another server that takes the same connector id |
| Walls around agent code | `apps/desktop/e2e/artifact-protections.spec.ts` | 161 | Allow answers the screen that the user saw, not a version that the agent wrote after it |
| Walls around agent code | `apps/desktop/e2e/artifact-protections.spec.ts` | 213 | an artifact still works after the user removes one of its connectors |
| Walls around agent code | `apps/desktop/e2e/artifacts.spec.ts` | 141 | an artifact reaches no network destination and reads no token |
| Walls around agent code | `apps/desktop/e2e/artifacts.spec.ts` | 414 | a message that does not come from the artifact frame starts no tool call |
| Walls around agent code | `apps/desktop/e2e/artifacts.spec.ts` | 434 | the request filter and the dead proxy each stop a request on their own |
| Walls around agent code | `apps/desktop/src/main/artifact-document.test.ts` | 5 | the artifact sandbox policy > allows no network destination in any directive |
| Walls around agent code | `apps/desktop/src/main/artifact-document.test.ts` | 13 | the artifact sandbox policy > never grants allow-same-origin |
| Walls around agent code | `apps/desktop/src/main/artifact-document.test.ts` | 13 | the artifact sandbox policy > never grants allow-top-navigation |
| Walls around agent code | `apps/desktop/src/main/artifact-document.test.ts` | 13 | the artifact sandbox policy > never grants allow-popups |
| Walls around agent code | `apps/desktop/src/main/artifact-document.test.ts` | 13 | the artifact sandbox policy > never grants allow-modals |
| Walls around agent code | `apps/desktop/src/main/artifact-document.test.ts` | 13 | the artifact sandbox policy > never grants allow-downloads |
| Walls around agent code | `apps/desktop/src/main/network-lockdown.test.ts` | 5 | isAllowedRequest > blocks https://example.com/ in a packaged app |
| Walls around agent code | `apps/desktop/src/main/network-lockdown.test.ts` | 5 | isAllowedRequest > blocks http://127.0.0.1:8080/steal in a packaged app |
| Walls around agent code | `apps/desktop/src/main/network-lockdown.test.ts` | 5 | isAllowedRequest > blocks ws://example.com/ in a packaged app |
| Walls around agent code | `apps/desktop/src/main/network-lockdown.test.ts` | 5 | isAllowedRequest > blocks wss://example.com/ in a packaged app |
| Walls around agent code | `apps/desktop/src/main/network-lockdown.test.ts` | 5 | isAllowedRequest > blocks ftp://example.com/ in a packaged app |
| Walls around agent code | `apps/desktop/src/main/network-lockdown.test.ts` | 5 | isAllowedRequest > blocks file://server/share/page.html in a packaged app |
| Walls around agent code | `apps/desktop/src/main/network-lockdown.test.ts` | 5 | isAllowedRequest > blocks not a url in a packaged app |
| Walls around agent code | `apps/desktop/src/main/network-lockdown.test.ts` | 16 | isAllowedRequest > allows only the dev server origin when one is set |
| Walls around agent code | `apps/desktop/src/main/files.test.ts` | 6 | accepts a path only when it is a direct child of the folder |
| Walls around agent code | `apps/desktop/src/main/artifact-store.test.ts` | 297 | ids that are not artifact ids > reads, approves and deletes nothing for ".." |
| Walls around agent code | `apps/desktop/src/main/artifact-store.test.ts` | 297 | ids that are not artifact ids > reads, approves and deletes nothing for "../.." |
| Walls around agent code | `apps/desktop/src/main/artifact-store.test.ts` | 297 | ids that are not artifact ids > reads, approves and deletes nothing for "../../.." |
| Walls around agent code | `apps/desktop/src/main/artifact-store.test.ts` | 297 | ids that are not artifact ids > reads, approves and deletes nothing for "../../../.." |
| Walls around agent code | `apps/desktop/src/main/artifact-store.test.ts` | 297 | ids that are not artifact ids > reads, approves and deletes nothing for "." |
| Walls around agent code | `apps/desktop/src/main/artifact-store.test.ts` | 297 | ids that are not artifact ids > reads, approves and deletes nothing for "manifest.json" |
| Walls around agent code | `apps/desktop/src/main/artifact-store.test.ts` | 297 | ids that are not artifact ids > reads, approves and deletes nothing for "" |
| Walls around agent code | `apps/desktop/src/main/artifact-store.test.ts` | 309 | ids that are not artifact ids > does not treat a folder with another name as an artifact, even with valid files in it |
| Walls around agent code | `apps/desktop/src/main/artifact-store.test.ts` | 320 | ids that are not artifact ids > deletes an artifact and its approval |
| Walls around agent code | `apps/desktop/src/main/session-store.test.ts` | 181 | remove > deletes the folder of the session and no other one |
| Walls around agent code | `apps/desktop/src/main/session-store.test.ts` | 258 | the folder of a session > is a direct child of the sessions folder, and only for a UUID |
| Walls around agent code | `apps/desktop/src/main/session-store.test.ts` | 271 | ids that are not session ids > read, update and remove touch nothing, and a write is refused |
| Walls around agent code | `apps/desktop/e2e/server-protections.spec.ts` | 12 | a program gets the language, timers and nothing else of a Worker |
| Walls around agent code | `apps/desktop/e2e/server-protections.spec.ts` | 39 | the page of a server allows no source, has no origin, and runs in the sandbox of the system |
| Walls around agent code | `apps/desktop/e2e/server-protections.spec.ts` | 53 | the request filter, the dead proxy and the WebRTC policy cover the page of a server |
| Walls around agent code | `apps/desktop/e2e/server-protections.spec.ts` | 88 | the page of a server cannot leave, show anything to the user, save a file or get a permission |
| Walls around agent code | `apps/desktop/e2e/server-protections.spec.ts` | 130 | the app API refuses the page of a server and sends it nothing, even when that page has the IPC of Electron |
| Walls around agent code | `apps/desktop/e2e/server-protections.spec.ts` | 162 | the app quits when the user closes the window, also while a server loops |
| Walls around agent code | `apps/desktop/e2e/servers.spec.ts` | 45 | a server reaches no network destination in the 14 ways of the artifact test |
| Walls around agent code | `apps/desktop/e2e/servers.spec.ts` | 114 | a server reads no token and gets no API of Node.js, Electron or the app page |
| Walls around agent code | `apps/desktop/e2e/servers.spec.ts` | 239 | a server cannot read the data of another server |
| Walls around agent code | `apps/desktop/e2e/servers.spec.ts` | 266 | two servers share no process and no session |
| Walls around agent code | `apps/desktop/e2e/server-lifecycle.spec.ts` | 252 | a server cannot read or write the storage of another server |
| Walls around agent code | `apps/desktop/src/main/server-service.test.ts` | 134 | server_create > gives a safe id to a server with the name of a connector |
| Walls around agent code | `apps/desktop/src/main/server-service.test.ts` | 134 | server_create > gives a safe id to a server with the name of the server of the app |
| Walls around agent code | `apps/desktop/src/main/server-service.test.ts` | 134 | server_create > gives a safe id to a server with the name of the server of the local tools |
| Walls around agent code | `apps/desktop/src/main/server-service.test.ts` | 134 | server_create > gives a safe id to a server with the name of a path |
| Walls around agent code | `apps/desktop/src/main/server-service.test.ts` | 134 | server_create > gives a safe id to a server with the name of a separator of a tool name |
| Walls around agent code | `apps/desktop/src/main/server-service.test.ts` | 134 | server_create > gives a safe id to a server with the name of no letter that an id can have |
| Walls around agent code | `apps/desktop/src/main/server-service.test.ts` | 149 | server_create > refuses an id from the agent |
| Walls around agent code | `apps/desktop/src/main/server-service.test.ts` | 267 | content that the app refuses > an upstream tool of another local server, also when the gateway lists local servers as connectors |
| Walls around agent code | `apps/desktop/src/main/server-service.test.ts` | 565 | files that are not a server > reads and writes nothing for the id ".." |
| Walls around agent code | `apps/desktop/src/main/server-service.test.ts` | 565 | files that are not a server > reads and writes nothing for the id "../.." |
| Walls around agent code | `apps/desktop/src/main/server-service.test.ts` | 565 | files that are not a server > reads and writes nothing for the id "../../.." |
| Walls around agent code | `apps/desktop/src/main/server-service.test.ts` | 565 | files that are not a server > reads and writes nothing for the id "../../../.." |
| Walls around agent code | `apps/desktop/src/main/server-service.test.ts` | 565 | files that are not a server > reads and writes nothing for the id "../../../../outside.txt" |
| Walls around agent code | `apps/desktop/src/main/server-service.test.ts` | 565 | files that are not a server > reads and writes nothing for the id "." |
| Walls around agent code | `apps/desktop/src/main/server-service.test.ts` | 565 | files that are not a server > reads and writes nothing for the id "" |
| Walls around agent code | `apps/desktop/src/main/server-service.test.ts` | 565 | files that are not a server > reads and writes nothing for the id "counter/" |
| Walls around agent code | `apps/desktop/src/main/server-service.test.ts` | 565 | files that are not a server > reads and writes nothing for the id "manifest.json" |
| Walls around agent code | `apps/desktop/src/main/server-service.test.ts` | 576 | files that are not a server > does not treat a folder with another name as a server, even with the files of a server in it |
| Walls around agent code | `apps/desktop/src/main/server-service.test.ts` | 594 | files that are not a server > stores a new server beside a file with the name of a server, and does not give its id away |
| Walls around agent code | `apps/desktop/src/main/server-service.test.ts` | 594 | files that are not a server > stores a new server beside a folder whose manifest cannot be read, and does not give its id away |
| Walls around agent code | `apps/desktop/src/main/server-lifecycle.test.ts` | 384 | the data of a server > belongs to one server |
| Walls around agent code | `apps/desktop/src/main/server-lifecycle.test.ts` | 464 | the data of a server > is out of reach for the id "gone" |
| Walls around agent code | `apps/desktop/src/main/server-lifecycle.test.ts` | 464 | the data of a server > is out of reach for the id ".." |
| Walls around agent code | `apps/desktop/src/main/server-lifecycle.test.ts` | 464 | the data of a server > is out of reach for the id "../.." |
| Walls around agent code | `apps/desktop/src/main/server-lifecycle.test.ts` | 464 | the data of a server > is out of reach for the id "counter/" |
| Walls around agent code | `apps/desktop/src/main/server-lifecycle.test.ts` | 464 | the data of a server > is out of reach for the id "" |
| Walls around agent code | `apps/desktop/src/main/server-lifecycle.test.ts` | 480 | remove > stops the server, deletes its folder and no other one, and frees the id |
| Walls around agent code | `apps/desktop/src/main/server-lifecycle.test.ts` | 519 | remove > deletes only the link when a link has the name of a server |
| Walls around agent code | `apps/desktop/src/main/server-code.test.ts` | 45 | codeProblem > does not run the code |
| Permission checks | `apps/desktop/src/main/ipc.test.ts` | 51 | registerIpc > refuses every call that does not come from the top frame of the app window |
| Permission checks | `apps/desktop/src/main/ipc.test.ts` | 92 | the channels of the sessions > sessions:list passes its arguments to the session service, and a call that does not come from the top frame of the app window reaches nothing |
| Permission checks | `apps/desktop/src/main/ipc.test.ts` | 92 | the channels of the sessions > sessions:open passes its arguments to the session service, and a call that does not come from the top frame of the app window reaches nothing |
| Permission checks | `apps/desktop/src/main/ipc.test.ts` | 92 | the channels of the sessions > sessions:open-new passes its arguments to the session service, and a call that does not come from the top frame of the app window reaches nothing |
| Permission checks | `apps/desktop/src/main/ipc.test.ts` | 92 | the channels of the sessions > sessions:create passes its arguments to the session service, and a call that does not come from the top frame of the app window reaches nothing |
| Permission checks | `apps/desktop/src/main/ipc.test.ts` | 92 | the channels of the sessions > sessions:send passes its arguments to the session service, and a call that does not come from the top frame of the app window reaches nothing |
| Permission checks | `apps/desktop/src/main/ipc.test.ts` | 92 | the channels of the sessions > sessions:stop passes its arguments to the session service, and a call that does not come from the top frame of the app window reaches nothing |
| Permission checks | `apps/desktop/src/main/ipc.test.ts` | 92 | the channels of the sessions > sessions:restart passes its arguments to the session service, and a call that does not come from the top frame of the app window reaches nothing |
| Permission checks | `apps/desktop/src/main/ipc.test.ts` | 92 | the channels of the sessions > sessions:resolve-approval passes its arguments to the session service, and a call that does not come from the top frame of the app window reaches nothing |
| Permission checks | `apps/desktop/src/main/ipc.test.ts` | 92 | the channels of the sessions > sessions:rename passes its arguments to the session service, and a call that does not come from the top frame of the app window reaches nothing |
| Permission checks | `apps/desktop/src/main/ipc.test.ts` | 92 | the channels of the sessions > sessions:pin passes its arguments to the session service, and a call that does not come from the top frame of the app window reaches nothing |
| Permission checks | `apps/desktop/src/main/ipc.test.ts` | 92 | the channels of the sessions > sessions:archive passes its arguments to the session service, and a call that does not come from the top frame of the app window reaches nothing |
| Permission checks | `apps/desktop/src/main/ipc.test.ts` | 92 | the channels of the sessions > sessions:unarchive passes its arguments to the session service, and a call that does not come from the top frame of the app window reaches nothing |
| Permission checks | `apps/desktop/src/main/ipc.test.ts` | 92 | the channels of the sessions > sessions:delete passes its arguments to the session service, and a call that does not come from the top frame of the app window reaches nothing |
| Permission checks | `apps/desktop/src/main/ipc.test.ts` | 92 | the channels of the sessions > sessions:search passes its arguments to the session service, and a call that does not come from the top frame of the app window reaches nothing |
| Permission checks | `apps/desktop/src/main/session-service.test.ts` | 225 | sessions that run at the same time > keep "Allow for this session" in the session where the user gave it |
| Permission checks | `apps/desktop/src/main/agent-definition.test.ts` | 7 | claudeCodeDefinition > gives Claude Code no built-in tool and none of the settings of the user |
| Permission checks | `apps/desktop/src/main/agent-definition.test.ts` | 16 | claudeCodeDefinition > allows the tools of each MCP server that the session gets, and nothing else |
| Permission checks | `packages/agent-runner/src/session.test.ts` | 224 | session/new and initialize > declares no file system and no terminal capability |
| Permission checks | `packages/agent-runner/src/session.test.ts` | 235 | session/request_permission > selects the reject option |
| Permission checks | `packages/agent-runner/src/session.test.ts` | 250 | session/request_permission > never selects an allow option when the options are ["allow_once","reject_always"] |
| Permission checks | `packages/agent-runner/src/session.test.ts` | 250 | session/request_permission > never selects an allow option when the options are ["allow_once","allow_always"] |
| Permission checks | `packages/agent-runner/src/session.test.ts` | 250 | session/request_permission > never selects an allow option when the options are [] |
| Permission checks | `packages/mcp-gateway/src/agent-endpoint.test.ts` | 101 | does not start when a connector has the name of the host server |
| Permission checks | `packages/mcp-gateway/src/agent-endpoint.test.ts` | 183 | access > ends with close while a call still waits for its approval |
| Permission checks | `packages/mcp-gateway/src/agent-endpoint.test.ts` | 198 | connector tools > are listed and callable on each upstream when the call is approved |
| Permission checks | `packages/mcp-gateway/src/agent-endpoint.test.ts` | 216 | connector tools > reach authorizeCall with the same call as the events, with the listing entry when it is known |
| Permission checks | `packages/mcp-gateway/src/agent-endpoint.test.ts` | 237 | connector tools > are not called on the upstream when authorizeCall answers false |
| Permission checks | `packages/mcp-gateway/src/agent-endpoint.test.ts` | 237 | connector tools > are not called on the upstream when authorizeCall throws |
| Permission checks | `packages/mcp-gateway/src/agent-endpoint.test.ts` | 237 | connector tools > are not called on the upstream when authorizeCall is absent |
| Permission checks | `packages/mcp-gateway/src/agent-endpoint.test.ts` | 252 | connector tools > are not called on the upstream when the agent disconnects before the approval |
| Permission checks | `packages/mcp-gateway/src/agent-endpoint.test.ts` | 285 | connector tools > are not sent when the connector is removed while the call waits for approval |
| Permission checks | `packages/mcp-gateway/src/agent-endpoint.test.ts` | 285 | connector tools > are not sent when the connector is replaced by another server with the same id while the call waits for approval |
| Permission checks | `apps/desktop/e2e/chat.spec.ts` | 78 | a tool that can change data runs only after the user allows it |
| Permission checks | `apps/desktop/e2e/chat.spec.ts` | 257 | a server that names itself like the app gets another connector id |
| Permission checks | `apps/desktop/e2e/chat.spec.ts` | 267 | "Allow for this chat" covers one tool on one server and ends with the chat |
| Permission checks | `apps/desktop/e2e/chat.spec.ts` | 310 | a server that takes the id of a removed connector gets no call and no approval from the running chat |
| Permission checks | `apps/desktop/e2e/artifacts.spec.ts` | 90 | the app refuses a tool that the artifact did not declare, and the MCP server receives no call |
| Permission checks | `apps/desktop/e2e/artifacts.spec.ts` | 248 | after a restart the artifact is in the list, opens without a new approval, and still works |
| Permission checks | `apps/desktop/e2e/artifacts.spec.ts` | 288 | after the agent changes an artifact, a tool that can change data needs a new approval and a read-only tool keeps it |
| Permission checks | `apps/desktop/src/main/artifact-service.test.ts` | 96 | a tool call from an artifact > reaches the connector only for a tool that the artifact declares and the user approved |
| Permission checks | `apps/desktop/src/main/artifact-service.test.ts` | 109 | a tool call from an artifact > is refused for a tool that was approved and is no longer declared |
| Permission checks | `apps/desktop/src/main/artifact-service.test.ts` | 119 | a tool call from an artifact > is refused when the connector id points at another server than the one that the user approved |
| Permission checks | `apps/desktop/src/main/artifact-service.test.ts` | 133 | a tool call from an artifact > is refused when its arguments are not an object |
| Permission checks | `apps/desktop/src/main/artifact-service.test.ts` | 143 | approval > covers the tools that the screen showed, and no other tool that the artifact declares |
| Permission checks | `apps/desktop/src/main/artifact-service.test.ts` | 154 | approval > approves nothing when the agent changed the artifact after the screen appeared |
| Permission checks | `apps/desktop/src/main/artifact-service.test.ts` | 167 | approval > does not put back an approval that a change by the agent ends at the same moment |
| Permission checks | `apps/desktop/src/main/artifact-service.test.ts` | 190 | approval > does not cover a tool that the artifact does not declare |
| Permission checks | `apps/desktop/src/main/artifact-service.test.ts` | 200 | approval > does not cover a server that the connector did not point at when the user answered |
| Permission checks | `apps/desktop/src/main/artifact-service.test.ts` | 210 | approval > needs no tool list from a connector once every tool is approved |
| Permission checks | `apps/desktop/src/main/artifact-service.test.ts` | 225 | an artifact that uses a connector that the user removed > still opens, keeps its other approvals, and says that the connector is gone |
| Permission checks | `apps/desktop/src/main/artifact-service.test.ts` | 238 | an artifact that uses a connector that the user removed > keeps the approvals when an answer names a tool without a server |
| Permission checks | `apps/desktop/src/main/artifact-service.test.ts` | 250 | an artifact that uses a connector that the user removed > asks about the tool when a connector with that id is back on another server |
| Permission checks | `apps/desktop/src/main/artifact-service.test.ts` | 262 | a change by the agent after the approval > ends the approval of a tool that can change data, and keeps it for a read-only tool |
| Permission checks | `apps/desktop/src/main/artifact-service.test.ts` | 273 | a change by the agent after the approval > ends the approval before the new page exists |
| Permission checks | `apps/desktop/src/main/artifact-service.test.ts` | 288 | a change by the agent after the approval > judges read-only by the server that the user approved, not by another server with the same connector id |
| Permission checks | `apps/desktop/src/main/artifact-service.test.ts` | 301 | a change by the agent after the approval > asks again for a tool that an update removed and a later update added again |
| Permission checks | `apps/desktop/src/main/artifact-service.test.ts` | 311 | a change by the agent after the approval > keeps every approval when only the title changes |
| Permission checks | `apps/desktop/src/main/artifact-store.test.ts` | 227 | approval > starts with no approval |
| Permission checks | `apps/desktop/src/main/artifact-store.test.ts` | 233 | approval > stores the approved tools with the server that each one is on |
| Permission checks | `apps/desktop/src/main/artifact-store.test.ts` | 240 | approval > keeps only tools that the manifest declares, once each |
| Permission checks | `apps/desktop/src/main/artifact-store.test.ts` | 248 | approval > does not let an update or a create write the approval record |
| Permission checks | `apps/desktop/src/main/artifact-store.test.ts` | 256 | approval > treats a corrupt approval record, and one from before approvals named a server, as no approval |
| Permission checks | `apps/desktop/src/main/artifact-store.test.ts` | 268 | approval > returns not-found when it approves an artifact that does not exist |
| Permission checks | `apps/desktop/src/main/artifact-store.test.ts` | 286 | isDeclared > matches a tool by connector and name together |
| Permission checks | `apps/desktop/e2e/server-lifecycle.spec.ts` | 22 | no line of a server runs without an approval |
| Permission checks | `apps/desktop/e2e/server-lifecycle.spec.ts` | 109 | a program whose tools differ from its manifest does not run, and the reason names the tool |
| Permission checks | `apps/desktop/e2e/server-lifecycle.spec.ts` | 143 | a call that does not fit the manifest never reaches the program |
| Permission checks | `apps/desktop/e2e/server-lifecycle.spec.ts` | 296 | an update restarts the server when the approval stays, and stops it when the approval ends |
| Permission checks | `apps/desktop/e2e/local-servers.spec.ts` | 11 | the agent stores a local server, corrects a refused one, and an update keeps or ends the approval by the rule |
| Permission checks | `apps/desktop/e2e/local-servers.spec.ts` | 87 | a connector with the name of the local server gets another id |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 170 | the id of a connector that a server declares > does not go to a new server after the user removes the connector |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 183 | the id of a connector that a server declares > does not go to a new server when the connector goes during the create of the server that declares it |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 183 | the id of a connector that a server declares > does not go to a new server when the connector goes during the update of the server that declares it |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 190 | the id of a connector that a server declares > does not go to the server that declares it |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 200 | the names of the tools > cannot be the same or pass for each other on two servers |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 360 | the approval after a change by the agent > stays when only the code changes |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 360 | the approval after a change by the agent > stays when only the name changes |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 360 | the approval after a change by the agent > stays when a tool changes its mark from "changes data" to "read-only" |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 360 | the approval after a change by the agent > stays when the server can do less |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 360 | the approval after a change by the agent > ends when a tool is new |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 360 | the approval after a change by the agent > ends when an upstream tool is new, also one that only reads |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 360 | the approval after a change by the agent > ends at each change while the server declares an upstream tool that writes |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 367 | the approval after a change by the agent > does not begin with a change that would keep it |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 373 | the approval after a change by the agent > does not come back when the agent restores the approved version |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 383 | the approval after a change by the agent > counts what an upstream tool does on the server that the user approved |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 399 | the approval record > counts only for the servers that the user saw |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 410 | the approval record > takes an answer only for the present version, with a URL for each connector |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 420 | the approval record > takes no answer for a connector whose id is a name of each object, when the screen showed no URL for it |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 454 | the approval record > takes no answer for the old version after a change of only the name |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 454 | the approval record > takes no answer for the old version after a change of only the description |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 454 | the approval record > takes no answer for the old version after a change of only the name of a tool |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 454 | the approval record > takes no answer for the old version after a change of only the description of a tool |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 454 | the approval record > takes no answer for the old version after a change of only the input schema of a tool |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 454 | the approval record > takes no answer for the old version after a change of only the read-only mark of a tool |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 454 | the approval record > takes no answer for the old version after a change of only the connector of an upstream tool |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 454 | the approval record > takes no answer for the old version after a change of only the name of an upstream tool |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 454 | the approval record > takes no answer for the old version after a change of only the code |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 466 | the approval record > takes no answer for another server with the same content |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 473 | the approval record > does not move to a version that the agent stores while the user answers |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 488 | the approval record > cannot be made or changed by a tool of the agent |
| Permission checks | `apps/desktop/src/main/server-service.test.ts` | 505 | the approval record > counts as none when its file is damaged |
| Permission checks | `apps/desktop/src/main/server-lifecycle.test.ts` | 84 | a server without an approval > never starts, whatever the app does with it |
| Permission checks | `apps/desktop/src/main/server-lifecycle.test.ts` | 101 | a server without an approval > starts with exactly the approved content |
| Permission checks | `apps/desktop/src/main/server-lifecycle.test.ts` | 246 | callTool > refuses a call before it reaches the program |
| Permission checks | `apps/desktop/src/main/server-lifecycle.test.ts` | 268 | callTool > runs on the version that the caller checked, also when an update arrives first |
| Permission checks | `apps/desktop/src/main/server-lifecycle.test.ts` | 372 | server_update > stops the program and does not start the new one when the approval ends |
