# Spec Delta

## Purpose

The Connectors page: the one place where the user sees the connectors and adds, reconnects and removes the remote ones. The page has a list and a detail area, so that local servers can get their rows and their detail view there later.

## ADDED Requirements

### Requirement: List and detail of connectors
The Connectors page SHALL list each connector with its name and its state: "Connected", "Authorizing" or "Needs to reconnect". A click on a row SHALL show the name, the URL and the state of that connector in the detail area.

#### Scenario: Two connectors
- **GIVEN** the user added two remote connectors
- **WHEN** the user opens the Connectors page
- **THEN** the page lists both with the state "Connected"
- **WHEN** the user clicks the second row
- **THEN** the detail area shows the name and the URL of the second connector

#### Scenario: No connector
- **GIVEN** no connector exists
- **WHEN** the user opens the Connectors page
- **THEN** the page says that the user can add a remote MCP server by its URL

### Requirement: Add a connector on the page
"Add connector" SHALL ask for the URL of an MCP server. While the authorization runs, the page SHALL say so and SHALL offer "Cancel". A failure SHALL show its reason on the page.

#### Scenario: Add
- **WHEN** the user clicks "Add connector", enters the URL of an MCP server and clicks "Connect"
- **THEN** the page says that the user must finish the authorization in the browser
- **WHEN** the authorization ends
- **THEN** the list shows the new connector with the state "Connected"

#### Scenario: A URL that is no MCP server
- **WHEN** the user enters a URL that no MCP server answers and clicks "Connect"
- **THEN** the page shows the reason for the failure
- **AND** the list does not change

### Requirement: Reconnect a connector on the page
A connector with the state "Needs to reconnect" SHALL offer "Reconnect" in its detail area.

#### Scenario: Reconnect
- **GIVEN** a connector has the state "Needs to reconnect"
- **WHEN** the user clicks "Reconnect" and finishes the authorization
- **THEN** the connector has the state "Connected"

### Requirement: Remove a connector on the page
"Remove" in the detail area SHALL ask for a confirmation and then remove the connector.

#### Scenario: Confirm
- **WHEN** the user clicks "Remove" for a connector and confirms
- **THEN** the connector is not in the list

#### Scenario: Cancel
- **WHEN** the user clicks "Remove" for a connector and cancels
- **THEN** the connector is in the list

### Requirement: The empty session names the page
When no connector exists, the text of an empty session SHALL send the user to the Connectors page.

#### Scenario: No connector
- **GIVEN** no connector exists
- **WHEN** the user looks at a new, empty session
- **THEN** the text says to connect an MCP server on the Connectors page
