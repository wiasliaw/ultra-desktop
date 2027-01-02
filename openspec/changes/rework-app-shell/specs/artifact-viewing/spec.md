# Spec Delta

## Purpose

The two places that show an artifact: a tab in the right column of a session, and the Artifacts page. This capability says what opens an artifact, how the tabs and the right column behave, and how the Artifacts page lists and shows artifacts.

## ADDED Requirements

### Requirement: Only a click opens an artifact
When the agent creates or updates an artifact, the app MUST NOT open a tab, MUST NOT change the active tab and MUST NOT open the right column. The session SHALL show a card with the title of the artifact and the button "Open".

#### Scenario: The agent creates an artifact
- **GIVEN** the right column of the session is closed
- **WHEN** the agent creates an artifact
- **THEN** the session shows a card with "Open"
- **AND** the right column stays closed

#### Scenario: A session that is not on the screen creates an artifact
- **GIVEN** session A is on the screen with one tab, and the agent works in session B
- **WHEN** the agent of session B creates an artifact
- **THEN** session A shows the same tab as before

#### Scenario: The agent updates an open artifact
- **GIVEN** an artifact is open in a tab that is not the active tab
- **WHEN** the agent updates that artifact
- **THEN** the active tab does not change
- **AND** the tab of the artifact shows the new version when the user picks it

### Requirement: Open from a card
"Open" on an artifact card SHALL show the artifact in a tab of the right column of that session, SHALL make that tab active, and SHALL open the right column when it is closed.

#### Scenario: First open
- **GIVEN** the right column is closed
- **WHEN** the user clicks "Open" on an artifact card
- **THEN** the right column is open with one tab that shows the artifact

#### Scenario: The artifact is open already
- **GIVEN** the artifact is open in a tab that is not active
- **WHEN** the user clicks "Open" on its card
- **THEN** that tab is active
- **AND** the number of tabs is the same as before

### Requirement: Tabs of the right column
The right column SHALL show one tab for each open artifact, with no limit on their number. The user SHALL be able to pick a tab and to close a tab. When the tabs do not fit, the tab bar SHALL scroll.

#### Scenario: Three tabs
- **WHEN** the user opens three artifacts from their cards
- **THEN** the right column shows three tabs and the last one is active
- **WHEN** the user clicks the first tab
- **THEN** the right column shows the first artifact
- **WHEN** the user closes the first tab
- **THEN** two tabs stay and one of them is active

### Requirement: Tabs belong to the session
Each session SHALL have its own tabs. When the user opens another session, the right column SHALL show the tabs of that session.

#### Scenario: Two sessions
- **GIVEN** session A has two tabs and session B has none
- **WHEN** the user opens session B
- **THEN** the right column is closed
- **WHEN** the user opens session A
- **THEN** the right column shows the two tabs of session A

### Requirement: Content of a tab while its session is on the screen
While a session is on the screen, each of its tabs SHALL keep the state of its artifact when the user picks another tab.

#### Scenario: Text in a form
- **GIVEN** two tabs are open and the user typed a text into a field of the first artifact
- **WHEN** the user picks the second tab and then the first tab
- **THEN** the field holds the text

### Requirement: Button of the right column
The session view SHALL always show a button that opens and closes the right column, also when the session has no tab. The other three views MUST NOT show the right column or the button.

#### Scenario: A session without a tab
- **GIVEN** a session has no tab
- **WHEN** the user looks at the session
- **THEN** the right column is closed and the button "Show panel" is in the header
- **WHEN** the user clicks "Show panel"
- **THEN** the right column is open and says that no artifact is open in this session
- **WHEN** the user clicks "Hide panel"
- **THEN** the right column is closed

#### Scenario: A page
- **GIVEN** the session on the screen has an open right column
- **WHEN** the user opens the Settings page
- **THEN** the window shows no right column and no button for it

### Requirement: Open state of the right column
The open state of the right column SHALL belong to the session. When the user closes the last tab of a session, the app SHALL close the right column of that session.

#### Scenario: State of each session
- **GIVEN** the user hid the right column of session A, and session B shows it
- **WHEN** the user opens session A and then session B
- **THEN** session A shows no right column and session B shows it

#### Scenario: Last tab
- **GIVEN** a session has one tab
- **WHEN** the user closes that tab
- **THEN** the right column is closed and "Show panel" is in the header

### Requirement: No tabs after a restart
The app MUST NOT restore the tabs of a session after a restart.

#### Scenario: Restart
- **GIVEN** a session has two tabs
- **WHEN** the app starts again and the user opens that session
- **THEN** the right column is closed
- **AND** the artifact cards of the session still offer "Open"

### Requirement: List of the Artifacts page
The Artifacts page SHALL list each stored artifact with its title and the time of its last update. The user SHALL be able to delete an artifact there after a confirmation. An artifact whose files cannot be read SHALL be in the list as damaged, and the user SHALL be able to delete it.

#### Scenario: List
- **GIVEN** the agent created two artifacts in two sessions
- **WHEN** the user opens the Artifacts page
- **THEN** the page lists both artifacts with title and update time

#### Scenario: Delete
- **WHEN** the user deletes an artifact on the page and confirms
- **THEN** the artifact is not in the list
- **AND** a tab that showed it says that the artifact cannot be opened

### Requirement: Artifact inside the Artifacts page
A click on an artifact of the Artifacts page SHALL show that artifact in the whole middle column, with a control that returns to the list, a reload control and a delete control. It MUST NOT change a session or its tabs.

#### Scenario: Open and return
- **GIVEN** the session that was on the screen has no tab
- **WHEN** the user opens the Artifacts page and clicks an artifact
- **THEN** the middle column shows the artifact and the control "Artifacts"
- **WHEN** the user clicks "Artifacts"
- **THEN** the page shows the list
- **WHEN** the user opens the earlier session
- **THEN** that session has no tab

### Requirement: Artifact approval in both places
When an artifact needs an approval for its tools, the place that shows it SHALL show the approval screen first: the tab of a session, or the Artifacts page. After "Allow", that place SHALL show the artifact.

#### Scenario: Approval on the Artifacts page
- **GIVEN** an artifact declares a tool and the user never approved it
- **WHEN** the user clicks the artifact on the Artifacts page
- **THEN** the middle column shows the approval screen with that tool
- **WHEN** the user clicks "Allow"
- **THEN** the middle column shows the artifact

#### Scenario: Approval in a tab
- **GIVEN** an artifact declares a tool and the user never approved it
- **WHEN** the user clicks "Open" on its card
- **THEN** the tab shows the approval screen with that tool
