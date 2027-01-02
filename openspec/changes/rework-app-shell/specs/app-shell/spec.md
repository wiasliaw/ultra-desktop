# Spec Delta

## Purpose

The frame of the app window: the three columns, their width and visibility, the navigation between the views of the middle column, and the one word that the UI text uses for a conversation.

## ADDED Requirements

### Requirement: Three columns
The app SHALL show a left column with the navigation and the session list, a middle column with one view, and a right column that belongs to the session on the screen.

#### Scenario: Start with a ready provider
- **GIVEN** Claude Code is installed and signed in
- **WHEN** the app starts
- **THEN** the left column shows "New session", "Artifacts", "Connectors", the session list and "Settings" at the bottom
- **AND** the middle column shows a new, empty session

### Requirement: Views of the middle column
The middle column SHALL show exactly one of four views: a session, the Artifacts page, the Connectors page or the Settings page. The left column SHALL mark the item of the view on the screen.

#### Scenario: Open a page
- **WHEN** the user clicks "Artifacts" in the left column
- **THEN** the middle column shows the Artifacts page
- **AND** "Artifacts" is marked as current in the left column

#### Scenario: Return to a session
- **GIVEN** the Settings page is on the screen
- **WHEN** the user clicks a row of the session list
- **THEN** the middle column shows that session
- **AND** no page item is marked as current

### Requirement: Collapse of the left column
The user SHALL be able to hide and show the left column.

#### Scenario: Hide and show
- **WHEN** the user clicks "Hide sidebar"
- **THEN** the left column is not on the screen
- **AND** the header of the middle column shows "Show sidebar"
- **WHEN** the user clicks "Show sidebar"
- **THEN** the left column is on the screen again

### Requirement: Column width by drag
The user SHALL be able to drag the border of the left column and the border of the right column. The left column MUST stay between 200 and 400 px. The right column MUST stay at 320 px or more. The middle column MUST stay at 340 px or more.

#### Scenario: Limits of the left column
- **WHEN** the user drags the border of the left column 600 px to the right
- **THEN** the left column is 400 px wide
- **WHEN** the user drags the same border to the left edge of the window
- **THEN** the left column is 200 px wide

#### Scenario: The middle column keeps its minimum
- **GIVEN** the right column is open
- **WHEN** the user drags the border of the right column to the left edge of the window
- **THEN** the middle column is 340 px wide and the drag has no further effect

### Requirement: Columns fit a small window
When the window is too narrow for the three widths, the app SHALL shrink the right column to its minimum first, and then the left column.

#### Scenario: Smallest window
- **GIVEN** the left column is 400 px wide and the right column is open
- **WHEN** the window is 940 px wide
- **THEN** the right column is 320 px wide
- **AND** the middle column is 340 px wide or more
- **AND** no column is cut off

### Requirement: Layout state between starts
The app SHALL keep the width of the left column, the width of the right column and the collapsed state of the left column when it starts again.

#### Scenario: Restart
- **GIVEN** the user set the left column to 300 px and then hid it
- **WHEN** the app starts again
- **THEN** the left column is hidden
- **WHEN** the user clicks "Show sidebar"
- **THEN** the left column is 300 px wide

### Requirement: One word for a conversation
The UI text SHALL use the word "session" for a conversation with the agent. It MUST NOT use "chat" or "conversation" for the same thing.

#### Scenario: Button texts
- **WHEN** the user looks at the left column
- **THEN** the button reads "New session"
- **WHEN** the agent asks for a tool that can change data
- **THEN** the approval card offers "Allow once", "Allow for this session" and "Deny"
- **WHEN** the agent stops with an error
- **THEN** the error card offers "Restart session"
