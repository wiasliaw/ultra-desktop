# Spec Delta

## Purpose

The sessions of the user with the agent: how a session starts, how the list shows and finds sessions, how the user returns to one and continues it, and how a session is renamed, pinned, archived and deleted.

## ADDED Requirements

### Requirement: New session
"New session" SHALL show an empty session and MUST keep the session that was on the screen. A session SHALL enter the list when the user sends its first message.

#### Scenario: The earlier session stays
- **GIVEN** a session with messages is on the screen
- **WHEN** the user clicks "New session"
- **THEN** the middle column shows an empty session
- **AND** the earlier session is in the list with its messages

#### Scenario: An empty session is not listed
- **WHEN** the user clicks "New session" three times and sends no message
- **THEN** the session list has no new row

### Requirement: First title of a session
The first title of a session SHALL be the local date and a number, in the form `2027-01-02 #3`. The number SHALL start at 1 each day and MUST NOT be used twice on one day.

#### Scenario: Two sessions on one day
- **GIVEN** no session started today
- **WHEN** the user sends the first message of a new session
- **THEN** its title is the date of today and `#1`
- **WHEN** the user sends the first message of a second new session
- **THEN** its title is the date of today and `#2`

#### Scenario: A deleted number is not used again
- **GIVEN** the sessions `#1` and `#2` of today exist
- **WHEN** the user deletes `#2` and starts another session
- **THEN** the title of the new session ends in `#3`

### Requirement: Groups of the session list
The session list SHALL show the pinned sessions first, and then the groups "Today", "Yesterday" and "Earlier" by the last activity. In a group, the session with the newest activity SHALL be first.

#### Scenario: Groups by date
- **GIVEN** one session had activity today and one had activity two days ago
- **WHEN** the user looks at the list
- **THEN** the first session is under "Today" and the second is under "Earlier"

### Requirement: Marks of a session row
A session row SHALL show one of four marks when the state applies: running, needs approval, finished and not read, failed.

#### Scenario: Running
- **WHEN** the agent works on an answer in a session
- **THEN** the row of that session shows the running mark

#### Scenario: Needs approval
- **WHEN** the agent of a session that is not on the screen asks for a tool that can change data
- **THEN** the row of that session shows the needs-approval mark

#### Scenario: Finished and not read
- **GIVEN** the agent works in a session that is not on the screen
- **WHEN** the answer ends
- **THEN** the row shows the not-read mark
- **WHEN** the user opens that session
- **THEN** the row shows no mark

#### Scenario: Failed
- **WHEN** the agent of a session stops with an error
- **THEN** the row of that session shows the failed mark

### Requirement: Messages survive a restart
The app SHALL keep the messages of each session, with its tool calls, cards and errors, and SHALL show them again after a restart.

#### Scenario: Restart
- **GIVEN** a session holds a user message, an answer, a tool call and an artifact card
- **WHEN** the app starts again and the user opens that session
- **THEN** the four items are on the screen in the same order

### Requirement: Return to a session
The user SHALL be able to open a session from the list and continue it. The agent MUST have the earlier messages of that session as its context.

#### Scenario: Continue after a restart
- **GIVEN** a session in which the user gave the agent a word to remember
- **WHEN** the app starts again, the user opens that session and asks for the word
- **THEN** the answer of the agent holds the word

#### Scenario: The session cannot be resumed
- **GIVEN** the provider no longer has the data of a session
- **WHEN** the user opens that session and sends a message
- **THEN** the session shows an error that says the session cannot continue
- **AND** the earlier messages stay on the screen

### Requirement: Time to return to a session
When the user opens an idle session, the app SHALL show its messages in 200 ms or less and SHALL accept a new message in 2 s or less.

#### Scenario: Open an idle session
- **GIVEN** an idle session with 200 messages that is not on the screen
- **WHEN** the user clicks its row
- **THEN** the last message is on the screen 200 ms later or sooner
- **AND** the message box accepts a message 2 s later or sooner

### Requirement: Sessions run at the same time
The app SHALL let several sessions run at the same time, with no limit on their number. A session MUST keep running when the user opens another view.

#### Scenario: Two running sessions
- **GIVEN** the agent works on an answer in session A
- **WHEN** the user starts session B and sends a message
- **THEN** session B gets its answer
- **AND** session A gets its answer without a new action of the user

### Requirement: No agent process for an idle session
The app SHALL end the agent process of a session that is idle and not on the screen.

#### Scenario: Leave an idle session
- **GIVEN** session A is idle and on the screen
- **WHEN** the user opens session B
- **THEN** the agent process of session A ends

### Requirement: Search in the session list
The search field SHALL keep the sessions whose title or messages hold the text, without regard to upper and lower case. For a match in a message, the row SHALL show a part of that message.

#### Scenario: Match in a title
- **WHEN** the user types a part of a session title
- **THEN** the list shows that session

#### Scenario: Match in a message
- **GIVEN** only one session holds the word "threshold", in a message
- **WHEN** the user types "THRESHOLD"
- **THEN** the list shows only that session, with a part of the message under its title

#### Scenario: No match
- **WHEN** the user types a text that no session holds
- **THEN** the list says that no session matches the text

### Requirement: Rename a session
The user SHALL be able to give a session a new title from the menu of its row.

#### Scenario: Rename
- **WHEN** the user picks "Rename" on a row and enters "Inventory tool"
- **THEN** the row and the header of the session show "Inventory tool"
- **AND** they show it after a restart

### Requirement: Pin a session
The user SHALL be able to pin and unpin a session from the menu of its row. Pinned sessions SHALL be in the group "Pinned" at the top of the list.

#### Scenario: Pin and unpin
- **WHEN** the user picks "Pin" on a row
- **THEN** the row is under "Pinned"
- **WHEN** the user picks "Unpin" on that row
- **THEN** the row is in its date group again

### Requirement: Archive a session
"Archive" SHALL move a session out of the active list. The "Archived" filter above the list SHALL show the archived sessions. An archived session SHALL be readable and MUST NOT accept a message until the user unarchives it.

#### Scenario: Archive and read
- **WHEN** the user picks "Archive" on a row
- **THEN** the row is not in the active list
- **WHEN** the user picks the "Archived" filter and opens that session
- **THEN** its messages are on the screen
- **AND** the session has no message box and shows "Unarchive"

#### Scenario: Unarchive
- **WHEN** the user clicks "Unarchive" in an archived session
- **THEN** the session is in the active list and has a message box

### Requirement: Delete a session
"Delete" SHALL ask for a confirmation and then remove the session from the app for good: its title, its pin and its messages.

#### Scenario: Confirm
- **WHEN** the user picks "Delete" on a row and confirms
- **THEN** the session is in no list
- **AND** it is in no list after a restart
- **AND** a search for a word of its messages finds nothing

#### Scenario: Cancel
- **WHEN** the user picks "Delete" on a row and cancels
- **THEN** the session is in the list with its messages

### Requirement: No archive or delete while running
While the agent of a session produces an answer or a tool of that session runs, "Archive" and "Delete" SHALL be disabled for that session, and the menu SHALL say why.

#### Scenario: Running session
- **GIVEN** the agent works on an answer in a session
- **WHEN** the user opens the menu of its row
- **THEN** "Archive" and "Delete" are disabled
- **AND** the menu shows "Stop the session first."

### Requirement: Archive or delete while an approval waits
While a session waits for an approval, "Archive" and "Delete" SHALL be available. Before either one, the app MUST deny the waiting call and stop the agent.

#### Scenario: Archive a waiting session
- **GIVEN** a session shows an approval card for a tool that can change data
- **WHEN** the user archives the session
- **THEN** the server of that tool receives no call
- **WHEN** the user unarchives the session
- **THEN** the card shows "Denied"
- **AND** the message box accepts a message

#### Scenario: Delete a waiting session
- **GIVEN** a session shows an approval card
- **WHEN** the user picks "Delete" on its row
- **THEN** the confirmation says that the waiting approval is dropped
- **WHEN** the user confirms
- **THEN** the server of that tool receives no call

### Requirement: Connectors of a resumed session
When the app resumes a session, the session SHALL get the connectors that exist at that moment.

#### Scenario: A connector added later
- **GIVEN** session A is idle and not on the screen
- **WHEN** the user adds a connector, opens session A and asks the agent to call a tool of that connector
- **THEN** the call reaches the server of the connector

#### Scenario: A connector removed later
- **GIVEN** session A called a tool of a connector, and is idle and not on the screen
- **WHEN** the user removes the connector, opens session A and asks the agent to call that tool again
- **THEN** the session shows that the tool is not available

### Requirement: Reload connectors in a session
When the connectors change while a session is on the screen, the session SHALL show "Your connectors changed." with the button "Reload connectors". The button SHALL give the same session the new connectors. The button MUST be disabled while the turn of the agent is not over.

#### Scenario: Reload
- **GIVEN** an idle session is on the screen
- **WHEN** the user adds a connector on the Connectors page and returns to the session
- **THEN** the session shows "Your connectors changed." and "Reload connectors"
- **WHEN** the user clicks "Reload connectors" and asks the agent to call a tool of the new connector
- **THEN** the banner is gone
- **AND** the call reaches the server of the connector
- **AND** the earlier messages are on the screen

#### Scenario: Disabled during a turn
- **GIVEN** the connectors changed
- **WHEN** the agent of the session works on an answer or waits for an approval
- **THEN** "Reload connectors" is disabled
