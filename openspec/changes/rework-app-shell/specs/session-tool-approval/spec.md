# Spec Delta

## Purpose

The approval that the user gives with "Allow for this session": which calls it covers, how long it stays valid, and when the app deletes it. It is a permission check, so each rule here has a test that fails when the rule breaks.

## ADDED Requirements

### Requirement: Approval for the whole session
After the user picks "Allow for this session" for a tool, the app SHALL let the agent of that session call the same tool on the same server without a new card.

#### Scenario: Second call
- **GIVEN** the user picked "Allow for this session" for the tool `save_issue`
- **WHEN** the agent calls `save_issue` again in the same session
- **THEN** no approval card appears
- **AND** the call reaches the server

### Requirement: Approval survives a return and a restart
The approval SHALL stay valid when the user leaves the session and returns, when the session is archived and unarchived, and when the app starts again.

#### Scenario: Restart
- **GIVEN** the user picked "Allow for this session" for `save_issue` in session A
- **WHEN** the app starts again, the user opens session A and the agent calls `save_issue`
- **THEN** no approval card appears
- **AND** the call reaches the server

#### Scenario: Archive and unarchive
- **GIVEN** the user picked "Allow for this session" for `save_issue` in session A
- **WHEN** the user archives session A, unarchives it, and the agent calls `save_issue`
- **THEN** no approval card appears

### Requirement: Approval bound to the server and the tool
An approval SHALL count only for the tool name and the server URL that the card showed. A call to another tool, or to the same tool name on a server with another URL, MUST get a new card.

#### Scenario: Another tool of the same server
- **GIVEN** the user picked "Allow for this session" for `save_issue`
- **WHEN** the agent calls `delete_issue` on the same server
- **THEN** an approval card appears
- **AND** the server receives no call before the user answers

#### Scenario: The connector points at another server
- **GIVEN** the user picked "Allow for this session" for `save_issue` on a connector
- **WHEN** the user removes that connector, adds a server with another URL that gets the same connector id, reloads the connectors, and the agent calls `save_issue`
- **THEN** an approval card appears
- **AND** the new server receives no call before the user answers

### Requirement: Approval bound to one session
An approval MUST NOT count in another session.

#### Scenario: Second session
- **GIVEN** the user picked "Allow for this session" for `save_issue` in session A
- **WHEN** the agent of session B calls `save_issue` on the same server
- **THEN** an approval card appears in session B

### Requirement: Delete removes the approval
When the user deletes a session for good, the app SHALL delete each approval of that session.

#### Scenario: Delete
- **GIVEN** the user picked "Allow for this session" in session A
- **WHEN** the user deletes session A and confirms
- **THEN** the data folder of the app holds no approval record of session A

### Requirement: The agent cannot write an approval
No tool that the agent can call SHALL create, change or delete an approval. Only a click of the user on the approval card creates one.

#### Scenario: Agent tools with the id of a session
- **GIVEN** session A has no approval
- **WHEN** the agent calls each tool that the app gives it, with arguments that name session A and its approval record
- **THEN** session A has no approval
- **WHEN** the agent then calls a tool that can change data
- **THEN** an approval card appears
