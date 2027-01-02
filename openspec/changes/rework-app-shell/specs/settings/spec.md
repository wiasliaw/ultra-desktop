# Spec Delta

## Purpose

The Settings page: the appearance of the app, the state of the provider, the default model and effort of a new session, and the location and the removal of the data of the app.

## ADDED Requirements

### Requirement: Settings page
"Settings" at the bottom of the left column SHALL show the Settings page in the middle column, with four parts: Appearance, Provider, Defaults for a new session, Data.

#### Scenario: Open
- **WHEN** the user clicks "Settings"
- **THEN** the middle column shows the four parts

### Requirement: Appearance
The Appearance part SHALL offer "Light", "Dark" and "System". The choice SHALL apply at once to the app and to the artifacts, and SHALL stay after a restart. Without a choice the app SHALL use "System", which follows macOS.

#### Scenario: Dark on a light system
- **GIVEN** macOS uses the light appearance
- **WHEN** the user picks "Dark"
- **THEN** the app uses the dark appearance
- **AND** an artifact on the Artifacts page uses the dark appearance
- **AND** the app uses the dark appearance after a restart

#### Scenario: System
- **GIVEN** the user picked "System"
- **WHEN** macOS changes to the dark appearance
- **THEN** the app uses the dark appearance

### Requirement: Provider state
The Provider part SHALL show Claude Code with one of three states: not installed, signed out, ready. "Check again" SHALL run the check and show the new state.

#### Scenario: Ready
- **GIVEN** Claude Code is installed and signed in
- **WHEN** the user opens the Settings page
- **THEN** the Provider part shows Claude Code as installed, signed in and ready

#### Scenario: Signed out after the start
- **GIVEN** the Provider part shows ready
- **WHEN** the user signs out of Claude Code in a terminal and clicks "Check again"
- **THEN** the Provider part shows signed out

### Requirement: Defaults for a new session
The Settings page SHALL let the user set the default model and the default effort from the options that the provider reports. The defaults SHALL stay after a restart.

#### Scenario: Set and restart
- **WHEN** the user sets the default model to "Beta" and the app starts again
- **THEN** the Settings page shows "Beta" as the default model

### Requirement: Location of the data
The Data part SHALL show the folder that holds the data of the app. "Reveal in Finder" SHALL open that folder in Finder.

#### Scenario: Reveal
- **WHEN** the user clicks "Reveal in Finder"
- **THEN** Finder shows the folder whose path the Data part shows

### Requirement: Delete all data
"Delete all data" SHALL ask for a confirmation that names what goes: sessions, artifacts, local servers, connectors and settings. After the confirmation the app SHALL stop each session and each local server, delete that data, and start again as on its first start.

#### Scenario: Confirm
- **GIVEN** the app holds one session, one artifact and one connector, and the appearance is "Dark"
- **WHEN** the user clicks "Delete all data" and confirms
- **THEN** the app starts again
- **AND** the session list is empty, the Artifacts page is empty and the Connectors page is empty
- **AND** the appearance is "System"

#### Scenario: Cancel
- **WHEN** the user clicks "Delete all data" and cancels
- **THEN** the session, the artifact and the connector are still there
