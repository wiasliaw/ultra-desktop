# Spec Delta

## Purpose

The choice of the model and the effort for a session, the defaults of that choice, and the display of how much of the context window a session uses.

## ADDED Requirements

### Requirement: Model and effort menus
The message box of a session without a message SHALL have a model menu and an effort menu. Each menu SHALL list the options that the provider reports.

#### Scenario: Options of the provider
- **GIVEN** the provider reports the models "Default", "Alpha" and "Beta" and the efforts "Low", "Medium" and "High"
- **WHEN** the user opens the model menu of a new session
- **THEN** the menu lists "Default", "Alpha" and "Beta"
- **WHEN** the user opens the effort menu
- **THEN** the menu lists "Low", "Medium" and "High"

### Requirement: First values from the defaults
The menus of a new session SHALL start with the default model and the default effort of the Settings page. When the user set no default, they SHALL start with the default of the provider.

#### Scenario: Defaults are set
- **GIVEN** the Settings page has the default model "Beta" and the default effort "High"
- **WHEN** the user clicks "New session"
- **THEN** the model menu shows "Beta" and the effort menu shows "High"

#### Scenario: No default is set
- **GIVEN** the user never set a default
- **WHEN** the user clicks "New session"
- **THEN** the model menu shows "Default"

### Requirement: The session uses the chosen values
The agent of a session SHALL run with the model and the effort that the menus showed when the user sent the first message.

#### Scenario: Chosen model
- **GIVEN** the user picked "Alpha" and "Low" in a new session
- **WHEN** the user sends the first message
- **THEN** the provider runs the session with the model "Alpha" and the effort "Low"

### Requirement: Menus lock after the first message
After the first message of a session, both menus SHALL be disabled and SHALL show the values of that session.

#### Scenario: Lock
- **GIVEN** the user picked "Alpha" in a new session
- **WHEN** the user sends the first message
- **THEN** both menus are disabled
- **AND** the model menu shows "Alpha"

#### Scenario: Values after a restart
- **GIVEN** a session ran with "Alpha" and "Low"
- **WHEN** the app starts again and the user opens that session
- **THEN** the menus are disabled and show "Alpha" and "Low"

### Requirement: The message box does not change the defaults
A choice in the message box SHALL count for that session only and MUST NOT change the defaults of the Settings page.

#### Scenario: Next new session
- **GIVEN** the default model is "Beta"
- **WHEN** the user picks "Alpha" in a new session, sends a message, and clicks "New session"
- **THEN** the model menu of the new session shows "Beta"

### Requirement: Context usage
After the first turn of a session ends, the message box SHALL show the share of the context window that the session uses, as a percentage. A pointer on it SHALL show the used tokens and the limit. Before that moment the message box MUST show no usage.

#### Scenario: After a turn
- **GIVEN** the provider reports 76,000 used tokens of 200,000 at the end of a turn
- **WHEN** the turn ends
- **THEN** the message box shows "38% of context"
- **WHEN** the user puts the pointer on it
- **THEN** it shows "76,000 of 200,000 tokens"

#### Scenario: New session
- **WHEN** the user looks at a session without a message
- **THEN** the message box shows no usage

#### Scenario: Usage after a restart
- **GIVEN** a session showed "38% of context"
- **WHEN** the app starts again and the user opens that session
- **THEN** the message box shows "38% of context"
